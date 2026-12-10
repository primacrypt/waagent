'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, setToken } from '@/lib/api';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [needOtp, setNeedOtp] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ token: string }>('/auth/login', { body: { email, password, ...(otp ? { otp } : {}) } });
      setToken(r.token);
      router.replace('/');
    } catch (e) {
      if (e instanceof ApiError && e.message === 'otp_required') {
        setNeedOtp(true);
        setErr(null);
      } else setErr(e instanceof ApiError && e.status === 401 ? 'Email, password, atau kode salah.' : 'Tidak bisa terhubung ke server.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form onSubmit={submit}>
        <h1>ORDexhaust AI</h1>
        <label className="field">
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {needOtp && (
          <label className="field">
            Kode dari aplikasi authenticator
            <input inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" value={otp} onChange={(e) => setOtp(e.target.value)} autoFocus required />
          </label>
        )}
        {err && <div className="error">{err}</div>}
        <button className="btn primary" disabled={busy}>
          {busy ? 'Masuk…' : 'Masuk'}
        </button>
      </form>
    </main>
  );
}
