export interface Chunk {
  content: string;
  metadata: Record<string, unknown>;
}

/** Paragraph-aware chunking with a soft size limit and small overlap. */
export function chunkText(text: string, opts: { maxChars?: number; overlapChars?: number } = {}): Chunk[] {
  const max = opts.maxChars ?? 900;
  const overlap = opts.overlapChars ?? 120;
  const paras = text.replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks: Chunk[] = [];
  let cur = '';
  const flush = () => {
    if (cur.trim()) chunks.push({ content: cur.trim(), metadata: {} });
  };
  for (const p of paras) {
    if (p.length > max) {
      flush();
      cur = '';
      for (let i = 0; i < p.length; i += max - overlap) chunks.push({ content: p.slice(i, i + max), metadata: {} });
      continue;
    }
    if ((cur + '\n\n' + p).length > max) {
      flush();
      cur = cur.slice(-overlap) + '\n\n' + p;
    } else cur = cur ? cur + '\n\n' + p : p;
  }
  flush();
  return chunks.map((c, i) => ({ ...c, metadata: { ...c.metadata, ordinal: i } }));
}

/** Minimal RFC4180 CSV parser (quotes, escaped quotes, commas/semicolons). */
export function parseCsv(text: string): string[][] {
  const delim = (text.split('\n')[0].match(/;/g) ?? []).length > (text.split('\n')[0].match(/,/g) ?? []).length ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/** One chunk per row: "Kolom: nilai" lines, so prices and stock stay attached to their product. */
export function chunkCsv(text: string): Chunk[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  return rows.map((r, i) => ({
    content: header.map((h, j) => `${h.trim()}: ${(r[j] ?? '').trim()}`).filter((l) => !l.endsWith(': ')).join('\n'),
    metadata: { ordinal: i, row: i + 2, kind: 'csv_row' },
  }));
}

/** FAQ text in "Q: ... / A: ..." or "Tanya: ... / Jawab: ..." form → one chunk per pair. */
export function chunkFaq(text: string): Chunk[] {
  const re = /(?:^|\n)\s*(?:Q|Tanya|Pertanyaan)\s*[:.]\s*([\s\S]*?)\n\s*(?:A|Jawab|Jawaban)\s*[:.]\s*([\s\S]*?)(?=\n\s*(?:Q|Tanya|Pertanyaan)\s*[:.]|$)/gi;
  const out: Chunk[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ content: `Pertanyaan: ${m[1].trim()}\nJawaban: ${m[2].trim()}`, metadata: { ordinal: out.length, kind: 'faq' } });
  return out.length ? out : chunkText(text);
}
