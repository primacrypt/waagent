import { randomUUID } from 'crypto';
import { Pool, PoolClient, withTx } from '@ordexhaust/db';
import { ActorType, ConversationState, TransitionTrigger, checkOutbound, transition } from '@ordexhaust/domain';
import type { NormalizedMessage, WebhookEvent } from '@ordexhaust/whatsapp';
import { ConflictError, NotFoundError } from './errors';
import { CoreHooks, Effects, AiMode } from './hooks';

export interface ConversationRow {
  id: string;
  whatsapp_account_id: string;
  customer_id: string;
  active_business_id: string | null;
  state: ConversationState;
  state_version: number;
  last_customer_message_at: Date | null;
  last_human_message_at: Date | null;
}

const SYS = { scope: 'system' as const };

export async function lockConversation(c: PoolClient, id: string): Promise<ConversationRow> {
  const r = await c.query(`SELECT * FROM conversations WHERE id = $1 FOR UPDATE`, [id]);
  if (!r.rowCount) throw new NotFoundError('conversation');
  const row = r.rows[0];
  return { ...row, state_version: Number(row.state_version) };
}

export class ConversationService {
  constructor(private readonly pool: Pool, private readonly hooks: CoreHooks = {}) {}

  // ---------- helpers ----------
  private async accountId(c: PoolClient, phoneNumberId: string): Promise<string> {
    const r = await c.query(`SELECT id FROM whatsapp_accounts WHERE phone_number_id = $1`, [phoneNumberId]);
    if (!r.rowCount) throw new NotFoundError(`whatsapp account ${phoneNumberId}`);
    return r.rows[0].id;
  }

  private async upsertCustomer(c: PoolClient, waId: string, name?: string): Promise<string> {
    const r = await c.query(
      `INSERT INTO customers (wa_id, profile_name, phone_e164) VALUES ($1, $2, '+' || $1)
       ON CONFLICT (wa_id) DO UPDATE SET profile_name = COALESCE(EXCLUDED.profile_name, customers.profile_name)
       RETURNING id`,
      [waId, name ?? null],
    );
    return r.rows[0].id;
  }

  /** Find the open conversation (locked) or create one. Safe under concurrent webhooks. */
  private async openConversation(c: PoolClient, accountId: string, customerId: string): Promise<{ conv: ConversationRow; created: boolean }> {
    const ins = await c.query(
      `INSERT INTO conversations (whatsapp_account_id, customer_id, active_business_id)
       VALUES ($1, $2, (SELECT active_business_id FROM conversations WHERE whatsapp_account_id = $1 AND customer_id = $2
                        ORDER BY created_at DESC LIMIT 1))
       ON CONFLICT (whatsapp_account_id, customer_id) WHERE state <> 'CLOSED' DO NOTHING
       RETURNING id`,
      [accountId, customerId],
    );
    const id =
      ins.rows[0]?.id ??
      (await c.query(`SELECT id FROM conversations WHERE whatsapp_account_id = $1 AND customer_id = $2 AND state <> 'CLOSED'`, [accountId, customerId]))
        .rows[0].id;
    const conv = await lockConversation(c, id);
    if (ins.rowCount) {
      await this.event(c, conv, 'CREATED', null, conv.state, 'SYSTEM', null, {});
    }
    return { conv, created: Boolean(ins.rowCount) };
  }

