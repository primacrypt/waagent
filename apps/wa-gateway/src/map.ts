/**
 * Mengubah pesan Baileys (WhatsApp Web) menjadi payload berbentuk webhook Cloud API, supaya API dan
 * worker memprosesnya lewat jalur yang sama dengan Meta/BSP:
 *  - pesan pelanggan                         -> field "messages"
 *  - pesan yang pemilik ketik dari HP sendiri  -> field "smb_message_echoes" (AI berhenti, manusia ambil alih)
 *  - tanda terkirim/dibaca                    -> "messages.statuses"
 * Fungsi di sini murni (tanpa koneksi), jadi mudah dites.
 */

/** phone_number_id yang dipakai untuk akun mode QR di tabel whatsapp_accounts. */
export const QR_PHONE_NUMBER_ID = 'qr';

export interface MiniKey {
  id?: string | null;
  remoteJid?: string | null;
  remoteJidAlt?: string | null;
  fromMe?: boolean | null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface MiniMessage {
  key: MiniKey;
  message?: Record<string, any> | null;
  messageTimestamp?: number | string | { toNumber(): number } | null;
  pushName?: string | null;
}

const userPart = (jid: string) => jid.split('@')[0].split(':')[0];
export const isUserJid = (jid: string | null | undefined): jid is string => !!jid && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'));

/**
 * Nomor pelanggan (hanya angka) dan JID untuk membalas. WhatsApp kini sering memakai LID (ID samaran, "@lid");
 * bila nomor aslinya diketahui (remoteJidAlt atau peta LID), nomor itu yang dipakai.
 */
export function customerOf(key: MiniKey, pnForLid?: string | null): { waId: string; jid: string } | null {
  const jid = key.remoteJid ?? '';
  if (!isUserJid(jid)) return null;
  if (jid.endsWith('@s.whatsapp.net')) return { waId: userPart(jid), jid };
  const alt = key.remoteJidAlt && key.remoteJidAlt.endsWith('@s.whatsapp.net') ? key.remoteJidAlt : pnForLid;
  return { waId: alt ? userPart(alt) : userPart(jid), jid };
}

function unwrap(m: Record<string, any> | null | undefined): Record<string, any> | null {
  let cur = m ?? null;
  for (let i = 0; i < 4 && cur; i++) {
    const inner = cur.ephemeralMessage?.message ?? cur.viewOnceMessage?.message ?? cur.viewOnceMessageV2?.message ?? cur.documentWithCaptionMessage?.message ?? cur.editedMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur;
}

/** Isi pesan dalam bentuk Cloud API: { type, ...konten }. null = abaikan (reaksi, pesan sistem, dll). */
export function contentOf(raw: Record<string, any> | null | undefined): { type: string; body: Record<string, any>; contextId?: string } | null {
  const m = unwrap(raw);
  if (!m) return null;
  if (m.protocolMessage || m.reactionMessage || m.pollUpdateMessage) return null;
  const meaningful = Object.keys(m).filter((k) => !['messageContextInfo', 'senderKeyDistributionMessage'].includes(k) && m[k] != null);
  if (meaningful.length === 0) return null;
  const ctx = (v: any) => (v?.contextInfo?.stanzaId as string | undefined) ?? undefined;
  if (typeof m.conversation === 'string') return { type: 'text', body: { text: { body: m.conversation } } };
  if (m.extendedTextMessage) return { type: 'text', body: { text: { body: m.extendedTextMessage.text ?? '' } }, contextId: ctx(m.extendedTextMessage) };
  for (const t of ['image', 'video', 'audio', 'document', 'sticker'] as const) {
    const v = m[`${t}Message`];
    if (v) return { type: t, body: { [t]: { mime_type: v.mimetype ?? undefined, caption: v.caption ?? undefined, filename: v.fileName ?? undefined } }, contextId: ctx(v) };
  }
  if (m.locationMessage) {
    const l = m.locationMessage;
    return { type: 'location', body: { location: { latitude: l.degreesLatitude, longitude: l.degreesLongitude, name: l.name ?? undefined, address: l.address ?? undefined } } };
  }
  if (m.contactMessage || m.contactsArrayMessage) return { type: 'contacts', body: { contacts: [] } };
  if (m.buttonsResponseMessage) return { type: 'button', body: { button: { text: m.buttonsResponseMessage.selectedDisplayText ?? '' } } };
  if (m.listResponseMessage) return { type: 'interactive', body: { interactive: { list_reply: { title: m.listResponseMessage.title ?? '' } } } };
  return { type: 'unsupported', body: {} };
}

export function tsOf(t: MiniMessage['messageTimestamp']): number {
  if (t === null || t === undefined) return Math.floor(Date.now() / 1000);
  if (typeof t === 'object') return t.toNumber();
  return Number(t);
}

const wrap = (field: string, value: Record<string, any>) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'QR', changes: [{ field, value: { messaging_product: 'whatsapp', ...value } }] }],
});

/** Satu pesan Baileys menjadi payload webhook, atau null bila diabaikan (grup, status, reaksi, pesan kita sendiri). */
export function toWebhook(msg: MiniMessage, me: string | null, opts: { pnForLid?: string | null } = {}) {
  const cust = customerOf(msg.key, opts.pnForLid);
  if (!cust || !msg.key.id) return null;
  if (me && cust.waId === me) return null; // chat ke diri sendiri
  const content = contentOf(msg.message);
  if (!content) return null;
  const metadata = { display_phone_number: me ?? '', phone_number_id: QR_PHONE_NUMBER_ID };
  const base = {
    id: msg.key.id,
    timestamp: String(tsOf(msg.messageTimestamp)),
    type: content.type,
    ...content.body,
    ...(content.contextId ? { context: { id: content.contextId } } : {}),
  };
  if (msg.key.fromMe) {
    return { customer: cust, payload: wrap('smb_message_echoes', { metadata, message_echoes: [{ ...base, from: me ?? '', to: cust.waId }] }) };
  }
  return {
    customer: cust,
    payload: wrap('messages', {
      metadata,
      contacts: [{ wa_id: cust.waId, profile: { name: msg.pushName ?? undefined } }],
      messages: [{ ...base, from: cust.waId }],
    }),
  };
}

/** Status Baileys (proto WebMessageInfo.Status) ke status Cloud API. */
export function statusName(s: number | null | undefined): string | null {
  switch (s) {
    case 0:
      return 'failed';
    case 2:
      return 'sent';
    case 3:
      return 'delivered';
    case 4:
    case 5:
      return 'read';
    default:
      return null;
  }
}

export function toStatusWebhook(id: string, customerWaId: string, status: string, me: string | null) {
  return wrap('messages', {
    metadata: { display_phone_number: me ?? '', phone_number_id: QR_PHONE_NUMBER_ID },
    statuses: [{ id, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: customerWaId }],
  });
}
