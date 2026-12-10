/**
 * Re-embed knowledge and style examples with the current EMBEDDING_PROVIDER.
 *   node api/dist/reindex.js        (inside the API container)
 */
import { buildContainer, loadEnv } from '@ordexhaust/runtime';

async function main() {
  const app = buildContainer(loadEnv());
  const before = await app.embeddingIndex.status();
  console.log(`model: ${before.current}; stale: ${before.knowledge.stale} knowledge rows, ${before.styleExamples.stale} style examples`);
  const r = await app.embeddingIndex.reindex({ onProgress: (n) => console.log(`  ${n} rows done`) });
  console.log(`re-indexed ${r.reindexed} rows with ${r.model}`);
  await app.close();
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
