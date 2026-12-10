import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { HashEmbeddingProvider } from '@ordexhaust/ai';
import { EmbeddingIndexService, KnowledgeService, StyleService } from '@ordexhaust/core';
import { harness, Harness } from './helpers';

/** Same vectors as the hash provider, but a different model id: stands in for "switched provider". */
class OtherModel extends HashEmbeddingProvider {
  override readonly id: string = 'other:model:1024';
}

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.pool.end();
});

describe('file upload and embedding provider switch', () => {
  it('an uploaded Excel becomes searchable rows after publish', async () => {
    const xlsx = readFileSync(join(__dirname, '../../ai/test/fixtures/katalog.xlsx'));
    const r = await h.knowledge.ingestFile({ businessId: h.businessA, title: 'Katalog Excel', kind: 'product', filename: 'katalog.xlsx', data: xlsx });
    expect(r.chunks).toBe(3);
    await h.knowledge.publish(h.businessA, r.documentId);
    const hits = await h.knowledge.search(h.businessA, 'harga silencer titanium');
    expect(hits[0].content).toContain('Silencer Titanium');
  });

  it('after switching provider, old vectors are ignored until re-indexed; re-index fixes it and is idempotent', async () => {
    const d = await h.knowledge.ingest({ businessId: h.businessA, title: 'Katalog', kind: 'product', format: 'csv', content: 'Produk,Harga\nHeader Stainless,650000\n' });
    await h.knowledge.publish(h.businessA, d.documentId);
    await h.style.importChatExport({
      businessId: h.businessA,
      ownerNames: ['Toko'],
      raw: '10/12/26 09.01 - Budi: header vario ada?\n10/12/26 09.02 - Toko: ada kak 👍',
    });

    const other = new OtherModel();
    const knowledge2 = new KnowledgeService(h.pool, other);
    const index2 = new EmbeddingIndexService(h.pool, other);
    expect(await knowledge2.search(h.businessA, 'header stainless')).toHaveLength(0); // never mixes models

    const st = await index2.status();
    expect(st).toMatchObject({ current: 'other:model:1024', knowledge: { total: 1, stale: 1 }, styleExamples: { total: 1, stale: 1 } });

    expect(await index2.reindex({ batchSize: 1 })).toEqual({ reindexed: 2, model: 'other:model:1024' });
    expect((await knowledge2.search(h.businessA, 'header stainless'))[0].content).toContain('Header Stainless');
    expect(await index2.status()).toMatchObject({ knowledge: { stale: 0 }, styleExamples: { stale: 0 } });
    expect((await index2.reindex()).reindexed).toBe(0);

    // the re-embedded vector equals what ingest would have produced (title + content)
    const fresh = await knowledge2.search(h.businessA, 'Katalog\nProduk: Header Stainless\nHarga: 650000');
    expect(fresh[0].score).toBeGreaterThan(0.999);
    expect(new StyleService(h.pool, other)).toBeTruthy();
  });
});
