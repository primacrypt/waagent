import { BadRequestException, Body, Controller, Get, HttpException, Inject, Post, Put } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { z } from 'zod';
import { providerFromEnv } from '@ordexhaust/whatsapp';
import { WA_SETTING_KEYS } from '@ordexhaust/runtime';
import type { Container, WaSettingKey } from '@ordexhaust/runtime';
import { AuthUser, CurrentUser, assertRole } from '../auth/auth';
import { CONTAINER } from '../tokens';
import { parse } from '../validate';
import { GraphError, MetaGraph } from '../meta-graph';

const MODES = ['mock', 'qr', 'cloud_api', 'bsp', '360dialog'] as const;
type Mode = (typeof MODES)[number];

const Value = z.string().trim().min(1).max(2000).nullable().optional();
const ConfigUpdate = z
  .object(Object.fromEntries(WA_SETTING_KEYS.filter((k) => k !== 'WHATSAPP_PROVIDER').map((k) => [k, Value])) as Record<Exclude<WaSettingKey, 'WHATSAPP_PROVIDER'>, typeof Value>)
  .strict();

/** Sambungan WhatsApp dari dashboard: scan QR, coexistence (Embedded Signup), atau Cloud API/BSP manual. Hanya owner. */
@Controller('admin/whatsapp')
export class WhatsAppController {
  constructor(@Inject(CONTAINER) private readonly app: Container) {}

  private graph(env: Record<string, string | undefined>) {
    return new MetaGraph(env.WA_GRAPH_VERSION || 'v23.0');
  }

