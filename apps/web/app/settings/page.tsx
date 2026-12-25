'use client';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, errorText, getToken } from '@/lib/api';
import { TopBar } from '@/components/TopBar';

type KeyName = 'ANTHROPIC_API_KEY' | 'OPENAI_API_KEY' | 'VOYAGE_API_KEY';
interface SettingInfo {
  key: KeyName | 'ANTHROPIC_MODEL';
  source: 'dashboard' | 'env' | null;
  display: string | null;
  updatedAt: string | null;
}
interface SettingsResponse {
  settings: SettingInfo[];
  anthropicModels: string[];
  active: { llm: string; embeddings: string };
}

const KEYS: Array<{ key: KeyName; title: string; help: string; where: string }> = [
  {
    key: 'ANTHROPIC_API_KEY',
    title: 'Anthropic (Claude): untuk membalas chat',
    help: 'Wajib agar AI membalas pelanggan. Tanpa key ini AI hanya mengirim teks contoh.',
    where: 'https://console.anthropic.com/settings/keys',
  },
  {
    key: 'OPENAI_API_KEY',
    title: 'OpenAI: untuk pencarian knowledge base',
    help: 'Dipakai untuk mencari jawaban di dokumen knowledge (embedding). Isi salah satu: OpenAI atau Voyage.',
    where: 'https://platform.openai.com/api-keys',
  },
  {
    key: 'VOYAGE_API_KEY',
    title: 'Voyage AI: alternatif OpenAI untuk pencarian',
    help: 'Opsional. Dipakai hanya jika key OpenAI kosong.',
    where: 'https://dashboard.voyageai.com/',
  },
];

const MODEL_LABEL: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5: paling pintar (default)',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5: seimbang, lebih hemat',
  'claude-haiku-5-5': 'Claude Haiku 5.5: paling cepat dan murah',
};

function sourceText(s: SettingInfo | undefined) {
  if (!s?.source) return 'Belum diisi';
  const when = s.updatedAt ? ` (disimpan ${new Date(s.updatedAt).toLocaleString('id-ID')})` : '';
  return s.source === 'dashboard' ? `Terpasang ${s.display ?? ''}${when}` : `Terpasang dari file .env ${s.display ?? ''}`;
}

