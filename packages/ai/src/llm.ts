import Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'crypto';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  text: string;
  model: string;
  /** True when the model declined (stop_reason "refusal") even after server-side fallbacks. */
  refused?: boolean;
  stopReason?: string;
  tokensIn?: number;
  tokensOut?: number;
}

export interface ChatOptions {
  /** JSON Schema the answer must follow (structured output). */
  jsonSchema?: Record<string, unknown>;
  maxTokens?: number;
}

/** Provider abstraction: business logic never imports a vendor SDK directly. */
export interface LlmProvider {
  readonly model: string;
  chat(messages: ChatMessage[], opts?: ChatOptions): Promise<ChatResult>;
}

export type EmbeddingKind = 'document' | 'query';

export interface EmbeddingProvider {
  /** provider:model:dimensions. Stored with every vector; vectors of different ids are not comparable. */
  readonly id: string;
  readonly dimensions: number;
  embed(texts: string[], kind?: EmbeddingKind): Promise<number[][]>;
}

/** Must match vector(N) in the database migrations. */
export const EMBEDDING_DIMENSIONS = 1024;

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * Anthropic (Claude) adapter.
 * - The first system message is the stable part of the prompt and is cached (cache_control).
 * - Structured output (json_schema) constrains the decision JSON.
 * - Server-side refusal fallbacks are enabled ("default" routing); a refusal that survives the
 *   fallback chain is reported as `refused` so the caller hands the chat to a human.
 * - No temperature / top_p: current Claude models reject sampling parameters.
 */
export class AnthropicProvider implements LlmProvider {
  private readonly client: Anthropic;
  constructor(
    private readonly cfg: { apiKey?: string; model: string; effort: Effort; timeoutMs?: number; fallbacks?: boolean; fetch?: typeof fetch },
  ) {
    this.client = new Anthropic({ apiKey: cfg.apiKey, timeout: cfg.timeoutMs ?? 90_000, maxRetries: 2, ...(cfg.fetch ? { fetch: cfg.fetch } : {}) });
  }
  get model() {
    return this.cfg.model;
  }
  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
    const systemTexts = messages.filter((m) => m.role === 'system').map((m) => m.content);
    const system = systemTexts.map((text, i) => ({
      type: 'text' as const,
      text,
      ...(i === 0 ? { cache_control: { type: 'ephemeral' as const } } : {}),
    }));
    const convo = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

    const res = await this.client.beta.messages.create({
      model: this.cfg.model,
      max_tokens: opts.maxTokens ?? 4000,
      system,
      messages: convo,
      output_config: {
        effort: this.cfg.effort,
        ...(opts.jsonSchema ? { format: { type: 'json_schema' as const, schema: opts.jsonSchema } } : {}),
      },
      ...(this.cfg.fallbacks === false ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
    });

    const text = res.content
      .filter((b): b is Extract<(typeof res.content)[number], { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('');
    return {
      text: res.stop_reason === 'refusal' ? '' : text,
      refused: res.stop_reason === 'refusal',
      stopReason: res.stop_reason ?? undefined,
      model: res.model,
      tokensIn: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0),
      tokensOut: res.usage.output_tokens,
    };
  }
}

/**
 * OpenAI embeddings. text-embedding-3-small is asked for 1024 dimensions (the `dimensions`
 * parameter) so every provider fits the same vector(1024) column and can be swapped later.
 */
export class OpenAiEmbeddingProvider implements EmbeddingProvider {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  constructor(private readonly cfg: { apiKey: string; model?: string; baseUrl?: string; timeoutMs?: number; fetch?: typeof fetch }) {}
  get id() {
    return `openai:${this.cfg.model ?? 'text-embedding-3-small'}:${this.dimensions}`;
  }
  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const res = await (this.cfg.fetch ?? fetch)(`${this.cfg.baseUrl ?? 'https://api.openai.com/v1'}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
      body: JSON.stringify({ model: this.cfg.model ?? 'text-embedding-3-small', input: texts, dimensions: this.dimensions }),
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 60_000),
    });
    return readEmbeddingResponse(res, texts.length, this.dimensions);
  }
}

async function readEmbeddingResponse(res: Response, n: number, dims: number): Promise<number[][]> {
  const body = await res.text();
  if (!res.ok) throw new Error(`Embedding provider ${res.status}: ${body.slice(0, 300)}`);
  const j = JSON.parse(body) as { data: Array<{ embedding: number[]; index: number }> };
  const out = [...j.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  if (out.length !== n || out.some((v) => v.length !== dims)) {
    throw new Error(`Embedding provider returned unexpected shape (${out.length} vectors, expected ${n}x${dims})`);
  }
  return out;
}

/** Voyage AI embeddings. voyage-4 is multilingual (works for Indonesian), 1024 dimensions by default. */
export class VoyageEmbeddingProvider implements EmbeddingProvider {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  constructor(private readonly cfg: { apiKey: string; model?: string; baseUrl?: string; timeoutMs?: number; fetch?: typeof fetch }) {}
  get id() {
    return `voyage:${this.cfg.model ?? 'voyage-4'}:${this.dimensions}`;
  }
  async embed(texts: string[], kind: EmbeddingKind = 'document'): Promise<number[][]> {
    if (texts.length === 0) return [];
    const res = await (this.cfg.fetch ?? fetch)(`${this.cfg.baseUrl ?? 'https://api.voyageai.com/v1'}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
      body: JSON.stringify({ model: this.cfg.model ?? 'voyage-4', input: texts, input_type: kind, output_dimension: this.dimensions }),
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 60_000),
    });
    return readEmbeddingResponse(res, texts.length, this.dimensions);
  }
}

