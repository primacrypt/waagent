import { Body, Controller, ForbiddenException, Get, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import type { Container } from '@ordexhaust/runtime';
import { AuthUser, CurrentUser, Public, assertRole } from '../auth/auth';
import { CONTAINER } from '../tokens';
import { parse } from '../validate';

@Controller()
export class SystemController {
  constructor(@Inject(CONTAINER) private readonly app: Container) {}

  @Public()
  @Get('health')
  async health() {
    const db = await this.app.pool.query('SELECT 1').then(() => 'ok', (e) => e.message);
    const redis = await this.app.redis.ping().then(() => 'ok', (e) => e.message);
    return { status: db === 'ok' && redis === 'ok' ? 'ok' : 'degraded', db, redis, provider: this.app.provider.name };
  }

  @Get('admin/status')
  async status(@CurrentUser() user: AuthUser) {
    assertRole(user, null, 'admin');
    const [webhook, ai, outbound] = await Promise.all([this.app.queues.webhook, this.app.queues.ai, this.app.queues.outbound].map((q) => q.getJobCounts()));
    const wh = (await this.app.pool.query(
      `SELECT count(*) FILTER (WHERE received_at > now() - interval '1 hour')::int AS last_hour,
              count(*) FILTER (WHERE NOT signature_ok AND received_at > now() - interval '1 day')::int AS bad_signatures_24h,
              count(*) FILTER (WHERE error IS NOT NULL AND processed_at IS NULL)::int AS failing,
              max(received_at) AS last_received FROM whatsapp_webhook_logs`,
    )).rows[0];
    const accounts = (await this.app.pool.query(`SELECT provider, display_phone, status, last_account_update FROM whatsapp_accounts`)).rows;
    const takeoverLeaks = (await this.app.pool.query(`SELECT count(*)::int AS n FROM conversation_events WHERE type = 'AI_SENT_DURING_TAKEOVER' AND created_at > now() - interval '7 days'`)).rows[0].n;
    return { queues: { webhook, ai, outbound }, webhooks: wh, accounts, aiSentDuringTakeover7d: takeoverLeaks };
  }

  /** Which embedding model is active and how many stored vectors still come from another one. */
  @Get('admin/embeddings')
  async embeddings(@CurrentUser() user: AuthUser) {
    assertRole(user, null, 'admin');
    return this.app.embeddingIndex.status();
  }

  /** Starts re-embedding in the background (can take minutes); poll GET admin/embeddings. */
  @Post('admin/embeddings/reindex')
  async reindex(@CurrentUser() user: AuthUser) {
    assertRole(user, null, 'owner');
    const st = await this.app.embeddingIndex.status();
    if (st.running) return { started: false, reason: 'already running' };
    this.app.embeddingIndex.reindex({ userId: user.id }).catch((e) => console.error('[reindex]', e.message));
    return { started: true };
  }

  @Get('admin/audit')
  async audit(@CurrentUser() user: AuthUser) {
    assertRole(user, null, 'admin');
    return (await this.app.pool.query(`SELECT a.*, u.email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200`)).rows;
  }

  /**
   * Development only: inject a fake WhatsApp event through the real pipeline
   * (stored webhook -> queue -> worker), e.g. to test takeover without a phone.
   */
  @Post('dev/simulate')
  async simulate(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    if (this.app.env.NODE_ENV === 'production' || this.app.provider.name !== 'mock') throw new ForbiddenException('only with the mock provider outside production');
    assertRole(user, null, 'admin');
    const b = parse(z.object({ kind: z.enum(['customer', 'echo']), waId: z.string().regex(/^\d{8,15}$/), text: z.string().min(1), name: z.string().optional() }), body);
    const id = `wamid.SIM${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const metadata = { display_phone_number: '620000000000', phone_number_id: this.app.env.WA_PHONE_NUMBER_ID };
    const value =
      b.kind === 'customer'
        ? { messaging_product: 'whatsapp', metadata, contacts: [{ wa_id: b.waId, profile: { name: b.name ?? 'Pelanggan' } }], messages: [{ from: b.waId, id, timestamp: ts, type: 'text', text: { body: b.text } }] }
        : { messaging_product: 'whatsapp', metadata, message_echoes: [{ from: metadata.display_phone_number, to: b.waId, id, timestamp: ts, type: 'text', text: { body: b.text } }] };
    const payload = { object: 'whatsapp_business_account', entry: [{ id: 'SIM', changes: [{ field: b.kind === 'customer' ? 'messages' : 'smb_message_echoes', value }] }] };
    const r = await this.app.pool.query(`INSERT INTO whatsapp_webhook_logs (provider, signature_ok, payload) VALUES ('mock', true, $1) RETURNING id`, [payload]);
    await this.app.queues.webhook.add('process', { logId: Number(r.rows[0].id) });
    return { ok: true, providerMessageId: id };
  }
}
