import { describe, it, expect } from 'vitest';
import { createHmac } from 'crypto';
import { parseWebhook, verifyMetaSignature } from '../src';

const meta = { display_phone_number: '6281200000000', phone_number_id: 'PNID' };
const wrap = (field: string, value: object) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: meta, ...value } }] }] });

describe('parseWebhook', () => {
  it('parses a customer text message with profile name', () => {
    const ev = parseWebhook(
      wrap('messages', {
        contacts: [{ wa_id: '62811', profile: { name: 'Budi' } }],
        messages: [{ from: '62811', id: 'wamid.A', timestamp: '1765360000', type: 'text', text: { body: 'Halo kak' } }],
      }),
    );
    expect(ev).toEqual([
      expect.objectContaining({ kind: 'customer_message', phoneNumberId: 'PNID', profileName: 'Budi', message: expect.objectContaining({ providerMessageId: 'wamid.A', customerWaId: '62811', text: 'Halo kak' }) }),
    ]);
  });
  it('parses smb_message_echoes as app echo addressed to the customer', () => {
    const ev = parseWebhook(
      wrap('smb_message_echoes', {
        message_echoes: [{ from: '6281200000000', to: '62811', id: 'wamid.E', timestamp: '1765360001', type: 'text', text: { body: 'Siap kak' } }],
      }),
    );
    expect(ev[0]).toMatchObject({ kind: 'app_echo', message: { customerWaId: '62811', text: 'Siap kak' } });
  });
  it('parses statuses', () => {
    const ev = parseWebhook(wrap('messages', { statuses: [{ id: 'wamid.S', status: 'delivered', timestamp: '1765360002', recipient_id: '62811' }] }));
    expect(ev[0]).toMatchObject({ kind: 'status', status: 'delivered', providerMessageId: 'wamid.S' });
  });
  it('parses history chunks and direction', () => {
    const ev = parseWebhook(
      wrap('history', {
        history: [
          {
            metadata: { phase: 1, chunk_order: 2, progress: 40 },
            threads: [
              {
                id: '62811',
                messages: [
                  { from: '62811', id: 'wamid.H1', timestamp: '1765000000', type: 'text', text: { body: 'ada stok?' } },
                  { from: '6281200000000', id: 'wamid.H2', timestamp: '1765000100', type: 'text', text: { body: 'ada kak' } },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(ev[0]).toMatchObject({ kind: 'history', phase: 1, chunkOrder: 2, progress: 40 });
    const msgs = (ev[0] as any).messages;
    expect(msgs.map((m: any) => m.fromBusiness)).toEqual([false, true]);
  });
});

describe('signature', () => {
  it('accepts a valid Meta signature and rejects a tampered body', () => {
    const body = JSON.stringify({ a: 1 });
    const sig = 'sha256=' + createHmac('sha256', 's3cret').update(body).digest('hex');
    expect(verifyMetaSignature(body, sig, 's3cret')).toBe(true);
    expect(verifyMetaSignature(body + ' ', sig, 's3cret')).toBe(false);
    expect(verifyMetaSignature(body, undefined, 's3cret')).toBe(false);
  });
});
