import type { Pool } from '@ordexhaust/db';
import { aiFromEnv, embeddingsFromEnv } from '@ordexhaust/ai';
import { providerFromEnv } from '@ordexhaust/whatsapp';
import type { ProviderName, SendResult, SendTemplateInput, SendTextInput, WhatsAppProvider } from '@ordexhaust/whatsapp';
import type { ChatMessage, ChatOptions, ChatResult, EmbeddingKind, EmbeddingProvider, LlmProvider } from '@ordexhaust/ai';
import { decryptSecret, encryptSecret } from './crypto';

/** Pengaturan yang boleh diubah dari dashboard. Semuanya menimpa variabel .env dengan nama yang sama. */
export const AI_SETTING_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'OPENAI_API_KEY', 'VOYAGE_API_KEY'] as const;
/** Koneksi WhatsApp (dashboard > WhatsApp). */
export const WA_SETTING_KEYS = [
  'WHATSAPP_PROVIDER',
  'WA_PHONE_NUMBER_ID',
  'WA_WABA_ID',
  'WA_ACCESS_TOKEN',
  'WA_APP_SECRET',
  'WA_VERIFY_TOKEN',
  'WA_WEBHOOK_TOKEN',
  'WA_BSP_MESSAGES_URL',
  'WA_BSP_AUTH_HEADER',
  'WA_BSP_AUTH_VALUE',
  'D360_API_KEY',
  'META_APP_ID',
  'META_ES_CONFIG_ID',
] as const;
export const SETTING_KEYS = [...AI_SETTING_KEYS, ...WA_SETTING_KEYS] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
export type WaSettingKey = (typeof WA_SETTING_KEYS)[number];
/** Kunci rahasia: tidak pernah dikirim balik ke browser, hanya 4 karakter terakhirnya. */
export const SECRET_KEYS: readonly SettingKey[] = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'VOYAGE_API_KEY',
  'WA_ACCESS_TOKEN',
  'WA_APP_SECRET',
  'WA_BSP_AUTH_VALUE',
  'D360_API_KEY',
];
// WA_VERIFY_TOKEN dan WA_WEBHOOK_TOKEN sengaja bukan rahasia tersembunyi: owner perlu menyalinnya ke Meta/BSP.
export const ANTHROPIC_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;

export interface SettingInfo {
  key: SettingKey;
  /** 'dashboard' = disimpan dari dashboard, 'env' = dari file .env, null = belum diisi */
  source: 'dashboard' | 'env' | null;
  /** Untuk rahasia: "…abcd". Untuk yang lain: nilainya. */
  display: string | null;
  updatedAt: string | null;
}

type Env = Record<string, string | undefined>;
const TTL_MS = 10_000;

/**
 * Membaca app_settings (terenkripsi) dan menggabungkannya di atas process.env.
 * API dan worker memakai snapshot yang disegarkan paling lama tiap 10 detik, jadi kunci yang
 * disimpan dari dashboard berlaku tanpa restart container.
 */
export class SettingsStore {
  private snapshot: Env;
  private db: Partial<Record<SettingKey, { value: string; updatedAt: string }>> = {};
  private loadedAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(private readonly pool: Pool, private readonly credentialsKey: string | undefined, private readonly base: Env = process.env) {
    this.snapshot = { ...base };
  }

  /** Nilai efektif saat ini (sinkron; bisa tertinggal maksimal TTL). */
  current(): Env {
    return this.snapshot;
  }

  async ensureFresh(): Promise<Env> {
    if (Date.now() - this.loadedAt > TTL_MS) await this.refresh();
    return this.snapshot;
  }

