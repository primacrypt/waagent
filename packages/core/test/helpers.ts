import { Client } from 'pg';
import { createPool, migrate, Pool } from '@ordexhaust/db';
import { HashEmbeddingProvider, StubLlmProvider, ChatMessage } from '@ordexhaust/ai';
import { MockProvider, NormalizedMessage } from '@ordexhaust/whatsapp';
import { AiReplyService, ConversationService, CoreHooks, KnowledgeService, OutboundService, StyleService } from '@ordexhaust/core';

const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL ?? 'postgres://postgres:postgres@localhost:5432/ordexhaust_test';
const APP_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ordexhaust_app:ordexhaust_app@localhost:5432/ordexhaust_test';

export async function resetDb() {
  const c = new Client({ connectionString: OWNER_URL });
  await c.connect();
  await c.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(OWNER_URL, 'ordexhaust_app', 'ordexhaust_app');
}

export const PNID = 'PNID-TEST';

export interface Harness {
  pool: Pool;
  provider: MockProvider;
  llm: StubLlmProvider;
  conversations: ConversationService;
  outbound: OutboundService;
  knowledge: KnowledgeService;
  style: StyleService;
  ai: AiReplyService;
  calls: { scheduleAi: Array<[string, string | null, string]>; cancelAi: string[]; outbound: string[] };
  setResponder(fn: (m: ChatMessage[]) => string | Promise<string>): void;
  businessA: string;
  businessB: string;
  userId: string;
}

let n = 0;
export const msg = (waId: string, text: string, at = new Date()): NormalizedMessage => ({
  providerMessageId: `wamid.T${Date.now()}${++n}`,
  customerWaId: waId,
  timestamp: at,
  type: 'text',
  text,
});

export async function harness(): Promise<Harness> {
  await resetDb();
  const pool = createPool(APP_URL);
  const owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  await owner.query(`INSERT INTO whatsapp_accounts (provider, phone_number_id, display_phone, status) VALUES ('mock', $1, '6281200000000', 'connected')`, [PNID]);
  const a = (await owner.query(`INSERT INTO businesses (slug, name, routing_keywords) VALUES ('gamis', 'Toko Gamis', '{gamis,khimar}') RETURNING id`)).rows[0].id;
  const b = (await owner.query(`INSERT INTO businesses (slug, name, routing_keywords) VALUES ('kopi', 'Toko Kopi', '{kopi,arabika}') RETURNING id`)).rows[0].id;
  const u = (await owner.query(`INSERT INTO users (email, name, password_hash) VALUES ('owner@test.local', 'Owner', 'x') RETURNING id`)).rows[0].id;
  await owner.end();

  const calls: Harness['calls'] = { scheduleAi: [], cancelAi: [], outbound: [] };
  const hooks: CoreHooks = {
    scheduleAiReply: async (c, m, mode) => void calls.scheduleAi.push([c, m, mode]),
    cancelAiReply: async (c) => void calls.cancelAi.push(c),
    scheduleOutbound: async (id) => void calls.outbound.push(id),
  };
  let responder: (m: ChatMessage[]) => string | Promise<string> = () => JSON.stringify({ action: 'reply', reply: 'Siap kak 🙏' });
  const llm = new StubLlmProvider();
  // StubLlmProvider is sync; wrap to allow async responders (used to inject races mid-LLM-call)
  (llm as any).chat = async (m: ChatMessage[]) => {
    llm.calls.push(m);
    return { text: await responder(m), model: 'stub' };
  };
  const provider = new MockProvider();
  const emb = new HashEmbeddingProvider();
  const conversations = new ConversationService(pool, hooks);
  const knowledge = new KnowledgeService(pool, emb);
  const style = new StyleService(pool, emb);
  return {
    pool,
    provider,
    llm,
    conversations,
    outbound: new OutboundService(pool, provider, conversations, hooks),
    knowledge,
    style,
    ai: new AiReplyService(pool, llm, conversations, knowledge, style),
    calls,
    setResponder: (fn) => (responder = fn),
    businessA: a,
    businessB: b,
    userId: u,
  };
}
