import { Pool } from '@nusa/db';

/** Read models for the dashboard. */
export class DashboardQueries {
  constructor(private readonly pool: Pool) {}

  async listConversations(f: { businessId?: string; state?: string; search?: string; limit?: number }) {
    return (await this.pool.query(
      `SELECT c.id, c.state, c.state_version, c.unread_count, c.last_message_at, c.active_business_id,
              b.name AS business_name, cu.wa_id, cu.profile_name,
              (SELECT body FROM messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_body
       FROM conversations c JOIN customers cu ON cu.id = c.customer_id LEFT JOIN businesses b ON b.id = c.active_business_id
       WHERE ($1::uuid IS NULL OR c.active_business_id = $1)
         AND ($2::text IS NULL OR c.state = $2)
         AND ($3::text IS NULL OR cu.profile_name ILIKE '%' || $3 || '%' OR cu.wa_id LIKE '%' || $3 || '%')
       ORDER BY c.last_message_at DESC NULLS LAST LIMIT $4`,
      [f.businessId ?? null, f.state ?? null, f.search ?? null, f.limit ?? 50],
    )).rows;
  }

  async getConversation(id: string) {
    const conv = (await this.pool.query(
      `SELECT c.*, cu.wa_id, cu.profile_name, b.name AS business_name FROM conversations c
       JOIN customers cu ON cu.id = c.customer_id LEFT JOIN businesses b ON b.id = c.active_business_id WHERE c.id = $1`,
      [id],
    )).rows[0];
    if (!conv) return null;
    const messages = (await this.pool.query(
      `SELECT id, direction, source, body, type, media, status, provider_message_id, created_at, provider_timestamp
       FROM messages WHERE conversation_id = $1 ORDER BY CASE WHEN source = 'HISTORY' THEN provider_timestamp ELSE created_at END, created_at LIMIT 500`,
      [id],
    )).rows;
    const events = (await this.pool.query(`SELECT type, from_state, to_state, state_version, actor_type, actor_id, payload, created_at FROM conversation_events WHERE conversation_id = $1 ORDER BY id DESC LIMIT 50`, [id])).rows;
    return { conversation: conv, messages, events };
  }

  async stats() {
    return (await this.pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE state <> 'CLOSED')::int AS active,
              count(*) FILTER (WHERE state = 'AI_ACTIVE')::int AS ai_active,
              count(*) FILTER (WHERE state = 'HUMAN_ACTIVE')::int AS human_active,
              count(*) FILTER (WHERE state = 'HANDOFF_REQUIRED')::int AS handoff_required
       FROM conversations`,
    )).rows[0];
  }
}