  async refresh(): Promise<void> {
    if (!this.inflight) {
      this.inflight = this.load().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async load() {
    let rows: Array<{ key: string; value_enc: string; updated_at: Date }> = [];
    try {
      rows = (await this.pool.query(`SELECT key, value_enc, updated_at FROM app_settings`)).rows;
    } catch (e) {
      // Tabel belum ada (migrasi belum jalan) atau DB sementara mati: tetap pakai nilai terakhir.
      console.error('[settings] gagal membaca app_settings:', (e as Error).message);
      this.loadedAt = Date.now();
      return;
    }
    const db: typeof this.db = {};
    for (const r of rows) {
      if (!(SETTING_KEYS as readonly string[]).includes(r.key)) continue;
      try {
        db[r.key as SettingKey] = { value: decryptSecret(r.value_enc, this.credentialsKey), updatedAt: r.updated_at.toISOString() };
      } catch (e) {
        console.error(`[settings] gagal mendekripsi ${r.key}:`, (e as Error).message);
      }
    }
    const merged: Env = { ...this.base };
    for (const [k, v] of Object.entries(db)) merged[k] = v!.value;
    this.db = db;
    this.snapshot = merged;
    this.loadedAt = Date.now();
  }

  /** Simpan (value berisi) atau hapus (value null/kosong, kembali ke .env). */
  async set(key: SettingKey, value: string | null, userId: string | null) {
    if (value) {
      await this.pool.query(
        `INSERT INTO app_settings (key, value_enc, updated_by, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (key) DO UPDATE SET value_enc = EXCLUDED.value_enc, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [key, encryptSecret(value, this.credentialsKey), userId],
      );
    } else {
      await this.pool.query(`DELETE FROM app_settings WHERE key = $1`, [key]);
    }
    await this.refresh();
  }

  /** Ringkasan untuk dashboard; rahasia hanya ditampilkan 4 karakter terakhirnya. */
  async describe(keys: readonly SettingKey[] = AI_SETTING_KEYS): Promise<SettingInfo[]> {
    await this.refresh();
    return keys.map((key) => {
      const fromDb = this.db[key];
      const envValue = this.base[key] || undefined;
      const value = fromDb?.value ?? envValue;
      const secret = SECRET_KEYS.includes(key);
      return {
        key,
        source: fromDb ? 'dashboard' : envValue ? 'env' : null,
        display: value ? (secret ? `…${value.slice(-4)}` : value) : null,
        updatedAt: fromDb?.updatedAt ?? null,
      };
    });
  }
}

const AI_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_EFFORT', 'ANTHROPIC_FALLBACKS'];
const EMB_KEYS = ['EMBEDDING_PROVIDER', 'OPENAI_API_KEY', 'OPENAI_EMBEDDING_MODEL', 'VOYAGE_API_KEY', 'VOYAGE_MODEL'];
const fingerprint = (env: Env, keys: string[]) => keys.map((k) => env[k] ?? '').join('\u0000');

/** LLM yang dibangun ulang otomatis ketika API key/model di pengaturan berubah. */
export class DynamicLlmProvider implements LlmProvider {
  private cached: { fp: string; llm: LlmProvider } | null = null;
  constructor(private readonly settings: SettingsStore) {}
  private resolve(env: Env): LlmProvider {
    const fp = fingerprint(env, AI_KEYS);
    if (!this.cached || this.cached.fp !== fp) this.cached = { fp, llm: aiFromEnv({ ...env, EMBEDDING_PROVIDER: 'local' }).llm };
    return this.cached.llm;
  }
  get model() {
    return this.resolve(this.settings.current()).model;
  }
  async chat(messages: ChatMessage[], opts?: ChatOptions): Promise<ChatResult> {
    return this.resolve(await this.settings.ensureFresh()).chat(messages, opts);
  }
}

/** Embedding provider yang mengikuti pengaturan; `id` berubah bila provider/model berubah (perlu index ulang). */
export class DynamicEmbeddingProvider implements EmbeddingProvider {
  private cached: { fp: string; emb: EmbeddingProvider } | null = null;
  constructor(private readonly settings: SettingsStore) {}
  private resolve(env: Env): EmbeddingProvider {
    const fp = fingerprint(env, EMB_KEYS);
    if (!this.cached || this.cached.fp !== fp) this.cached = { fp, emb: embeddingsFromEnv(env) };
    return this.cached.emb;
  }
  get id() {
    return this.resolve(this.settings.current()).id;
  }
  get dimensions() {
    return this.resolve(this.settings.current()).dimensions;
  }
  async embed(texts: string[], kind?: EmbeddingKind): Promise<number[][]> {
    return this.resolve(await this.settings.ensureFresh()).embed(texts, kind);
  }
}

const WA_KEYS = [...WA_SETTING_KEYS, 'WA_GRAPH_VERSION', 'QR_GATEWAY_URL', 'QR_GATEWAY_TOKEN', 'D360_BASE_URL'];

/**
 * Provider WhatsApp yang mengikuti pengaturan (mode dan kredensial bisa diganti dari dashboard tanpa restart).
 * Pengaturan yang belum lengkap tidak membuat aplikasi mati: pengiriman gagal dengan pesan yang jelas.
 */
export class DynamicWhatsAppProvider implements WhatsAppProvider {
  private cached: { fp: string; provider: WhatsAppProvider | null; error: string | null } | null = null;
  constructor(private readonly settings: SettingsStore) {}
  private resolve(env: Env) {
    const fp = fingerprint(env, WA_KEYS);
    if (!this.cached || this.cached.fp !== fp) {
      try {
        this.cached = { fp, provider: providerFromEnv(env), error: null };
      } catch (e) {
        this.cached = { fp, provider: null, error: (e as Error).message };
      }
    }
    return this.cached;
  }
  private async live(): Promise<WhatsAppProvider> {
    const r = this.resolve(await this.settings.ensureFresh());
    if (!r.provider) throw new Error(`Koneksi WhatsApp belum lengkap: ${r.error}`);
    return r.provider;
  }
  /** Provider yang sedang aktif (untuk tes dan mode mock). */
  get current(): WhatsAppProvider | null {
    return this.resolve(this.settings.current()).provider;
  }
  /** Pesan kesalahan bila pengaturan WhatsApp belum lengkap. */
  get configError(): string | null {
    return this.resolve(this.settings.current()).error;
  }
  get name(): ProviderName {
    return this.current?.name ?? ((this.settings.current().WHATSAPP_PROVIDER as ProviderName) || 'mock');
  }
  get customerServiceWindow(): boolean {
    return this.current?.customerServiceWindow ?? this.name !== 'qr';
  }
  async sendText(i: SendTextInput): Promise<SendResult> {
    return (await this.live()).sendText(i);
  }
  async sendTemplate(i: SendTemplateInput): Promise<SendResult> {
    return (await this.live()).sendTemplate(i);
  }
}
