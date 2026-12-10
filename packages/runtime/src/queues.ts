import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import type { AiMode, CoreEvent, CoreHooks } from '@ordexhaust/core';

export const QUEUE = { webhook: 'webhook', ai: 'ai-reply', outbound: 'outbound' } as const;
export const EVENTS_CHANNEL = 'ordexhaust:events';

export interface WebhookJob {
  logId: number;
}
export interface AiJob {
  conversationId: string;
  triggerMessageId: string | null;
  mode: AiMode;
}
export interface OutboundJob {
  outboundId: string;
}

export function redisConnection(url: string) {
  return new IORedis(url, { maxRetriesPerRequest: null });
}

export class Queues {
  readonly webhook: Queue<WebhookJob>;
  readonly ai: Queue<AiJob>;
  readonly outbound: Queue<OutboundJob>;
  constructor(private readonly redis: IORedis) {
    const base = { connection: redis, defaultJobOptions: { removeOnComplete: 1000, removeOnFail: 5000 } };
    this.webhook = new Queue(QUEUE.webhook, base);
    this.ai = new Queue(QUEUE.ai, base);
    this.outbound = new Queue(QUEUE.outbound, base);
  }
  async close() {
    await Promise.all([this.webhook.close(), this.ai.close(), this.outbound.close()]);
  }
}

/**
 * Hooks backed by BullMQ + Redis pub/sub.
 * Debounce: every customer message schedules a delayed AI job; the job skips itself if a newer
 * customer message exists (AiReplyService), so a burst of messages gets one answer.
 */
export function queueHooks(q: Queues, publisher: IORedis, debounceMs: number): CoreHooks {
  return {
    async scheduleAiReply(conversationId, triggerMessageId, mode) {
      await q.ai.add('reply', { conversationId, triggerMessageId, mode }, {
        jobId: `ai-${conversationId}-${triggerMessageId ?? `resume-${Date.now()}`}`,
        delay: mode === 'reply' ? debounceMs : 0,
        attempts: 2,
        backoff: { type: 'exponential', delay: 3000 },
      });
    },
    async cancelAiReply(conversationId) {
      // Best effort only; correctness comes from the state_version guard.
      const delayed = await q.ai.getDelayed();
      await Promise.all(delayed.filter((j) => j.data.conversationId === conversationId).map((j) => j.remove().catch(() => undefined)));
    },
    async scheduleOutbound(outboundId, delayMs = 0) {
      await q.outbound.add('send', { outboundId }, { jobId: `out-${outboundId}-${Date.now()}`, delay: delayMs });
    },
    async publish(event: CoreEvent) {
      await publisher.publish(EVENTS_CHANNEL, JSON.stringify(event));
    },
  };
}
