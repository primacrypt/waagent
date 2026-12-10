import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { withTx } from '@ordexhaust/db';
import { harness, Harness, msg, PNID } from './helpers';

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.pool.end();
});

const CATALOG_A = 'Produk,Harga,Stok\nGamis Hitam L,185000,12\nKhimar Navy,75000,0\n';
const CATALOG_B = 'Produk,Harga,Stok\nKopi Arabika Gayo 250g,95000,30\nGamis Kopi Edition,999000,1\n';

async function seedKnowledge() {
  const a = await h.knowledge.ingest({ businessId: h.businessA, title: 'Katalog', kind: 'product', format: 'csv', content: CATALOG_A });
  const b = await h.knowledge.ingest({ businessId: h.businessB, title: 'Katalog', kind: 'product', format: 'csv', content: CATALOG_B });
  return { a, b };
}

describe('knowledge base', () => {
  it('drafts are invisible to retrieval until published; rollback by publishing an older version', async () => {
    const { a } = await seedKnowledge();
    expect(await h.knowledge.search(h.businessA, 'gamis hitam')).toHaveLength(0);
    await h.knowledge.publish(h.businessA, a.documentId, h.userId);
    const hits = await h.knowledge.search(h.businessA, 'gamis hitam harga');
    expect(hits[0].content).toContain('Gamis Hitam L');

    const v2 = await h.knowledge.ingest({ businessId: h.businessA, title: 'Katalog', kind: 'product', format: 'csv', content: 'Produk,Harga\nGamis Hitam L,199000\n' });
    expect(v2.version).toBe(2);
    await h.knowledge.publish(h.businessA, v2.documentId, h.userId);
    expect((await h.knowledge.search(h.businessA, 'gamis hitam'))[0].content).toContain('199000');
    await h.knowledge.publish(h.businessA, a.documentId, h.userId); // rollback
    expect((await h.knowledge.search(h.businessA, 'gamis hitam'))[0].content).toContain('185000');
  });

  it('retrieval never returns another business, even for a query naming its products', async () => {
    const { a, b } = await seedKnowledge();
    await h.knowledge.publish(h.businessA, a.documentId);
    await h.knowledge.publish(h.businessB, b.documentId);
    const hits = await h.knowledge.search(h.businessA, 'Gamis Kopi Edition kopi arabika gayo', 10);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((x) => !/Kopi/.test(x.content))).toBe(true);
  });

  it('Row-Level Security blocks cross-business reads even without a WHERE clause', async () => {
    await seedKnowledge();
    const rows = await withTx(h.pool, async (c) => (await c.query(`SELECT business_id FROM knowledge_chunks`)).rows, { businessIds: [h.businessA] });
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.business_id === h.businessA)).toBe(true);
    const none = await withTx(h.pool, async (c) => (await c.query(`SELECT 1 FROM knowledge_chunks`)).rows);
    expect(none).toHaveLength(0);
    await expect(
      withTx(h.pool, (c) => c.query(`INSERT INTO knowledge_documents (business_id, title, kind) VALUES ($1,'x','faq')`, [h.businessB]), { businessIds: [h.businessA] }),
    ).rejects.toThrow(/row-level security/);
  });
});

const EXPORT = `10/12/26 09.01 - Budi: Halo kak, gamis hitam ukuran L ready?
10/12/26 09.03 - Toko Contoh: Halo kak 😊 ready kak, harganya 185rb ya
10/12/26 09.04 - Budi: wah mahal kak, bisa kurang?
10/12/26 09.06 - Toko Contoh: Maaf kak harga sudah pas 🙏 tapi free ongkir Jabodetabek kak
10/12/26 09.08 - Budi: oke kak saya transfer ya
10/12/26 09.09 - Toko Contoh: Siap kak, ditunggu ya 🙏😊`;

describe('communication style + AI prompt', () => {
  it('chat export creates pending examples and a draft profile that the AI ignores until approved', async () => {
    const imp = await h.style.importChatExport({ businessId: h.businessA, ownerNames: ['Toko Contoh'], raw: EXPORT });
    expect(imp.examples).toBe(3);
    let sp = await h.style.forPrompt(h.businessA, 'ready kak?');
    expect(sp).toEqual({ description: null, examples: [] });

    const ex = await h.style.listExamples(h.businessA, 'pending');
    for (const e of ex) await h.style.reviewExample(h.businessA, e.id, true, h.userId);
    await h.style.approveProfile(h.businessA, imp.draftProfileId, h.userId);
    sp = await h.style.forPrompt(h.businessA, 'ready kak?');
    expect(sp.description).toContain('kak');
    expect(sp.examples).toHaveLength(3);
    expect(await h.style.forPrompt(h.businessB, 'ready kak?')).toEqual({ description: null, examples: [] });
  });

  it('the AI prompt gets the right business knowledge and style; an invented price causes a handoff', async () => {
    const { a, b } = await seedKnowledge();
    await h.knowledge.publish(h.businessA, a.documentId);
    await h.knowledge.publish(h.businessB, b.documentId);
    const r = await h.conversations.ingestCustomerMessage(PNID, msg('62811', 'kak gamis hitam L berapa?'), 'Budi');
    h.setResponder(() => JSON.stringify({ action: 'reply', reply: 'Gamis Hitam L harganya Rp 150.000 kak' }));
    const out = await h.ai.run(r.conversationId!, r.messageId!, 'reply');
    expect(out.status).toBe('handoff');
    const prompt = h.llm.calls[0].map((m) => m.content).join('\n');
    expect(prompt).toContain('Toko Gamis');
    expect(prompt).toContain('185000');
    expect(prompt).not.toContain('Arabika');
    const conv = (await h.pool.query(`SELECT state, active_business_id FROM conversations`)).rows[0];
    expect(conv).toMatchObject({ state: 'HANDOFF_REQUIRED', active_business_id: h.businessA });
  });

  it('asks which business when it cannot tell', async () => {
    const r = await h.conversations.ingestCustomerMessage(PNID, msg('62822', 'halo kak, mau tanya'), 'Sari');
    h.setResponder((m) => {
      expect(m[0].content).toContain('belum diketahui');
      return JSON.stringify({ action: 'ask_business', reply: 'Halo kak, mau tanya soal gamis atau kopi?' });
    });
    expect((await h.ai.run(r.conversationId!, r.messageId!, 'reply')).status).toBe('queued');
  });
});
