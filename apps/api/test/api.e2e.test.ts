import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { authenticator } from 'otplib';
import IORedis from 'ioredis';
import type { Worker } from 'bullmq';
import type { MockProvider } from '@ordexhaust/whatsapp';
import type { Container } from '@ordexhaust/runtime';
import { createServer } from 'http';
import { resetDb } from '../../../packages/core/test/helpers';
import { toWebhook } from '../../wa-gateway/src/map';

const REDIS_URL = 'redis://localhost:6379/15';
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://ordexhaust_app:ordexhaust_app@localhost:5432/ordexhaust_test',
  REDIS_URL,
  JWT_SECRET: 'test-secret-test-secret-test-secret-123',
  CREDENTIALS_KEY: 'a'.repeat(64),
  WHATSAPP_PROVIDER: 'mock',
  WA_PHONE_NUMBER_ID: 'MOCK-PNID',
  WA_WEBHOOK_TOKEN: 'bsp-secret-token-0123456789abcdef',
  AI_DEBOUNCE_MS: '200',
  QR_GATEWAY_TOKEN: 'qr-gateway-token-0123456789abcdef',
  QR_GATEWAY_URL: 'http://127.0.0.1:47299',
});

let app: INestApplication;
let c: Container;
let workers: Worker[];
let token: string;
const http = () => request(app.getHttpServer());
const auth = (r: request.Test) => r.set('authorization', `Bearer ${token}`);
const until = async (fn: () => Promise<boolean> | boolean, ms = 8000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timeout waiting for condition');
};
const sent = () => (c.provider.current as MockProvider).sent;

beforeAll(async () => {
  await resetDb();
  const r = new IORedis(REDIS_URL);
  await r.flushdb();
  r.disconnect();
  const { AppModule } = await import('../src/app.module');
  const { CONTAINER } = await import('../src/tokens');
  const { startWorkers } = await import('../../worker/src/workers');
  app = await NestFactory.create(AppModule, { rawBody: true, logger: false });
  await app.init();
  c = app.get(CONTAINER);
  workers = startWorkers(c);
  const u = await c.pool.query(`INSERT INTO users (email, name, password_hash) VALUES ('owner@ordexhaust.test', 'Owner', $1) RETURNING id`, [await bcrypt.hash('correct horse battery', 4)]);
  await c.pool.query(`INSERT INTO user_business_roles (user_id, business_id, role) VALUES ($1, NULL, 'owner')`, [u.rows[0].id]);
  const v = await c.pool.query(`INSERT INTO users (email, name, password_hash) VALUES ('viewer@ordexhaust.test', 'Viewer', $1) RETURNING id`, [await bcrypt.hash('viewer password 1', 4)]);
  await c.pool.query(`INSERT INTO user_business_roles (user_id, business_id, role) VALUES ($1, NULL, 'viewer')`, [v.rows[0].id]);
  await c.pool.query(`INSERT INTO whatsapp_accounts (provider, phone_number_id, status) VALUES ('mock', 'MOCK-PNID', 'connected')`);
});

afterAll(async () => {
  await Promise.all((workers ?? []).map((w) => w.close()));
  await app?.close();
});

