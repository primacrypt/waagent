import { createHash } from 'crypto';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  text: string;
  model: string;
  tokensIn?: number;
  tokensOut?: number;
}

/** Provider abstraction: business logic never imports a vendor SDK directly. */
export interface LlmProvider {
  readonly model: string;
  chat(messages: ChatMessage[], opts?: { json?: boolean; temperature?: number; maxTokens?: number }): Promise<ChatResult>;
}

export interface EmbeddingProvider {
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

export const EMBEDDING_DIMENSIONS = 1536;

/** OpenAI-compatible HTTP adapter (works for OpenAI and compatible gateways via OPENAI_BASE_URL). */
export class OpenAiProvider implements LlmProvider, EmbeddingProvider {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  constructor(
    private readonly cfg: { apiKey: string; model: string; embeddingModel?: string; baseUrl?: string; timeoutMs?: number },
  ) {}
  get model() {
    return this.cfg.model;
  }
  private async call(path: string, body: unknown) {
    const res = await fetch(`${this.cfg.baseUrl ?? 'https://api.openai.com/v1'}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 60000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`LLM provider ${res.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text);
  }
  async chat(messages: ChatMessage[], opts: { json?: boolean; temperature?: number; maxTokens?: number } = {}): Promise<ChatResult> {
    const j = await this.call('/chat/completions', {
      model: this.cfg.model,
      messages,
      temperature: opts.temperature ?? 0.4,
      max_tokens: opts.maxTokens ?? 600,
      ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
    });
    return {
      text: j.choices?.[0]?.message?.content ?? '',
      model: j.model ?? this.cfg.model,
      tokensIn: j.usage?.prompt_tokens,
      tokensOut: j.usage?.completion_tokens,
    };
  }
  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const j = await this.call('/embeddings', { model: this.cfg.embeddingModel ?? 'text-embedding-3-small', input: texts });
    return j.data.map((d: { embedding: number[] }) => d.embedding);
  }
}

/**
 * Deterministic local embedding (hashed bag of words + bigrams). Only for development/tests
 * when no API key is configured. Quality is far below a real embedding model.
 */
export class HashEmbeddingProvider implements EmbeddingProvider {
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

export function aiFromEnv(env = process.env): { llm: LlmProvider; embeddings: EmbeddingProvider } {
  if (env.OPENAI_API_KEY) {
    const p = new OpenAiProvider({
      apiKey: env.OPENAI_API_KEY,
      model: env.OPENAI_MODEL ?? 'gpt-4o-mini',
      embeddingModel: env.OPENAI_EMBEDDING_MODEL,
      baseUrl: env.OPENAI_BASE_URL,
    });
    return { llm: p, embeddings: p };
  }
  return { llm: new StubLlmProvider(), embeddings: new HashEmbeddingProvider() };
}
