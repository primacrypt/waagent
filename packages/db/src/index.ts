import { Pool, PoolClient, PoolConfig } from 'pg';
export { migrate } from './migrate';
export type { Pool, PoolClient } from 'pg';

export function createPool(connectionString = process.env.DATABASE_URL, extra: PoolConfig = {}): Pool {
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  return new Pool({ connectionString, max: 10, ...extra });
}

export interface TxScope {
  /** businesses this transaction may read through RLS-protected tables */
  businessIds?: string[];
  /** 'system' bypasses business RLS; never use it for AI retrieval */
  scope?: 'system' | 'business';
}

/** Run fn in a transaction. RLS scope is applied with SET LOCAL so it never leaks to other pool users. */
export async function withTx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>, s: TxScope = {}): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.scope', $1, true), set_config('app.business_ids', $2, true)`, [
      s.scope ?? 'business',
      (s.businessIds ?? []).join(','),
    ]);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
