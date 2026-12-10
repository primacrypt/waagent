import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/** AES-256-GCM for secrets at rest (MFA secrets, provider tokens). Format: iv.tag.ciphertext (base64url). */
export function encryptSecret(plain: string, keyHex: string | undefined): string {
  if (!keyHex) throw new Error('CREDENTIALS_KEY is not set');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}

export function decryptSecret(blob: string, keyHex: string | undefined): string {
  if (!keyHex) throw new Error('CREDENTIALS_KEY is not set');
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}
