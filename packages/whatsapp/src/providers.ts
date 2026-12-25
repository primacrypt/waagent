import {
  DeliveryRejectedError,
  DeliveryUnknownError,
  SendResult,
  SendTemplateInput,
  SendTextInput,
  WhatsAppProvider,
} from './types';

interface HttpProviderOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Shared sender for Cloud API–shaped endpoints (Meta direct and most BSPs use the same body). */
abstract class CloudShapedProvider implements WhatsAppProvider {
  abstract readonly name: 'cloud_api' | 'bsp' | '360dialog';
  protected abstract url(): string;
  protected abstract headers(): Record<string, string>;
  constructor(protected readonly opts: HttpProviderOptions = {}) {}

  protected async post(body: unknown): Promise<SendResult> {
    const f = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(this.url(), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.headers() },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15000),
      });
    } catch (e) {
      // The request may or may not have reached WhatsApp. Never blind-retry (would risk duplicates).
      throw new DeliveryUnknownError(`send outcome unknown: ${(e as Error).message}`);
    }
    const text = await res.text();
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      throw new DeliveryRejectedError(`provider ${res.status}: ${text.slice(0, 500)}`, res.status, retryable);
    }
    const json = JSON.parse(text);
    const id = json?.messages?.[0]?.id;
    if (!id) throw new DeliveryUnknownError(`no message id in response: ${text.slice(0, 200)}`);
    return { providerMessageId: id };
  }

  sendText(i: SendTextInput) {
    return this.post({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: i.to,
      type: 'text',
      text: { body: i.text, preview_url: false },
      ...(i.replyToProviderId ? { context: { message_id: i.replyToProviderId } } : {}),
    });
  }

  sendTemplate(i: SendTemplateInput) {
    return this.post({
      messaging_product: 'whatsapp',
      to: i.to,
      type: 'template',
      template: { name: i.name, language: { code: i.language }, components: i.components ?? [] },
    });
  }
}

export class CloudApiProvider extends CloudShapedProvider {
  readonly name = 'cloud_api' as const;
  constructor(
    private readonly cfg: { phoneNumberId: string; accessToken: string; graphVersion?: string },
    opts?: HttpProviderOptions,
  ) {
    super(opts);
  }
  protected url() {
    return `https://graph.facebook.com/${this.cfg.graphVersion ?? 'v23.0'}/${this.cfg.phoneNumberId}/messages`;
  }
  protected headers() {
    return { authorization: `Bearer ${this.cfg.accessToken}` };
  }
}

/**
 * Generic BSP adapter for any provider that exposes a Cloud API–compatible send endpoint
 * (same JSON body as Meta, response `messages[0].id`). Only the URL and the auth header differ
 * per BSP, so they are configuration, not code. `{phoneNumberId}` in the URL is substituted.
 * A BSP with a different payload shape needs its own small adapter class like this one.
 */
export class GenericBspProvider extends CloudShapedProvider {
  readonly name = 'bsp' as const;
  constructor(
    private readonly cfg: { messagesUrl: string; authHeader: string; authValue: string; phoneNumberId?: string },
    opts?: HttpProviderOptions,
  ) {
    super(opts);
  }
  protected url() {
    return this.cfg.messagesUrl.replace('{phoneNumberId}', encodeURIComponent(this.cfg.phoneNumberId ?? ''));
  }
  protected headers() {
    return { [this.cfg.authHeader]: this.cfg.authValue };
  }
}

/** Preset for 360dialog (one example of a BSP): Cloud API payload, D360-API-KEY header. */
export class Dialog360Provider extends CloudShapedProvider {
  readonly name = '360dialog' as const;
  constructor(private readonly cfg: { apiKey: string; baseUrl?: string }, opts?: HttpProviderOptions) {
    super(opts);
  }
  protected url() {
    return `${this.cfg.baseUrl ?? 'https://waba-v2.360dialog.io'}/messages`;
  }
  protected headers() {
    return { 'D360-API-KEY': this.cfg.apiKey };
  }
}

/**
 * Mode scan QR: pesan dikirim lewat layanan wa-gateway (Baileys, terhubung seperti WhatsApp Web).
 * Tidak resmi dari Meta; tidak ada template dan tidak ada jendela 24 jam.
 */
export class QrGatewayProvider implements WhatsAppProvider {
  readonly name = 'qr' as const;
  readonly customerServiceWindow = false;
  constructor(private readonly cfg: { baseUrl: string; token: string }, private readonly opts: HttpProviderOptions = {}) {}

