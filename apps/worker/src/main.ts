import { Worker } from 'bullmq';
import { parseWebhook } from '@nusa/whatsapp';
import { AiJob, OutboundJob, QUEUE, WebhookJob, buildContainer, loadEnv, redisConnection } from '@nusa/runtime';

/**
 * One image, several roles. QUEUES selects which queues this container consumes:
 *   nusa-message-worker: QUEUES=webhook,outbound
 *   nusa-ai-worker:      QUEUES=ai
 */
async function main() {
  const env = loadEnv();
  const app = buildContainer(env);
  const roles = (process.env.QUEUES ?? 'webhook,ai,outbound').split(',').map((s) => s.trim());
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
  console.log(`[worker] consuming: ${roles.join(', ')} (provider: ${app.provider.name})`);

  const stop = async () => {
    await Promise.all(workers.map((w) => w.close()));
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
