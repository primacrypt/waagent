'use client';
import { io, Socket } from 'socket.io-client';
import { getToken } from './api';

let socket: Socket | null = null;

/** One shared Socket.IO connection. NEXT_PUBLIC_SOCKET_URL is only needed in development. */
export function getSocket(): Socket {
  if (!socket) {
    socket = io(process.env.NEXT_PUBLIC_SOCKET_URL ?? undefined, { auth: { token: getToken() }, transports: ['websocket', 'polling'] });
  }
  return socket;
}
