#!/usr/bin/env bash
# Membuat .env dari .env.example dengan semua secret diisi acak, dan memasang domain di nginx.
# Pemakaian (dari folder repo):  bash infra/scripts/setup-env.sh domain-anda.com email-admin@contoh.com
set -euo pipefail
DOMAIN="${1:?pakai: setup-env.sh <domain> <email-admin>}"
ADMIN_EMAIL="${2:?pakai: setup-env.sh <domain> <email-admin>}"
cd "$(dirname "$0")/../.."

if [ -f .env ]; then
  echo ".env sudah ada. Tidak ditimpa. Hapus dulu jika memang ingin membuat ulang." >&2
  exit 1
fi

OWNER_PW=$(openssl rand -hex 24)
APP_PW=$(openssl rand -hex 24)
ADMIN_PW=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)

cp .env.example .env
chmod 600 .env
set_var() { # set_var KEY VALUE  (nilai hanya hex/alfanumerik/URL, aman untuk sed dengan pemisah |)
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi
}
set_var POSTGRES_OWNER_PASSWORD "$OWNER_PW"
set_var DATABASE_OWNER_URL "postgres://ordexhaust_owner:$OWNER_PW@postgres:5432/ordexhaust"
set_var APP_DB_PASSWORD "$APP_PW"
set_var DATABASE_URL "postgres://ordexhaust_app:$APP_PW@postgres:5432/ordexhaust"
set_var JWT_SECRET "$(openssl rand -hex 32)"
set_var CREDENTIALS_KEY "$(openssl rand -hex 32)"
set_var WA_WEBHOOK_TOKEN "$(openssl rand -hex 24)"
set_var QR_GATEWAY_TOKEN "$(openssl rand -hex 24)"
set_var CORS_ORIGIN "https://$DOMAIN"
set_var SEED_ADMIN_EMAIL "$ADMIN_EMAIL"
set_var SEED_ADMIN_PASSWORD "$ADMIN_PW"

sed -i "s/ordexhaust\.example\.com/$DOMAIN/g" infra/nginx/ordexhaust.conf

echo "Selesai. .env dibuat dan nginx memakai domain $DOMAIN."
echo
echo "  Login dashboard : $ADMIN_EMAIL"
echo "  Password awal   : $ADMIN_PW"
echo
echo "Simpan password ini sekarang. Isi ANTHROPIC_API_KEY dan OPENAI_API_KEY di .env bila sudah punya."
