import axios from 'axios';
import axiosRetry from 'axios-retry';

export const apiClient = axios.create({
  baseURL: '/api',
  timeout: 12000,
  headers: {
    'Content-Type': 'application/json',
  },
});

axiosRetry(apiClient, {
  retries: 2,
  retryDelay: axiosRetry.exponentialDelay,
  retryCondition: (error) =>
    axiosRetry.isNetworkOrIdempotentRequestError(error) || (error.response?.status ?? 0) >= 500,
});

export interface ClientMeta {
  ip: string;
  device: string;
}

let cachedMeta: ClientMeta | null = null;

export async function fetchClientMeta(): Promise<ClientMeta> {
  if (cachedMeta) return cachedMeta;
  try {
    const res = await apiClient.get<ClientMeta>('/client-meta');
    cachedMeta = res.data;
    return res.data;
  } catch {
    return {
      ip: 'client-session',
      device: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 120) : 'Browser',
    };
  }
}

export async function emitRealtimeEvent(params: {
  topic: string;
  event: string;
  actorUid?: string;
  targetUids?: string[];
  broadcastMarket?: boolean;
  payload?: Record<string, unknown>;
}): Promise<ClientMeta> {
  try {
    const res = await apiClient.post<{ ip: string; device: string }>('/events/emit', {
      topic: params.topic,
      event: params.event,
      actorUid: params.actorUid,
      targetUids: params.targetUids || [],
      broadcastMarket: Boolean(params.broadcastMarket),
      payload: params.payload || {},
    });
    return { ip: res.data.ip, device: res.data.device };
  } catch {
    return fetchClientMeta();
  }
}
