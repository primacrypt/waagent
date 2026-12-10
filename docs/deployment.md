# Deploy ke VPS (Ubuntu, Docker Compose)

> Untuk install pertama kali, ikuti [install-vps.md](install-vps.md). Halaman ini berisi ringkasan dan langkah menghubungkan WhatsApp lewat BSP.

Target: 4 vCPU / 8 GB. Total limit container sekitar 4,5 CPU dan 5 GB RAM, menyisakan ruang untuk OS.

## 1. Siapkan server

```bash
sudo apt update && sudo apt install -y docker.io docker-compose-v2 certbot git
sudo git clone https://github.com/primacrypt/waagent /opt/ordexhaust && cd /opt/ordexhaust
cp .env.example .env && chmod 600 .env
openssl rand -hex 32   # untuk JWT_SECRET
openssl rand -hex 32   # untuk CREDENTIALS_KEY
openssl rand -hex 24   # untuk WA_WEBHOOK_TOKEN, POSTGRES_OWNER_PASSWORD, APP_DB_PASSWORD
nano .env
```

Ganti `ordexhaust.example.com` di `infra/nginx/ordexhaust.conf` dengan domain Anda, lalu ambil sertifikat:

```bash
sudo certbot certonly --standalone -d domain-anda.com
```

## 2. Jalankan

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml up -d --build
docker compose --env-file .env -f infra/compose/docker-compose.yml run --rm ordexhaust-api node api/dist/seed.js
curl https://domain-anda.com/api/health
```

`ordexhaust-migrate` berjalan otomatis sebelum API dan worker. Login pertama dengan `SEED_ADMIN_EMAIL`, lalu aktifkan MFA lewat `/auth/mfa/setup` dan `/auth/mfa/enable`.

Sebelum BSP dipilih, biarkan `WHATSAPP_PROVIDER=mock`. Dashboard, Training Studio, dan knowledge base sudah bisa dipakai dan diuji lewat `POST /dev/simulate`.

Isi juga `ANTHROPIC_API_KEY` (dari console.anthropic.com) dan, untuk pencarian knowledge base yang baik, `OPENAI_API_KEY` (dari platform.openai.com). Voyage AI bisa dipakai sebagai gantinya dengan `EMBEDDING_PROVIDER=voyage`.

Staging: salin folder ke `/opt/ordexhaust-staging`, pakai `.env` lain, nama project lain (`-p ordexhaust-staging`), dan port/domain lain. Sebaiknya di VPS terpisah.

## 3. Hubungkan WhatsApp lewat BSP (Coexistence)

BSP belum ditentukan. Aplikasi tidak terikat ke satu BSP: pengiriman dan webhook memakai format Meta Cloud API, dan URL serta header auth BSP diatur lewat `.env`.

### Kriteria memilih BSP

- [ ] Mendukung onboarding **Coexistence** (nomor WhatsApp Business app yang sudah ada tetap dipakai di HP).
- [ ] Meneruskan webhook Meta apa adanya, termasuk field `messages`, `smb_message_echoes`, `history`, `smb_app_state_sync`, dan `account_update`. Tanpa `smb_message_echoes`, AI tidak tahu pemilik sudah membalas dari HP.
- [ ] API kirim pesan kompatibel Cloud API (body JSON sama, respons berisi `messages[0].id`). Jika tidak, perlu adapter kecil tambahan di `packages/whatsapp/src/providers.ts`.
- [ ] Bisa mendaftarkan URL webhook sendiri.
- [ ] Biaya bulanan dan per percakapan sesuai, serta dukungan untuk Indonesia.

Alternatif tanpa BSP: `WHATSAPP_PROVIDER=cloud_api` (langsung ke Meta Cloud API lewat Meta App sendiri).

### Checklist sebelum onboarding

- [ ] WhatsApp Business app versi 2.24.17 ke atas, nomor aktif minimal 7 hari (disarankan 30).
- [ ] Matikan Marketing messages, inbox Meta Business Suite, dan Business AI untuk nomor ini.
- [ ] Pemilik paham fitur yang berhenti: grup tidak tersinkron, label, quick reply, pesan sapaan/away, broadcast list baru, pesan sementara, view-once, live location.
- [ ] Server ORDexhaust AI sudah jalan dan webhook siap, karena riwayat chat (sampai sekitar 6 bulan) hanya bisa ditarik sekali dalam 24 jam setelah onboarding.

### Langkah (setelah BSP dipilih)

1. Daftar akun di BSP, pilih onboarding **coexistence** (nomor WhatsApp Business app yang sudah ada).
2. Scan QR dari aplikasi WhatsApp Business di HP pemilik, dan pilih **bagikan riwayat chat**.
3. Ambil API key dan Phone Number ID dari dashboard BSP. Isi `.env`:
   ```
   WHATSAPP_PROVIDER=bsp
   WA_PHONE_NUMBER_ID=...
   WA_DISPLAY_PHONE=62...
   WA_BSP_MESSAGES_URL=<endpoint kirim pesan dari dokumentasi BSP, boleh memakai {phoneNumberId}>
   WA_BSP_AUTH_HEADER=<nama header auth, mis. Authorization>
   WA_BSP_AUTH_VALUE=<nilai header, mis. Bearer xxx>
   WA_WEBHOOK_TOKEN=<openssl rand -hex 24>
   ```
   Lalu `up -d` lagi. (Untuk 360dialog ada preset `WHATSAPP_PROVIDER=360dialog` + `D360_API_KEY`, sebagai contoh.)
4. Daftarkan webhook URL di dashboard BSP: `https://domain-anda.com/api/webhooks/bsp/<WA_WEBHOOK_TOKEN>`. Aktifkan field `messages`, `smb_message_echoes`, `history`, `smb_app_state_sync`, `account_update`.
5. Kirim pesan uji dari nomor lain, cek muncul di dashboard. Balas dari HP, cek percakapan berubah ke "Manusia aktif".

Penting: HP pemilik harus membuka WhatsApp Business minimal sekali tiap 13 hari. Jika tidak, koneksi API putus (`account_update`). Pantau `GET /admin/status`.

## 4. Backup

```bash
sudo crontab -e
15 2 * * * /opt/ordexhaust/infra/backup/backup.sh >> /var/log/ordexhaust-backup.log 2>&1
30 3 * * 0 /opt/ordexhaust/infra/backup/restore-test.sh >> /var/log/ordexhaust-backup.log 2>&1
```

Salin hasil backup ke luar VPS (misalnya `rclone` ke object storage). Backup yang hanya ada di VPS yang sama tidak melindungi dari kerusakan disk.

## 5. Update

```bash
cd /opt/ordexhaust && git pull
docker compose --env-file .env -f infra/compose/docker-compose.yml up -d --build
```
