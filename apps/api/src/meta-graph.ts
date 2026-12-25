/** Panggilan Graph API Meta yang dipakai untuk onboarding (Embedded Signup + coexistence). */
export class GraphError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export interface PhoneInfo {
  display_phone_number?: string;
  verified_name?: string;
  /** true bila nomor juga dipakai di aplikasi WhatsApp Business (coexistence) */
  is_on_biz_app?: boolean;
  platform_type?: string;
}

export class MetaGraph {
  constructor(private readonly version = 'v23.0', private readonly fetchImpl: typeof fetch = fetch) {}

  private async call<T>(method: 'GET' | 'POST', path: string, token: string | null, query: Record<string, string> = {}, body?: unknown): Promise<T> {
    const url = new URL(`https://graph.facebook.com/${this.version}/${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const res = await this.fetchImpl(url, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    let json: { error?: { message?: string; error_user_msg?: string } } & Record<string, unknown> = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      /* bukan JSON */
    }
    if (!res.ok || json.error) throw new GraphError(json.error?.error_user_msg || json.error?.message || `Graph API ${res.status}`, res.status);
    return json as T;
  }

  /** Tukar kode dari Embedded Signup (berlaku 5 menit) dengan business token. */
  async exchangeCode(appId: string, appSecret: string, code: string): Promise<string> {
    const r = await this.call<{ access_token?: string }>('GET', 'oauth/access_token', null, { client_id: appId, client_secret: appSecret, code });
    if (!r.access_token) throw new GraphError('Meta tidak mengembalikan access token', 502);
    return r.access_token;
  }

  /** Daftarkan aplikasi ke webhook akun WhatsApp (WABA) pelanggan. */
  subscribeApp(wabaId: string, token: string) {
    return this.call<{ success?: boolean }>('POST', `${encodeURIComponent(wabaId)}/subscribed_apps`, token);
  }

  /** Nomor-nomor di sebuah WABA (event coexistence dari Embedded Signup hanya membawa waba_id). */
  async phoneNumbers(wabaId: string, token: string) {
    const r = await this.call<{ data?: Array<{ id: string; display_phone_number?: string }> }>('GET', `${encodeURIComponent(wabaId)}/phone_numbers`, token, { fields: 'id,display_phone_number,verified_name' });
    return r.data ?? [];
  }

  phoneInfo(phoneNumberId: string, token: string) {
    return this.call<PhoneInfo>('GET', encodeURIComponent(phoneNumberId), token, { fields: 'display_phone_number,verified_name,is_on_biz_app,platform_type' });
  }

  /** Coexistence: minta sinkronisasi kontak (smb_app_state_sync) atau riwayat chat (history). Hanya bisa sekali, dalam 24 jam setelah onboarding. */
  smbSync(phoneNumberId: string, token: string, syncType: 'smb_app_state_sync' | 'history') {
    return this.call<{ request_id?: string }>('POST', `${encodeURIComponent(phoneNumberId)}/smb_app_data`, token, {}, { messaging_product: 'whatsapp', sync_type: syncType });
  }
}
