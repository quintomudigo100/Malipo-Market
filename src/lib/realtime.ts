import { io, type Socket } from 'socket.io-client';

let socketInstance: Socket | null = null;

export function getMalipoSocket(): Socket {
  if (!socketInstance) {
    socketInstance = io({
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 800,
    });
  }
  return socketInstance;
}
