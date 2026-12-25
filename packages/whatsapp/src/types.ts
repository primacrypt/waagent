export interface SendTextInput {
  to: string; // customer wa_id
  text: string;
  replyToProviderId?: string;
}

export interface SendTemplateInput {
  to: string;
  name: string;
  language: string;
  components?: unknown[];
}

export interface SendResult {
  providerMessageId: string;
}

/** Thrown when we cannot know whether the provider accepted the message (timeout, connection reset). */
export class DeliveryUnknownError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'DeliveryUnknownError';
  }
}

/** Thrown for a definite rejection: safe to retry later or mark failed. */
export class DeliveryRejectedError extends Error {
  constructor(msg: string, public readonly status: number, public readonly retryable: boolean) {
    super(msg);
    this.name = 'DeliveryRejectedError';
  }
}

export type ProviderName = 'cloud_api' | 'bsp' | '360dialog' | 'qr' | 'mock';

export interface WhatsAppProvider {
  readonly name: ProviderName;
  /** false bila provider tidak punya jendela layanan 24 jam (mode scan QR). Tidak diisi = true. */
  readonly customerServiceWindow?: boolean;
  sendText(input: SendTextInput): Promise<SendResult>;
  sendTemplate(input: SendTemplateInput): Promise<SendResult>;
  markRead?(providerMessageId: string): Promise<void>;
}

// ---------- Normalized webhook events ----------
export interface NormalizedMessage {
  providerMessageId: string;
  customerWaId: string;
  timestamp: Date;
  type: string;
  text?: string;
  media?: { id?: string; mimeType?: string; caption?: string };
  replyToProviderId?: string;
}

export type WebhookEvent =
  | { kind: 'customer_message'; phoneNumberId: string; profileName?: string; message: NormalizedMessage }
  | { kind: 'app_echo'; phoneNumberId: string; message: NormalizedMessage }
  | {
      kind: 'status';
      phoneNumberId: string;
      providerMessageId: string;
      customerWaId: string;
      status: string;
      timestamp: Date;
      errors?: unknown;
    }
  | {
      kind: 'history';
      phoneNumberId: string;
      phase?: number;
      chunkOrder?: number;
      progress?: number;
      error?: unknown;
      messages: Array<NormalizedMessage & { fromBusiness: boolean }>;
    }
  | { kind: 'contact_sync'; phoneNumberId: string; contacts: Array<{ waId: string; name?: string; action: string }> }
  | { kind: 'account_update'; event: string; raw: unknown }
  | { kind: 'unknown'; field: string; raw: unknown };