  // ---------- wa-gateway (scan QR) ----------
  private async gateway<T>(path: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
    const token = this.app.env.QR_GATEWAY_TOKEN;
    if (!token) throw new BadRequestException('QR_GATEWAY_TOKEN belum diisi di file .env server, jadi layanan scan QR belum aktif.');
    let res: Response;
    try {
      res = await fetch(`${this.app.env.QR_GATEWAY_URL.replace(/\/$/, '')}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
    } catch (e) {
      throw new HttpException(`Layanan wa-gateway tidak bisa dihubungi (${(e as Error & { cause?: { code?: string } }).cause?.code ?? (e as Error).message}).`, 503);
    }
    const json = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok) throw new HttpException(json.message ?? `wa-gateway ${res.status}`, res.status);
    return json;
  }

  @Get()
  async get(@CurrentUser() user: AuthUser) {
    assertRole(user, null, 'owner');
    const env = await this.app.settings.ensureFresh();
    const accounts = (await this.app.pool.query(`SELECT provider, phone_number_id, display_phone, waba_id, coexistence, status, created_at FROM whatsapp_accounts ORDER BY created_at`)).rows;
    let qr: unknown = null;
    if (this.app.env.QR_GATEWAY_TOKEN) {
      qr = await this.gateway('/status').catch((e: Error) => ({ state: 'unavailable', lastError: e.message }));
    }
    return {
      mode: (env.WHATSAPP_PROVIDER || 'mock') as Mode,
      configError: this.app.provider.configError,
      settings: await this.app.settings.describe(WA_SETTING_KEYS),
      accounts,
      qrAvailable: Boolean(this.app.env.QR_GATEWAY_TOKEN),
      qr,
      graphVersion: env.WA_GRAPH_VERSION || 'v23.0',
    };
  }

  /** Simpan kredensial (field yang dikirim; null = hapus dari dashboard). */
  @Put('config')
  async config(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertRole(user, null, 'owner');
    const b = parse(ConfigUpdate, body);
    const keys = Object.keys(b).filter((k) => b[k as keyof typeof b] !== undefined) as WaSettingKey[];
    if (!keys.length) throw new BadRequestException('tidak ada yang diubah');
    for (const k of keys) await this.app.settings.set(k, (b[k as keyof typeof b] as string | null) ?? null, user.id);
    await this.audit(user.id, 'whatsapp.config', { keys });
    return { ok: true, settings: await this.app.settings.describe(WA_SETTING_KEYS) };
  }

  /** Buat token acak untuk verifikasi webhook Meta atau URL webhook BSP. */
  @Post('generate-token')
  async generateToken(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertRole(user, null, 'owner');
    const { key } = parse(z.object({ key: z.enum(['WA_VERIFY_TOKEN', 'WA_WEBHOOK_TOKEN']) }), body);
    await this.app.settings.set(key, randomBytes(24).toString('hex'), user.id);
    await this.audit(user.id, 'whatsapp.config', { keys: [key] });
    return { ok: true, settings: await this.app.settings.describe(WA_SETTING_KEYS) };
  }

  /** Ganti cara tersambung. Pengaturan yang belum lengkap ditolak dengan penjelasan. */
  @Put('mode')
  async mode(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertRole(user, null, 'owner');
    const { mode } = parse(z.object({ mode: z.enum(MODES) }), body);
    const env: Record<string, string | undefined> = { ...(await this.app.settings.ensureFresh()), WHATSAPP_PROVIDER: mode };
    if (mode === 'qr' && !this.app.env.QR_GATEWAY_TOKEN) throw new BadRequestException('Mode scan QR butuh QR_GATEWAY_TOKEN di file .env server.');
    try {
      providerFromEnv(env);
    } catch (e) {
      throw new BadRequestException(`Pengaturan untuk mode ini belum lengkap: ${(e as Error).message}`);
    }
    const warnings: string[] = [];
    if (mode === 'cloud_api' && !env.WA_APP_SECRET) warnings.push('App Secret belum diisi: webhook dari Meta akan ditolak sampai diisi.');
    if ((mode === 'bsp' || mode === '360dialog') && !env.WA_WEBHOOK_TOKEN) warnings.push('Token webhook belum dibuat: pesan masuk dari BSP akan ditolak.');
    if (['cloud_api', 'bsp', '360dialog'].includes(mode)) {
      if (env.WA_PHONE_NUMBER_ID) await this.upsertAccount(mode, env.WA_PHONE_NUMBER_ID, null, env.WA_WABA_ID ?? null, true);
      else warnings.push('Phone Number ID belum diisi: pesan masuk tidak bisa dicocokkan ke nomor ini.');
    }
    await this.app.settings.set('WHATSAPP_PROVIDER', mode, user.id);
    await this.audit(user.id, 'whatsapp.mode', { mode });
    if (mode === 'qr') await this.gateway('/start', 'POST').catch(() => undefined);
    return { ok: true, mode, warnings };
  }

  @Post('qr/start')
  async qrStart(@CurrentUser() user: AuthUser) {
    assertRole(user, null, 'owner');
    return this.gateway('/start', 'POST');
  }

  @Post('qr/logout')
  async qrLogout(@CurrentUser() user: AuthUser) {
    assertRole(user, null, 'owner');
    await this.audit(user.id, 'whatsapp.qr_logout', {});
    return this.gateway('/logout', 'POST');
  }

  /**
   * Selesai Embedded Signup (coexistence): tukar kode, daftarkan webhook WABA, simpan kredensial,
   * pindah ke mode cloud_api, lalu minta sinkronisasi kontak dan riwayat chat (wajib dalam 24 jam).
   */
  @Post('embedded-signup')
  async embeddedSignup(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertRole(user, null, 'owner');
    const b = parse(z.object({ code: z.string().min(10).max(4000), phoneNumberId: z.string().regex(/^\d{5,30}$/).nullable().optional(), wabaId: z.string().regex(/^\d{5,30}$/) }), body);
    const env = await this.app.settings.ensureFresh();
    if (!env.META_APP_ID || !env.WA_APP_SECRET) throw new BadRequestException('Isi Meta App ID dan App Secret dulu.');
    const g = this.graph(env);
    try {
      const token = await g.exchangeCode(env.META_APP_ID, env.WA_APP_SECRET, b.code);
      await g.subscribeApp(b.wabaId, token);
      const phoneNumberId = b.phoneNumberId ?? (await g.phoneNumbers(b.wabaId, token))[0]?.id;
      if (!phoneNumberId) throw new GraphError('Tidak ada nomor telepon di akun WhatsApp ini', 404);
      const info = await g.phoneInfo(phoneNumberId, token).catch(() => ({}) as Awaited<ReturnType<MetaGraph['phoneInfo']>>);
      const coexistence = info.is_on_biz_app !== false;
      for (const [k, v] of [
        ['WA_ACCESS_TOKEN', token],
        ['WA_PHONE_NUMBER_ID', phoneNumberId],
        ['WA_WABA_ID', b.wabaId],
        ['WHATSAPP_PROVIDER', 'cloud_api'],
      ] as const) {
        await this.app.settings.set(k, v, user.id);
      }
      await this.upsertAccount('cloud_api', phoneNumberId, info.display_phone_number ?? null, b.wabaId, coexistence);
      const sync = coexistence ? await this.runSync(phoneNumberId, token, ['contacts', 'history']) : {};
      await this.audit(user.id, 'whatsapp.embedded_signup', { phoneNumberId: phoneNumberId, wabaId: b.wabaId, coexistence, sync });
      return { ok: true, displayPhone: info.display_phone_number ?? null, verifiedName: info.verified_name ?? null, coexistence, sync };
    } catch (e) {
      if (e instanceof GraphError) throw new BadRequestException(`Meta menolak: ${e.message}`);
      throw e;
    }
  }

  /** Ulangi permintaan sinkronisasi coexistence (mis. bila percobaan pertama gagal). */
  @Post('coex/sync')
  async coexSync(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertRole(user, null, 'owner');
    const { type } = parse(z.object({ type: z.enum(['contacts', 'history']) }), body);
    const env = await this.app.settings.ensureFresh();
    if (!env.WA_PHONE_NUMBER_ID || !env.WA_ACCESS_TOKEN) throw new BadRequestException('Phone Number ID dan Access Token belum diisi.');
    const sync = await this.runSync(env.WA_PHONE_NUMBER_ID, env.WA_ACCESS_TOKEN, [type]);
    await this.audit(user.id, 'whatsapp.coex_sync', { sync });
    return { ok: true, sync };
  }

  private async runSync(phoneNumberId: string, token: string, types: Array<'contacts' | 'history'>) {
    const g = this.graph(await this.app.settings.ensureFresh());
    const out: Record<string, { ok: boolean; requestId?: string; error?: string }> = {};
    for (const t of types) {
      try {
        const r = await g.smbSync(phoneNumberId, token, t === 'contacts' ? 'smb_app_state_sync' : 'history');
        out[t] = { ok: true, requestId: r.request_id };
      } catch (e) {
        out[t] = { ok: false, error: (e as Error).message };
      }
    }
    return out;
  }

  private upsertAccount(provider: string, phoneNumberId: string, displayPhone: string | null, wabaId: string | null, coexistence: boolean) {
    return this.app.pool.query(
      `INSERT INTO whatsapp_accounts (provider, phone_number_id, display_phone, waba_id, coexistence, status) VALUES ($1,$2,$3,$4,$5,'active')
       ON CONFLICT (phone_number_id) DO UPDATE SET provider = EXCLUDED.provider, display_phone = COALESCE(EXCLUDED.display_phone, whatsapp_accounts.display_phone),
         waba_id = COALESCE(EXCLUDED.waba_id, whatsapp_accounts.waba_id), coexistence = EXCLUDED.coexistence, status = 'active'`,
      [provider, phoneNumberId, displayPhone, wabaId, coexistence],
    );
  }

  private audit(userId: string, action: string, data: unknown) {
    return this.app.pool.query(`INSERT INTO audit_logs (user_id, action, data) VALUES ($1, $2, $3)`, [userId, action, data]);
  }
}
