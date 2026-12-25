'use client';

const TOKEN_KEY = 'ordexhaust.token';
/** Subhalaman tempat dashboard dipasang (mis. /wa); kosong = root. */
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? '';

export const getToken = () => (typeof window === 'undefined' ? null : localStorage.getItem(TOKEN_KEY));
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${BASE_PATH}/api${path}`, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (res.status === 401 && path !== '/auth/login') {
    setToken(null);
    if (typeof window !== 'undefined') window.location.href = `${BASE_PATH}/login`;
  }
  if (!res.ok) {
    const msg = Array.isArray(json?.message) ? json.message.join(', ') : json?.message ?? res.statusText;
    throw new ApiError(res.status, msg, json?.code);
  }
  return json as T;
}

/** Human-readable Indonesian messages for known API errors. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'OUTSIDE_WINDOW') return 'Lebih dari 24 jam sejak pesan terakhir pelanggan. WhatsApp hanya mengizinkan pesan template.';
    if (e.code === 'INVALID_TRANSITION') return 'Aksi ini tidak bisa dilakukan pada status percakapan sekarang.';
    if (e.status === 403) return 'Anda tidak punya izin untuk aksi ini.';
    return e.message;
  }
  return 'Terjadi kesalahan. Coba lagi.';
}