/**
 * Deterministic local embedding (hashed bag of words + bigrams). Only for development/tests
 * when no API key is configured. Quality is far below a real embedding model.
 */
export class HashEmbeddingProvider implements EmbeddingProvider {
  readonly id: string = `local-hash:v1:${EMBEDDING_DIMENSIONS}`;
  readonly dimensions = EMBEDDING_DIMENSIONS;
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => {
      const v = new Array(this.dimensions).fill(0);
      const words = t.toLowerCase().normalize('NFKD').match(/[a-z0-9]+/g) ?? [];
      const feats = [...words, ...words.slice(1).map((w, i) => `${words[i]}_${w}`)];
      for (const f of feats) {
        const h = createHash('md5').update(f).digest();
        v[h.readUInt32LE(0) % this.dimensions] += h[4] & 1 ? 1 : -1;
      }
      const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      return v.map((x) => x / n);
    });
  }
}

/** Scripted LLM for tests and local runs without an API key. */
export class StubLlmProvider implements LlmProvider {
  readonly model = 'stub';
  calls: ChatMessage[][] = [];
  constructor(private readonly responder: (messages: ChatMessage[]) => string = () => JSON.stringify({ action: 'reply', reply: 'Baik kak, kami cek dulu ya 🙏' })) {}
  async chat(messages: ChatMessage[]): Promise<ChatResult> {
    this.calls.push(messages);
    return { text: this.responder(messages), model: this.model };
  }
}

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export function aiFromEnv(env: Record<string, string | undefined> = process.env): { llm: LlmProvider; embeddings: EmbeddingProvider } {
  const llm: LlmProvider = env.ANTHROPIC_API_KEY
    ? new AnthropicProvider({
        apiKey: env.ANTHROPIC_API_KEY,
        model: env.ANTHROPIC_MODEL || 'claude-opus-5-5',
        effort: EFFORTS.includes(env.ANTHROPIC_EFFORT as Effort) ? (env.ANTHROPIC_EFFORT as Effort) : 'low',
        fallbacks: env.ANTHROPIC_FALLBACKS !== 'off',
      })
    : new StubLlmProvider();
  const embeddings = embeddingsFromEnv(env);
  return { llm, embeddings };
}

/**
 * EMBEDDING_PROVIDER = openai | voyage | local. When unset: OpenAI if OPENAI_API_KEY is set,
 * else Voyage if VOYAGE_API_KEY is set, else the local hash (testing only).
 * Changing provider or model requires re-indexing (dashboard Training > Indeks pencarian).
 */
export function embeddingsFromEnv(env: Record<string, string | undefined> = process.env): EmbeddingProvider {
  const choice = env.EMBEDDING_PROVIDER || (env.OPENAI_API_KEY ? 'openai' : env.VOYAGE_API_KEY ? 'voyage' : 'local');
  switch (choice) {
    case 'openai':
      if (!env.OPENAI_API_KEY) throw new Error('EMBEDDING_PROVIDER=openai needs OPENAI_API_KEY');
      return new OpenAiEmbeddingProvider({ apiKey: env.OPENAI_API_KEY, model: env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small' });
    case 'voyage':
      if (!env.VOYAGE_API_KEY) throw new Error('EMBEDDING_PROVIDER=voyage needs VOYAGE_API_KEY');
      return new VoyageEmbeddingProvider({ apiKey: env.VOYAGE_API_KEY, model: env.VOYAGE_MODEL || 'voyage-4' });
    case 'local':
      return new HashEmbeddingProvider();
    default:
      throw new Error(`unknown EMBEDDING_PROVIDER ${choice} (use openai, voyage or local)`);
  }
}
