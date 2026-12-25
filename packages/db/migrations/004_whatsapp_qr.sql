-- Mode scan QR (wa-gateway) dan coexistence lewat Embedded Signup.
ALTER TABLE whatsapp_accounts DROP CONSTRAINT IF EXISTS whatsapp_accounts_provider_check;
ALTER TABLE whatsapp_accounts ADD CONSTRAINT whatsapp_accounts_provider_check
  CHECK (provider IN ('cloud_api','bsp','360dialog','qr','mock'));
