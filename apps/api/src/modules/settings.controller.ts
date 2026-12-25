import { BadRequestException, Body, Controller, Get, Inject, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { checkAnthropicKey, checkOpenAiKey, checkVoyageKey } from '@ordexhaust/ai';
import { ANTHROPIC_MODELS, SETTING_KEYS } from '@ordexhaust/runtime';
import type { Container, SettingKey } from '@ordexhaust/runtime';
import { AuthUser, CurrentUser, assertRole } from '../auth/auth';
import { CONTAINER } from '../tokens';
import { parse } from '../validate';

const KeyValue = z.string().trim().min(8).max(500).regex(/^\S+$/, 'tidak boleh mengandung spasi');
const Update = z.object({
  ANTHROPIC_API_KEY: KeyValue.nullable().optional(),
  OPENAI_API_KEY: KeyValue.nullable().optional(),
  VOYAGE_API_KEY: KeyValue.nullable().optional(),
  ANTHROPIC_MODEL: z.enum(ANTHROPIC_MODELS).nullable().optional(),
});

/** Pengaturan AI dari dashboard. Hanya owner. Rahasia tidak pernah dikirim balik utuh. */
@Controller('admin/settings')
export class SettingsController {
  constructor(@Inject(CONTAINER) private readonly app: Container) {}

  @Get()
  async get(@CurrentUser() user: AuthUser) {
    assertRole(user, null, 'owner');
    const env = this.app.settings.current();
    return {
      settings: await this.app.settings.describe(),
      anthropicModels: ANTHROPIC_MODELS,
      active: { llm: llmName(env), embeddings: embeddingName(env) },
    };
  }

  /** Field yang dikirim diubah; null = hapus dari dashboard (kembali ke .env). Field yang tidak dikirim tidak diubah. */
  @Put()
  async update(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertRole(user, null, 'owner');
    const b = parse(Update, body);
    const changed = (Object.keys(b) as SettingKey[]).filter((k) => SETTING_KEYS.includes(k) && b[k as keyof typeof b] !== undefined);
    if (changed.length === 0) throw new BadRequestException('tidak ada yang diubah');
    const embBefore = (await this.app.embeddingIndex.status()).current;
    for (const k of changed) await this.app.settings.set(k, (b[k as keyof typeof b] as string | null) ?? null, user.id);
    await this.app.pool.query(`INSERT INTO audit_logs (user_id, action, data) VALUES ($1, 'settings.update', $2)`, [user.id, { keys: changed }]);
    return { ok: true, embeddingChanged: embBefore !== (await this.app.embeddingIndex.status()).current, settings: await this.app.settings.describe() };
  }

  /** Cek key tanpa menyimpannya (value dikirim) atau key yang sedang dipakai (value kosong). */
  @Post('test')
  async test(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertRole(user, null, 'owner');
    const b = parse(z.object({ key: z.enum(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'VOYAGE_API_KEY']), value: KeyValue.optional() }), body);
    const value = b.value ?? (await this.app.settings.ensureFresh())[b.key];
    if (!value) return { ok: false, message: 'Key belum diisi.' };
    if (b.key === 'ANTHROPIC_API_KEY') return checkAnthropicKey(value);
    if (b.key === 'OPENAI_API_KEY') return checkOpenAiKey(value);
    return checkVoyageKey(value);
  }
}

function llmName(env: Record<string, string | undefined>) {
  return env.ANTHROPIC_API_KEY ? `Claude (${env.ANTHROPIC_MODEL || 'claude-opus-5-5'})` : 'Balasan contoh (belum ada API key Anthropic)';
}
function embeddingName(env: Record<string, string | undefined>) {
  const choice = env.EMBEDDING_PROVIDER || (env.OPENAI_API_KEY ? 'openai' : env.VOYAGE_API_KEY ? 'voyage' : 'local');
  return choice === 'openai' ? 'OpenAI' : choice === 'voyage' ? 'Voyage AI' : 'Lokal (hanya untuk uji)';
}
