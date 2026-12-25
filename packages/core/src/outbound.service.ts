import { Pool, withTx } from '@ordexhaust/db';
import { checkOutbound } from '@ordexhaust/domain';
import { DeliveryRejectedError, DeliveryUnknownError, WhatsAppProvider } from '@ordexhaust/whatsapp';
import { ConversationService, lockConversation } from './conversation.service';
import { CoreHooks, Effects } from './hooks';

export type OutboundOutcome = 'sent' | 'skipped' | 'blocked' | 'unknown' | 'retry' | 'failed';

const MAX_ATTEMPTS = 3;

/**
 * Executes one outbound message. The guard runs again here, under the conversation row lock,
 * immediately before the provider call. Lock order everywhere: conversation, then outbound.
 */
export class OutboundService {
  constructor(
    private readonly pool: Pool,
    private readonly provider: WhatsAppProvider,
    private readonly conversations: ConversationService,
    private readonly hooks: CoreHooks = {},
  ) {}

  async send(outboundId: string): Promise<OutboundOutcome> {
    const claim = await withTx(this.pool, async (c) => {
      const pre = await c.query(`SELECT conversation_id FROM outbound_messages WHERE id = $1`, [outboundId]);
      if (!pre.rowCount) return null;
      const conv = await lockConversation(c, pre.rows[0].conversation_id);
      const o = (await c.query(`SELECT * FROM outbound_messages WHERE id = $1 FOR UPDATE`, [outboundId])).rows[0];
      if (o.status !== 'pending') return { skip: true as const };
      const g = checkOutbound({
        origin: o.origin,
        state: conv.state,
        stateVersion: conv.state_version,
        expectedStateVersion: o.expected_state_version === null ? null : Number(o.expected_state_version),
        lastCustomerMessageAt: conv.last_customer_message_at,
        aiInputLastMessageAt: o.ai_input_last_message_at,
        now: new Date(),
        isTemplate: o.payload.type === 'template',
        windowApplies: this.hooks.customerServiceWindow?.() ?? true,
      });
      if (!g.ok) {
        await c.query(`UPDATE outbound_messages SET status = 'blocked', block_reason = $2, updated_at = now() WHERE id = $1`, [o.id, g.code]);
        return { blocked: true as const };
      }
      await c.query(`UPDATE outbound_messages SET status = 'sending', attempts = attempts + 1, updated_at = now() WHERE id = $1`, [o.id]);
      const to = (await c.query(`SELECT wa_id FROM customers WHERE id = $1`, [conv.customer_id])).rows[0].wa_id as string;
      return { o, to };
    }, { scope: 'system' });

    if (!claim) return 'skipped';
    if ('skip' in claim) return 'skipped';
    if ('blocked' in claim) return 'blocked';
    const { o, to } = claim;

    try {
      const res =
        o.payload.type === 'template'
          ? await this.provider.sendTemplate({ to, name: o.payload.name, language: o.payload.language, components: o.payload.components })
          : await this.provider.sendText({ to, text: o.payload.text });
      const fx = new Effects();
      await withTx(this.pool, (c) => this.conversations.markOutboundSentTx(c, o.id, res.providerMessageId, fx), { scope: 'system' });
      await fx.run();
      return 'sent';
    } catch (e) {
      if (e instanceof DeliveryUnknownError) {
        // Never auto-retry: the message may already be on the customer's phone.
        // A later status webhook reconciles it (ConversationService.applyStatus).
        await this.pool.query(`UPDATE outbound_messages SET status = 'unknown', last_error = $2, updated_at = now() WHERE id = $1`, [o.id, e.message]);
        return 'unknown';
      }
      const retryable = e instanceof DeliveryRejectedError && e.retryable && o.attempts + 1 < MAX_ATTEMPTS;
      await this.pool.query(`UPDATE outbound_messages SET status = $2, last_error = $3, updated_at = now() WHERE id = $1`, [o.id, retryable ? 'pending' : 'failed', (e as Error).message]);
      if (retryable) {
        await this.hooks.scheduleOutbound?.(o.id, 2000 * 2 ** o.attempts);
        return 'retry';
      }
      return 'failed';
    }
  }
}
