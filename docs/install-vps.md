# Tutorial install ORDexhaust AI di VPS

Panduan ini untuk VPS Ubuntu yang masih kosong. Semua perintah bisa disalin-tempel apa adanya, kecuali bagian bertanda `<...>` yang harus diganti dengan data Anda.

Waktu yang dibutuhkan sekitar 30–45 menit, sebagian besar menunggu proses build.

## Yang perlu disiapkan

| Kebutuhan | Keterangan |
| --- | --- |
| VPS | Ubuntu 22.04 atau 24.04. Disarankan 4 vCPU / 8 GB RAM. Minimal 2 vCPU / 4 GB (tambahkan swap, lihat langkah 2). |
| Akses | Bisa login SSH sebagai `root` atau user dengan `sudo`. |
| Domain | Satu domain atau subdomain, misalnya `cs.tokoanda.com`. |
| GitHub | Akses ke repo `primacrypt/waagent` (repo private). |
| Email admin | Email untuk login dashboard dan untuk notifikasi sertifikat SSL. |
| Opsional | `ANTHROPIC_API_KEY` (AI balasan) dan `OPENAI_API_KEY` (pencarian knowledge). Boleh diisi belakangan. Tanpa keduanya aplikasi tetap jalan, tetapi AI hanya membalas teks contoh. |

WhatsApp belum perlu disiapkan. Aplikasi berjalan dalam mode uji (`mock`) sampai BSP dipilih.

## Langkah 1. Arahkan domain ke VPS

Di panel DNS domain Anda (Cloudflare, Niagahoster, dsb.), buat record:

| Type | Name | Value |
| --- | --- | --- |
| A | `cs` (atau nama subdomain Anda) | IP publik VPS |

Jika memakai Cloudflare, set ke **DNS only** (awan abu-abu) dulu, supaya sertifikat SSL bisa dibuat.

Cek dari komputer Anda (hasilnya harus IP VPS; bisa perlu beberapa menit):

```bash
ping cs.tokoanda.com
```

## Langkah 2. Login ke VPS dan siapkan dasar

```bash
ssh root@<IP-VPS>
```

Jika login sebagai user biasa, jalankan `sudo -i` agar semua perintah di bawah berjalan sebagai root.

Update sistem dan pasang alat yang dibutuhkan:

```bash
apt update && apt upgrade -y
apt install -y git curl jq certbot ufw
```

Nyalakan firewall (hanya SSH, HTTP, HTTPS yang dibuka):

```bash
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
```

Jika RAM VPS kurang dari 8 GB, tambahkan swap 4 GB agar build tidak gagal:

```bash
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

## Langkah 3. Install Docker

```bash
curl -fsSL https://get.docker.com | sh
docker --version
docker compose version
```

Kedua perintah terakhir harus menampilkan nomor versi.

## Langkah 4. Ambil kode dari GitHub (repo private)

Repo `primacrypt/waagent` bersifat private, jadi VPS perlu kunci akses. Cara paling aman adalah **deploy key**: kunci khusus VPS ini yang hanya bisa membaca satu repo.

Buat kunci di VPS:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/ordexhaust_deploy -N "" -C "vps-ordexhaust"
cat ~/.ssh/ordexhaust_deploy.pub
```

Salin satu baris yang muncul (diawali `ssh-ed25519`). Lalu:

1. Buka https://github.com/primacrypt/waagent/settings/keys
2. Klik **Add deploy key**.
3. Title: `VPS ORDexhaust`. Key: tempel baris tadi.
4. **Jangan** centang "Allow write access". Klik **Add key**.

Kembali ke VPS, beri tahu SSH untuk memakai kunci itu, lalu clone:

```bash
cat >> ~/.ssh/config <<'EOF'
Host github.com
  IdentityFile ~/.ssh/ordexhaust_deploy
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
ssh -o StrictHostKeyChecking=accept-new -T git@github.com
git clone git@github.com:primacrypt/waagent.git /opt/ordexhaust
cd /opt/ordexhaust
```

