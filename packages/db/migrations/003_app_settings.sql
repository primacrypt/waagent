-- Pengaturan aplikasi yang diisi dari dashboard (mis. API key AI). Nilai disimpan terenkripsi
-- (AES-256-GCM dengan CREDENTIALS_KEY). Nilai di sini menimpa nilai yang sama di .env.
CREATE TABLE app_settings (
  key text PRIMARY KEY,
  value_enc text NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
