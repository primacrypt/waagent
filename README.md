# ORDexhaust AI Conversational Agent

Platform AI customer service WhatsApp untuk beberapa bisnis dalam satu nomor, memakai WhatsApp Coexistence lewat BSP (belum ditentukan; adapter generik). AI membalas dengan Claude (Anthropic) dan gaya pemilik bisnis, dan berhenti begitu manusia membalas, baik dari HP maupun dari dashboard.

## Status

| Bagian | Status |
| --- | --- |
| Skema DB + migrasi (Postgres 16, pgvector, Row-Level Security per bisnis) | Selesai |
| State machine percakapan + outbound guard anti balasan ganda | Selesai, teruji |
| Adapter WhatsApp: BSP generik (kompatibel Cloud API), Meta Cloud API langsung, preset 360dialog, mock | Selesai (mock teruji, belum diuji ke nomor asli karena BSP belum dipilih) |
| AI: Anthropic Claude (structured output, prompt caching, fallback saat refusal); embedding OpenAI atau Voyage AI, bisa diganti + index ulang | Selesai (request diuji dengan mock HTTP) |
| Webhook: pesan masuk, `smb_message_echoes`, status, history, kontak, `account_update` | Selesai |
| Sambung WhatsApp dari dashboard: scan QR (wa-gateway), coexistence (Embedded Signup), Cloud API/BSP manual. Lihat [docs/whatsapp.md](docs/whatsapp.md) | Selesai |
| Takeover (HP dan dashboard), Resume, Resume & Continue, Pause, Close | Selesai, teruji |
| Knowledge base: upload PDF, Word (.docx), Excel (.xlsx), CSV, FAQ, teks; versi, publish, rollback, pencarian semantik | Selesai |
| Gaya komunikasi dari export chat WhatsApp (.txt), dengan persetujuan manual | Selesai |
| AI orchestrator + guardrail (harga tidak boleh dikarang, eskalasi, jendela 24 jam) | Selesai |
| API NestJS: login + MFA (TOTP), RBAC per bisnis, audit log, Socket.IO | Selesai |
| Docker Compose, Nginx, backup + uji restore, CI | Selesai (image belum di-build di VPS) |
| Dashboard Next.js: inbox 3 kolom (mobile-first), kontrol takeover/resume, Training Studio | Selesai |
| Ringkasan percakapan otomatis, analytics | Belum |

## Struktur

```
apps/api        NestJS: REST, webhook, Socket.IO
apps/web        Next.js dashboard (inbox, Training Studio)
apps/worker     BullMQ: webhook, ai-reply (debounce), outbound (20 msg/s cap)
packages/domain state machine + outbound guard (tanpa I/O)
packages/db     migrasi SQL, pool, helper transaksi + RLS
packages/whatsapp  provider (BSP generik, Cloud API, 360dialog, mock), parser webhook, verifikasi signature
packages/ai     adapter Claude (Anthropic), embedding OpenAI/Voyage, ekstraksi PDF/DOCX/XLSX, parser export chat, gaya, chunker, prompt, guardrail
packages/core   layanan: percakapan, outbound, knowledge, gaya, AI orchestrator, routing bisnis
packages/runtime   env (zod), antrian, wiring service
infra/          Dockerfile, docker-compose, nginx, backup
```

## Cara kerja anti balasan ganda

1. Setiap pesan manusia (echo dari HP atau balasan dashboard) menaikkan `conversations.state_version` dan membatalkan balasan AI yang belum terkirim.
2. Job AI mencatat versi saat mulai. Hasilnya hanya boleh dikirim jika versi masih sama dan state masih `AI_ACTIVE`.
3. Pengecekan ini dilakukan dua kali di bawah row lock: saat hasil AI disimpan, dan lagi tepat sebelum HTTP ke WhatsApp.
4. Pesan pelanggan beruntun digabung (debounce `AI_DEBOUNCE_MS`), jadi dijawab sekali.
5. Jika kirim timeout (hasil tidak diketahui), pesan tidak dikirim ulang. Webhook status mencocokkannya kemudian.
6. Pesan pelanggan tidak pernah bisa mengaktifkan AI kembali. Hanya user dengan peran `agent` ke atas.

Satu sisa risiko yang tidak bisa nol: echo yang datang ketika HTTP ke WhatsApp sudah berjalan. Kasus ini dicatat sebagai event `AI_SENT_DURING_TAKEOVER` dan terlihat di `GET /admin/status`.

## Menjalankan lokal

Butuh Node 22, pnpm 10, Postgres 16 + pgvector, Redis 7.

