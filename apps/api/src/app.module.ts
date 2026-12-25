import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ConflictError, NotFoundError } from '@ordexhaust/core';
import { buildContainer, loadEnv } from '@ordexhaust/runtime';
import type { Container } from '@ordexhaust/runtime';
import { JwtGuard } from './auth/auth';
import { EventsGateway } from './events.gateway';
import { AuthController } from './modules/auth.controller';
import { BusinessesController } from './modules/businesses.controller';
import { ConversationsController } from './modules/conversations.controller';
import { SettingsController } from './modules/settings.controller';
import { SystemController } from './modules/system.controller';
import { WebhookController } from './modules/webhook.controller';
import { WhatsAppController } from './modules/whatsapp.controller';
import { CONTAINER } from './tokens';

/** Maps core domain errors to HTTP status codes. */
@Catch()
class ErrorFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    if (e instanceof HttpException) return res.status(e.getStatus()).json(e.getResponse());
    if (e instanceof ConflictError) return res.status(409).json({ statusCode: 409, code: e.code, message: e.message });
    if (e instanceof NotFoundError) return res.status(404).json({ statusCode: 404, message: e.message });
    console.error(e);
    return res.status(500).json({ statusCode: 500, message: 'internal error' });
  }
}

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }])],
  controllers: [AuthController, WebhookController, ConversationsController, BusinessesController, SystemController, SettingsController, WhatsAppController],
  providers: [
    {
      provide: CONTAINER,
      useFactory: async () => {
        const c = buildContainer(loadEnv());
        await c.ready;
        return c;
      },
    },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtGuard },
    { provide: APP_FILTER, useClass: ErrorFilter },
    EventsGateway,
  ],
})
export class AppModule implements OnApplicationShutdown {
  constructor(@Inject(CONTAINER) private readonly app: Container) {}
  async onApplicationShutdown() {
    await this.app.close();
  }
}
