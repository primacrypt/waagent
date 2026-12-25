'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, BASE_PATH, errorText, getToken } from '@/lib/api';
import { TopBar } from '@/components/TopBar';

type Mode = 'mock' | 'qr' | 'cloud_api' | 'bsp' | '360dialog';
type Tab = 'qr' | 'coex' | 'manual';
interface SettingInfo {
  key: string;
  source: 'dashboard' | 'env' | null;
  display: string | null;
  updatedAt: string | null;
}
interface QrStatus {
  state: 'idle' | 'connecting' | 'qr' | 'open' | 'logged_out' | 'unavailable';
  qr?: string | null;
  me?: string | null;
  lastError?: string | null;
}
interface Account {
  provider: string;
  phone_number_id: string;
  display_phone: string | null;
  coexistence: boolean;
  status: string;
}
interface WaResponse {
  mode: Mode;
  configError: string | null;
  settings: SettingInfo[];
  accounts: Account[];
  qrAvailable: boolean;
  qr: QrStatus | null;
  graphVersion: string;
}
type Msg = { ok: boolean; text: string } | undefined;

const MODE_LABEL: Record<Mode, string> = {
  mock: 'Mode uji (belum tersambung ke WhatsApp)',
  qr: 'Scan QR (WhatsApp Web)',
  cloud_api: 'Meta Cloud API (termasuk coexistence)',
  bsp: 'BSP (Cloud API lewat penyedia)',
  '360dialog': '360dialog',
};

const FIELD_LABEL: Record<string, { label: string; secret?: boolean; placeholder?: string }> = {
  META_APP_ID: { label: 'Meta App ID', placeholder: 'mis. 236484624622562' },
  META_ES_CONFIG_ID: { label: 'Configuration ID (Facebook Login for Business > Configurations)' },
  WA_APP_SECRET: { label: 'App Secret (App settings > Basic)', secret: true },
  WA_PHONE_NUMBER_ID: { label: 'Phone Number ID' },
  WA_WABA_ID: { label: 'WhatsApp Business Account ID (opsional)' },
  WA_ACCESS_TOKEN: { label: 'Access token (permanen, dari System User)', secret: true },
  WA_BSP_MESSAGES_URL: { label: 'URL kirim pesan dari dokumentasi BSP', placeholder: 'https://…/{phoneNumberId}/messages' },
  WA_BSP_AUTH_HEADER: { label: 'Nama header auth', placeholder: 'Authorization atau X-API-KEY' },
  WA_BSP_AUTH_VALUE: { label: 'Nilai header auth (API key BSP)', secret: true },
  D360_API_KEY: { label: 'API key 360dialog', secret: true },
};

declare global {
  interface Window {
    FB?: { init(o: object): void; login(cb: (r: { authResponse?: { code?: string } }) => void, o: object): void };
    fbAsyncInit?: () => void;
  }
}

