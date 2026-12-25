import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { verifyMetaSignature, verifySharedToken } from '@ordexhaust/whatsapp';
import { EVENTS_CHANNEL } from '@ordexhaust/runtime';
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

  /** Meta webhook verification handshake. Token dari dashboard > WhatsApp (atau .env). */
  @Get('whatsapp')
  async verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string) {
    const expected = (await this.app.settings.ensureFresh()).WA_VERIFY_TOKEN;
    if (mode === 'subscribe' && expected && verifySharedToken(token, expected)) return challenge;
    throw new ForbiddenException();
  }

  /** Direct Meta Cloud API webhooks (X-Hub-Signature-256), termasuk nomor coexistence. */
  @Post('whatsapp')
  @HttpCode(200)
  async meta(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-hub-signature-256') sig: string | undefined, @Body() body: unknown) {
    const secret = (await this.app.settings.ensureFresh()).WA_APP_SECRET;
    const ok = Boolean(req.rawBody && secret && verifyMetaSignature(req.rawBody, sig, secret));
    return this.accept('cloud_api', ok, body);
  }

  /**
   * Dari layanan wa-gateway (mode scan QR), lewat jaringan internal Docker. Pesan berbentuk webhook
   * Cloud API diproses seperti biasa; event koneksi memperbarui akun 'qr'.
   */
  @Post('qr')
  @HttpCode(200)
  async qr(@Headers('authorization') authz: string | undefined, @Body() body: { object?: string; event?: string; status?: string; me?: string | null; entry?: Array<{ changes?: Array<{ value?: { metadata?: { display_phone_number?: string } } }> }> }) {
    const token = this.app.env.QR_GATEWAY_TOKEN;
    const ok = Boolean(token && authz && verifySharedToken(authz.replace(/^Bearer /, ''), token));
    if (!ok) throw new ForbiddenException('invalid token');
    if (body?.object === 'qr_gateway') {
      const active = body.status === 'open';
      await this.upsertQrAccount(body.me ?? null, active ? 'active' : 'disconnected');
      if (!active) await this.app.redis.publish(EVENTS_CHANNEL, JSON.stringify({ type: 'account.alert', event: 'QR_LOGGED_OUT' })).catch(() => undefined);
      return { ok: true };
    }
    await this.upsertQrAccount(body?.entry?.[0]?.changes?.[0]?.value?.metadata?.display_phone_number || null, 'active');
    return this.accept('qr', true, body);
  }

  private upsertQrAccount(displayPhone: string | null, status: string) {
    return this.app.pool.query(
      `INSERT INTO whatsapp_accounts (provider, phone_number_id, display_phone, status, coexistence) VALUES ('qr','qr',$1,$2,true)
       ON CONFLICT (phone_number_id) DO UPDATE SET display_phone = COALESCE(EXCLUDED.display_phone, whatsapp_accounts.display_phone), status = EXCLUDED.status`,
      [displayPhone, status],
    );
  }

  /**
   * Any BSP that forwards Meta-shaped (Cloud API) webhook payloads. The BSP is not hard-coded:
   * register https://<domain>/api/webhooks/bsp/<WA_WEBHOOK_TOKEN> in the BSP's dashboard.
   */
  @Post('bsp/:token')
  @HttpCode(200)
  async bsp(@Param('token') token: string, @Body() body: unknown) {
    const env = await this.app.settings.ensureFresh();
    const ok = Boolean(env.WA_WEBHOOK_TOKEN && verifySharedToken(token, env.WA_WEBHOOK_TOKEN));
    return this.accept(env.WHATSAPP_PROVIDER || 'bsp', ok, body);
  }
}
