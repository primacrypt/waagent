import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { verifyMetaSignature, verifySharedToken } from '@ordexhaust/whatsapp';
import type { Container } from '@ordexhaust/runtime';
import { Public } from '../auth/auth';
import { CONTAINER } from '../tokens';

/**
 * Webhooks are stored first, acknowledged with 200 immediately, and processed by the worker.
 * Unsigned or wrongly signed payloads are logged (signature_ok = false) and NOT processed.
 */
@Public()
@SkipThrottle()
@Controller('webhooks')
export class WebhookController {
  constructor(@Inject(CONTAINER) private readonly app: Container) {}

  private async accept(provider: string, signatureOk: boolean, payload: unknown) {
    const r = await this.app.pool.query(`INSERT INTO whatsapp_webhook_logs (provider, signature_ok, payload) VALUES ($1,$2,$3) RETURNING id`, [provider, signatureOk, payload]);
    if (!signatureOk) throw new ForbiddenException('invalid signature');
    await this.app.queues.webhook.add('process', { logId: Number(r.rows[0].id) }, { attempts: 5, backoff: { type: 'exponential', delay: 2000 } });
    return { ok: true };
  }

  /** Meta webhook verification handshake. */
  @Get('whatsapp')
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string) {
    if (mode === 'subscribe' && this.app.env.WA_VERIFY_TOKEN && verifySharedToken(token, this.app.env.WA_VERIFY_TOKEN)) return challenge;
    throw new ForbiddenException();
  }

  /** Direct Meta Cloud API webhooks (X-Hub-Signature-256). */
  @Post('whatsapp')
  @HttpCode(200)
  meta(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-hub-signature-256') sig: string | undefined, @Body() body: unknown) {
    const ok = Boolean(req.rawBody && this.app.env.WA_APP_SECRET && verifyMetaSignature(req.rawBody, sig, this.app.env.WA_APP_SECRET));
    return this.accept('cloud_api', ok, body);
  }

  /**
   * Any BSP that forwards Meta-shaped (Cloud API) webhook payloads. The BSP is not hard-coded:
   * register https://<domain>/api/webhooks/bsp/<WA_WEBHOOK_TOKEN> in the BSP's dashboard.
   */
  @Post('bsp/:token')
  @HttpCode(200)
  bsp(@Param('token') token: string, @Body() body: unknown) {
    const ok = Boolean(this.app.env.WA_WEBHOOK_TOKEN && verifySharedToken(token, this.app.env.WA_WEBHOOK_TOKEN));
    return this.accept(this.app.env.WHATSAPP_PROVIDER, ok, body);
  }
}
