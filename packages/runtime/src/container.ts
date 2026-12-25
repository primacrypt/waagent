import { createPool, Pool } from '@ordexhaust/db';
import { AiReplyService, ConversationService, DashboardQueries, EmbeddingIndexService, KnowledgeService, OutboundService, StyleService } from '@ordexhaust/core';
import type IORedis from 'ioredis';
import { Env } from './env';
import { Queues, queueHooks, redisConnection } from './queues';
import { DynamicEmbeddingProvider, DynamicLlmProvider, DynamicWhatsAppProvider, SettingsStore } from './settings';

/** Wires every service once; shared by the API and the workers. */
export interface Container {
  env: Env;
  pool: Pool;
  redis: IORedis;
  queues: Queues;
  /** Mengikuti pengaturan WhatsApp di dashboard (di atas .env). */
  provider: DynamicWhatsAppProvider;
  conversations: ConversationService;
  outbound: OutboundService;
  knowledge: KnowledgeService;
  style: StyleService;
  embeddingIndex: EmbeddingIndexService;
  ai: AiReplyService;
  queries: DashboardQueries;
  /** API key dan model AI (dashboard > Pengaturan, di atas .env). */
  settings: SettingsStore;
  /** Selesai setelah pengaturan pertama kali dibaca dari database. */
  ready: Promise<void>;
  close(): Promise<void>;
}

export function buildContainer(env: Env): Container {
  const pool = createPool(env.DATABASE_URL);
  const redis = redisConnection(env.REDIS_URL);
  const queues = new Queues(redis);
  const settings = new SettingsStore(pool, env.CREDENTIALS_KEY);
  const provider = new DynamicWhatsAppProvider(settings);
  const hooks = { ...queueHooks(queues, redis, env.AI_DEBOUNCE_MS), customerServiceWindow: () => provider.customerServiceWindow };
  const ready = settings.refresh();
  const llm = new DynamicLlmProvider(settings);
  const embeddings = new DynamicEmbeddingProvider(settings);
  const conversations = new ConversationService(pool, hooks);
  const knowledge = new KnowledgeService(pool, embeddings);
  const style = new StyleService(pool, embeddings);
  return {
    env,
    pool,
    redis,
    queues,
    provider,
    conversations,
    outbound: new OutboundService(pool, provider, conversations, hooks),
    knowledge,
    style,
    embeddingIndex: new EmbeddingIndexService(pool, embeddings),
    ai: new AiReplyService(pool, llm, conversations, knowledge, style),
    queries: new DashboardQueries(pool),
    settings,
    ready,
    async close() {
      await queues.close();
      redis.disconnect();
      await pool.end();
    },
  };
}
