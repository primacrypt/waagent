import { Inject, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { EVENTS_CHANNEL, redisConnection } from '@ordexhaust/runtime';
import type { Container } from '@ordexhaust/runtime';
import type IORedis from 'ioredis';
import { loadAuthUser } from './auth/auth';
import { CONTAINER } from './tokens';

/** Pushes core events (state changes, new messages, statuses) from Redis pub/sub to dashboards. */
@WebSocketGateway({ cors: { origin: process.env.CORS_ORIGIN ?? 'http://localhost:3000' } })
export class EventsGateway implements OnGatewayConnection, OnModuleInit, OnModuleDestroy {
  @WebSocketServer() server!: Server;
  private sub?: IORedis;
  constructor(@Inject(CONTAINER) private readonly app: Container) {}

  async handleConnection(client: Socket) {
    try {
      const token = (client.handshake.auth?.token as string) ?? '';
      client.data.user = await loadAuthUser(this.app, token);
      client.join('dashboard');
    } catch {
      client.disconnect(true);
    }
  }

  async onModuleInit() {
    this.sub = redisConnection(this.app.env.REDIS_URL);
    await this.sub.subscribe(EVENTS_CHANNEL);
    this.sub.on('message', (_ch, raw) => {
      try {
        const ev = JSON.parse(raw);
        this.server?.to('dashboard').emit(ev.type, ev);
      } catch {
        /* ignore malformed */
      }
    });
  }

  onModuleDestroy() {
    this.sub?.disconnect();
  }
}
