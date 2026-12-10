import bcrypt from 'bcryptjs';
import { createPool } from '@ordexhaust/db';

/**
 * Creates the first owner account, the WhatsApp account row and an example business.
 *   SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD (min 12 chars), WHATSAPP_PROVIDER, WA_PHONE_NUMBER_ID, WA_DISPLAY_PHONE
 */
async function main() {
  const email = process.env.SEED_ADMIN_EMAIL;
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password || password.length < 12) throw new Error('set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (>= 12 chars)');
  const pool = createPool();
  const u = await pool.query(
    `INSERT INTO users (email, name, password_hash) VALUES ($1, 'Owner', $2) ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`,
    [email, await bcrypt.hash(password, 12)],
  );
  await pool.query(`INSERT INTO user_business_roles (user_id, business_id, role) VALUES ($1, NULL, 'owner') ON CONFLICT DO NOTHING`, [u.rows[0].id]);
  await pool.query(
    `INSERT INTO whatsapp_accounts (provider, phone_number_id, display_phone, status) VALUES ($1,$2,$3,'pending') ON CONFLICT (phone_number_id) DO NOTHING`,
    [process.env.WHATSAPP_PROVIDER ?? 'mock', process.env.WA_PHONE_NUMBER_ID ?? 'MOCK-PNID', process.env.WA_DISPLAY_PHONE ?? null],
  );
  await pool.query(
    `INSERT INTO businesses (slug, name, routing_keywords, system_prompt) VALUES ('contoh', 'Bisnis Contoh', '{contoh}', 'Toko contoh. Ganti profil ini dari dashboard.') ON CONFLICT (slug) DO NOTHING`,
  );
  console.log(`seeded owner ${email}`);
  await pool.end();
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
