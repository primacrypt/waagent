'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, errorText, getToken } from '@/lib/api';
import { TopBar } from '@/components/TopBar';

export default function AccountPage() {
  const router = useRouter();
  const [email, setEmail] = useState<string | null>(null);
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!getToken()) router.replace('/login');
    else api<{ email: string }>('/auth/me').then((u) => setEmail(u.email)).catch(() => undefined);
  }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setOk(null);
    if (f.next.length < 12) return setErr('Password baru minimal 12 karakter.');
    if (f.next !== f.confirm) return setErr('Ulangi password baru: isinya belum sama.');
    setBusy(true);
    try {
      await api('/auth/password', { body: { currentPassword: f.current, newPassword: f.next } });
      setF({ current: '', next: '', confirm: '' });
      setOk('Password berhasil diganti. Pakai password baru saat login berikutnya.');
    } catch (e) {
      setErr(e instanceof ApiError && e.message === 'wrong_current_password' ? 'Password lama salah.' : errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <TopBar />
      <main className="studio">
        <section className="panel narrow">
          <h2>Akun</h2>
          {email && <p className="hint">Login sebagai <b>{email}</b></p>}
        </section>
        <form className="panel narrow" onSubmit={submit}>
          <h2>Ganti password</h2>
          <label className="field">
            Password lama
            <input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required />
          </label>
          <label className="field">
            Password baru (minimal 12 karakter)
            <input type="password" autoComplete="new-password" minLength={12} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required />
          </label>
          <label className="field">
            Ulangi password baru
            <input type="password" autoComplete="new-password" minLength={12} value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} required />
          </label>
          {err && <div className="error">{err}</div>}
          {ok && <div className="ok-msg">{ok}</div>}
          <div>
            <button className="btn primary" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan password baru'}</button>
          </div>
        </form>
      </main>
    </div>
  );
}
