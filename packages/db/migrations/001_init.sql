-- ORDexhaust AI initial schema (Phase 1-3 + knowledge/style tables used by the RAG pipeline)
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------- Master ----------
CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  profile jsonb NOT NULL DEFAULT '{}',
  -- keywords / wa.me prefill texts used by the business router
  routing_keywords text[] NOT NULL DEFAULT '{}',
  system_prompt text NOT NULL DEFAULT '',
  policies jsonb NOT NULL DEFAULT '{}',
  timezone text NOT NULL DEFAULT 'Asia/Jakarta',
  operating_hours jsonb NOT NULL DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  mfa_secret_enc text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- business_id NULL = role applies to every business
CREATE TABLE user_business_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id uuid REFERENCES businesses(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','agent','viewer')),
  UNIQUE NULLS NOT DISTINCT (user_id, business_id)
);

CREATE TABLE whatsapp_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('cloud_api','bsp','360dialog','mock')),
  waba_id text,
  phone_number_id text NOT NULL UNIQUE,
  display_phone text,
  credentials_enc text,            -- AES-GCM encrypted access token / API key
  coexistence boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'pending',
  last_account_update jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Customers ----------
CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wa_id text NOT NULL UNIQUE,
  profile_name text,
  phone_e164 text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE customer_business_links (
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  context jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (customer_id, business_id)
);

-- ---------- Conversations ----------
CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  whatsapp_account_id uuid NOT NULL REFERENCES whatsapp_accounts(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  active_business_id uuid REFERENCES businesses(id),
  state text NOT NULL DEFAULT 'AI_ACTIVE'
    CHECK (state IN ('AI_ACTIVE','HUMAN_ACTIVE','AI_PAUSED','HANDOFF_REQUIRED','CLOSED')),
  state_version bigint NOT NULL DEFAULT 0,
  assigned_user_id uuid REFERENCES users(id),
  last_customer_message_at timestamptz,
  last_human_message_at timestamptz,
  last_message_at timestamptz,
  unread_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- one open conversation per customer per number
CREATE UNIQUE INDEX conversations_one_open
  ON conversations (whatsapp_account_id, customer_id) WHERE state <> 'CLOSED';
CREATE INDEX conversations_last_message ON conversations (last_message_at DESC);

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  business_id uuid REFERENCES businesses(id),
  direction text NOT NULL CHECK (direction IN ('IN','OUT')),
  source text NOT NULL CHECK (source IN ('CUSTOMER','AI','HUMAN_DASHBOARD','HUMAN_APP','SYSTEM','HISTORY')),
  provider_message_id text UNIQUE,
  type text NOT NULL DEFAULT 'text',
  body text,
  media jsonb,
  reply_to_provider_id text,
  status text,
  sent_by_user_id uuid REFERENCES users(id),
  ai_run_id uuid,
  provider_timestamp timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation_time ON messages (conversation_id, created_at);

CREATE TABLE conversation_events (
  id bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  type text NOT NULL,
  from_state text,
  to_state text,
  state_version bigint NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('CUSTOMER','AI','USER','SYSTEM','APP_ECHO')),
  actor_id text,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversation_events_conv ON conversation_events (conversation_id, id);

CREATE TABLE conversation_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  business_id uuid REFERENCES businesses(id),
  summary text NOT NULL,
  unresolved jsonb NOT NULL DEFAULT '[]',
  covers_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- WhatsApp I/O ----------
CREATE TABLE whatsapp_webhook_logs (
  id bigserial PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now(),
  provider text NOT NULL,
  signature_ok boolean NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz,
  error text
);

CREATE TABLE outbound_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  idempotency_key text NOT NULL UNIQUE,
  origin text NOT NULL CHECK (origin IN ('AI','HUMAN_DASHBOARD')),
  expected_state_version bigint,
  ai_input_last_message_at timestamptz,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','cancelled','blocked','sending','sent','unknown','failed')),
  block_reason text,
  provider_message_id text,
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  sent_by_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbound_pending ON outbound_messages (conversation_id) WHERE status = 'pending';

CREATE TABLE message_status_events (
  id bigserial PRIMARY KEY,
  provider_message_id text NOT NULL,
  status text NOT NULL,
  error jsonb,
  at timestamptz NOT NULL
);

CREATE TABLE whatsapp_sync_jobs (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('history','contacts')),
  phase int,
  chunk_order int,
  progress int,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'received',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- AI ----------
CREATE TABLE ai_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  business_id uuid REFERENCES businesses(id),
  model text NOT NULL,
  state_version bigint NOT NULL,
  prompt jsonb NOT NULL,
  output text,
  decision text,                        -- reply | handoff | ask_business | blocked
  knowledge_chunk_ids uuid[] NOT NULL DEFAULT '{}',
  latency_ms int,
  tokens_in int,
  tokens_out int,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Knowledge (RAG) ----------
CREATE TABLE knowledge_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('faq','product','policy','general')),
  source_filename text,
  version int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','published','archived')),
  approved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE knowledge_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  ordinal int NOT NULL,
  content text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}',
  embedding vector(1024)
);
CREATE INDEX knowledge_chunks_business ON knowledge_chunks (business_id);
CREATE INDEX knowledge_chunks_embedding ON knowledge_chunks USING hnsw (embedding vector_cosine_ops);

-- ---------- Communication style ----------
CREATE TABLE style_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  version int NOT NULL,
  guide jsonb NOT NULL,                 -- greetings, emoji rate, avg length, formality, phrases...
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  approved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, version)
);

CREATE TABLE style_examples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  category text NOT NULL DEFAULT 'general', -- greeting | price_objection | closing | complaint | recommendation | general
  customer_text text NOT NULL,
  owner_reply text NOT NULL,
  source text NOT NULL DEFAULT 'chat_export',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewed_by uuid REFERENCES users(id),
  embedding vector(1024),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX style_examples_business ON style_examples (business_id, status);

-- ---------- Security ----------
CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id),
  business_id uuid REFERENCES businesses(id),
  action text NOT NULL,
  target_type text,
  target_id text,
  ip text,
  user_agent text,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Row-Level Security for business-scoped knowledge ----------
-- The app role sets `app.business_ids` (comma separated uuids) per transaction.
-- `app.scope = 'system'` is only set by trusted background paths that are not AI retrieval.
CREATE OR REPLACE FUNCTION ordexhaust_business_allowed(b uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT current_setting('app.scope', true) = 'system'
      OR b = ANY (string_to_array(coalesce(nullif(current_setting('app.business_ids', true), ''), '00000000-0000-0000-0000-000000000000'), ',')::uuid[])
$$;

ALTER TABLE knowledge_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE style_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE style_examples ENABLE ROW LEVEL SECURITY;
CREATE POLICY biz_isolation ON knowledge_documents USING (ordexhaust_business_allowed(business_id)) WITH CHECK (ordexhaust_business_allowed(business_id));
CREATE POLICY biz_isolation ON knowledge_chunks USING (ordexhaust_business_allowed(business_id)) WITH CHECK (ordexhaust_business_allowed(business_id));
CREATE POLICY biz_isolation ON style_profiles USING (ordexhaust_business_allowed(business_id)) WITH CHECK (ordexhaust_business_allowed(business_id));
CREATE POLICY biz_isolation ON style_examples USING (ordexhaust_business_allowed(business_id)) WITH CHECK (ordexhaust_business_allowed(business_id));
