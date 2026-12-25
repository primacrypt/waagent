import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import makeWASocket, { Browsers, DisconnectReason, useMultiFileAuthState } from 'baileys';
import type { WASocket, proto } from 'baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { MiniMessage, customerOf, statusName, toStatusWebhook, toWebhook, tsOf } from './map.js';

export type GatewayState = 'idle' | 'connecting' | 'qr' | 'open' | 'logged_out';

export interface GatewayOptions {
  dataDir: string;
  /** Meneruskan event ke API (webhook internal). */
  deliver: (body: unknown) => Promise<void>;
  /** Berapa lama QR ditampilkan sebelum berhenti sendiri bila tidak di-scan. */
  qrMaxMs?: number;
  /** Pesan pelanggan yang lebih tua dari ini (mis. saat server mati) tidak dibalas AI. */
  maxMessageAgeMs?: number;
}

/** Set dengan batas ukuran (yang paling lama dibuang). */
class Bounded<K, V> extends Map<K, V> {
  constructor(private readonly max: number) {
    super();
  }
  override set(k: K, v: V) {
    super.set(k, v);
    if (this.size > this.max) this.delete(this.keys().next().value as K);
    return this;
  }
}

/** Satu koneksi WhatsApp (seperti WhatsApp Web / perangkat tertaut) lewat Baileys. */
export class Gateway {
  state: GatewayState = 'idle';
  qr: string | null = null;
  me: string | null = null;
  lastError: string | null = null;
  private sock: WASocket | null = null;
  private want = false;
  private qrSince = 0;
  private retry = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly sent = new Bounded<string, proto.IMessage>(2000);
  private readonly jids = new Map<string, string>();
  private jidsDirty: NodeJS.Timeout | null = null;
  private readonly log = pino({ level: process.env.BAILEYS_LOG_LEVEL ?? 'warn' });

  constructor(private readonly o: GatewayOptions) {}

  private get authDir() {
    return join(this.o.dataDir, 'auth');
  }
  private get jidFile() {
    return join(this.o.dataDir, 'jids.json');
  }
  hasSession() {
    return existsSync(join(this.authDir, 'creds.json'));
  }

  async init() {
    await mkdir(this.o.dataDir, { recursive: true });
    try {
      for (const [k, v] of Object.entries(JSON.parse(await readFile(this.jidFile, 'utf8')) as Record<string, string>)) this.jids.set(k, v);
    } catch {
      /* belum ada */
    }
    if (this.hasSession()) await this.start(); // sesi lama: sambung lagi otomatis setelah restart
  }

  status() {
    return { state: this.state, qr: this.state === 'qr' ? this.qr : null, me: this.me, lastError: this.lastError, hasSession: this.hasSession() };
  }

  async start() {
    this.want = true;
    this.lastError = null;
    if (this.sock && this.state !== 'logged_out' && this.state !== 'idle') return;
    await this.connect();
  }

