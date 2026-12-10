import { NormalizedMessage, WebhookEvent } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
const ts = (s: any) => new Date(Number(s) * 1000);

function normalizeMessage(m: any, customerWaId: string): NormalizedMessage {
  const type = m.type ?? 'unknown';
  const mediaObj = ['image', 'video', 'audio', 'document', 'sticker'].includes(type) ? m[type] : undefined;
  return {
    providerMessageId: m.id,
    customerWaId,
    timestamp: ts(m.timestamp),
    type,
    text: m.text?.body ?? mediaObj?.caption ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title,
    media: mediaObj ? { id: mediaObj.id, mimeType: mediaObj.mime_type, caption: mediaObj.caption } : undefined,
    replyToProviderId: m.context?.id,
  };
}

const digits = (s: string | undefined) => (s ?? '').replace(/\D/g, '');

/**
 * Turns a WhatsApp Cloud API webhook body (also what Cloud API–compatible BSPs forward) into normalized events.
 * Handles: messages, statuses, smb_message_echoes, history, smb_app_state_sync, account_update.
 */
export function parseWebhook(body: any): WebhookEvent[] {
  const out: WebhookEvent[] = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const field: string = change.field;
      const v = change.value ?? {};
      const phoneNumberId: string = v.metadata?.phone_number_id ?? '';
      const businessPhone = digits(v.metadata?.display_phone_number);

      if (field === 'messages') {
        const names = new Map<string, string>((v.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
        for (const m of v.messages ?? []) {
          out.push({ kind: 'customer_message', phoneNumberId, profileName: names.get(m.from), message: normalizeMessage(m, m.from) });
        }
        for (const s of v.statuses ?? []) {
          out.push({
            kind: 'status',
            phoneNumberId,
            providerMessageId: s.id,
            customerWaId: s.recipient_id,
            status: s.status,
            timestamp: ts(s.timestamp),
            errors: s.errors,
          });
        }
      } else if (field === 'smb_message_echoes') {
        for (const m of v.message_echoes ?? []) {
          out.push({ kind: 'app_echo', phoneNumberId, message: normalizeMessage(m, m.to) });
        }
      } else if (field === 'history') {
        for (const h of v.history ?? []) {
          const meta = h.metadata ?? {};
          const messages: Array<NormalizedMessage & { fromBusiness: boolean }> = [];
          for (const thread of h.threads ?? []) {
            for (const m of thread.messages ?? []) {
              const fromBusiness = digits(m.from) === businessPhone || (m.from && m.from !== thread.id);
              messages.push({ ...normalizeMessage(m, thread.id), fromBusiness: Boolean(fromBusiness) });
            }
          }
          out.push({
            kind: 'history',
            phoneNumberId,
            phase: meta.phase,
            chunkOrder: meta.chunk_order,
            progress: meta.progress,
            error: h.errors,
            messages,
          });
        }
      } else if (field === 'smb_app_state_sync') {
        const contacts = (v.state_sync ?? [])
          .filter((s: any) => s.type === 'contact')
          .map((s: any) => ({ waId: digits(s.contact?.phone_number), name: s.contact?.full_name, action: s.action }));
        out.push({ kind: 'contact_sync', phoneNumberId, contacts });
      } else if (field === 'account_update') {
        out.push({ kind: 'account_update', event: v.event, raw: v });
      } else {
        out.push({ kind: 'unknown', field, raw: v });
      }
    }
  }
  return out;
}
