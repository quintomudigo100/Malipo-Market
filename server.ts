import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server as SocketIOServer } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

interface StreamEventRecord {
  streamId: string;
  topic: string;
  event: string;
  actorUid?: string;
  targetUids: string[];
  payload: Record<string, unknown>;
  timestamp: string;
  ip: string;
  device: string;
}

const eventStreamBuffer: StreamEventRecord[] = [];
const MAX_BUFFER = 250;

const EmitEventSchema = z.object({
  topic: z.string().min(1).max(64),
  event: z.string().min(1).max(64),
  actorUid: z.string().max(128).optional(),
  targetUids: z.array(z.string().max(128)).max(50).default([]),
  broadcastMarket: z.boolean().optional().default(false),
  payload: z.record(z.string(), z.unknown()).default({}),
});

async function bootstrap() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));

  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: {
      origin: true,
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  io.on('connection', (socket) => {
    socket.join('market:public');

    socket.on('join:rooms', (data: { uid?: string; isAdmin?: boolean; shopIds?: string[]; providerId?: string }) => {
      if (data?.uid) {
        socket.join(`user:${data.uid}`);
      }
      if (data?.isAdmin) {
        socket.join('role:admin');
      }
      if (Array.isArray(data?.shopIds)) {
        data.shopIds.forEach((sid) => {
          if (sid) socket.join(`shop:${sid}`);
        });
      }
      if (data?.providerId) {
        socket.join(`provider:${data.providerId}`);
      }
    });
  });

  function extractClientMeta(req: express.Request) {
    const forwarded = req.headers['x-forwarded-for'];
    const ip =
      (Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]?.trim()) ||
      req.ip ||
      req.socket.remoteAddress ||
      'unknown';
    const device = String(req.headers['user-agent'] || 'Unknown Device').slice(0, 180);
    return { ip, device };
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'malipo-market-realtime', timestamp: new Date().toISOString() });
  });

  app.get('/api/client-meta', (req, res) => {
    res.json(extractClientMeta(req));
  });

  app.get('/api/stream/events', (_req, res) => {
    res.json({ events: eventStreamBuffer.slice(0, 50) });
  });

  app.post('/api/events/emit', (req, res) => {
    const parsed = EmitEventSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid event payload' });
    }

    const { topic, event, actorUid, targetUids, broadcastMarket, payload } = parsed.data;
    const { ip, device } = extractClientMeta(req);
    const record: StreamEventRecord = {
      streamId: uuidv4(),
      topic,
      event,
      actorUid,
      targetUids,
      payload,
      timestamp: new Date().toISOString(),
      ip,
      device,
    };

    eventStreamBuffer.unshift(record);
    if (eventStreamBuffer.length > MAX_BUFFER) {
      eventStreamBuffer.pop();
    }

    // Broadcast via Socket.IO to targeted rooms + admin
    const uniqueRooms = new Set<string>(['role:admin']);
    targetUids.forEach((u) => {
      if (u) uniqueRooms.add(`user:${u}`);
    });
    if (actorUid) {
      uniqueRooms.add(`user:${actorUid}`);
    }
    if (broadcastMarket) {
      uniqueRooms.add('market:public');
    }

    uniqueRooms.forEach((room) => {
      io.to(room).emit(event, record);
      io.to(room).emit('malipo:sync', record);
    });

    return res.json({ dispatched: true, streamId: record.streamId, ip, device });
  });

  const ValidateShopCreateSchema = z.object({
    ownerUid: z.string().min(1).max(128),
    existingShopCount: z.number().int().min(0),
    name: z.string().trim().min(2).max(120),
    shopCategory: z.string().trim().min(2).max(80),
    county: z.string().trim().min(2).max(64),
    town: z.string().trim().min(2).max(64),
    address: z.string().trim().min(3).max(200),
    phone: z.string().trim().min(6).max(32),
    email: z.string().email().max(160),
    businessHours: z.string().trim().min(2).max(120),
  });

  app.post('/api/shops/validate-create', (req, res) => {
    const parsed = ValidateShopCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        allowed: false,
        error: parsed.error.issues[0]?.message || 'Invalid shop creation details.',
      });
    }
    if (parsed.data.existingShopCount > 0) {
      return res.status(409).json({
        allowed: false,
        error: 'Duplicate shop creation blocked. Your account already owns a shop on Malipo Market.',
      });
    }
    return res.json({ allowed: true });
  });

  const ValidateProductGuardSchema = z.object({
    actorUid: z.string().min(1).max(128),
    productOwnerUid: z.string().min(1).max(128),
    shopOwnerUid: z.string().min(1).max(128),
    activePolepoleCount: z.number().int().min(0).default(0),
    pendingEscrowCount: z.number().int().min(0).default(0),
    pendingDeliveryCount: z.number().int().min(0).default(0),
    openDisputeCount: z.number().int().min(0).default(0),
  });

  function evaluateProductGuard(body: unknown) {
    const parsed = ValidateProductGuardSchema.safeParse(body);
    if (!parsed.success) {
      return {
        status: 400,
        body: { allowed: false, error: 'Invalid product guard verification payload.' },
      };
    }
    const {
      actorUid,
      productOwnerUid,
      shopOwnerUid,
      activePolepoleCount,
      pendingEscrowCount,
      pendingDeliveryCount,
      openDisputeCount,
    } = parsed.data;

    if (actorUid !== productOwnerUid || actorUid !== shopOwnerUid) {
      return {
        status: 403,
        body: { allowed: false, error: 'Forbidden: Only the verified shop and product owner can perform this action.' },
      };
    }

    if (
      activePolepoleCount > 0 ||
      pendingEscrowCount > 0 ||
      pendingDeliveryCount > 0 ||
      openDisputeCount > 0
    ) {
      return {
        status: 423,
        body: {
          allowed: false,
          locked: true,
          error:
            'This product currently has customers paying through the Pay Polepole installment plan. Product editing or removal is temporarily locked until all active installment contracts have been completed, cancelled, or refunded.',
          counts: {
            activePolepoleCount,
            pendingEscrowCount,
            pendingDeliveryCount,
            openDisputeCount,
          },
        },
      };
    }

    return { status: 200, body: { allowed: true, locked: false } };
  }

  app.post('/api/products/:productId/validate-edit', (req, res) => {
    const result = evaluateProductGuard(req.body);
    return res.status(result.status).json(result.body);
  });

  app.post('/api/products/:productId/validate-delete', (req, res) => {
    const result = evaluateProductGuard(req.body);
    return res.status(result.status).json(result.body);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Malipo Market server listening on http://0.0.0.0:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Malipo Market server:', err);
  process.exit(1);
});
