import { describe, it, expect } from 'vitest';
import { AnthropicProvider, VoyageEmbeddingProvider, OpenAiEmbeddingProvider, DECISION_SCHEMA, EMBEDDING_DIMENSIONS, aiFromEnv, buildPrompt, embeddingsFromEnv } from '../src';

function recorder(response: unknown) {
  const calls: Array<{ url: string; headers: Headers; body: any }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, f };
}

const message = (stop_reason: string, text: string) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: text ? [{ type: 'text', text }] : [],
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
});

const prompt = buildPrompt({
  business: { name: 'Toko Contoh', systemPrompt: 'Jual knalpot', policies: {} },
  otherBusinessNames: [],
  styleDescription: null,
  examples: [],
  knowledge: [{ id: 'k1', content: 'Knalpot A Rp 500.000' }],
  summary: null,
  history: [{ source: 'CUSTOMER', body: 'harga knalpot A?' }],
  mode: 'reply',
});

describe('AnthropicProvider', () => {
  it('sends a cached system prompt, structured output, effort and server-side fallbacks; no sampling params', async () => {
    const r = recorder(message('end_turn', '{"action":"reply","reply":"Rp 500.000 kak","reason":"","usedKnowledgeIds":["k1"]}'));
    const p = new AnthropicProvider({ apiKey: 'test', model: 'claude-opus-5-5', effort: 'low', fetch: r.f });
    const res = await p.chat(prompt, { jsonSchema: DECISION_SCHEMA });
    const body = r.calls[0].body;
    expect(r.calls[0].url).toContain('/v1/messages');
    expect(r.calls[0].headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.fallbacks).toBe('default');
    expect(body.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(body.system[0].text).toContain('Jual knalpot');
    expect(body.system[0].text).not.toContain('harga knalpot A?'); // volatile content stays out of the cached prefix
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].content).toContain('<pengetahuan id="k1">');
    expect(body.output_config).toEqual({ effort: 'low', format: { type: 'json_schema', schema: DECISION_SCHEMA } });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('thinking');
    expect(res).toMatchObject({ refused: false, model: 'claude-opus-5-5', tokensIn: 1000, tokensOut: 20 });
    expect(JSON.parse(res.text).reply).toBe('Rp 500.000 kak');
  });

  it('reports a refusal instead of returning partial text', async () => {
    const r = recorder(message('refusal', 'partial'));
    const p = new AnthropicProvider({ apiKey: 'test', model: 'claude-opus-5-5', effort: 'low', fetch: r.f });
    expect(await p.chat(prompt)).toMatchObject({ refused: true, text: '', stopReason: 'refusal' });
  });
});

describe('VoyageEmbeddingProvider', () => {
  it('requests the configured dimension and input type, returns vectors in input order', async () => {
    const v = (x: number) => new Array(EMBEDDING_DIMENSIONS).fill(x);
    const r = recorder({ data: [{ index: 1, embedding: v(2) }, { index: 0, embedding: v(1) }] });
    const p = new VoyageEmbeddingProvider({ apiKey: 'test', fetch: r.f });
    const out = await p.embed(['a', 'b'], 'query');
    expect(r.calls[0].body).toEqual({ model: 'voyage-4', input: ['a', 'b'], input_type: 'query', output_dimension: 1024 });
    expect(out.map((x) => x[0])).toEqual([1, 2]);
  });
});

describe('aiFromEnv', () => {
  it('uses stub + local embeddings without keys, Anthropic + Voyage with keys', () => {
    expect(aiFromEnv({}).llm.model).toBe('stub');
    const ai = aiFromEnv({ ANTHROPIC_API_KEY: 'x', VOYAGE_API_KEY: 'y', ANTHROPIC_MODEL: 'claude-sonnet-5-5' });
    expect(ai.llm.model).toBe('claude-sonnet-5-5');
    expect(ai.embeddings).toBeInstanceOf(VoyageEmbeddingProvider);
  });
});

describe('embedding provider selection', () => {
  it('OpenAI asks for 1024 dimensions so providers can be swapped', async () => {
    const v = new Array(1024).fill(0.1);
    const r = recorder({ data: [{ index: 0, embedding: v }] });
    const p = new OpenAiEmbeddingProvider({ apiKey: 'k', fetch: r.f });
    await p.embed(['halo']);
    expect(r.calls[0].url).toBe('https://api.openai.com/v1/embeddings');
    expect(r.calls[0].body).toEqual({ model: 'text-embedding-3-small', input: ['halo'], dimensions: 1024 });
    expect(p.id).toBe('openai:text-embedding-3-small:1024');
  });

  it('defaults to OpenAI when its key is set, EMBEDDING_PROVIDER overrides, missing key fails loudly', () => {
    expect(embeddingsFromEnv({ OPENAI_API_KEY: 'a', VOYAGE_API_KEY: 'b' }).id).toMatch(/^openai:/);
    expect(embeddingsFromEnv({ OPENAI_API_KEY: 'a', VOYAGE_API_KEY: 'b', EMBEDDING_PROVIDER: 'voyage' }).id).toBe('voyage:voyage-4:1024');
    expect(embeddingsFromEnv({}).id).toMatch(/^local-hash:/);
    expect(() => embeddingsFromEnv({ EMBEDDING_PROVIDER: 'openai' })).toThrow(/OPENAI_API_KEY/);
  });
});
