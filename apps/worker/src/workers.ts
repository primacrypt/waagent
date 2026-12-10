import { Worker } from 'bullmq';
import { parseWebhook } from '@ordexhaust/whatsapp';
import { AiJob, Container, OutboundJob, QUEUE, WebhookJob, redisConnection } from '@ordexhaust/runtime';

export function startWorkers(app: Container, roleList = process.env.QUEUES ?? 'webhook,ai,outbound'): Worker[] {
  const env = app.env;
  const roles = roleList.split(',').map((s) => s.trim());
  const workers: Worker[] = [];
  const conn = () => redisConnection(env.REDIS_URL);

  if (roles.includes('webhook')) {
    // concurrency 1 keeps webhook order per number; the DB guards make reordering safe anyway
    workers.push(
      new Worker<WebhookJob>(QUEUE.webhook, async (job) => {
        const log = (await app.pool.query(`SELECT payload FROM whatsapp_webhook_logs WHERE id = $1`, [job.data.logId])).rows[0];
        if (!log) return;
        try {
          for (const ev of parseWebhook(log.payload)) await app.conversations.handleWebhookEvent(ev);
          await app.pool.query(`UPDATE whatsapp_webhook_logs SET processed_at = now(), error = NULL WHERE id = $1`, [job.data.logId]);
        } catch (e) {
          await app.pool.query(`UPDATE whatsapp_webhook_logs SET error = $2 WHERE id = $1`, [job.data.logId, (e as Error).message]);
          throw e;
        }
      }, { connection: conn(), concurrency: 1 }),
    );
  }
  if (roles.includes('ai')) {
    workers.push(
      new Worker<AiJob>(QUEUE.ai, async (job) => {
        const r = await app.ai.run(job.data.conversationId, job.data.triggerMessageId, job.data.mode);
        console.log(`[ai] ${job.data.conversationId} ${r.status}${'reason' in r ? ` (${r.reason})` : ''}${'code' in r ? ` (${r.code})` : ''}`);
        return r;
      }, { connection: conn(), concurrency: 4 }),
    );
  }
  if (roles.includes('outbound')) {
    workers.push(
      new Worker<OutboundJob>(QUEUE.outbound, async (job) => app.outbound.send(job.data.outboundId), {
        connection: conn(),
        concurrency: 5,
        limiter: { max: 15, duration: 1000 }, // coexistence numbers are capped at 20 msg/s
      }),
    );
  }
  for (const w of workers) w.on('failed', (job, err) => console.error(`[${w.name}] job ${job?.id} failed: ${err.message}`));
  return workers;
}