```bash
pnpm install
cp .env.example .env   # isi DATABASE_*, JWT_SECRET, CREDENTIALS_KEY, WHATSAPP_PROVIDER=mock
pnpm -r build
DATABASE_OWNER_URL=... node packages/db/dist/migrate-cli.js
SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_PASSWORD='min-12-karakter' node apps/api/dist/seed.js
node apps/api/dist/main.js &     # :4000
node apps/worker/dist/main.js &
cd apps/web && NEXT_PUBLIC_SOCKET_URL=http://localhost:4000 pnpm build && pnpm start   # :3000
```

Uji tanpa HP (mode mock): login, lalu

```bash
curl -X POST localhost:4000/dev/simulate -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"kind":"customer","waId":"6281234567","text":"halo kak, gamis ready?"}'
curl -X POST localhost:4000/dev/simulate -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"kind":"echo","waId":"6281234567","text":"saya bantu langsung ya kak"}'   # = pemilik membalas dari HP
```

Tanpa `ANTHROPIC_API_KEY`, AI memakai balasan stub. Tanpa `OPENAI_API_KEY` (atau `VOYAGE_API_KEY`), pencarian knowledge memakai embedding lokal. Keduanya hanya untuk uji.

## AI

- Model: `ANTHROPIC_MODEL` (default `claude-opus-5-5`; bisa `claude-sonnet-5-5` atau `claude-haiku-5-5` untuk biaya lebih rendah). Kedalaman berpikir: `ANTHROPIC_EFFORT` (default `low`, cukup untuk chat CS).
- Keputusan AI (reply / handoff / ask_business / no_reply) dibatasi JSON schema (structured output).
- Bagian prompt yang stabil per bisnis (profil, kebijakan, gaya, aturan) di-cache. Pengetahuan, contoh, dan riwayat chat dikirim terpisah sebagai data tidak tepercaya.
- Fallback di server Anthropic aktif (`server-side-fallback`): jika model menolak, permintaan diulang otomatis ke model cadangan. Jika tetap ditolak, percakapan diserahkan ke admin. Matikan dengan `ANTHROPIC_FALLBACKS=off`.
- Embedding (Anthropic tidak menyediakan API embedding): `EMBEDDING_PROVIDER=openai` (default, `text-embedding-3-small`) atau `voyage` (`voyage-4`). Semua provider memakai 1024 dimensi, jadi bisa diganti kapan saja tanpa migrasi database.
- Setiap vektor menyimpan nama modelnya. Setelah provider/model diganti, pencarian hanya memakai vektor model baru, jadi jalankan index ulang: tombol di Training > Indeks pencarian, atau `node api/dist/reindex.js` di container API. Index ulang hanya memproses baris yang belum memakai model aktif, dan aman diulang.

## Tes

```bash
createdb ordexhaust_test   # owner: postgres/postgres di localhost, atau set TEST_DATABASE_OWNER_URL
pnpm test            # 65 tes: unit, race takeover, isolasi RLS, e2e API + worker
```

## API ringkas

| Method | Path | Peran minimal |
| --- | --- | --- |
| POST | `/auth/login` (email, password, otp) | publik |
| POST | `/auth/mfa/setup`, `/auth/mfa/enable` | login |
| GET | `/conversations`, `/conversations/stats`, `/conversations/:id` | viewer |
| POST | `/conversations/:id/takeover`, `/resume` (`mode: reply/resume_continue`), `/pause`, `/close`, `/reply`, `/business` | agent |
| GET/POST | `/businesses` | admin untuk membuat |
| POST | `/businesses/:id/knowledge` (title, kind, format csv/faq/text, content) | admin |
| POST | `/businesses/:id/knowledge/file` (title, kind, filename, dataBase64; PDF/DOCX/XLSX/CSV/TXT, maks 15 MB) | admin |
| GET / POST | `/admin/embeddings`, `/admin/embeddings/reindex` | admin / owner |
| POST | `/businesses/:id/knowledge/:docId/publish` (juga untuk rollback) | owner |
| GET | `/businesses/:id/knowledge/search?q=` | viewer |
| POST | `/businesses/:id/style/import` (ownerNames, raw export .txt) | admin |
| POST | `/businesses/:id/style/examples/:exampleId/review`, `/style/profiles/:profileId/approve` | owner |
| POST | `/webhooks/bsp/:token` (BSP mana pun), `/webhooks/whatsapp` (Meta langsung) | token/signature |
| GET | `/health`, `/admin/status`, `/admin/audit` | publik / admin |

Event real-time (Socket.IO, `auth: { token }`): `conversation.state`, `message.new`, `message.status`, `account.alert`.

Install di VPS langkah demi langkah: [docs/install-vps.md](docs/install-vps.md). Detail BSP dan operasional: [docs/deployment.md](docs/deployment.md).
