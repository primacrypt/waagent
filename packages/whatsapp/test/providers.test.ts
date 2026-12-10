import { describe, it, expect } from 'vitest';
import { DeliveryUnknownError, GenericBspProvider, providerFromEnv } from '../src';

function recorder(response: unknown, status = 200) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(response), { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe('GenericBspProvider', () => {
  it('sends a Cloud API body to the configured URL with the configured auth header', async () => {
    const r = recorder({ messages: [{ id: 'wamid.BSP1' }] });
    const p = new GenericBspProvider(
      { messagesUrl: 'https://bsp.example/v1/{phoneNumberId}/messages', authHeader: 'X-API-KEY', authValue: 'k123', phoneNumberId: '555' },
      { fetchImpl: r.fetchImpl },
    );
    expect(await p.sendText({ to: '628123', text: 'halo' })).toEqual({ providerMessageId: 'wamid.BSP1' });
    expect(r.calls[0].url).toBe('https://bsp.example/v1/555/messages');
    expect((r.calls[0].init.headers as Record<string, string>)['X-API-KEY']).toBe('k123');
    expect(JSON.parse(r.calls[0].init.body as string)).toMatchObject({ messaging_product: 'whatsapp', to: '628123', type: 'text', text: { body: 'halo' } });
  });

  it('a 200 without a message id is an unknown outcome (never auto-resent)', async () => {
    const r = recorder({ ok: true });
    const p = new GenericBspProvider({ messagesUrl: 'https://bsp.example/messages', authHeader: 'Authorization', authValue: 'Bearer x' }, { fetchImpl: r.fetchImpl });
    await expect(p.sendText({ to: '628123', text: 'x' })).rejects.toBeInstanceOf(DeliveryUnknownError);
  });

  it('providerFromEnv builds the generic BSP and requires its settings', () => {
    expect(providerFromEnv({ WHATSAPP_PROVIDER: 'bsp', WA_BSP_MESSAGES_URL: 'https://b/x', WA_BSP_AUTH_VALUE: 'k' }).name).toBe('bsp');
    expect(() => providerFromEnv({ WHATSAPP_PROVIDER: 'bsp' })).toThrow(/WA_BSP_MESSAGES_URL/);
    expect(providerFromEnv({}).name).toBe('mock');
  });
});
