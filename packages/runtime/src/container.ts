import { createPool, Pool } from '@ordexhaust/db';
import { aiFromEnv } from '@ordexhaust/ai';
import { providerFromEnv, WhatsAppProvider } from '@ordexhaust/whatsapp';
import { AiReplyService, ConversationService, DashboardQueries, EmbeddingIndexService, KnowledgeService, OutboundService, StyleService } from '@ordexhaust/core';
import type IORedis from 'ioredis';
import { Env } from './env';
import { Queues, queueHooks, redisConnection } from './queues';

/** Wires every service once; shared by the API and the workers. */
export interface Container {
  env: Env;
  pool: Pool;
  redis: IORedis;
  queues: Queues;
  provider: WhatsAppProvider;
  conversations: ConversationService;
  outbound: OutboundService;
  knowledge: KnowledgeService;
  style: StyleService;
  embeddingIndex: EmbeddingIndexService;
  ai: AiReplyService;
  queries: DashboardQueries;
  close(): Promise<void>;
}

export function buildContainer(env: Env): Container {
  const pool = createPool(env.DATABASE_URL);
  const redis = redisConnection(env.REDIS_URL);
  const queues = new Queues(redis);
  const hooks = queueHooks(queues, redis, env.AI_DEBOUNCE_MS);
  const provider = providerFromEnv(process.env);
  const { llm, embeddings } = aiFromEnv(process.env);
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
    async close() {
      await queues.close();
      redis.disconnect();
      await pool.end();
    },
  };
}