Perintah `ssh -T` akan menjawab "successfully authenticated, but GitHub does not provide shell access". Itu tandanya berhasil.

## Langkah 5. Buat file konfigurasi `.env`

Skrip ini membuat `.env` dengan semua password dan kunci rahasia diisi acak, lalu memasang domain Anda di konfigurasi nginx:

```bash
cd /opt/ordexhaust
bash infra/scripts/setup-env.sh <domain-anda> <email-admin>
```

Contoh: `bash infra/scripts/setup-env.sh cs.tokoanda.com owner@tokoanda.com`

Skrip menampilkan **password awal dashboard**. Catat sekarang di tempat aman.

Jika sudah punya API key, masukkan sekarang (boleh juga nanti, lihat langkah 11):

```bash
nano .env
```

Cari baris `ANTHROPIC_API_KEY=` dan `OPENAI_API_KEY=`, isi nilainya, simpan dengan `Ctrl+O`, `Enter`, lalu keluar dengan `Ctrl+X`.

File `.env` berisi semua rahasia. Jangan dibagikan dan jangan di-commit ke GitHub.

## Langkah 6. Buat sertifikat SSL (HTTPS)

Ganti `<domain-anda>` dan `<email-admin>`:

```bash
certbot certonly --standalone -d <domain-anda> --agree-tos -m <email-admin> --non-interactive
```

Jika berhasil, muncul "Successfully received certificate".

Sertifikat berlaku 90 hari dan diperpanjang otomatis oleh certbot. Supaya perpanjangan tidak bentrok dengan nginx, pasang dua hook ini:

```bash
printf '#!/bin/sh\ndocker stop ordexhaust-nginx || true\n' > /etc/letsencrypt/renewal-hooks/pre/stop-nginx.sh
printf '#!/bin/sh\ndocker start ordexhaust-nginx || true\n' > /etc/letsencrypt/renewal-hooks/post/start-nginx.sh
chmod +x /etc/letsencrypt/renewal-hooks/pre/stop-nginx.sh /etc/letsencrypt/renewal-hooks/post/start-nginx.sh
```

## Langkah 7. Buat perintah singkat `dc`

Perintah Docker Compose untuk aplikasi ini panjang. Buat singkatan `dc` supaya lebih mudah:

```bash
echo "alias dc='docker compose --env-file /opt/ordexhaust/.env -f /opt/ordexhaust/infra/compose/docker-compose.yml'" >> ~/.bashrc
source ~/.bashrc
```

## Langkah 8. Build dan jalankan aplikasi

```bash
dc up -d --build
```

Build pertama makan waktu sekitar 10–20 menit. Setelah selesai, cek status:

```bash
dc ps
```

Semua container harus berstatus `running` atau `healthy`, kecuali `ordexhaust-migrate` yang memang berhenti sendiri (`exited (0)`) setelah selesai menyiapkan database.

## Langkah 9. Buat akun admin

```bash
dc run --rm ordexhaust-api node api/dist/seed.js
```

Harus muncul `seeded owner <email-admin>`.

## Langkah 10. Cek aplikasi

```bash
curl https://<domain-anda>/api/health
```

Hasil yang benar mengandung `"ok":true`.

Buka `https://<domain-anda>` di browser, lalu login dengan email admin dan password dari langkah 5. Setelah login, ganti password awal itu.

### Coba tanpa WhatsApp

Selama mode `mock`, Anda bisa mensimulasikan pesan pelanggan. Jalankan di VPS (ganti email dan password):

```bash
TOKEN=$(curl -s https://<domain-anda>/api/auth/login -H 'content-type: application/json' \
  -d '{"email":"<email-admin>","password":"<password>"}' | jq -r .token)

curl -s https://<domain-anda>/api/dev/simulate -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"kind":"customer","waId":"6281234567890","text":"halo kak, produk ready?"}'
```

Percakapan baru akan muncul di dashboard, dan AI membalasnya.

### Aktifkan MFA (disarankan untuk admin)

