# Menyambungkan WhatsApp

Semua cara diatur dari dashboard, menu **WhatsApp**. Pengaturan di sana menimpa nilai di `.env` dan berlaku tanpa restart.

| Cara | Resmi? | Butuh HTTPS/domain | Nomor tetap di HP | Catatan |
| --- | --- | --- | --- | --- |
| **Scan QR** (`qr`) | Tidak | Tidak | Ya (jadi "Perangkat tertaut") | Paling cepat. Risiko nomor dibatasi/diblokir. Tanpa template, tanpa jendela 24 jam. |
| **Coexistence** (`cloud_api`) | Ya | Ya | Ya (aplikasi WhatsApp Business) | Lewat Embedded Signup. Butuh status Tech Provider, atau pakai BSP yang mendukung coexistence. |
| **Cloud API / BSP manual** (`cloud_api`, `bsp`, `360dialog`) | Ya | Ya | Tergantung | Untuk nomor yang didaftarkan sendiri di Meta atau lewat BSP. |

Begitu pemilik membalas dari HP (mode QR maupun coexistence), percakapan pindah ke **manusia** dan AI berhenti.

## Scan QR

1. Pastikan `QR_GATEWAY_TOKEN` ada di `.env` (minimal 24 karakter; `infra/scripts/setup-env.sh` membuatnya). Container `ordexhaust-wa-gateway` memakainya.
2. Dashboard > WhatsApp > **Scan QR** > **Tampilkan QR**.
3. Di HP: WhatsApp > Perangkat tertaut > Tautkan perangkat, lalu scan.

Sesi disimpan di volume Docker `wagateway`, jadi tetap tersambung setelah restart. **Putuskan** mengeluarkan server dari Perangkat tertaut dan menghapus sesi.
Pesan yang masuk saat server mati lebih dari 1 jam tidak dibalas AI. Grup, status, dan reaksi diabaikan.

Gateway memakai [Baileys](https://baileys.wiki). Cara ini tidak resmi dan melanggar ketentuan WhatsApp, jadi pakai dengan risiko sendiri.

## Coexistence (Embedded Signup)

Syarat dari Meta: aplikasi Meta berstatus Solution Partner/Tech Provider, WhatsApp Business app versi 2.24.17 ke atas, dashboard dan webhook diakses lewat **HTTPS dengan domain**.

1. Di App Dashboard Meta: buat konfigurasi *Facebook Login for Business* (variasi Embedded Signup, produk Cloud API), lalu tambahkan domain dashboard ke *Allowed domains*.
2. Dashboard > WhatsApp > **Coexistence**: isi Meta App ID, Configuration ID, dan App Secret.
3. Buat verify token, lalu daftarkan Callback URL `https://<domain>/wa/api/webhooks/whatsapp` di WhatsApp > Configuration. Aktifkan field `messages`, `smb_message_echoes`, `history`, `smb_app_state_sync`, dan `account_update`.
4. Klik **Hubungkan WhatsApp Business**, lalu scan QR dari aplikasi WhatsApp Business. Server akan menukar kode, mendaftarkan webhook WABA, pindah ke mode `cloud_api`, lalu meminta sinkronisasi kontak dan riwayat chat (hanya bisa sekali, dalam 24 jam).

Tanpa status Tech Provider: hubungkan nomor lewat BSP yang mendukung coexistence, lalu isi tab **Cloud API / BSP manual** dengan mode `bsp`.
