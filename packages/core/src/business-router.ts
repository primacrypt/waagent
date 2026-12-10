import { PoolClient } from '@ordexhaust/db';

export interface BusinessRow {
  id: string;
  slug: string;
  name: string;
  routing_keywords: string[];
  system_prompt: string;
  policies: Record<string, unknown>;
}

/**
 * Decides which business a conversation is about (all businesses share one number).
 * Order: explicit keyword in the latest customer text > current active business > the only business > unknown.
 */
export async function routeBusiness(c: PoolClient, conversationId: string, currentBusinessId: string | null, latestCustomerText: string) {
  const all = (await c.query<BusinessRow>(`SELECT id, slug, name, routing_keywords, system_prompt, policies FROM businesses WHERE is_active ORDER BY name`)).rows;
  const text = ` ${latestCustomerText.toLowerCase()} `;
  const hits = all.filter((b) => [b.name, b.slug, ...b.routing_keywords].some((k) => k && text.includes(k.toLowerCase())));
  let chosen: BusinessRow | null = null;
  let reason = 'unknown';
  if (hits.length === 1) {
    chosen = hits[0];
    reason = 'keyword';
  } else if (currentBusinessId) {
    chosen = all.find((b) => b.id === currentBusinessId) ?? null;
    reason = 'sticky';
  } else if (all.length === 1) {
    chosen = all[0];
    reason = 'single_business';
  }
  if (chosen && chosen.id !== currentBusinessId) {
    await c.query(`UPDATE conversations SET active_business_id = $2 WHERE id = $1`, [conversationId, chosen.id]);
    await c.query(
      `INSERT INTO conversation_events (conversation_id, type, state_version, actor_type, payload)
       SELECT id, 'BUSINESS_SWITCHED', state_version, 'SYSTEM', $2 FROM conversations WHERE id = $1`,
      [conversationId, { from: currentBusinessId, to: chosen.id, reason }],
    );
  }
  return { business: chosen, all, reason };
}
