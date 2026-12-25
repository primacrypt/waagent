import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Gateway } from './gateway.js';

/**
 * wa-gateway: menghubungkan satu nomor WhatsApp lewat scan QR (seperti WhatsApp Web).
 * Hanya dibuka di jaringan internal Docker. API memanggilnya untuk QR/status/kirim pesan,
 * dan gateway meneruskan pesan masuk ke API (POST /webhooks/qr).
 */
const TOKEN = process.env.QR_GATEWAY_TOKEN ?? '';
const API_URL = (process.env.API_INTERNAL_URL ?? 'http://ordexhaust-api:4000').replace(/\/$/, '');
const PORT = Number(process.env.PORT ?? 4200);

if (TOKEN.length < 24) {
  console.error('[wa-gateway] QR_GATEWAY_TOKEN belum diisi (minimal 24 karakter). Gateway tidak dijalankan.');
  // Tetap hidup tanpa melakukan apa pun, supaya container tidak restart terus-menerus.
  setInterval(() => undefined, 1 << 30);
} else {
  const gw = new Gateway({
    dataDir: process.env.DATA_DIR ?? '/data',
    deliver: async (body) => {
      const r = await fetch(`${API_URL}/webhooks/qr`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error(`API ${r.status}`);
    },
  });

  const authorized = (req: IncomingMessage) => {
    const got = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
    const want = Buffer.from(TOKEN);
    return got.length === want.length && timingSafeEqual(got, want);
  };
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const readJson = (req: IncomingMessage) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > 1_000_000) reject(new Error('body too large'));
        else chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch (e) {
          reject(e);
        }
      });
      req.on('error', reject);
    });

  createServer(async (req, res) => {
    try {
      if (req.url === '/health') return send(res, 200, { ok: true });
      if (!authorized(req)) return send(res, 401, { message: 'unauthorized' });
      if (req.method === 'GET' && req.url === '/status') return send(res, 200, gw.status());
      if (req.method === 'POST' && req.url === '/start') {
        await gw.start();
        return send(res, 200, gw.status());
      }
      if (req.method === 'POST' && req.url === '/logout') {
        await gw.logout();
        return send(res, 200, gw.status());
      }
      if (req.method === 'POST' && req.url === '/send') {
        const b = await readJson(req);
        if (typeof b.to !== 'string' || typeof b.text !== 'string' || !b.text) return send(res, 400, { message: 'to dan text wajib' });
        return send(res, 200, { id: await gw.send(b.to, b.text) });
      }
      return send(res, 404, { message: 'not found' });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      return send(res, status, { message: (e as Error).message });
    }
  }).listen(PORT, '0.0.0.0', () => console.log(`[wa-gateway] listening on :${PORT}`));

  gw.init().catch((e) => console.error('[wa-gateway] init gagal:', (e as Error).message));
  const stop = async () => {
    await gw.stop();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