describe('API end to end (real Postgres + Redis + BullMQ workers, mock WhatsApp)', () => {
  it('login, then MFA becomes mandatory once enabled', async () => {
    await http().post('/auth/login').send({ email: 'owner@ordexhaust.test', password: 'wrong' }).expect(401);
    token = (await http().post('/auth/login').send({ email: 'owner@ordexhaust.test', password: 'correct horse battery' }).expect(201)).body.token;
    const setup = (await auth(http().post('/auth/mfa/setup')).expect(201)).body;
    await auth(http().post('/auth/mfa/enable')).send({ secret: setup.secret, otp: authenticator.generate(setup.secret) }).expect(201);
    const noOtp = await http().post('/auth/login').send({ email: 'owner@ordexhaust.test', password: 'correct horse battery' }).expect(401);
    expect(noOtp.body.message).toBe('otp_required');
    token = (await http().post('/auth/login').send({ email: 'owner@ordexhaust.test', password: 'correct horse battery', otp: authenticator.generate(setup.secret) }).expect(201)).body.token;
    await http().get('/conversations').expect(401);
  });

  let businessId: string;
  it('creates a business and publishes a catalog', async () => {
    businessId = (await auth(http().post('/businesses')).send({ slug: 'gamis', name: 'Toko Gamis', routingKeywords: ['gamis'] }).expect(201)).body.id;
    const doc = (await auth(http().post(`/businesses/${businessId}/knowledge`)).send({ title: 'Katalog', kind: 'product', format: 'csv', content: 'Produk,Harga\nGamis Hitam L,185000\n' }).expect(201)).body;
    await auth(http().post(`/businesses/${businessId}/knowledge/${doc.documentId}/publish`)).expect(201);
    const hits = (await auth(http().get(`/businesses/${businessId}/knowledge/search`).query({ q: 'gamis hitam' })).expect(200)).body;
    expect(hits[0].content).toContain('185000');
  });

  let convId: string;
  it('BSP webhook: wrong token rejected, valid one flows to an AI reply', async () => {
    const payload = (id: string, text: string) => ({
      object: 'whatsapp_business_account',
      entry: [{ id: 'W', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'MOCK-PNID', display_phone_number: '620' }, contacts: [{ wa_id: '628111122', profile: { name: 'Budi' } }], messages: [{ from: '628111122', id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }],
    });
    await http().post('/webhooks/bsp/nope').send(payload('wamid.X0', 'gamis ready?')).expect(403);
    await http().post('/webhooks/bsp/bsp-secret-token-0123456789abcdef').send(payload('wamid.X1', 'gamis hitam ready?')).expect(200);
    await http().post('/webhooks/bsp/bsp-secret-token-0123456789abcdef').send(payload('wamid.X1', 'gamis hitam ready?')).expect(200); // Meta retry
    await until(() => sent().length === 1);
    const list = (await auth(http().get('/conversations')).expect(200)).body;
    expect(list).toHaveLength(1);
    convId = list[0].id;
    expect(list[0].business_name).toBe('Toko Gamis');
    await new Promise((r) => setTimeout(r, 500));
    expect(sent()).toHaveLength(1); // no duplicate reply for the retried webhook
  });

  it('owner replies from the phone (echo): AI stops, even when the customer writes again', async () => {
    await auth(http().post('/dev/simulate')).send({ kind: 'echo', waId: '628111122', text: 'Halo kak, saya bantu langsung ya' }).expect(201);
    await until(async () => (await c.pool.query(`SELECT state FROM conversations WHERE id = $1`, [convId])).rows[0].state === 'HUMAN_ACTIVE');
    await auth(http().post('/dev/simulate')).send({ kind: 'customer', waId: '628111122', text: 'oke kak, ukuran L ya' }).expect(201);
    await new Promise((r) => setTimeout(r, 1000));
    expect(sent()).toHaveLength(1);
  });

  it('a viewer cannot resume; an owner can Resume & Continue', async () => {
    const viewerToken = (await http().post('/auth/login').send({ email: 'viewer@ordexhaust.test', password: 'viewer password 1' })).body.token;
    await http().post(`/conversations/${convId}/resume`).set('authorization', `Bearer ${viewerToken}`).send({ mode: 'resume_continue' }).expect(403);
    await auth(http().post(`/conversations/${convId}/resume`)).send({ mode: 'resume_continue' }).expect(201);
    await until(() => sent().length === 2);
  });

  it('dashboard reply takes over and is delivered; invalid transitions return 409', async () => {
    await auth(http().post(`/conversations/${convId}/reply`)).send({ text: 'Siap kak, saya kirim detailnya', idempotencyKey: 'abc-12345' }).expect(201);
    await until(() => sent().length === 3);
    expect(sent()[2].text).toBe('Siap kak, saya kirim detailnya');
    const detail = (await auth(http().get(`/conversations/${convId}`)).expect(200)).body;
    expect(detail.conversation.state).toBe('HUMAN_ACTIVE');
    expect(detail.messages.map((m: { source: string }) => m.source)).toEqual(['CUSTOMER', 'AI', 'HUMAN_APP', 'CUSTOMER', 'AI', 'HUMAN_DASHBOARD']);
    await auth(http().post(`/conversations/${convId}/close`)).expect(201);
    await auth(http().post(`/conversations/${convId}/takeover`)).expect(409);
  });

  it('health and admin status', async () => {
    expect((await http().get('/health').expect(200)).body.status).toBe('ok');
    const st = (await auth(http().get('/admin/status')).expect(200)).body;
    expect(st.webhooks.bad_signatures_24h).toBe(1);
  });

  it('uploads Word/PDF/Excel files as drafts and reports the embedding index', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const b64 = (n: string) => readFileSync(join(__dirname, '../../../packages/ai/test/fixtures', n)).toString('base64');
    const docx = (await auth(http().post(`/businesses/${businessId}/knowledge/file`)).send({ title: 'FAQ', kind: 'faq', filename: 'faq.docx', dataBase64: b64('faq.docx') }).expect(201)).body;
    expect(docx.chunks).toBe(2);
    const xlsx = (await auth(http().post(`/businesses/${businessId}/knowledge/file`)).send({ title: 'Katalog XLSX', kind: 'product', filename: 'katalog.xlsx', dataBase64: b64('katalog.xlsx') }).expect(201)).body;
    expect(xlsx.chunks).toBe(3);
    await auth(http().post(`/businesses/${businessId}/knowledge/file`)).send({ title: 'PDF', kind: 'policy', filename: 'kebijakan.pdf', dataBase64: b64('kebijakan.pdf') }).expect(201);
    const bad = await auth(http().post(`/businesses/${businessId}/knowledge/file`)).send({ title: 'Lama', kind: 'product', filename: 'lama.xls', dataBase64: 'eHh4' }).expect(400);
    expect(bad.body.message).toMatch(/\.xlsx/);
    const idx = (await auth(http().get('/admin/embeddings')).expect(200)).body;
    expect(idx).toMatchObject({ current: expect.stringMatching(/^local-hash:/), knowledge: { stale: 0 }, running: false });
  });

  it('changes the password: old password required, new one works, old one stops working', async () => {
    await auth(http().post('/auth/password')).send({ currentPassword: 'wrong', newPassword: 'a brand new password' }).expect(401);
    await auth(http().post('/auth/password')).send({ currentPassword: 'correct horse battery', newPassword: 'short' }).expect(400);
    await auth(http().post('/auth/password')).send({ currentPassword: 'correct horse battery', newPassword: 'a brand new password' }).expect(201);
    expect((await http().post('/auth/login').send({ email: 'owner@ordexhaust.test', password: 'correct horse battery' }).expect(401)).body.message).toBe('wrong email or password');
    // new password accepted (MFA is on, so the next step asks for the code)
    expect((await http().post('/auth/login').send({ email: 'owner@ordexhaust.test', password: 'a brand new password' }).expect(401)).body.message).toBe('otp_required');
  });

  it('settings: owner only, stored encrypted, secrets masked, applied without restart', async () => {
    const viewerToken = (await http().post('/auth/login').send({ email: 'viewer@ordexhaust.test', password: 'viewer password 1' })).body.token;
    await http().get('/admin/settings').set('authorization', `Bearer ${viewerToken}`).expect(403);
    await http().put('/admin/settings').set('authorization', `Bearer ${viewerToken}`).send({ OPENAI_API_KEY: 'sk-test-viewer-0000' }).expect(403);

    const before = (await auth(http().get('/admin/settings')).expect(200)).body;
    expect(before.settings.find((x: { key: string }) => x.key === 'OPENAI_API_KEY').source).toBe(null);
    await auth(http().put('/admin/settings')).send({ ANTHROPIC_MODEL: 'gpt-4' }).expect(400);

    const put = (await auth(http().put('/admin/settings')).send({ OPENAI_API_KEY: 'sk-test-abcdefgh-1234', ANTHROPIC_MODEL: 'claude-haiku-5-5' }).expect(200)).body;
    expect(put.embeddingChanged).toBe(true);
    const key = put.settings.find((x: { key: string }) => x.key === 'OPENAI_API_KEY');
    expect(key).toMatchObject({ source: 'dashboard', display: '…1234' });
    expect(JSON.stringify(put)).not.toContain('sk-test-abcdefgh');
    const row = (await c.pool.query(`SELECT value_enc FROM app_settings WHERE key = 'OPENAI_API_KEY'`)).rows[0];
    expect(row.value_enc).not.toContain('sk-test');
    expect((await auth(http().get('/admin/embeddings')).expect(200)).body.current).toMatch(/^openai:/);
    expect(c.settings.current().ANTHROPIC_MODEL).toBe('claude-haiku-5-5');

    const del = (await auth(http().put('/admin/settings')).send({ OPENAI_API_KEY: null, ANTHROPIC_MODEL: null }).expect(200)).body;
    expect(del.embeddingChanged).toBe(true);
    expect((await auth(http().get('/admin/embeddings')).expect(200)).body.current).toMatch(/^local-hash:/);
    expect((await auth(http().post('/admin/settings/test')).send({ key: 'VOYAGE_API_KEY' }).expect(201)).body).toEqual({ ok: false, message: 'Key belum diisi.' });
  });

  it('whatsapp settings: owner only, incomplete config refused, Cloud API config activates and creates the account', async () => {
    const viewerToken = (await http().post('/auth/login').send({ email: 'viewer@ordexhaust.test', password: 'viewer password 1' })).body.token;
    await http().get('/admin/whatsapp').set('authorization', `Bearer ${viewerToken}`).expect(403);
    const g = (await auth(http().get('/admin/whatsapp')).expect(200)).body;
    expect(g.mode).toBe('mock');
    expect(g.qr.state).toBe('unavailable'); // fake gateway not started yet
    expect((await auth(http().put('/admin/whatsapp/mode')).send({ mode: 'cloud_api' }).expect(400)).body.message).toMatch(/belum lengkap/);
    await auth(http().put('/admin/whatsapp/config')).send({ ANTHROPIC_API_KEY: 'x' }).expect(400); // not a WhatsApp key
    const cfg = (await auth(http().put('/admin/whatsapp/config')).send({ WA_PHONE_NUMBER_ID: '1065403522', WA_ACCESS_TOKEN: 'EAAJB-secret-token-9876' }).expect(200)).body;
    expect(JSON.stringify(cfg)).not.toContain('EAAJB-secret');
    const m = (await auth(http().put('/admin/whatsapp/mode')).send({ mode: 'cloud_api' }).expect(200)).body;
    expect(m.warnings.join(' ')).toMatch(/App Secret/);
    expect(c.provider.name).toBe('cloud_api');
    expect((await c.pool.query(`SELECT provider, status FROM whatsapp_accounts WHERE phone_number_id = '1065403522'`)).rows[0]).toEqual({ provider: 'cloud_api', status: 'active' });
    const tok = (await auth(http().post('/admin/whatsapp/generate-token')).send({ key: 'WA_VERIFY_TOKEN' }).expect(201)).body;
    const verify = tok.settings.find((x: { key: string }) => x.key === 'WA_VERIFY_TOKEN').display as string;
    expect(verify).toMatch(/^[0-9a-f]{48}$/);
    expect((await http().get('/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': verify, 'hub.challenge': 'ch4' }).expect(200)).text).toBe('ch4');
    await auth(http().put('/admin/whatsapp/mode')).send({ mode: 'mock' }).expect(200);
    await auth(http().put('/admin/whatsapp/config')).send({ WA_PHONE_NUMBER_ID: null, WA_ACCESS_TOKEN: null, WA_VERIFY_TOKEN: null }).expect(200);
  });

  it('scan QR mode: gateway events flow in, AI replies go out through the gateway, no 24h window, phone echo takes over', async () => {
    const gwSends: Array<{ to: string; text: string }> = [];
    const gw = createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer qr-gateway-token-0123456789abcdef') return res.writeHead(401).end('{}');
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/send') {
          gwSends.push(JSON.parse(body));
          return res.end(JSON.stringify({ id: `QROUT${gwSends.length}` }));
        }
        res.end(JSON.stringify({ state: 'open', me: '62899000', qr: null, lastError: null }));
      });
    });
    await new Promise<void>((r) => gw.listen(47299, '127.0.0.1', () => r()));
    try {
      expect((await auth(http().get('/admin/whatsapp')).expect(200)).body.qr).toMatchObject({ state: 'open', me: '62899000' });
      await auth(http().put('/admin/whatsapp/mode')).send({ mode: 'qr' }).expect(200);
      expect(c.provider.customerServiceWindow).toBe(false);

      const msg = (id: string, text: string, fromMe = false) =>
        toWebhook({ key: { id, remoteJid: '628222333@s.whatsapp.net', fromMe }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Sari' }, '62899000')!.payload;
      await http().post('/webhooks/qr').send(msg('QRIN0', 'x')).expect(403);
      await http().post('/webhooks/qr').set('authorization', 'Bearer qr-gateway-token-0123456789abcdef').send({ object: 'qr_gateway', event: 'connection', status: 'open', me: '62899000' }).expect(200);
      expect((await c.pool.query(`SELECT display_phone, status FROM whatsapp_accounts WHERE phone_number_id = 'qr'`)).rows[0]).toEqual({ display_phone: '62899000', status: 'active' });

      await http().post('/webhooks/qr').set('authorization', 'Bearer qr-gateway-token-0123456789abcdef').send(msg('QRIN1', 'gamis hitam masih ada?')).expect(200);
      await until(() => gwSends.length === 1);
      expect(gwSends[0].to).toBe('628222333');
      const conv = (await c.pool.query(`SELECT cv.id FROM conversations cv JOIN customers cu ON cu.id = cv.customer_id WHERE cu.wa_id = '628222333'`)).rows[0];

      // Customer wrote 3 days ago: Cloud API would refuse free text, QR mode does not.
      await c.pool.query(`UPDATE conversations SET last_customer_message_at = now() - interval '3 days' WHERE id = $1`, [conv.id]);
      await auth(http().post(`/conversations/${conv.id}/reply`)).send({ text: 'Halo kak, masih ada ya', idempotencyKey: 'qr-late-1' }).expect(201);
      await until(() => gwSends.length === 2);

      await auth(http().post(`/conversations/${conv.id}/resume`)).send({}).expect(201);
      await http().post('/webhooks/qr').set('authorization', 'Bearer qr-gateway-token-0123456789abcdef').send(msg('QRECHO1', 'saya bantu langsung ya kak', true)).expect(200);
      await until(async () => (await c.pool.query(`SELECT state FROM conversations WHERE id = $1`, [conv.id])).rows[0].state === 'HUMAN_ACTIVE');
    } finally {
      await auth(http().put('/admin/whatsapp/mode')).send({ mode: 'mock' });
      await new Promise((r) => gw.close(r));
    }
  });
});