export default function SettingsPage() {
  const router = useRouter();
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [input, setInput] = useState<Record<KeyName, string>>({ ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', VOYAGE_API_KEY: '' });
  const [msg, setMsg] = useState<Record<string, { ok: boolean; text: string } | undefined>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<SettingsResponse>('/admin/settings'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setForbidden(true);
      else setErr(errorText(e));
    }
  }, []);

  useEffect(() => {
    if (!getToken()) router.replace('/login');
    else load();
  }, [router, load]);

  const info = (k: SettingInfo['key']) => data?.settings.find((s) => s.key === k);

  async function run(id: string, fn: () => Promise<{ ok: boolean; text: string }>) {
    setBusy(id);
    setErr(null);
    try {
      setMsg((m) => ({ ...m, [id]: undefined }));
      const r = await fn();
      setMsg((m) => ({ ...m, [id]: r }));
    } catch (e) {
      setMsg((m) => ({ ...m, [id]: { ok: false, text: errorText(e) } }));
    } finally {
      setBusy(null);
    }
  }

  const saveKey = (key: KeyName) =>
    run(key, async () => {
      const value = input[key].trim();
      const t = await api<{ ok: boolean; message: string }>('/admin/settings/test', { body: { key, value } });
      if (!t.ok) return { ok: false, text: `Tidak disimpan. ${t.message}` };
      const r = await api<{ embeddingChanged: boolean }>('/admin/settings', { method: 'PUT', body: { [key]: value } });
      setInput((i) => ({ ...i, [key]: '' }));
      await load();
      return {
        ok: true,
        text: `Tersimpan dan langsung dipakai. ${t.message}` + (r.embeddingChanged ? ' Pencarian knowledge berganti model: buka Training > Indeks pencarian, lalu klik "Index ulang sekarang".' : ''),
      };
    });

  const testKey = (key: KeyName) =>
    run(key, async () => {
      const t = await api<{ ok: boolean; message: string }>('/admin/settings/test', { body: { key } });
      return { ok: t.ok, text: t.message };
    });

  const removeKey = (key: KeyName) => {
    if (!confirm('Hapus key ini dari dashboard? Jika file .env punya key, key itu yang dipakai lagi.')) return;
    run(key, async () => {
      const r = await api<{ embeddingChanged: boolean }>('/admin/settings', { method: 'PUT', body: { [key]: null } });
      await load();
      return { ok: true, text: 'Key dihapus dari dashboard.' + (r.embeddingChanged ? ' Pencarian knowledge berganti model: lakukan index ulang di halaman Training.' : '') };
    });
  };

  const saveModel = (model: string) =>
    run('model', async () => {
      await api('/admin/settings', { method: 'PUT', body: { ANTHROPIC_MODEL: model } });
      await load();
      return { ok: true, text: 'Model disimpan dan langsung dipakai untuk balasan berikutnya.' };
    });

  return (
    <div className="shell">
      <TopBar />
      <main className="studio">
        {forbidden && (
          <section className="panel narrow">
            <h2>Pengaturan</h2>
            <p className="hint">Halaman ini hanya untuk owner.</p>
          </section>
        )}
        {err && <div className="error">{err}</div>}
        {data && (
          <>
            <section className="panel narrow">
              <h2>Pengaturan AI</h2>
              <p className="hint">
                Key disimpan terenkripsi di database dan langsung berlaku, tanpa restart. Setelah disimpan, key tidak bisa dilihat lagi; yang ditampilkan hanya 4 karakter terakhirnya.
              </p>
              <div className="kv">
                <span className="muted">AI balasan</span>
                <b>{data.active.llm}</b>
                <span className="muted">Pencarian knowledge</span>
                <b>{data.active.embeddings}</b>
              </div>
            </section>

            {KEYS.map(({ key, title, help, where }) => {
              const s = info(key);
              const m = msg[key];
              return (
                <section className="panel narrow" key={key}>
                  <h2>{title}</h2>
                  <p className="hint">
                    {help} Buat key di{' '}
                    <a href={where} target="_blank" rel="noopener noreferrer">
                      {new URL(where).host}
                    </a>
                    .
                  </p>
                  <div className="hint">
                    Status: <b>{sourceText(s)}</b>
                  </div>
                  <label className="field">
                    {s?.source ? 'Ganti dengan key baru' : 'API key'}
                    <input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="tempel API key di sini"
                      value={input[key]}
                      onChange={(e) => setInput({ ...input, [key]: e.target.value })}
                    />
                  </label>
                  <div className="row-actions">
                    <button className="btn primary" disabled={busy !== null || input[key].trim().length < 8} onClick={() => saveKey(key)}>
                      {busy === key ? 'Mengecek…' : 'Cek & simpan'}
                    </button>
                    {s?.source && (
                      <button className="btn" disabled={busy !== null} onClick={() => testKey(key)}>
                        Tes key yang terpasang
                      </button>
                    )}
                    {s?.source === 'dashboard' && (
                      <button className="btn" disabled={busy !== null} onClick={() => removeKey(key)}>
                        Hapus
                      </button>
                    )}
                  </div>
                  {m && <div className={m.ok ? 'ok-msg' : 'error'}>{m.text}</div>}
                </section>
              );
            })}

            <section className="panel narrow">
              <h2>Model Claude</h2>
              <p className="hint">Model yang lebih kecil lebih murah dan cepat; Opus paling teliti.</p>
              <label className="field">
                Model
                <select value={info('ANTHROPIC_MODEL')?.display ?? 'claude-opus-5-5'} disabled={busy !== null} onChange={(e) => saveModel(e.target.value)}>
                  {data.anthropicModels.map((id) => (
                    <option key={id} value={id}>
                      {MODEL_LABEL[id] ?? id}
                    </option>
                  ))}
                </select>
              </label>
              {msg.model && <div className={msg.model.ok ? 'ok-msg' : 'error'}>{msg.model.text}</div>}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
