import Anthropic from '@anthropic-ai/sdk';

export interface KeyCheck {
  ok: boolean;
  message: string;
}

/** Cek API key Anthropic lewat daftar model (gratis, tanpa memakai token). */
export async function checkAnthropicKey(apiKey: string): Promise<KeyCheck> {
  const client = new Anthropic({ apiKey, timeout: 15_000, maxRetries: 0 });
  try {
    const page = await client.models.list({ limit: 1 });
    return { ok: true, message: `Terhubung. Model tersedia, mis. ${page.data[0]?.id ?? '-'}.` };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: 'API key ditolak Anthropic (salah atau sudah dicabut).' };
    if (e instanceof Anthropic.PermissionDeniedError) return { ok: false, message: 'API key tidak punya izin.' };
    if (e instanceof Anthropic.RateLimitError) return { ok: true, message: 'Key valid, tetapi sedang kena batas permintaan (rate limit).' };
    if (e instanceof Anthropic.APIConnectionError) return { ok: false, message: 'Server tidak bisa menghubungi Anthropic.' };
    if (e instanceof Anthropic.APIError) return { ok: false, message: `Anthropic menjawab ${e.status}: ${e.message}` };
    return { ok: false, message: (e as Error).message };
  }
}

/** Cek API key OpenAI lewat daftar model (gratis). */
export async function checkOpenAiKey(apiKey: string): Promise<KeyCheck> {
  return httpCheck('OpenAI', 'https://api.openai.com/v1/models', { method: 'GET', headers: { authorization: `Bearer ${apiKey}` } });
}

/** Cek API key Voyage dengan embedding satu kata (biaya sangat kecil). */
export async function checkVoyageKey(apiKey: string): Promise<KeyCheck> {
  return httpCheck('Voyage AI', 'https://api.voyageai.com/v1/embeddings', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'voyage-4', input: ['tes'] }),
  });
}

async function httpCheck(name: string, url: string, init: RequestInit): Promise<KeyCheck> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    if (res.ok) return { ok: true, message: `Terhubung ke ${name}.` };
    if (res.status === 401 || res.status === 403) return { ok: false, message: `API key ditolak ${name}.` };
    if (res.status === 429) return { ok: true, message: `Key valid, tetapi ${name} sedang membatasi permintaan.` };
    return { ok: false, message: `${name} menjawab ${res.status}.` };
  } catch {
    return { ok: false, message: `Server tidak bisa menghubungi ${name}.` };
  }
}