export default function WhatsAppPage() {
  const router = useRouter();
  const [data, setData] = useState<WaResponse | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, Msg>>({});
  const [input, setInput] = useState<Record<string, string>>({});
  const [manualMode, setManualMode] = useState<'cloud_api' | 'bsp' | '360dialog'>('cloud_api');
  const [origin, setOrigin] = useState('');

  const load = useCallback(async () => {
    try {
      const d = await api<WaResponse>('/admin/whatsapp');
      setData(d);
      setTab((t) => t ?? (d.mode === 'qr' || d.mode === 'mock' ? 'qr' : d.accounts.some((a) => a.coexistence && a.provider === 'cloud_api') ? 'coex' : 'manual'));
      if (d.mode === 'bsp' || d.mode === '360dialog' || d.mode === 'cloud_api') setManualMode(d.mode);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setForbidden(true);
      else setErr(errorText(e));
    }
  }, []);

  useEffect(() => {
    setOrigin(window.location.origin);
    if (!getToken()) router.replace('/login');
    else load();
  }, [router, load]);

  // Selama menunggu scan/terhubung, status diperbarui tiap 2,5 detik.
  const qrState = data?.qr?.state;
  useEffect(() => {
    if (qrState !== 'qr' && qrState !== 'connecting') return;
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [qrState, load]);

  async function run(id: string, fn: () => Promise<Msg>) {
    setBusy(id);
    setErr(null);
    setMsg((m) => ({ ...m, [id]: undefined }));
    try {
      const r = await fn();
      setMsg((m) => ({ ...m, [id]: r }));
    } catch (e) {
      setMsg((m) => ({ ...m, [id]: { ok: false, text: errorText(e) } }));
    } finally {
      setBusy(null);
      load();
    }
  }

  const setting = (k: string) => data?.settings.find((s) => s.key === k);
  const webhookMeta = `${origin}${BASE_PATH}/api/webhooks/whatsapp`;
  const webhookToken = setting('WA_WEBHOOK_TOKEN')?.display;
  const webhookBsp = webhookToken ? `${origin}${BASE_PATH}/api/webhooks/bsp/${webhookToken}` : null;
  const isHttps = origin.startsWith('https://');

  const setMode = (mode: Mode, id = 'mode') =>
    run(id, async () => {
      const r = await api<{ warnings: string[] }>('/admin/whatsapp/mode', { method: 'PUT', body: { mode } });
      return { ok: true, text: `Sekarang memakai: ${MODE_LABEL[mode]}.${r.warnings.length ? ' Perhatian: ' + r.warnings.join(' ') : ''}` };
    });

  const saveFields = (id: string, keys: string[]) =>
    run(id, async () => {
      const body: Record<string, string> = {};
      for (const k of keys) if (input[k]?.trim()) body[k] = input[k].trim();
      if (!Object.keys(body).length) return { ok: false, text: 'Belum ada yang diisi.' };
      await api('/admin/whatsapp/config', { method: 'PUT', body });
      setInput((i) => Object.fromEntries(Object.entries(i).filter(([k]) => !keys.includes(k))));
      return { ok: true, text: 'Tersimpan.' };
    });

  const genToken = (key: 'WA_VERIFY_TOKEN' | 'WA_WEBHOOK_TOKEN') =>
    run(key, async () => {
      if (setting(key)?.source && !confirm('Token lama akan diganti. Webhook yang sudah didaftarkan dengan token lama perlu diperbarui. Lanjutkan?')) return undefined;
      await api('/admin/whatsapp/generate-token', { body: { key } });
      return { ok: true, text: 'Token baru dibuat. Salin ke dashboard Meta/BSP.' };
    });

  // ---------- Embedded Signup (coexistence) ----------
  const signup = useRef<{ wabaId?: string; phoneNumberId?: string; code?: string; done?: boolean }>({});
  const finishSignup = useCallback(() => {
    const s = signup.current;
    if (!s.code || !s.wabaId || s.done) return;
    s.done = true;
    run('es', async () => {
      const r = await api<{ displayPhone: string | null; coexistence: boolean; sync: Record<string, { ok: boolean; error?: string }> }>('/admin/whatsapp/embedded-signup', {
        body: { code: s.code, wabaId: s.wabaId, phoneNumberId: s.phoneNumberId ?? null },
      });
      const sync = Object.entries(r.sync)
        .map(([k, v]) => `${k === 'contacts' ? 'kontak' : 'riwayat chat'}: ${v.ok ? 'diminta' : 'gagal (' + v.error + ')'}`)
        .join(', ');
      return {
        ok: true,
        text: `Tersambung ${r.displayPhone ?? ''} lewat Cloud API${r.coexistence ? ' (coexistence: nomor tetap aktif di aplikasi WhatsApp Business)' : ''}.${sync ? ' Sinkronisasi ' + sync + '. Biarkan aplikasi WhatsApp Business di HP tetap terbuka beberapa menit.' : ''}`,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!event.origin.endsWith('facebook.com')) return;
      try {
        const d = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (d?.type !== 'WA_EMBEDDED_SIGNUP') return;
        if (String(d.event).startsWith('FINISH')) {
          signup.current.wabaId = d.data?.waba_id;
          signup.current.phoneNumberId = d.data?.phone_number_id;
          finishSignup();
        } else if (d.event === 'CANCEL') {
          setMsg((m) => ({ ...m, es: { ok: false, text: `Proses dibatalkan${d.data?.current_step ? ' di langkah ' + d.data.current_step : ''}${d.data?.error_message ? ': ' + d.data.error_message : ''}.` } }));
        }
      } catch {
        /* pesan lain dari facebook.com */
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [finishSignup]);

  function launchSignup() {
    const appId = setting('META_APP_ID')?.display;
    const configId = setting('META_ES_CONFIG_ID')?.display;
    if (!appId || !configId || !data) return;
    signup.current = {};
    setMsg((m) => ({ ...m, es: undefined }));
    const go = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version: data.graphVersion });
      window.FB!.login(
        (r) => {
          if (r.authResponse?.code) {
            signup.current.code = r.authResponse.code;
            finishSignup();
          } else setMsg((m) => ({ ...m, es: { ok: false, text: 'Login Facebook dibatalkan atau gagal.' } }));
        },
        { config_id: configId, response_type: 'code', override_default_response_type: true, extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' } },
      );
    };
    if (window.FB) return go();
    window.fbAsyncInit = go;
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () => setMsg((m) => ({ ...m, es: { ok: false, text: 'SDK Facebook gagal dimuat.' } }));
    document.body.appendChild(s);
  }

  // ---------- tampilan ----------
  const field = (k: string) => {
    const s = setting(k);
    const f = FIELD_LABEL[k] ?? { label: k };
    return (
      <label className="field" key={k}>
        {f.label}
        {s?.source && (
          <span className="muted" style={{ fontSize: 12.5 }}>
            Terpasang{s.source === 'env' ? ' dari .env' : ''}: {s.display}
          </span>
        )}
        <input
          type={f.secret ? 'password' : 'text'}
          autoComplete="off"
          spellCheck={false}
          placeholder={s?.source ? 'isi untuk mengganti' : f.placeholder ?? ''}
          value={input[k] ?? ''}
          onChange={(e) => setInput((i) => ({ ...i, [k]: e.target.value }))}
        />
      </label>
    );
  };
  const note = (id: string) => (msg[id] ? <div className={msg[id]!.ok ? 'ok-msg' : 'error'}>{msg[id]!.text}</div> : null);
  const copy = (label: string, value: string | null | undefined) => (
    <div className="field" key={label}>
      {label}
      <div className="row-actions" style={{ alignItems: 'center' }}>
        <code className="copy">{value ?? '(belum dibuat)'}</code>
        {value && (
          <button className="btn" type="button" onClick={() => navigator.clipboard?.writeText(value)}>
            Salin
          </button>
        )}
      </div>
    </div>
  );

  const qr = data?.qr;
  return (
    <div className="shell">
      <TopBar />
      <main className="studio">
        {forbidden && (
          <section className="panel narrow">
            <h2>WhatsApp</h2>
            <p className="hint">Halaman ini hanya untuk owner.</p>
          </section>
        )}
        {err && <div className="error">{err}</div>}
        {data && (
          <>
            <section className="panel narrow">
              <h2>Sambungan WhatsApp</h2>
              <div className="kv">
                <span className="muted">Dipakai sekarang</span>
                <b>{MODE_LABEL[data.mode]}</b>
                {data.accounts
                  .filter((a) => a.provider !== 'mock')
                  .map((a) => (
                    <span key={a.phone_number_id} style={{ display: 'contents' }}>
                      <span className="muted">{a.provider === 'qr' ? 'Nomor (QR)' : 'Nomor'}</span>
                      <span>
                        {a.display_phone ? `+${a.display_phone.replace(/^\+/, '')}` : a.phone_number_id} · {a.status === 'active' ? 'aktif' : a.status}
                        {a.provider === 'cloud_api' && a.coexistence ? ' · coexistence' : ''}
                      </span>
                    </span>
                  ))}
              </div>
              {data.configError && data.mode !== 'mock' && <div className="error">Pengaturan belum lengkap: {data.configError}</div>}
              <div className="tabs">
                <button className={tab === 'qr' ? 'active' : ''} onClick={() => setTab('qr')}>
                  Scan QR
                </button>
                <button className={tab === 'coex' ? 'active' : ''} onClick={() => setTab('coex')}>
                  Coexistence (resmi)
                </button>
                <button className={tab === 'manual' ? 'active' : ''} onClick={() => setTab('manual')}>
                  Cloud API / BSP manual
                </button>
              </div>
              {data.mode !== 'mock' && (
                <div className="row-actions">
                  <button className="btn ghost" disabled={busy !== null} onClick={() => confirm('Kembali ke mode uji? Pesan WhatsApp tidak akan diterima atau dikirim.') && setMode('mock')}>
                    Kembali ke mode uji
                  </button>
                </div>
              )}
              {note('mode')}
            </section>

            {tab === 'qr' && (
              <section className="panel narrow">
                <h2>Scan QR (seperti WhatsApp Web)</h2>
                <p className="hint">Cara paling cepat: tidak perlu akun Meta, domain, atau HTTPS. Server menjadi salah satu &quot;Perangkat tertaut&quot; di WhatsApp Anda.</p>
                <div className="warn-box">
                  <b>Perhatian:</b> cara ini <b>tidak resmi</b> dari Meta dan melanggar ketentuan WhatsApp. Nomor bisa dibatasi atau diblokir, terutama bila mengirim banyak pesan ke orang yang belum pernah chat. Sebaiknya pakai nomor yang tidak terlalu penting, dan hanya untuk membalas pelanggan. Pesan template tidak tersedia, dan HP perlu membuka WhatsApp minimal sekali tiap 14 hari supaya tautan tidak putus.
                </div>
                {!data.qrAvailable && <div className="error">Layanan scan QR belum aktif di server (QR_GATEWAY_TOKEN belum diisi di .env).</div>}
                {qr?.state === 'unavailable' && <div className="error">{qr.lastError}</div>}
                {qr?.state === 'open' && (
                  <div className="ok-msg">
                    Terhubung sebagai <b>+{qr.me}</b>.{data.mode !== 'qr' && ' Tapi balasan belum lewat jalur ini. Klik "Pakai untuk membalas".'}
                  </div>
                )}
                {qr?.state === 'qr' && qr.qr && (
                  <div className="qr-box">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={qr.qr} alt="Kode QR WhatsApp" width={280} height={280} />
                    <ol className="hint">
                      <li>Buka WhatsApp di HP.</li>
                      <li>
                        Ketuk <b>⋮</b> (Android) atau <b>Setelan</b> (iPhone), lalu <b>Perangkat tertaut</b>.
                      </li>
                      <li>
                        Ketuk <b>Tautkan perangkat</b>, lalu arahkan kamera ke kode ini.
                      </li>
                    </ol>
                  </div>
                )}
                {qr?.state === 'connecting' && <p className="hint">Menghubungkan…</p>}
                {qr?.lastError && qr.state !== 'unavailable' && <div className="error">{qr.lastError}</div>}
                {data.qrAvailable && qr?.state !== 'unavailable' && (
                  <div className="row-actions">
                    {(qr?.state === 'idle' || qr?.state === 'logged_out' || !qr) && (
                      <button className="btn primary" disabled={busy !== null} onClick={() => (data.mode === 'qr' ? run('qr', async () => (await api('/admin/whatsapp/qr/start', { body: {} }), undefined)) : setMode('qr', 'qr'))}>
                        Tampilkan QR
                      </button>
                    )}
                    {qr?.state === 'open' && data.mode !== 'qr' && (
                      <button className="btn primary" disabled={busy !== null} onClick={() => setMode('qr', 'qr')}>
                        Pakai untuk membalas
                      </button>
                    )}
                    {(qr?.state === 'open' || qr?.state === 'qr' || qr?.state === 'connecting') && (
                      <button
                        className="btn"
                        disabled={busy !== null}
                        onClick={() =>
                          confirm('Putuskan WhatsApp dari server? Server dikeluarkan dari Perangkat tertaut, dan perlu scan QR lagi untuk menyambung.') &&
                          run('qr', async () => (await api('/admin/whatsapp/qr/logout', { body: {} }), { ok: true, text: 'Terputus.' }))
                        }
                      >
                        Putuskan
                      </button>
                    )}
                  </div>
                )}
                {note('qr')}
              </section>
            )}

            {tab === 'coex' && (
              <>
                <section className="panel narrow">
                  <h2>Coexistence: nomor tetap di aplikasi WhatsApp Business</h2>
                  <p className="hint">
                    Jalur resmi Meta. Nomor yang sekarang dipakai di aplikasi <b>WhatsApp Business</b> di HP disambungkan juga ke Cloud API. Anda tetap bisa membalas dari HP. Begitu Anda membalas dari HP, AI otomatis berhenti di percakapan itu. Kontak dan riwayat chat (sampai 6 bulan) bisa ikut disalin.
                  </p>
                  <div className="warn-box">
                    <b>Syarat dari Meta:</b>
                    <ul>
                      <li>
                        Halaman ini dan webhook harus <b>HTTPS dengan domain</b>. Alamat IP lewat http:// tidak diterima Meta.{!isHttps && <b> Halaman ini sekarang masih http://.</b>}
                      </li>
                      <li>Aplikasi WhatsApp Business versi 2.24.17 atau lebih baru, dan nomornya sudah aktif dipakai.</li>
                      <li>
                        Aplikasi Meta Anda harus berstatus <b>Tech Provider</b> (verifikasi bisnis dan App Review), atau pakai <b>BSP</b> yang mendukung coexistence (lihat tab &quot;Cloud API / BSP manual&quot;).
                      </li>
                      <li>Setelah tersambung, sinkronisasi kontak dan riwayat hanya bisa diminta sekali, dalam 24 jam.</li>
                      <li>Kecepatan kirim dibatasi 20 pesan per detik. Grup, broadcast, dan panggilan tidak ikut tersambung.</li>
                    </ul>
                  </div>
                </section>

                <section className="panel narrow">
                  <h2>1. Data aplikasi Meta</h2>
                  <p className="hint">
                    Dari{' '}
                    <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener noreferrer">
                      developers.facebook.com/apps
                    </a>
                    : buat konfigurasi di Facebook Login for Business &gt; Configurations (variasi Embedded Signup, produk Cloud API).
                  </p>
                  {field('META_APP_ID')}
                  {field('META_ES_CONFIG_ID')}
                  {field('WA_APP_SECRET')}
                  <div className="row-actions">
                    <button className="btn primary" disabled={busy !== null} onClick={() => saveFields('coexcfg', ['META_APP_ID', 'META_ES_CONFIG_ID', 'WA_APP_SECRET'])}>
                      Simpan
                    </button>
                  </div>
                  {note('coexcfg')}
                </section>

                <section className="panel narrow">
                  <h2>2. Webhook di aplikasi Meta</h2>
                  <p className="hint">
                    Di App Dashboard &gt; WhatsApp &gt; Configuration, isi Callback URL dan Verify token di bawah ini, lalu aktifkan field <code>messages</code>, <code>smb_message_echoes</code>, <code>history</code>, <code>smb_app_state_sync</code>, dan <code>account_update</code>. Tambahkan juga domain halaman ini di Facebook Login for Business &gt; Settings &gt; Allowed domains.
                  </p>
                  {copy('Callback URL', webhookMeta)}
                  {copy('Verify token', setting('WA_VERIFY_TOKEN')?.display)}
                  <div className="row-actions">
                    <button className="btn" disabled={busy !== null} onClick={() => genToken('WA_VERIFY_TOKEN')}>
                      {setting('WA_VERIFY_TOKEN')?.source ? 'Buat verify token baru' : 'Buat verify token'}
                    </button>
                  </div>
                  {note('WA_VERIFY_TOKEN')}
                </section>

                <section className="panel narrow">
                  <h2>3. Hubungkan nomor</h2>
                  <p className="hint">
                    Klik tombol, login Facebook, masukkan nomor WhatsApp Business, lalu pilih <b>sambungkan aplikasi WhatsApp Business</b> dan scan QR yang muncul dari aplikasi di HP. Setelah selesai, server otomatis pindah ke mode Cloud API dan meminta sinkronisasi.
                  </p>
                  {!isHttps && <div className="error">Tombol ini hanya bisa dipakai bila dashboard dibuka lewat https:// dengan domain.</div>}
                  <div className="row-actions">
                    <button className="btn primary" disabled={busy !== null || !isHttps || !setting('META_APP_ID')?.source || !setting('META_ES_CONFIG_ID')?.source || !setting('WA_APP_SECRET')?.source} onClick={launchSignup}>
                      {busy === 'es' ? 'Menyambungkan…' : 'Hubungkan WhatsApp Business'}
                    </button>
                  </div>
                  {note('es')}
                  {data.mode === 'cloud_api' && (
                    <>
                      <p className="hint">Sinkronisasi gagal atau belum diminta? Ulangi di sini (maksimal 24 jam setelah tersambung):</p>
                      <div className="row-actions">
                        <button className="btn" disabled={busy !== null} onClick={() => run('sync', async () => syncText(await api('/admin/whatsapp/coex/sync', { body: { type: 'contacts' } })))}>
                          Sinkronkan kontak
                        </button>
                        <button className="btn" disabled={busy !== null} onClick={() => run('sync', async () => syncText(await api('/admin/whatsapp/coex/sync', { body: { type: 'history' } })))}>
                          Sinkronkan riwayat chat
                        </button>
                      </div>
                      {note('sync')}
                    </>
                  )}
                </section>
              </>
            )}

            {tab === 'manual' && (
              <section className="panel narrow">
                <h2>Cloud API / BSP manual</h2>
                <p className="hint">
                  Untuk nomor yang sudah didaftarkan sendiri di Meta, atau lewat BSP (penyedia resmi). Banyak BSP juga menyediakan <b>coexistence</b> dari dashboard mereka. Setelah nomor tersambung di BSP, isi datanya di sini. Semua jalur ini butuh webhook HTTPS.
                </p>
                <label className="field">
                  Jalur
                  <select value={manualMode} onChange={(e) => setManualMode(e.target.value as typeof manualMode)}>
                    <option value="cloud_api">Langsung ke Meta Cloud API</option>
                    <option value="bsp">BSP lain (API kompatibel Cloud API)</option>
                    <option value="360dialog">360dialog</option>
                  </select>
                </label>
                {manualMode === 'cloud_api' && (
                  <>
                    {field('WA_PHONE_NUMBER_ID')}
                    {field('WA_WABA_ID')}
                    {field('WA_ACCESS_TOKEN')}
                    {field('WA_APP_SECRET')}
                    {copy('Callback URL webhook (isi di Meta)', webhookMeta)}
                    {copy('Verify token', setting('WA_VERIFY_TOKEN')?.display)}
                  </>
                )}
                {manualMode === 'bsp' && (
                  <>
                    {field('WA_PHONE_NUMBER_ID')}
                    {field('WA_BSP_MESSAGES_URL')}
                    {field('WA_BSP_AUTH_HEADER')}
                    {field('WA_BSP_AUTH_VALUE')}
                    {copy('URL webhook (isi di dashboard BSP)', webhookBsp)}
                  </>
                )}
                {manualMode === '360dialog' && (
                  <>
                    {field('WA_PHONE_NUMBER_ID')}
                    {field('D360_API_KEY')}
                    {copy('URL webhook (isi di 360dialog)', webhookBsp)}
                  </>
                )}
                <div className="row-actions">
                  <button
                    className="btn primary"
                    disabled={busy !== null}
                    onClick={() =>
                      saveFields(
                        'manual',
                        manualMode === 'cloud_api'
                          ? ['WA_PHONE_NUMBER_ID', 'WA_WABA_ID', 'WA_ACCESS_TOKEN', 'WA_APP_SECRET']
                          : manualMode === 'bsp'
                            ? ['WA_PHONE_NUMBER_ID', 'WA_BSP_MESSAGES_URL', 'WA_BSP_AUTH_HEADER', 'WA_BSP_AUTH_VALUE']
                            : ['WA_PHONE_NUMBER_ID', 'D360_API_KEY'],
                      )
                    }
                  >
                    Simpan data
                  </button>
                  {manualMode === 'cloud_api' ? (
                    <button className="btn" disabled={busy !== null} onClick={() => genToken('WA_VERIFY_TOKEN')}>
                      {setting('WA_VERIFY_TOKEN')?.source ? 'Buat verify token baru' : 'Buat verify token'}
                    </button>
                  ) : (
                    <button className="btn" disabled={busy !== null} onClick={() => genToken('WA_WEBHOOK_TOKEN')}>
                      {setting('WA_WEBHOOK_TOKEN')?.source ? 'Buat URL webhook baru' : 'Buat URL webhook'}
                    </button>
                  )}
                  <button className="btn" disabled={busy !== null || data.mode === manualMode} onClick={() => setMode(manualMode, 'manual')}>
                    {data.mode === manualMode ? 'Sedang dipakai' : 'Pakai jalur ini'}
                  </button>
                </div>
                {note('manual')}
                {note('WA_VERIFY_TOKEN')}
                {note('WA_WEBHOOK_TOKEN')}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function syncText(r: unknown): Msg {
  const sync = (r as { sync: Record<string, { ok: boolean; error?: string }> }).sync;
  const [k, v] = Object.entries(sync)[0];
  const what = k === 'contacts' ? 'Sinkronisasi kontak' : 'Sinkronisasi riwayat chat';
  return v.ok ? { ok: true, text: `${what} diminta. Data masuk bertahap dalam beberapa menit.` } : { ok: false, text: `${what} gagal: ${v.error}` };
}
