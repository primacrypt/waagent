import { Pool, withTx } from '@ordexhaust/db';
import { ConversationState } from '@ordexhaust/domain';
import { DECISION_SCHEMA, LlmProvider, buildPrompt, findUngroundedPrices, parseDecision } from '@ordexhaust/ai';
import { routeBusiness } from './business-router';
import { ConversationService } from './conversation.service';
import { AiMode } from './hooks';
import { KnowledgeService } from './knowledge.service';
import { StyleService } from './style.service';

export type AiRunOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'queued'; outboundId: string; action: string }
  | { status: 'blocked'; code: string }
  | { status: 'handoff'; reason: string }
  | { status: 'no_reply' };

/**
 * AI orchestrator. Reads the conversation WITHOUT holding a lock (LLM calls are slow),
 * remembers state_version, and hands the result to the guarded proposeAiReply.
 */
export class AiReplyService {
  constructor(
    private readonly pool: Pool,
    private readonly llm: LlmProvider,
    private readonly conversations: ConversationService,
    private readonly knowledge: KnowledgeService,
    private readonly style: StyleService,
    private readonly opts: { historyLimit?: number } = {},
  ) {}

  async run(conversationId: string, triggerMessageId: string | null, mode: AiMode): Promise<AiRunOutcome> {
    const snap = await withTx(this.pool, async (c) => {
      const conv = (await c.query(`SELECT * FROM conversations WHERE id = $1`, [conversationId])).rows[0];
      if (!conv) return { skip: 'not found' };
      if (conv.state !== ConversationState.AI_ACTIVE) return { skip: `state ${conv.state}` };
      const lastCustomer = (await c.query(
        `SELECT id, body, created_at FROM messages WHERE conversation_id = $1 AND source = 'CUSTOMER' ORDER BY created_at DESC LIMIT 1`,
        [conversationId],
      )).rows[0];
      if (!lastCustomer) return { skip: 'no customer message' };
      // Debounce: a newer customer message has its own job, which will answer everything.
      if (mode === 'reply' && triggerMessageId && lastCustomer.id !== triggerMessageId) return { skip: 'superseded by newer message' };
      const lastOut = (await c.query(`SELECT created_at FROM messages WHERE conversation_id = $1 AND direction = 'OUT' ORDER BY created_at DESC LIMIT 1`, [conversationId])).rows[0];
      if (lastOut && lastOut.created_at > lastCustomer.created_at) return { skip: 'nothing unanswered' };
      const history = (await c.query(
        `SELECT source, body FROM (SELECT source, body, created_at FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT $2) t ORDER BY created_at`,
        [conversationId, this.opts.historyLimit ?? 20],
      )).rows;
      const summary = (await c.query(`SELECT summary FROM conversation_summaries WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 1`, [conversationId])).rows[0]?.summary ?? null;
      const routed = await routeBusiness(c, conversationId, conv.active_business_id, lastCustomer.body ?? '');
      return {
        version: Number(conv.state_version),
        lastCustomerAt: conv.last_customer_message_at as Date | null,
        lastText: (lastCustomer.body ?? '') as string,
        history,
        summary,
        routed,
      };
    }, { scope: 'system' });

    if ('skip' in snap) return { status: 'skipped', reason: snap.skip as string };

    const business = snap.routed.business;
    const knowledge = business ? await this.knowledge.search(business.id, snap.lastText, 5) : [];
    const style = business ? await this.style.forPrompt(business.id, snap.lastText) : { description: null, examples: [] };

    const messages = buildPrompt({
      business: business ? { name: business.name, systemPrompt: business.system_prompt, policies: business.policies } : null,
      otherBusinessNames: snap.routed.all.map((b) => b.name),
      styleDescription: style.description,
      examples: style.examples,
      knowledge: knowledge.map((k) => ({ id: k.id, content: `[${k.title}]\n${k.content}` })),
      summary: snap.summary,
      history: snap.history,
      mode,
    });

    const started = Date.now();
    let decision;
    let runId: string;
    try {
      const res = await this.llm.chat(messages, { jsonSchema: DECISION_SCHEMA });
      decision = res.refused
        ? { action: 'handoff' as const, reply: undefined, reason: `model refused (${res.stopReason ?? 'refusal'})` }
        : parseDecision(res.text);
      if (decision.reply && (decision.action === 'reply' || decision.action === 'ask_business')) {
        const bad = findUngroundedPrices(decision.reply, knowledge.map((k) => k.content));
        if (bad.length) decision = { action: 'handoff' as const, reply: undefined, reason: `ungrounded price: ${bad.join(', ')}` };
      }
      runId = (await this.pool.query(
        `INSERT INTO ai_runs (conversation_id, business_id, model, state_version, prompt, output, decision, knowledge_chunk_ids, latency_ms, tokens_in, tokens_out)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [conversationId, business?.id ?? null, res.model, snap.version, { messages }, res.text, decision.action, knowledge.map((k) => k.id), Date.now() - started, res.tokensIn ?? null, res.tokensOut ?? null],
      )).rows[0].id;
    } catch (e) {
      await this.pool.query(`INSERT INTO ai_runs (conversation_id, business_id, model, state_version, prompt, error) VALUES ($1,$2,$3,$4,$5,$6)`, [
        conversationId,
        business?.id ?? null,
        this.llm.model,
        snap.version,
        { messages },
        (e as Error).message,
      ]);
      await this.conversations.raiseHandoff(conversationId, snap.version, `AI error: ${(e as Error).message}`);
      return { status: 'handoff', reason: 'ai error' };
    }

    if (decision.action === 'no_reply') return { status: 'no_reply' };

    if (decision.action === 'handoff') {
      const notice = decision.reply ?? 'Baik kak, pertanyaannya saya teruskan ke admin ya, mohon ditunggu sebentar 🙏';
      const q = await this.conversations.proposeAiReply({ conversationId, expectedStateVersion: snap.version, text: notice, aiInputLastMessageAt: snap.lastCustomerAt, aiRunId: runId });
      if (q.ok) await this.conversations.raiseHandoff(conversationId, snap.version, decision.reason ?? 'model requested handoff');
      return q.ok ? { status: 'handoff', reason: decision.reason ?? '' } : { status: 'blocked', code: q.code };
    }

    const q = await this.conversations.proposeAiReply({
      conversationId,
      expectedStateVersion: snap.version,
      text: decision.reply!,
      aiInputLastMessageAt: snap.lastCustomerAt,
      aiRunId: runId,
    });
    if (!q.ok && q.code === 'OUTSIDE_WINDOW') {
      // Free text is no longer allowed (24h window closed). A human must decide (template or wait).
      await this.conversations.raiseHandoff(conversationId, snap.version, 'outside 24h customer service window');
    }
    return q.ok ? { status: 'queued', outboundId: q.outboundId, action: decision.action } : { status: 'blocked', code: q.code };
  }
}
