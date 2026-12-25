import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  CREDENTIALS_KEY: z.string().length(64, 'CREDENTIALS_KEY must be 32 bytes hex').optional(),
  WHATSAPP_PROVIDER: z.enum(['mock', 'bsp', '360dialog', 'cloud_api', 'qr']).default('mock'),
  WA_PHONE_NUMBER_ID: z.string().default('MOCK-PNID'),
  WA_APP_SECRET: z.string().optional(), // Meta app secret, for X-Hub-Signature-256
  WA_VERIFY_TOKEN: z.string().optional(), // Meta webhook verification (hub.verify_token)
  WA_WEBHOOK_TOKEN: z.string().min(24, 'WA_WEBHOOK_TOKEN must be at least 24 characters').optional(), // secret path token for BSP webhooks
  // Mode scan QR: alamat dan token rahasia layanan wa-gateway (jaringan internal Docker)
  QR_GATEWAY_URL: z.string().url().default('http://ordexhaust-wa-gateway:4200'),
  QR_GATEWAY_TOKEN: z.string().min(24, 'QR_GATEWAY_TOKEN must be at least 24 characters').optional(),
  AI_DEBOUNCE_MS: z.coerce.number().int().min(0).default(5000),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  PORT: z.coerce.number().default(4000),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(src = process.env): Env {
  // Docker env_file passes `KEY=` as an empty string; treat it as "not set" so defaults apply.
  const cleaned = Object.fromEntries(Object.entries(src).filter(([, v]) => v !== undefined && v !== ''));
  const r = schema.safeParse(cleaned);
  if (!r.success) {
    throw new Error('Invalid environment:\n' + r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  }
  if (r.data.NODE_ENV === 'production' && r.data.WHATSAPP_PROVIDER !== 'mock') {
    if (r.data.WHATSAPP_PROVIDER === 'cloud_api' && !r.data.WA_APP_SECRET) throw new Error('WA_APP_SECRET required in production');
    if (r.data.WHATSAPP_PROVIDER === 'qr' && !r.data.QR_GATEWAY_TOKEN) throw new Error('QR_GATEWAY_TOKEN required in production');
    if (['bsp', '360dialog'].includes(r.data.WHATSAPP_PROVIDER) && !r.data.WA_WEBHOOK_TOKEN) throw new Error('WA_WEBHOOK_TOKEN required in production');
  }
  return r.data;
}