  private async event(
    c: PoolClient,
    conv: ConversationRow,
    type: string,
    from: string | null,
    to: string | null,
    actor: ActorType,
    actorId: string | null,
    payload: object,
  ) {
    await c.query(
      `INSERT INTO conversation_events (conversation_id, type, from_state, to_state, state_version, actor_type, actor_id, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [conv.id, type, from, to, conv.state_version, actor, actorId, payload],
    );
  }

  /**
   * Apply a state machine transition to a LOCKED conversation row.
   * Bumping the version also cancels every pending AI outbound message.
   */
  async applyTransition(
    c: PoolClient,
    conv: ConversationRow,
    trigger: TransitionTrigger,
    actor: ActorType,
    actorId: string | null,
    fx: Effects,
    payload: object = {},
  ): Promise<ConversationRow> {
    const t = transition(conv.state, trigger, actor);
    if (!t.allowed) throw new ConflictError(`${trigger} not allowed from ${conv.state}: ${t.reason}`, 'INVALID_TRANSITION');
    if (t.to === conv.state && !t.bumpVersion) return conv;
    const r = await c.query(
      `UPDATE conversations SET state = $2, state_version = state_version + $3 WHERE id = $1 RETURNING state, state_version`,
      [conv.id, t.to, t.bumpVersion ? 1 : 0],
    );
    const next: ConversationRow = { ...conv, state: r.rows[0].state, state_version: Number(r.rows[0].state_version) };
    await this.event(c, next, trigger, conv.state, next.state, actor, actorId, payload);
    if (t.bumpVersion) {
      const cancelled = await c.query(
        `UPDATE outbound_messages SET status = 'cancelled', block_reason = $2, updated_at = now()
         WHERE conversation_id = $1 AND origin = 'AI' AND status = 'pending' RETURNING id`,
        [conv.id, `cancelled by ${trigger}`],
      );
      if (cancelled.rowCount) await this.event(c, next, 'AI_OUTBOUND_CANCELLED', null, null, 'SYSTEM', null, { ids: cancelled.rows.map((x) => x.id) });
      fx.add(this.hooks.cancelAiReply && (() => this.hooks.cancelAiReply!(conv.id)));
    }
    fx.add(this.hooks.publish && (() => this.hooks.publish!({ type: 'conversation.state', conversationId: conv.id, state: next.state, stateVersion: next.state_version })));
    return next;
  }

  private async insertMessage(
    c: PoolClient,
    conv: ConversationRow,
    m: NormalizedMessage,
    direction: 'IN' | 'OUT',
    source: string,
  ): Promise<string | null> {
    const r = await c.query(
      `INSERT INTO messages (conversation_id, business_id, direction, source, provider_message_id, type, body, media, reply_to_provider_id, provider_timestamp, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (provider_message_id) DO NOTHING RETURNING id`,
      [conv.id, conv.active_business_id, direction, source, m.providerMessageId, m.type, m.text ?? null, m.media ?? null, m.replyToProviderId ?? null, m.timestamp, direction === 'IN' ? 'received' : 'sent'],
    );
    return r.rows[0]?.id ?? null;
  }

  // ---------- webhook ingestion ----------
  async handleWebhookEvent(e: WebhookEvent): Promise<void> {
    switch (e.kind) {
      case 'customer_message':
        await this.ingestCustomerMessage(e.phoneNumberId, e.message, e.profileName);
        return;
      case 'app_echo':
        await this.ingestAppEcho(e.phoneNumberId, e.message);
        return;
      case 'status':
        await this.applyStatus(e.providerMessageId, e.customerWaId, e.status, e.timestamp, e.errors);
        return;
      case 'history':
        await this.ingestHistory(e);
        return;
      case 'contact_sync':
        await withTx(this.pool, async (c) => {
          for (const ct of e.contacts) if (ct.waId && ct.action !== 'remove') await this.upsertCustomer(c, ct.waId, ct.name);
        }, SYS);
        return;
      case 'account_update':
        await this.pool.query(`UPDATE whatsapp_accounts SET last_account_update = $1, status = CASE WHEN $2 IN ('PARTNER_REMOVED','ACCOUNT_DELETED') THEN 'disconnected' ELSE status END`, [e.raw, e.event]);
        await this.hooks.publish?.({ type: 'account.alert', event: e.event });
        return;
      default:
        return;
    }
  }

  async ingestCustomerMessage(phoneNumberId: string, m: NormalizedMessage, profileName?: string) {
    const fx = new Effects();
    const res = await withTx(this.pool, async (c) => {
      const acc = await this.accountId(c, phoneNumberId);
      const cust = await this.upsertCustomer(c, m.customerWaId, profileName);
      let { conv } = await this.openConversation(c, acc, cust);
      const messageId = await this.insertMessage(c, conv, m, 'IN', 'CUSTOMER');
      if (!messageId) return { duplicate: true as const, conversationId: conv.id };
      await c.query(
        `UPDATE conversations SET last_customer_message_at = GREATEST(last_customer_message_at, $2),
           last_message_at = GREATEST(last_message_at, $2), unread_count = unread_count + 1 WHERE id = $1`,
        [conv.id, m.timestamp],
      );
      conv = { ...conv, last_customer_message_at: m.timestamp };
      fx.add(this.hooks.publish && (() => this.hooks.publish!({ type: 'message.new', conversationId: conv.id, messageId })));
      if (conv.state === ConversationState.AI_ACTIVE) {
        fx.add(this.hooks.scheduleAiReply && (() => this.hooks.scheduleAiReply!(conv.id, messageId, 'reply')));
      }
      return { duplicate: false as const, conversationId: conv.id, messageId, state: conv.state, stateVersion: conv.state_version };
    }, SYS);
    await fx.run();
    return res;
  }

  /** A message the owner sent from the WhatsApp Business app (or a linked device): human takeover. */
  async ingestAppEcho(phoneNumberId: string, m: NormalizedMessage) {
    const fx = new Effects();
    const res = await withTx(this.pool, async (c) => {
      const ours = await c.query(`SELECT 1 FROM outbound_messages WHERE provider_message_id = $1`, [m.providerMessageId]);
      if (ours.rowCount) return { duplicate: true as const, ownMessage: true };
      const acc = await this.accountId(c, phoneNumberId);
      const cust = await this.upsertCustomer(c, m.customerWaId);
      let { conv } = await this.openConversation(c, acc, cust);
      const messageId = await this.insertMessage(c, conv, m, 'OUT', 'HUMAN_APP');
      if (!messageId) return { duplicate: true as const, ownMessage: false };
      conv = await this.applyTransition(c, conv, 'HUMAN_MESSAGE', 'APP_ECHO', null, fx, { providerMessageId: m.providerMessageId });
      await c.query(`UPDATE conversations SET last_human_message_at = $2, last_message_at = GREATEST(last_message_at, $2), unread_count = 0 WHERE id = $1`, [conv.id, m.timestamp]);
      fx.add(this.hooks.publish && (() => this.hooks.publish!({ type: 'message.new', conversationId: conv.id, messageId })));
      return { duplicate: false as const, conversationId: conv.id, messageId, state: conv.state, stateVersion: conv.state_version };
    }, SYS);
    await fx.run();
    return res;
  }

  async applyStatus(providerMessageId: string, customerWaId: string, status: string, at: Date, errors?: unknown) {
    const fx = new Effects();
    await withTx(this.pool, async (c) => {
      await c.query(`INSERT INTO message_status_events (provider_message_id, status, error, at) VALUES ($1,$2,$3,$4)`, [providerMessageId, status, errors ?? null, at]);
      const rank = `CASE status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 WHEN 'failed' THEN 4 ELSE 0 END`;
      const r = await c.query(
        `UPDATE messages SET status = $2 WHERE provider_message_id = $1
           AND (CASE $2 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 WHEN 'failed' THEN 4 ELSE 0 END) > ${rank}
         RETURNING conversation_id`,
        [providerMessageId, status],
      );
      const known = r.rowCount || (await c.query(`SELECT 1 FROM messages WHERE provider_message_id = $1`, [providerMessageId])).rowCount;
      if (!known) {
        // Reconcile an outbound whose send outcome was unknown (timeout): match by recipient within 10 minutes.
        const o = await c.query(
          `SELECT o.id FROM outbound_messages o JOIN conversations cv ON cv.id = o.conversation_id JOIN customers cu ON cu.id = cv.customer_id
           WHERE o.status = 'unknown' AND cu.wa_id = $1 AND o.updated_at > now() - interval '10 minutes'
           ORDER BY o.created_at LIMIT 1 FOR UPDATE OF o`,
          [customerWaId],
        );
        if (o.rowCount) await this.markOutboundSentTx(c, o.rows[0].id, providerMessageId, fx);
      }
      if (r.rowCount) {
        fx.add(this.hooks.publish && (() => this.hooks.publish!({ type: 'message.status', conversationId: r.rows[0].conversation_id, providerMessageId, status })));
      }
    }, SYS);
    await fx.run();
  }

  async ingestHistory(e: Extract<WebhookEvent, { kind: 'history' }>) {
    await withTx(this.pool, async (c) => {
      await c.query(`INSERT INTO whatsapp_sync_jobs (kind, phase, chunk_order, progress, payload) VALUES ('history',$1,$2,$3,$4)`, [
        e.phase ?? null,
        e.chunkOrder ?? null,
        e.progress ?? null,
        { count: e.messages.length, error: e.error ?? null },
      ]);
      const acc = await this.accountId(c, e.phoneNumberId);
      for (const m of e.messages) {
        const cust = await this.upsertCustomer(c, m.customerWaId);
        const { conv } = await this.openConversation(c, acc, cust);
        await this.insertMessage(c, conv, m, m.fromBusiness ? 'OUT' : 'IN', 'HISTORY');
        await c.query(`UPDATE conversations SET last_message_at = GREATEST(last_message_at, $2) WHERE id = $1`, [conv.id, m.timestamp]);
      }
    }, SYS);
  }

  // ---------- human actions (dashboard) ----------
  private async userAction(conversationId: string, trigger: TransitionTrigger, userId: string, extra?: (c: PoolClient, conv: ConversationRow, fx: Effects) => Promise<void>) {
    const fx = new Effects();
    const conv = await withTx(this.pool, async (c) => {
      let conv = await lockConversation(c, conversationId);
      conv = await this.applyTransition(c, conv, trigger, 'USER', userId, fx);
      if (extra) await extra(c, conv, fx);
      await c.query(`INSERT INTO audit_logs (user_id, business_id, action, target_type, target_id) VALUES ($1,$2,$3,'conversation',$4)`, [
        userId,
        conv.active_business_id,
        `conversation.${trigger.toLowerCase()}`,
        conv.id,
      ]);
      return conv;
    }, SYS);
    await fx.run();
    return conv;
  }

  takeover(conversationId: string, userId: string) {
    return this.userAction(conversationId, 'TAKEOVER', userId, async (c, conv) => {
      await c.query(`UPDATE conversations SET assigned_user_id = $2 WHERE id = $1`, [conv.id, userId]);
    });
  }

  resume(conversationId: string, userId: string, mode: AiMode = 'reply') {
    return this.userAction(conversationId, 'RESUME', userId, async (_c, conv, fx) => {
      if (mode === 'resume_continue') fx.add(this.hooks.scheduleAiReply && (() => this.hooks.scheduleAiReply!(conv.id, null, 'resume_continue')));
    });
  }

  pause(conversationId: string, userId: string) {
    return this.userAction(conversationId, 'PAUSE', userId);
  }

  close(conversationId: string, userId: string) {
    return this.userAction(conversationId, 'CLOSE', userId);
  }

  /** A reply typed in the dashboard. It is a human message, so it also takes over from the AI. */
  async sendHumanReply(conversationId: string, userId: string, text: string, idempotencyKey: string = randomUUID()) {
    const fx = new Effects();
    const out = await withTx(this.pool, async (c) => {
      const existing = await c.query(`SELECT id FROM outbound_messages WHERE idempotency_key = $1`, [idempotencyKey]);
      if (existing.rowCount) return { outboundId: existing.rows[0].id as string, duplicate: true };
      let conv = await lockConversation(c, conversationId);
      const g = checkOutbound({
        origin: 'HUMAN_DASHBOARD',
        state: conv.state,
        stateVersion: conv.state_version,
        expectedStateVersion: null,
        lastCustomerMessageAt: conv.last_customer_message_at,
        windowApplies: this.hooks.customerServiceWindow?.() ?? true,
        now: new Date(),
      });
      if (!g.ok) throw new ConflictError(g.detail, g.code);
      conv = await this.applyTransition(c, conv, 'HUMAN_MESSAGE', 'USER', userId, fx);
      await c.query(`UPDATE conversations SET last_human_message_at = now(), assigned_user_id = COALESCE(assigned_user_id, $2), unread_count = 0 WHERE id = $1`, [conv.id, userId]);
      const r = await c.query(
        `INSERT INTO outbound_messages (conversation_id, idempotency_key, origin, payload, sent_by_user_id) VALUES ($1,$2,'HUMAN_DASHBOARD',$3,$4) RETURNING id`,
        [conv.id, idempotencyKey, { type: 'text', text }, userId],
      );
      const id = r.rows[0].id as string;
      fx.add(this.hooks.scheduleOutbound && (() => this.hooks.scheduleOutbound!(id)));
      return { outboundId: id, duplicate: false };
    }, SYS);
    await fx.run();
    return out;
  }

  // ---------- AI side ----------
  /**
   * Queue an AI reply, guarded: only if the conversation is still AI_ACTIVE at the version the AI
   * read when it started. Otherwise the reply is stored as 'blocked' for audit and never sent.
   */
  async proposeAiReply(p: { conversationId: string; expectedStateVersion: number; text: string; aiInputLastMessageAt: Date | null; aiRunId?: string }) {
    const fx = new Effects();
    const res = await withTx(this.pool, async (c) => {
      const conv = await lockConversation(c, p.conversationId);
      const g = checkOutbound({
        origin: 'AI',
        state: conv.state,
        stateVersion: conv.state_version,
        expectedStateVersion: p.expectedStateVersion,
        lastCustomerMessageAt: conv.last_customer_message_at,
        windowApplies: this.hooks.customerServiceWindow?.() ?? true,
        aiInputLastMessageAt: p.aiInputLastMessageAt,
        now: new Date(),
      });
      const r = await c.query(
        `INSERT INTO outbound_messages (conversation_id, idempotency_key, origin, expected_state_version, ai_input_last_message_at, payload, status, block_reason)
         VALUES ($1,$2,'AI',$3,$4,$5,$6,$7) RETURNING id`,
        [conv.id, `ai:${p.aiRunId ?? randomUUID()}`, p.expectedStateVersion, p.aiInputLastMessageAt, { type: 'text', text: p.text, aiRunId: p.aiRunId }, g.ok ? 'pending' : 'blocked', g.ok ? null : g.code],
      );
      const id = r.rows[0].id as string;
      if (g.ok) fx.add(this.hooks.scheduleOutbound && (() => this.hooks.scheduleOutbound!(id)));
      return g.ok ? { ok: true as const, outboundId: id } : { ok: false as const, outboundId: id, code: g.code };
    }, SYS);
    await fx.run();
    return res;
  }

  async raiseHandoff(conversationId: string, expectedStateVersion: number, reason: string) {
    const fx = new Effects();
    const r = await withTx(this.pool, async (c) => {
      const conv = await lockConversation(c, conversationId);
      if (conv.state !== ConversationState.AI_ACTIVE || conv.state_version !== expectedStateVersion) return false;
      await this.applyTransition(c, conv, 'HANDOFF', 'AI', null, fx, { reason });
      return true;
    }, SYS);
    await fx.run();
    return r;
  }

  // ---------- outbound bookkeeping (used by OutboundService) ----------
  async markOutboundSentTx(c: PoolClient, outboundId: string, providerMessageId: string, fx: Effects) {
    const o = (await c.query(`UPDATE outbound_messages SET status = 'sent', provider_message_id = $2, updated_at = now() WHERE id = $1 RETURNING *`, [outboundId, providerMessageId])).rows[0];
    const conv = (await c.query(`SELECT * FROM conversations WHERE id = $1`, [o.conversation_id])).rows[0];
    const ins = await c.query(
      `INSERT INTO messages (conversation_id, business_id, direction, source, provider_message_id, type, body, status, sent_by_user_id, ai_run_id, provider_timestamp)
       VALUES ($1,$2,'OUT',$3,$4,$5,$6,'sent',$7,$8, now()) ON CONFLICT (provider_message_id) DO NOTHING RETURNING id`,
      [conv.id, conv.active_business_id, o.origin === 'AI' ? 'AI' : 'HUMAN_DASHBOARD', providerMessageId, o.payload.type, o.payload.text ?? null, o.sent_by_user_id, o.payload.aiRunId ?? null],
    );
    await c.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [conv.id]);
    if (o.origin === 'AI' && Number(conv.state_version) !== Number(o.expected_state_version)) {
      // Sent while a takeover landed mid-flight (HTTP already in progress). Recorded, not hidden.
      await c.query(
        `INSERT INTO conversation_events (conversation_id, type, state_version, actor_type, payload) VALUES ($1,'AI_SENT_DURING_TAKEOVER',$2,'SYSTEM',$3)`,
        [conv.id, conv.state_version, { outboundId, expected: o.expected_state_version }],
      );
    }
    if (ins.rowCount) fx.add(this.hooks.publish && (() => this.hooks.publish!({ type: 'message.new', conversationId: conv.id, messageId: ins.rows[0].id })));
  }
}