MFA berarti login butuh kode 6 digit dari aplikasi Google Authenticator atau Authy di HP.

```bash
curl -s -X POST https://<domain-anda>/api/auth/mfa/setup -H "authorization: Bearer $TOKEN" | jq
```

Salin nilai `secret`. Di aplikasi Authenticator, pilih **Tambah > Masukkan kunci penyiapan**, lalu tempel secret itu. Kemudian aktifkan dengan kode 6 digit yang tampil di HP:

```bash
curl -s -X POST https://<domain-anda>/api/auth/mfa/enable -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"secret":"<secret>","otp":"<kode-6-digit>"}'
```

Mulai sekarang, login dashboard meminta kode dari aplikasi tersebut.

## Langkah 11. Mengisi atau mengganti API key nanti

```bash
cd /opt/ordexhaust
nano .env
dc up -d --force-recreate ordexhaust-api ordexhaust-message-worker ordexhaust-ai-worker
```

| Variabel | Dari mana |
| --- | --- |
| `ANTHROPIC_API_KEY` | https://console.anthropic.com, menu API Keys |
| `OPENAI_API_KEY` | https://platform.openai.com/api-keys (untuk embedding pencarian knowledge) |
| `EMBEDDING_PROVIDER`, `VOYAGE_API_KEY` | Opsional, jika ingin memakai Voyage AI untuk embedding. Setelah mengganti, buka Training > Indeks pencarian > Index ulang. |
| `WHATSAPP_PROVIDER`, `WA_*` | Setelah BSP dipilih, lihat [deployment.md bagian 3](deployment.md#3-hubungkan-whatsapp-lewat-bsp-coexistence) |

Setelah mengisi nomor WhatsApp asli (`WA_PHONE_NUMBER_ID`), jalankan lagi langkah 9 agar nomor itu terdaftar di database.

## Langkah 12. Backup otomatis

```bash
crontab -e
```

Tambahkan dua baris ini di bagian paling bawah, lalu simpan:

```
15 2 * * * /opt/ordexhaust/infra/backup/backup.sh >> /var/log/ordexhaust-backup.log 2>&1
30 3 * * 0 /opt/ordexhaust/infra/backup/restore-test.sh >> /var/log/ordexhaust-backup.log 2>&1
```

Backup harian tersimpan di `/var/backups/ordexhaust`, dan uji restore berjalan tiap Minggu. Salin juga backup ke luar VPS (misalnya dengan `rclone` ke Google Drive atau object storage), karena backup yang hanya ada di VPS ikut hilang jika disk VPS rusak.

## Update ke versi terbaru

```bash
cd /opt/ordexhaust
git pull
dc up -d --build
```

Migrasi database berjalan otomatis. Jika `git pull` menolak karena `infra/nginx/ordexhaust.conf` berubah (domain Anda), jalankan `git stash && git pull && git stash pop`.

## Jika ada masalah

| Gejala | Perintah cek / solusi |
| --- | --- |
| Melihat log | `dc logs -f --tail=100 ordexhaust-api` (ganti nama container sesuai yang dicek) |
| Database gagal disiapkan | `dc logs ordexhaust-migrate` |
| certbot gagal | Pastikan domain sudah mengarah ke IP VPS (langkah 1) dan port 80 tidak dipakai program lain: `ss -ltnp \| grep ':80 '` |
| `ordexhaust-nginx` terus restart | Biasanya sertifikat belum ada atau domain di nginx salah. Cek `dc logs ordexhaust-nginx`. |
| Build berhenti karena kehabisan memori | Tambahkan swap (langkah 2), lalu ulangi `dc up -d --build`. |
| Lupa password admin | Ganti `SEED_ADMIN_PASSWORD` di `.env` tidak mengubah akun yang sudah ada. Hubungi developer untuk reset. |
| Restart semua | `dc restart` |
| Hentikan semua | `dc down` (data tetap aman di volume Docker) |

Jangan pernah menjalankan `dc down -v`, karena `-v` menghapus seluruh database.
