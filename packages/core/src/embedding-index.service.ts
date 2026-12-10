import { Pool, withTx } from '@ordexhaust/db';
import { EmbeddingProvider } from '@ordexhaust/ai';
import { toVector } from './knowledge.service';

export interface EmbeddingIndexStatus {
  current: string;
  knowledge: { total: number; stale: number };
  styleExamples: { total: number; stale: number };
  running: boolean;
}

// The text each vector was built from at ingest time (knowledge: "title\ncontent").
const TABLES = {
  knowledge: {
    table: 'knowledge_chunks',
    select: `SELECT k.id, d.title || E'\\n' || k.content AS t FROM knowledge_chunks k JOIN knowledge_documents d ON d.id = k.document_id
             WHERE k.embedding_model IS DISTINCT FROM $1 ORDER BY k.id LIMIT $2`,
  },
  styleExamples: {
    table: 'style_examples',
    select: `SELECT id, customer_text AS t FROM style_examples WHERE embedding_model IS DISTINCT FROM $1 ORDER BY id LIMIT $2`,
  },
} as const;

/**
 * Vectors from different embedding models cannot be compared. After EMBEDDING_PROVIDER or the
 * model changes, search ignores old vectors until they are re-embedded here.
 * Runs as a trusted system task (not AI retrieval), so it uses the 'system' RLS scope.
 */
export class EmbeddingIndexService {
  private running = false;
  constructor(private readonly pool: Pool, private readonly embeddings: EmbeddingProvider) {}

  async status(): Promise<EmbeddingIndexStatus> {
    const count = async (table: string) =>
      withTx(this.pool, async (c) => {
        const r = await c.query(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE embedding_model IS DISTINCT FROM $1)::int AS stale FROM ${table}`,
          [this.embeddings.id],
        );
        return r.rows[0] as { total: number; stale: number };
      }, { scope: 'system' });
    return {
      current: this.embeddings.id,
      knowledge: await count(TABLES.knowledge.table),
      styleExamples: await count(TABLES.styleExamples.table),
      running: this.running,
    };
  }

  /** Re-embeds every row whose vector came from another model. Safe to re-run; resumes where it stopped. */
  async reindex(opts: { batchSize?: number; userId?: string; onProgress?: (done: number) => void } = {}) {
    if (this.running) throw new Error('re-index is already running');
    this.running = true;
    const batch = opts.batchSize ?? 64;
    let done = 0;
    try {
      for (const { table, select } of Object.values(TABLES)) {
        for (;;) {
          const rows = await withTx(this.pool, async (c) =>
            (await c.query(select, [this.embeddings.id, batch])).rows as Array<{ id: string; t: string }>,
            { scope: 'system' });
          if (!rows.length) break;
          const vecs = await this.embeddings.embed(rows.map((r) => r.t), 'document');
          await withTx(this.pool, async (c) => {
            for (let i = 0; i < rows.length; i++) {
              await c.query(`UPDATE ${table} SET embedding = $2, embedding_model = $3 WHERE id = $1`, [rows[i].id, toVector(vecs[i]), this.embeddings.id]);
            }
          }, { scope: 'system' });
          done += rows.length;
          opts.onProgress?.(done);
        }
      }
      await this.pool.query(`INSERT INTO audit_logs (user_id, action, data) VALUES ($1, 'embeddings.reindex', $2)`, [opts.userId ?? null, { model: this.embeddings.id, rows: done }]);
      return { reindexed: done, model: this.embeddings.id };
    } finally {
      this.running = false;
    }
  }
}
