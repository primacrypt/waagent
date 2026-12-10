import { buildContainer, loadEnv } from '@nusa/runtime';
import { startWorkers } from './workers';

/**
 * One image, several roles. QUEUES selects which queues this container consumes:
 *   nusa-message-worker: QUEUES=webhook,outbound
 *   nusa-ai-worker:      QUEUES=ai
 */
async function main() {
  const app = buildContainer(loadEnv());
  const workers = startWorkers(app);
  console.log(`[worker] consuming: ${workers.map((w) => w.name).join(', ')} (provider: ${app.provider.name})`);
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
