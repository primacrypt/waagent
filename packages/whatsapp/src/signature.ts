import { createHmac, timingSafeEqual } from 'crypto';

/** Meta Cloud API: X-Hub-Signature-256 = "sha256=" + HMAC_SHA256(appSecret, rawBody) */
export function verifyMetaSignature(rawBody: Buffer | string, header: string | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=') || !appSecret) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const got = header.slice('sha256='.length);
  if (got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got, 'hex'), Buffer.from(expected, 'hex'));
}

/** 360dialog forwards Meta payloads without Meta's signature; we authenticate with a secret path/header token. */
export function verifySharedToken(given: string | undefined, expected: string): boolean {
  if (!given || !expected || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
