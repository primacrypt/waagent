import { Client } from 'pg';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

/**
 * Applies pending migrations as the schema owner, then (re)grants DML to the
 * application role. The app role is not the table owner, so RLS applies to it.
 */
export async function migrate(ownerUrl: string, appRole = process.env.APP_DB_ROLE ?? 'ordexhaust_app', appPassword = process.env.APP_DB_PASSWORD) {
  const c = new Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await c.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const applied: string[] = [];
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
      await c.query('BEGIN');
      try {
        await c.query(sql);
        await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
        await c.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await c.query('ROLLBACK');
        throw new Error(`migration ${f} failed: ${(e as Error).message}`);
      }
    }
    if (!/^[a-z_][a-z0-9_]*$/.test(appRole)) throw new Error('invalid APP_DB_ROLE');
    const exists = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [appRole]);
    if (exists.rowCount === 0) {
      if (!appPassword) throw new Error(`role ${appRole} missing and APP_DB_PASSWORD not set`);
      await c.query(`CREATE ROLE ${appRole} LOGIN PASSWORD ${c.escapeLiteral(appPassword)} NOSUPERUSER NOBYPASSRLS`);
    }
    await c.query(`GRANT USAGE ON SCHEMA public TO ${appRole}`);
    await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${appRole}`);
    await c.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${appRole}`);
    return applied;
  } finally {
    await c.end();
  }
}