  private async connect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.state = 'connecting';
    this.qr = null;
    this.qrSince = 0;
    await mkdir(this.authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    const sock = makeWASocket({
      auth: state,
      logger: this.log,
      browser: Browsers.ubuntu('ORDexhaust AI'),
      markOnlineOnConnect: false,
      // Sinkronisasi awal tetap diizinkan (Baileys butuh untuk peta LID), tapi riwayat lama tidak diteruskan ke inbox.
      syncFullHistory: false,
      // Pesan yang kita kirim sendiri tidak diumumkan lagi sebagai pesan baru, jadi tidak dianggap "pemilik membalas".
      emitOwnEvents: false,
      getMessage: async (key) => (key.id ? this.sent.get(key.id) : undefined),
    });
    this.sock = sock;
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (u) => void this.onConnection(sock, u));
    sock.ev.on('messages.upsert', (e) => void this.onMessages(sock, e.messages as unknown as MiniMessage[]));
    sock.ev.on('messages.update', (updates) => {
      for (const { key, update } of updates) {
        const st = statusName(update.status as number | null | undefined);
        const cust = customerOf(key);
        if (!key.fromMe || !st || !cust || !key.id) continue;
        this.forward(toStatusWebhook(key.id, cust.waId, st, this.me));
      }
    });
  }

  private async onConnection(sock: WASocket, u: Partial<import('baileys').ConnectionState>) {
    if (sock !== this.sock) return; // event dari socket lama
    if (u.qr) {
      if (!this.qrSince) this.qrSince = Date.now();
      if (Date.now() - this.qrSince > (this.o.qrMaxMs ?? 180_000)) {
        this.want = false;
        this.lastError = 'QR kedaluwarsa karena tidak di-scan. Klik "Tampilkan QR" lagi.';
        this.state = 'idle';
        this.qr = null;
        sock.end(undefined);
        return;
      }
      this.state = 'qr';
      this.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
    }
    if (u.connection === 'open') {
      this.retry = 0;
      this.state = 'open';
      this.qr = null;
      this.me = sock.user?.id ? sock.user.id.split('@')[0].split(':')[0] : null;
      this.forward({ object: 'qr_gateway', event: 'connection', status: 'open', me: this.me });
      console.log(`[wa-gateway] terhubung sebagai ${this.me}`);
    }
    if (u.connection === 'close') {
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      this.sock = null;
      if (code === DisconnectReason.loggedOut || code === DisconnectReason.forbidden || code === DisconnectReason.badSession) {
        await rm(this.authDir, { recursive: true, force: true });
        this.state = 'logged_out';
        this.want = false;
        this.lastError =
          code === DisconnectReason.forbidden
            ? 'WhatsApp menolak koneksi (nomor mungkin dibatasi). Sesi dihapus.'
            : 'Perangkat ini dikeluarkan dari WhatsApp (Perangkat tertaut). Scan QR lagi untuk menyambung.';
        this.forward({ object: 'qr_gateway', event: 'connection', status: 'logged_out', me: this.me });
        console.log(`[wa-gateway] logout (${code})`);
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        this.state = 'idle';
        this.want = false;
        this.lastError = 'Sesi ini dibuka di tempat lain. Klik "Sambungkan lagi" bila ingin memakainya di server ini.';
        return;
      }
      if (!this.want) {
        if (this.state !== 'logged_out') this.state = 'idle';
        return;
      }
      // Putus biasa (jaringan, restart setelah scan): sambung lagi dengan jeda yang makin panjang.
      const delay = code === DisconnectReason.restartRequired ? 0 : Math.min(60_000, 1000 * 2 ** this.retry++);
      this.state = 'connecting';
      this.reconnectTimer = setTimeout(() => void this.connect().catch((e) => this.fail(e)), delay);
    }
  }

  private fail(e: unknown) {
    this.lastError = (e as Error).message;
    console.error('[wa-gateway]', this.lastError);
    if (this.want) this.reconnectTimer = setTimeout(() => void this.connect().catch((x) => this.fail(x)), 15_000);
  }

  private async onMessages(sock: WASocket, messages: MiniMessage[]) {
    const maxAge = this.o.maxMessageAgeMs ?? 60 * 60 * 1000;
    for (const m of messages) {
      try {
        if (!m.key?.id || (m.key.fromMe && this.sent.has(m.key.id))) continue;
        if (m.messageTimestamp && Date.now() - tsOf(m.messageTimestamp) * 1000 > maxAge) continue;
        let pn: string | null = null;
        const jid = m.key.remoteJid ?? '';
        if (jid.endsWith('@lid') && !m.key.remoteJidAlt) {
          pn = await sock.signalRepository.lidMapping.getPNForLID(jid).catch(() => null);
        }
        const r = toWebhook(m, this.me, { pnForLid: pn });
        if (!r) continue;
        this.remember(r.customer.waId, r.customer.jid);
        this.forward(r.payload);
      } catch (e) {
        console.error('[wa-gateway] gagal memproses pesan:', (e as Error).message);
      }
    }
  }

  private remember(waId: string, jid: string) {
    if (this.jids.get(waId) === jid) return;
    this.jids.set(waId, jid);
    if (this.jidsDirty) return;
    this.jidsDirty = setTimeout(() => {
      this.jidsDirty = null;
      void writeFile(this.jidFile, JSON.stringify(Object.fromEntries(this.jids))).catch(() => undefined);
    }, 2000);
  }

  // Urutan event dijaga: dikirim satu per satu, dengan percobaan ulang bila API sedang restart.
  private chain: Promise<void> = Promise.resolve();
  private forward(body: unknown) {
    this.chain = this.chain.then(async () => {
      for (let i = 0; i < 8; i++) {
        try {
          await this.o.deliver(body);
          return;
        } catch (e) {
          if (i === 7) console.error('[wa-gateway] event tidak terkirim ke API:', (e as Error).message);
          else await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
        }
      }
    });
  }

  async send(to: string, text: string): Promise<string> {
    if (this.state !== 'open' || !this.sock) throw Object.assign(new Error(`WhatsApp belum terhubung (status: ${this.state})`), { status: 503 });
    const jid = this.jids.get(to) ?? `${to.replace(/\D/g, '')}@s.whatsapp.net`;
    const r = await this.sock.sendMessage(jid, { text });
    const id = r?.key?.id;
    if (!id) throw new Error('WhatsApp tidak mengembalikan id pesan');
    if (r.message) this.sent.set(id, r.message);
    return id;
  }

  async logout() {
    this.want = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const sock = this.sock;
    this.sock = null;
    try {
      if (sock && this.state === 'open') await sock.logout();
      else sock?.end(undefined);
    } catch {
      /* tetap hapus sesi */
    }
    await rm(this.authDir, { recursive: true, force: true });
    this.state = 'idle';
    this.qr = null;
    this.lastError = null;
    this.forward({ object: 'qr_gateway', event: 'connection', status: 'logged_out', me: this.me });
    this.me = null;
  }

  async stop() {
    this.want = false;
    this.sock?.end(undefined);
  }
}
