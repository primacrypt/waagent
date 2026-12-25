import { describe, it, expect } from 'vitest';
import { parseWebhook } from '../../../packages/whatsapp/src/webhook';
import { customerOf, statusName, toStatusWebhook, toWebhook } from '../src/map';

const now = Math.floor(Date.now() / 1000);

describe('wa-gateway: Baileys message -> Cloud API webhook', () => {
  it('customer text becomes a customer_message for the qr account', () => {
    const r = toWebhook({ key: { id: 'A1', remoteJid: '628111@s.whatsapp.net', fromMe: false }, message: { conversation: 'halo kak' }, messageTimestamp: now, pushName: 'Budi' }, '62899');
    const ev = parseWebhook(r!.payload);
    expect(ev).toEqual([
      expect.objectContaining({ kind: 'customer_message', phoneNumberId: 'qr', profileName: 'Budi', message: expect.objectContaining({ providerMessageId: 'A1', customerWaId: '628111', text: 'halo kak', type: 'text' }) }),
    ]);
  });

  it('a message the owner typed on the phone becomes an app echo (human takeover)', () => {
    const r = toWebhook({ key: { id: 'B1', remoteJid: '628111@s.whatsapp.net', fromMe: true }, message: { extendedTextMessage: { text: 'Siap kak', contextInfo: { stanzaId: 'A1' } } }, messageTimestamp: now }, '62899');
    expect(parseWebhook(r!.payload)).toEqual([
      expect.objectContaining({ kind: 'app_echo', message: expect.objectContaining({ customerWaId: '628111', text: 'Siap kak', replyToProviderId: 'A1' }) }),
    ]);
  });

  it('uses the real number behind a LID when known, and keeps the LID jid for replies', () => {
    expect(customerOf({ remoteJid: '1234567@lid', remoteJidAlt: '628555@s.whatsapp.net' })).toEqual({ waId: '628555', jid: '1234567@lid' });
    expect(customerOf({ remoteJid: '1234567@lid' }, '628666@s.whatsapp.net')).toEqual({ waId: '628666', jid: '1234567@lid' });
    expect(customerOf({ remoteJid: '1234567@lid' })).toEqual({ waId: '1234567', jid: '1234567@lid' });
  });

  it('ignores groups, status broadcasts, reactions, protocol messages and empty ones', () => {
    const t = (key: object, message: object) => toWebhook({ key: { id: 'X', fromMe: false, ...key }, message, messageTimestamp: now }, '62899');
    expect(t({ remoteJid: '1203@g.us' }, { conversation: 'hai grup' })).toBeNull();
    expect(t({ remoteJid: 'status@broadcast' }, { conversation: 'status' })).toBeNull();
    expect(t({ remoteJid: '628111@s.whatsapp.net' }, { reactionMessage: { text: '👍' } })).toBeNull();
    expect(t({ remoteJid: '628111@s.whatsapp.net' }, { protocolMessage: { type: 0 } })).toBeNull();
    expect(t({ remoteJid: '628111@s.whatsapp.net' }, { messageContextInfo: {} })).toBeNull();
    expect(t({ remoteJid: '62899@s.whatsapp.net' }, { conversation: 'catatan ke diri sendiri' })).toBeNull();
  });

  it('media keeps its caption; ephemeral wrappers are unwrapped', () => {
    const r = toWebhook({ key: { id: 'C1', remoteJid: '628111@s.whatsapp.net' }, message: { ephemeralMessage: { message: { imageMessage: { caption: 'yang ini kak', mimetype: 'image/jpeg' } } } }, messageTimestamp: now }, '62899');
    expect(parseWebhook(r!.payload)[0]).toMatchObject({ message: { type: 'image', text: 'yang ini kak', media: { mimeType: 'image/jpeg' } } });
  });

  it('delivery receipts become status events', () => {
    expect([statusName(2), statusName(3), statusName(4), statusName(0), statusName(1)]).toEqual(['sent', 'delivered', 'read', 'failed', null]);
    expect(parseWebhook(toStatusWebhook('OUT1', '628111', 'read', '62899'))[0]).toMatchObject({ kind: 'status', providerMessageId: 'OUT1', customerWaId: '628111', status: 'read' });
  });
});
