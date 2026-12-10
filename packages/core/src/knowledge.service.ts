import { Pool, withTx } from '@ordexhaust/db';
import { EmbeddingProvider, chunkCsv, chunkFaq, chunkText, chunksFromFile, Chunk, UploadKind } from '@ordexhaust/ai';

export const toVector = (v: number[]) => `[${v.join(',')}]`;

export interface IngestInput {
  businessId: string;
  title: string;
  kind: 'faq' | 'product' | 'policy' | 'general';
  format: 'text' | 'csv' | 'faq';
  content: string;
  filename?: string;
  userId?: string;
}

export class KnowledgeService {
  constructor(private readonly pool: Pool, private readonly embeddings: EmbeddingProvider) {}

  /** Parse + chunk + embed into a new DRAFT version. Nothing is used by the AI until published. */
  async ingest(i: IngestInput) {
    const chunks: Chunk[] = i.format === 'csv' ? chunkCsv(i.content) : i.format === 'faq' ? chunkFaq(i.content) : chunkText(i.content);
    return this.ingestChunks(i, chunks);
  }

  /** Uploaded file (PDF, DOCX, XLSX, CSV, TXT) -> text/rows -> same draft flow as ingest(). */
  async ingestFile(i: { businessId: string; title: string; kind: UploadKind; filename: string; data: Buffer; userId?: string }) {
    const chunks = await chunksFromFile(i.filename, i.data, i.kind);
    return this.ingestChunks(i, chunks);
  }

  private async ingestChunks(i: { businessId: string; title: string; kind: string; filename?: string; userId?: string }, chunks: Chunk[]) {
    if (!chunks.length) throw new Error('document has no content');
    const vectors: number[][] = [];
    for (let k = 0; k < chunks.length; k += 64) vectors.push(...(await this.embeddings.embed(chunks.slice(k, k + 64).map((c) => `${i.title}\n${c.content}`))));
    return withTx(this.pool, async (c) => {
      const v = await c.query(`SELECT COALESCE(MAX(version),0)+1 AS v FROM knowledge_documents WHERE business_id = $1 AND title = $2`, [i.businessId, i.title]);
      const doc = await c.query(
        `INSERT INTO knowledge_documents (business_id, title, kind, source_filename, version) VALUES ($1,$2,$3,$4,$5) RETURNING id, version`,
        [i.businessId, i.title, i.kind, i.filename ?? null, v.rows[0].v],
      );
      const docId = doc.rows[0].id;
      for (let k = 0; k < chunks.length; k++) {
        await c.query(`INSERT INTO knowledge_chunks (document_id, business_id, ordinal, content, metadata, embedding, embedding_model) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
          docId,
          i.businessId,
          k,
          chunks[k].content,
          chunks[k].metadata,
          toVector(vectors[k]),
          this.embeddings.id,
        ]);
      }
      await c.query(`INSERT INTO audit_logs (user_id, business_id, action, target_type, target_id, data) VALUES ($1,$2,'knowledge.ingest','knowledge_document',$3,$4)`, [
        i.userId ?? null,
        i.businessId,
        docId,
        { title: i.title, chunks: chunks.length },
      ]);
      return { documentId: docId as string, version: Number(doc.rows[0].version), chunks: chunks.length };
    }, { businessIds: [i.businessId] });
  }

  /** Publish one version; any other published version of the same title is archived (rollback = publish an older one). */
  async publish(businessId: string, documentId: string, userId?: string) {
    return withTx(this.pool, async (c) => {
      const d = await c.query(`SELECT title FROM knowledge_documents WHERE id = $1 AND business_id = $2`, [documentId, businessId]);
      if (!d.rowCount) throw new Error('document not found');
      await c.query(`UPDATE knowledge_documents SET status = 'archived' WHERE business_id = $1 AND title = $2 AND status = 'published' AND id <> $3`, [businessId, d.rows[0].title, documentId]);
      await c.query(`UPDATE knowledge_documents SET status = 'published', approved_by = $2 WHERE id = $1`, [documentId, userId ?? null]);
      await c.query(`INSERT INTO audit_logs (user_id, business_id, action, target_type, target_id) VALUES ($1,$2,'knowledge.publish','knowledge_document',$3)`, [userId ?? null, businessId, documentId]);
    }, { businessIds: [businessId] });
  }

  async list(businessId: string) {
    return withTx(this.pool, async (c) =>
      (await c.query(
        `SELECT d.id, d.title, d.kind, d.version, d.status, d.created_at, count(k.id)::int AS chunks
         FROM knowledge_documents d LEFT JOIN knowledge_chunks k ON k.document_id = d.id
         WHERE d.business_id = $1 GROUP BY d.id ORDER BY d.title, d.version DESC`,
        [businessId],
      )).rows, { businessIds: [businessId] });
  }

  /**
   * Semantic search restricted to ONE business, twice over: the explicit WHERE and
   * Row-Level Security (the transaction can only see rows of businessId).
   */
  async search(businessId: string, query: string, k = 5): Promise<Array<{ id: string; content: string; score: number; title: string }>> {
    const [vec] = await this.embeddings.embed([query], 'query');
    return withTx(this.pool, async (c) =>
      (await c.query(
        `SELECT k.id, k.content, d.title, 1 - (k.embedding <=> $1) AS score
         FROM knowledge_chunks k JOIN knowledge_documents d ON d.id = k.document_id
         WHERE k.business_id = $2 AND d.status = 'published' AND k.embedding_model = $4
         ORDER BY k.embedding <=> $1 LIMIT $3`,
        [toVector(vec), businessId, k, this.embeddings.id],
      )).rows.map((r) => ({ ...r, score: Number(r.score) })), { businessIds: [businessId] });
  }
}