  async sendText(i: SendTextInput): Promise<SendResult> {
    const f = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(`${this.cfg.baseUrl.replace(/\/$/, '')}/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.token}` },
        body: JSON.stringify({ to: i.to, text: i.text, replyTo: i.replyToProviderId }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20000),
      });
    } catch (e) {
      const err = e as Error & { cause?: { code?: string } };
      // Gateway tidak bisa dihubungi sama sekali: pesan pasti belum terkirim, aman dicoba lagi.
      if (err.cause?.code === 'ECONNREFUSED' || err.cause?.code === 'ENOTFOUND' || err.cause?.code === 'EAI_AGAIN') {
        throw new DeliveryRejectedError(`wa-gateway tidak bisa dihubungi: ${err.cause.code}`, 503, true);
      }
      throw new DeliveryUnknownError(`send outcome unknown: ${err.message}`);
    }
    const text = await res.text();
    if (!res.ok) {
      const retryable = res.status === 503 || res.status === 429 || res.status >= 500;
      throw new DeliveryRejectedError(`wa-gateway ${res.status}: ${text.slice(0, 300)}`, res.status, retryable);
    }
    const id = (JSON.parse(text) as { id?: string }).id;
    if (!id) throw new DeliveryUnknownError(`no message id from wa-gateway: ${text.slice(0, 200)}`);
    return { providerMessageId: id };
  }

  async sendTemplate(): Promise<SendResult> {
    throw new DeliveryRejectedError('Template WhatsApp tidak tersedia di mode scan QR', 400, false);
  }
}

/** In-memory provider for development and tests. */
export class MockProvider implements WhatsAppProvider {
  readonly name = 'mock' as const;
  readonly sent: Array<{ kind: 'text' | 'template'; to: string; text?: string; template?: string; id: string }> = [];
  private n = 0;
  /** set to make the next send fail in a given way */
  failNext: null | 'unknown' | 'rejected' = null;
  /** artificial latency, to test races */
  delayMs = 0;

  private async go(rec: Omit<(typeof this.sent)[number], 'id'>): Promise<SendResult> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const f = this.failNext;
    this.failNext = null;
    if (f === 'rejected') throw new DeliveryRejectedError('mock rejected', 500, true);
    const id = `wamid.MOCK${++this.n}`;
    this.sent.push({ ...rec, id });
    if (f === 'unknown') throw new DeliveryUnknownError('mock timeout after send');
    return { providerMessageId: id };
  }
  sendText(i: SendTextInput) {
    return this.go({ kind: 'text', to: i.to, text: i.text });
  }
  sendTemplate(i: SendTemplateInput) {
    return this.go({ kind: 'template', to: i.to, template: i.name });
  }
}

export function providerFromEnv(env = process.env): WhatsAppProvider {
  switch (env.WHATSAPP_PROVIDER ?? 'mock') {
    case '360dialog':
      if (!env.D360_API_KEY) throw new Error('D360_API_KEY is not set');
      return new Dialog360Provider({ apiKey: env.D360_API_KEY, baseUrl: env.D360_BASE_URL });
    case 'bsp':
      if (!env.WA_BSP_MESSAGES_URL || !env.WA_BSP_AUTH_VALUE) throw new Error('WA_BSP_MESSAGES_URL / WA_BSP_AUTH_VALUE not set');
      return new GenericBspProvider({
        messagesUrl: env.WA_BSP_MESSAGES_URL,
        authHeader: env.WA_BSP_AUTH_HEADER || 'Authorization',
        authValue: env.WA_BSP_AUTH_VALUE,
        phoneNumberId: env.WA_PHONE_NUMBER_ID,
      });
    case 'cloud_api':
      if (!env.WA_PHONE_NUMBER_ID || !env.WA_ACCESS_TOKEN) throw new Error('WA_PHONE_NUMBER_ID / WA_ACCESS_TOKEN not set');
      return new CloudApiProvider({ phoneNumberId: env.WA_PHONE_NUMBER_ID, accessToken: env.WA_ACCESS_TOKEN, graphVersion: env.WA_GRAPH_VERSION });
    case 'qr':
      if (!env.QR_GATEWAY_TOKEN) throw new Error('QR_GATEWAY_TOKEN not set');
      return new QrGatewayProvider({ baseUrl: env.QR_GATEWAY_URL || 'http://ordexhaust-wa-gateway:4200', token: env.QR_GATEWAY_TOKEN });
    case 'mock':
      return new MockProvider();
    default:
      throw new Error(`unknown WHATSAPP_PROVIDER ${env.WHATSAPP_PROVIDER}`);
  }
}
