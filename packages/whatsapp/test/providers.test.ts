import { describe, it, expect } from 'vitest';
import { DeliveryRejectedError, DeliveryUnknownError, GenericBspProvider, QrGatewayProvider, providerFromEnv } from '../src';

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

describe('QrGatewayProvider (scan QR)', () => {
  it('posts to wa-gateway with the bearer token and returns its id', async () => {
    const r = recorder({ id: '3EB0ABC' });
    const p = new QrGatewayProvider({ baseUrl: 'http://gw:4200/', token: 't'.repeat(30) }, { fetchImpl: r.fetchImpl });
    expect(await p.sendText({ to: '628123', text: 'halo' })).toEqual({ providerMessageId: '3EB0ABC' });
    expect(r.calls[0].url).toBe('http://gw:4200/send');
    expect((r.calls[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${'t'.repeat(30)}`);
    expect(JSON.parse(r.calls[0].init.body as string)).toMatchObject({ to: '628123', text: 'halo' });
    expect(p.customerServiceWindow).toBe(false);
  });

  it('not connected (503) is a retryable rejection; templates are refused', async () => {
    const p = new QrGatewayProvider({ baseUrl: 'http://gw', token: 'x'.repeat(30) }, { fetchImpl: recorder({ message: 'belum terhubung' }, 503).fetchImpl });
    await expect(p.sendText({ to: '1', text: 'x' })).rejects.toMatchObject({ retryable: true, status: 503 });
    await expect(p.sendTemplate()).rejects.toBeInstanceOf(DeliveryRejectedError);
  });

  it('gateway unreachable means not sent (retryable), a timeout means unknown', async () => {
    const refused = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as unknown as typeof fetch;
    const timeout = (async () => {
      throw new DOMException('timed out', 'TimeoutError');
    }) as unknown as typeof fetch;
    await expect(new QrGatewayProvider({ baseUrl: 'http://gw', token: 'x'.repeat(30) }, { fetchImpl: refused }).sendText({ to: '1', text: 'x' })).rejects.toMatchObject({ retryable: true });
    await expect(new QrGatewayProvider({ baseUrl: 'http://gw', token: 'x'.repeat(30) }, { fetchImpl: timeout }).sendText({ to: '1', text: 'x' })).rejects.toBeInstanceOf(DeliveryUnknownError);
  });

  it('providerFromEnv builds it for WHATSAPP_PROVIDER=qr', () => {
    expect(() => providerFromEnv({ WHATSAPP_PROVIDER: 'qr' })).toThrow(/QR_GATEWAY_TOKEN/);
    expect(providerFromEnv({ WHATSAPP_PROVIDER: 'qr', QR_GATEWAY_TOKEN: 'y'.repeat(30) }).name).toBe('qr');
  });
});
