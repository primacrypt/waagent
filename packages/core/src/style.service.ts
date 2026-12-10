import { Pool, withTx } from '@ordexhaust/db';
import { EmbeddingProvider, StyleGuide, buildStyleGuide, describeStyleGuide, extractExamples, parseChatExport, toTurns } from '@ordexhaust/ai';
import { toVector } from './knowledge.service';

/**
 * Communication style. Imports only create PENDING examples and a DRAFT profile.
 * Nothing changes the AI's behaviour until the owner approves it.
 */
export class StyleService {
  constructor(private readonly pool: Pool, private readonly embeddings: EmbeddingProvider) {}

  async importChatExport(p: { businessId: string; ownerNames: string[]; raw: string; userId?: string; maxExamples?: number }) {
    const turns = toTurns(parseChatExport(p.raw), p.ownerNames);
    const examples = extractExamples(turns).slice(-(p.maxExamples ?? 500));
    if (!examples.length) throw new Error('no customer/owner pairs found; check the owner name(s) as written in the export');
    const guide = buildStyleGuide(turns.filter((t) => t.author === 'owner').map((t) => t.text));
    const vecs = await this.embeddings.embed(examples.map((e) => e.customerText));
    return withTx(this.pool, async (c) => {
      for (let i = 0; i < examples.length; i++) {
        const e = examples[i];
        await c.query(
          `INSERT INTO style_examples (business_id, category, customer_text, owner_reply, source, embedding, embedding_model) VALUES ($1,$2,$3,$4,'chat_export',$5,$6)`,
          [p.businessId, e.category, e.customerText, e.ownerReply, toVector(vecs[i]), this.embeddings.id],
        );
      }
      const v = await c.query(`SELECT COALESCE(MAX(version),0)+1 AS v FROM style_profiles WHERE business_id = $1`, [p.businessId]);
      const prof = await c.query(`INSERT INTO style_profiles (business_id, version, guide) VALUES ($1,$2,$3) RETURNING id`, [p.businessId, v.rows[0].v, guide]);
      await c.query(`INSERT INTO audit_logs (user_id, business_id, action, data) VALUES ($1,$2,'style.import',$3)`, [p.userId ?? null, p.businessId, { examples: examples.length }]);
      return { examples: examples.length, draftProfileId: prof.rows[0].id as string, guide };
    }, { businessIds: [p.businessId] });
  }

  async reviewExample(businessId: string, exampleId: string, approve: boolean, userId: string) {
    await withTx(this.pool, async (c) => {
      const r = await c.query(`UPDATE style_examples SET status = $3, reviewed_by = $4 WHERE id = $1 AND business_id = $2`, [exampleId, businessId, approve ? 'approved' : 'rejected', userId]);
      if (!r.rowCount) throw new Error('example not found');
      await c.query(`INSERT INTO audit_logs (user_id, business_id, action, target_type, target_id) VALUES ($1,$2,$3,'style_example',$4)`, [userId, businessId, approve ? 'style.example.approve' : 'style.example.reject', exampleId]);
    }, { businessIds: [businessId] });
  }

  async approveProfile(businessId: string, profileId: string, userId: string, edits?: Partial<StyleGuide>) {
    await withTx(this.pool, async (c) => {
      await c.query(`UPDATE style_profiles SET status = 'archived' WHERE business_id = $1 AND status = 'approved'`, [businessId]);
      const r = await c.query(
        `UPDATE style_profiles SET status = 'approved', approved_by = $3, guide = guide || $4::jsonb WHERE id = $1 AND business_id = $2`,
        [profileId, businessId, userId, edits ?? {}],
      );
      if (!r.rowCount) throw new Error('profile not found');
      await c.query(`INSERT INTO audit_logs (user_id, business_id, action, target_type, target_id) VALUES ($1,$2,'style.profile.approve','style_profile',$3)`, [userId, businessId, profileId]);
    }, { businessIds: [businessId] });
  }

  async listProfiles(businessId: string) {
    return withTx(this.pool, async (c) =>
      (await c.query(`SELECT id, version, guide, status, created_at FROM style_profiles WHERE business_id = $1 ORDER BY version DESC LIMIT 20`, [businessId])).rows, { businessIds: [businessId] });
  }

  async listExamples(businessId: string, status?: string) {
    return withTx(this.pool, async (c) =>
      (await c.query(
        `SELECT id, category, customer_text, owner_reply, status, created_at FROM style_examples WHERE business_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC LIMIT 500`,
        [businessId, status ?? null],
      )).rows, { businessIds: [businessId] });
  }

  /** Approved style for prompting: description of the approved profile + nearest approved examples. */
  async forPrompt(businessId: string, customerText: string, k = 4) {
    const [vec] = await this.embeddings.embed([customerText || 'halo'], 'query');
    return withTx(this.pool, async (c) => {
      const prof = await c.query(`SELECT guide FROM style_profiles WHERE business_id = $1 AND status = 'approved' ORDER BY version DESC LIMIT 1`, [businessId]);
      const ex = await c.query(
        `SELECT customer_text, owner_reply FROM style_examples WHERE business_id = $1 AND status = 'approved' AND embedding_model = $4 ORDER BY embedding <=> $2 LIMIT $3`,
        [businessId, toVector(vec), k, this.embeddings.id],
      );
      return {
        description: prof.rowCount ? describeStyleGuide(prof.rows[0].guide) : null,
        examples: ex.rows.map((r) => ({ customerText: r.customer_text, ownerReply: r.owner_reply })),
      };
    }, { businessIds: [businessId] });
  }
}
