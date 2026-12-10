'use client';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, errorText, getToken } from '@/lib/api';
import type { Business } from '@/lib/types';
import { TopBar } from '@/components/TopBar';

interface Doc {
  id: string;
  title: string;
  kind: string;
  version: number;
  status: string;
  chunks: number;
  created_at: string;
}
interface Example {
  id: string;
  category: string;
  customer_text: string;
  owner_reply: string;
  status: string;
}
interface Profile {
  id: string;
  version: number;
  status: string;
  guide: { formality: string; medianReplyWords: number; emojiPerReply: number; topEmoji: string[]; addressTerms: string[]; selfReference: string[]; greetings: string[]; sampleSize: number };
}

const CATEGORY: Record<string, string> = {
  greeting: 'Sapaan',
  price_objection: 'Keberatan harga',
  closing: 'Closing',
  complaint: 'Komplain',
  recommendation: 'Rekomendasi',
  product_question: 'Tanya produk',
  general: 'Umum',
};

const readFile = (f: File) => f.text();

export default function StudioPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [bid, setBid] = useState('');
  const [docs, setDocs] = useState<Doc[]>([]);
  const [examples, setExamples] = useState<Example[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // forms
  const [nb, setNb] = useState({ name: '', slug: '', keywords: '', prompt: '' });
  const [kd, setKd] = useState({ title: '', kind: 'product', format: 'csv', content: '' });
  const [st, setSt] = useState({ owners: '', raw: '' });
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Array<{ id: string; title: string; content: string; score: number }> | null>(null);

  useEffect(() => {
    if (!getToken()) router.replace('/login');
    else setReady(true);
  }, [router]);

  const loadBusinesses = useCallback(async () => {
    const b = await api<Business[]>('/businesses');
    setBusinesses(b);
    setBid((cur) => cur || b[0]?.id || '');
  }, []);

  const loadBiz = useCallback(async (id: string) => {
    if (!id) return;
    const [d, e, p] = await Promise.all([
      api<Doc[]>(`/businesses/${id}/knowledge`),
      api<Example[]>(`/businesses/${id}/style/examples?status=pending`),
      api<Profile[]>(`/businesses/${id}/style/profiles`),
    ]);
    setDocs(d);
    setExamples(e);
    setProfiles(p);
  }, []);

  useEffect(() => {
    if (ready) loadBusinesses().catch((e) => setErr(errorText(e)));
  }, [ready, loadBusinesses]);
  useEffect(() => {
    loadBiz(bid).catch((e) => setErr(errorText(e)));
  }, [bid, loadBiz]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setErr(null);
    setMsg(null);
    try {
      await fn();
      setMsg(ok);
      await loadBiz(bid);
    } catch (e) {
      setErr(errorText(e));
    }
  }

  if (!ready) return null;
  const biz = businesses.find((b) => b.id === bid);

  return (
    <div className="shell">
      <TopBar />
      <main className="studio">
        <section className="panel">
          <h2>Training Studio</h2>
          <p className="hint">Semua perubahan di sini baru dipakai AI setelah Anda publish atau setujui.</p>
          <div className="filters">
            {businesses.map((b) => (
              <button key={b.id} className={`chip ${bid === b.id ? 'on' : ''}`} onClick={() => setBid(b.id)}>
                {b.name}
              </button>
            ))}
          </div>
          {msg && <div className="ok-msg">{msg}</div>}
          {err && <div className="error">{err}</div>}
        </section>

        <section className="panel">
          <h2>Knowledge {biz ? `· ${biz.name}` : ''}</h2>
          <p className="hint">Katalog CSV (satu baris satu produk), FAQ (format &quot;Q: … / A: …&quot;), atau teks kebijakan.</p>
          <div className="grid2">
            <label className="field">
              Judul
              <input value={kd.title} onChange={(e) => setKd({ ...kd, title: e.target.value })} placeholder="Katalog Desember" />
            </label>
            <div className="grid2">
              <label className="field">
                Jenis
                <select value={kd.kind} onChange={(e) => setKd({ ...kd, kind: e.target.value })}>
                  <option value="product">Produk</option>
                  <option value="faq">FAQ</option>
                  <option value="policy">Kebijakan</option>
                  <option value="general">Umum</option>
                </select>
              </label>
              <label className="field">
                Format
                <select value={kd.format} onChange={(e) => setKd({ ...kd, format: e.target.value })}>
                  <option value="csv">CSV</option>
                  <option value="faq">FAQ</option>
                  <option value="text">Teks</option>
                </select>
              </label>
            </div>
          </div>
          <label className="field">
            File (.csv / .txt) atau tempel isinya
            <input type="file" accept=".csv,.txt,.md" onChange={async (e) => e.target.files?.[0] && setKd({ ...kd, content: await readFile(e.target.files[0]), title: kd.title || e.target.files[0].name })} />
            <textarea rows={4} value={kd.content} onChange={(e) => setKd({ ...kd, content: e.target.value })} />
          </label>
          <div>
            <button className="btn primary" disabled={!bid || !kd.title || !kd.content} onClick={() => run(() => api(`/businesses/${bid}/knowledge`, { body: kd }), 'Dokumen tersimpan sebagai draft. Publish agar dipakai AI.')}>
              Upload sebagai draft
            </button>
          </div>
          <table className="t">
            <thead>
              <tr>
                <th>Judul</th>
                <th>Versi</th>
                <th>Potongan</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id}>
                  <td>{d.title}</td>
                  <td>v{d.version}</td>
                  <td>{d.chunks}</td>
                  <td>
                    <span className={`pill ${d.status}`}>{d.status}</span>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {d.status !== 'published' && (
                      <button className="btn" onClick={() => run(() => api(`/businesses/${bid}/knowledge/${d.id}/publish`, { method: 'POST' }), `${d.title} v${d.version} dipublish.`)}>
                        {d.status === 'archived' ? 'Rollback ke versi ini' : 'Publish'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {docs.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ color: 'var(--muted)' }}>
                    Belum ada dokumen.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="search" placeholder="Uji pencarian, mis. harga knalpot NMAX" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn" disabled={!q} onClick={async () => setHits(await api(`/businesses/${bid}/knowledge/search?q=${encodeURIComponent(q)}`))}>
              Cari
            </button>
          </div>
          {hits && (
            <div style={{ display: 'grid', gap: 6 }}>
              {hits.length === 0 && <span className="hint">Tidak ada hasil dari dokumen yang sudah dipublish.</span>}
              {hits.map((h) => (
                <div key={h.id} className="example">
                  <b>
                    {h.title} · skor {h.score.toFixed(2)}
                  </b>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{h.content}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <h2>Gaya komunikasi</h2>
          <p className="hint">Di WhatsApp Business: buka chat pelanggan, menu ⋮, Lainnya, Ekspor chat, Tanpa media. Upload file .txt-nya di sini.</p>
          <div className="grid2">
            <label className="field">
              Nama Anda persis seperti di file export (pisahkan koma)
              <input value={st.owners} onChange={(e) => setSt({ ...st, owners: e.target.value })} placeholder="Toko Contoh" />
            </label>
            <label className="field">
              File export (.txt)
              <input type="file" accept=".txt" onChange={async (e) => e.target.files?.[0] && setSt({ ...st, raw: await readFile(e.target.files[0]) })} />
            </label>
          </div>
          <div>
            <button
              className="btn primary"
              disabled={!bid || !st.owners || !st.raw}
              onClick={() =>
                run(() => api(`/businesses/${bid}/style/import`, { body: { ownerNames: st.owners.split(',').map((s) => s.trim()).filter(Boolean), raw: st.raw } }), 'Contoh percakapan diimpor. Tinjau di bawah.')
              }
            >
              Impor
            </button>
          </div>

          {profiles.map((p) => (
            <div key={p.id} className="example">
              <b>
                Profil gaya v{p.version} <span className={`pill ${p.status}`}>{p.status}</span>
              </b>
              <div className="c">
                Gaya {p.guide.formality}, sekitar {p.guide.medianReplyWords} kata per balasan, emoji {p.guide.emojiPerReply}/balasan {p.guide.topEmoji.join(' ')}. Sapaan: {p.guide.addressTerms.join(', ') || '-'}. Menyebut diri: {p.guide.selfReference.join(', ') || '-'}. Dari {p.guide.sampleSize} balasan.
              </div>
              {p.status === 'draft' && (
                <div className="actions">
                  <button className="btn primary" onClick={() => run(() => api(`/businesses/${bid}/style/profiles/${p.id}/approve`, { body: {} }), `Profil gaya v${p.version} disetujui.`)}>
                    Setujui profil ini
                  </button>
                </div>
              )}
            </div>
          ))}

          <h2 style={{ fontSize: 15 }}>Contoh menunggu persetujuan ({examples.length})</h2>
          {examples.slice(0, 30).map((e) => (
            <div key={e.id} className="example">
              <span className="pill">{CATEGORY[e.category] ?? e.category}</span>
              <div className="c">Pelanggan: {e.customer_text}</div>
              <div>Anda: {e.owner_reply}</div>
              <div className="actions">
                <button className="btn primary" onClick={() => run(() => api(`/businesses/${bid}/style/examples/${e.id}/review`, { body: { approve: true } }), 'Contoh disetujui.')}>
                  Setujui
                </button>
                <button className="btn" onClick={() => run(() => api(`/businesses/${bid}/style/examples/${e.id}/review`, { body: { approve: false } }), 'Contoh ditolak.')}>
                  Tolak
                </button>
              </div>
            </div>
          ))}
        </section>

        <section className="panel">
          <h2>Tambah bisnis</h2>
          <div className="grid2">
            <label className="field">
              Nama
              <input value={nb.name} onChange={(e) => setNb({ ...nb, name: e.target.value, slug: nb.slug || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') })} />
            </label>
            <label className="field">
              Kata kunci pengenal (pisahkan koma)
              <input value={nb.keywords} onChange={(e) => setNb({ ...nb, keywords: e.target.value })} placeholder="knalpot, header, silencer" />
            </label>
          </div>
          <label className="field">
            Profil dan instruksi bisnis untuk AI
            <textarea rows={3} value={nb.prompt} onChange={(e) => setNb({ ...nb, prompt: e.target.value })} placeholder="Toko knalpot di Bandung, buka 08.00-17.00, pengiriman lewat JNE dan J&T." />
          </label>
          <div>
            <button
              className="btn primary"
              disabled={!nb.name || !nb.slug}
              onClick={() =>
                run(async () => {
                  await api('/businesses', { body: { name: nb.name, slug: nb.slug, routingKeywords: nb.keywords.split(',').map((s) => s.trim()).filter(Boolean), systemPrompt: nb.prompt } });
                  setNb({ name: '', slug: '', keywords: '', prompt: '' });
                  await loadBusinesses();
                }, 'Bisnis ditambahkan.')
              }
            >
              Simpan bisnis
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
