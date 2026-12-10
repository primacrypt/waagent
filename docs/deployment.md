# Deploy ke VPS (Ubuntu, Docker Compose)

Target: 4 vCPU / 8 GB. Total limit container sekitar 4,5 CPU dan 5 GB RAM, menyisakan ruang untuk OS.

## 1. Siapkan server

```bash
sudo apt update && sudo apt install -y docker.io docker-compose-v2 certbot git
sudo git clone https://github.com/primacrypt/waagent /opt/nusa && cd /opt/nusa
cp .env.example .env && chmod 600 .env
openssl rand -hex 32   # untuk JWT_SECRET
openssl rand -hex 32   # untuk CREDENTIALS_KEY
openssl rand -hex 24   # untuk D360_WEBHOOK_TOKEN, POSTGRES_OWNER_PASSWORD, APP_DB_PASSWORD
nano .env
```

Ganti `nusa.example.com` di `infra/nginx/nusa.conf` dengan domain Anda, lalu ambil sertifikat:

```bash
sudo certbot certonly --standalone -d domain-anda.com
```

## 2. Jalankan

```bash
docker compose --env-file .env -f infra/compose/docker-compose.yml up -d --build
docker compose --env-file .env -f infra/compose/docker-compose.yml run --rm nusa-api node api/dist/seed.js
curl https://domain-anda.com/api/health
```

`nusa-migrate` berjalan otomatis sebelum API dan worker. Login pertama dengan `SEED_ADMIN_EMAIL`, lalu aktifkan MFA lewat `/auth/mfa/setup` dan `/auth/mfa/enable`.

Staging: salin folder ke `/opt/nusa-staging`, pakai `.env` lain, nama project lain (`-p nusa-staging`), dan port/domain lain. Sebaiknya di VPS terpisah.

## 3. Hubungkan WhatsApp lewat 360dialog (Coexistence)

Checklist sebelum onboarding:

- [ ] WhatsApp Business app versi 2.24.17 ke atas, nomor aktif minimal 7 hari (disarankan 30).
- [ ] Matikan Marketing messages, inbox Meta Business Suite, dan Business AI untuk nomor ini.
- [ ] Pemilik paham fitur yang berhenti: grup tidak tersinkron, label, quick reply, pesan sapaan/away, broadcast list baru, pesan sementara, view-once, live location.
- [ ] Server NUSA AI sudah jalan dan webhook siap, karena riwayat chat (sampai sekitar 6 bulan) hanya bisa ditarik sekali dalam 24 jam setelah onboarding.

Langkah:

1. Daftar akun 360dialog, pilih onboarding dengan opsi **coexistence** (memakai nomor WhatsApp Business app yang sudah ada).
2. Scan QR dari aplikasi WhatsApp Business di HP pemilik, dan pilih **bagikan riwayat chat**.
3. Buat API key di dashboard 360dialog, isi `D360_API_KEY`, `WA_PHONE_NUMBER_ID`, `WA_DISPLAY_PHONE` di `.env`, lalu `up -d` lagi.
4. Daftarkan webhook URL: `https://domain-anda.com/api/webhooks/360dialog/<D360_WEBHOOK_TOKEN>`. Aktifkan field `messages`, `smb_message_echoes`, `history`, `smb_app_state_sync`, `account_update`.
5. Kirim pesan uji dari nomor lain, cek muncul di `GET /conversations`. Balas dari HP, cek percakapan berubah ke `HUMAN_ACTIVE`.

Penting: HP pemilik harus membuka WhatsApp Business minimal sekali tiap 13 hari. Jika tidak, koneksi API putus (`account_update`). Pantau `GET /admin/status`.

## 4. Backup

```bash
sudo crontab -e
15 2 * * * /opt/nusa/infra/backup/backup.sh >> /var/log/nusa-backup.log 2>&1
30 3 * * 0 /opt/nusa/infra/backup/restore-test.sh >> /var/log/nusa-backup.log 2>&1
```

Salin hasil backup ke luar VPS (misalnya `rclone` ke object storage). Backup yang hanya ada di VPS yang sama tidak melindungi dari kerusakan disk.

## 5. Update

```bash
cd /opt/nusa && git pull
docker compose --env-file .env -f infra/compose/docker-compose.yml up -d --build
```
