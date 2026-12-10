import { Chunk, chunkCsv, chunkFaq, chunkText } from './chunker';

export type UploadKind = 'faq' | 'product' | 'policy' | 'general';

export class UnsupportedFileError extends Error {}

const MAX_SHEET_ROWS = 20_000;

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s: string;
  if (v instanceof Date) s = v.toISOString().slice(0, 10);
  else if (typeof v === 'object') {
    const o = v as { result?: unknown; text?: unknown; richText?: Array<{ text: string }>; hyperlink?: string };
    if (o.result !== undefined) return csvCell(o.result); // formula -> its cached value
    if (Array.isArray(o.richText)) s = o.richText.map((r) => r.text).join('');
    else if (typeof o.text === 'string') s = o.text;
    else s = String(o.hyperlink ?? '');
  } else s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function xlsxChunks(buf: Buffer): Promise<Chunk[]> {
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const out: Chunk[] = [];
  wb.eachSheet((ws) => {
    const lines: string[] = [];
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      if (n > MAX_SHEET_ROWS) return;
      const vals = (row.values as unknown[]).slice(1); // exceljs rows are 1-based
      lines.push(vals.map(csvCell).join(','));
    });
    for (const c of chunkCsv(lines.join('\n'))) {
      out.push({ content: c.content, metadata: { ...c.metadata, sheet: ws.name, kind: 'xlsx_row' } });
    }
  });
  return out.map((c, i) => ({ ...c, metadata: { ...c.metadata, ordinal: i } }));
}

async function pdfText(buf: Buffer): Promise<string> {
  // unpdf ships ESM types only; Node 22 can require() it, so type the two functions we use.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { extractText, getDocumentProxy } = require('unpdf') as {
    getDocumentProxy(data: Uint8Array): Promise<unknown>;
    extractText(pdf: unknown, opts: { mergePages: false }): Promise<{ totalPages: number; text: string[] }>;
  };
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.map((t) => t.trim()).filter(Boolean).join('\n\n');
}

async function docxText(buf: Buffer): Promise<string> {
  const mammoth = await import('mammoth');
  return (await mammoth.extractRawText({ buffer: buf })).value;
}

/**
 * Turns an uploaded file into knowledge chunks.
 * PDF and Word become text (FAQ-style "Q:/A:" is detected when kind is "faq"),
 * Excel becomes one chunk per row like CSV, with the sheet name kept.
 */
export async function chunksFromFile(filename: string, data: Buffer, kind: UploadKind): Promise<Chunk[]> {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  const fromText = (t: string) => (kind === 'faq' ? chunkFaq(t) : chunkText(t));
  switch (ext) {
    case 'pdf': {
      const t = await pdfText(data);
      if (t.replace(/\s/g, '').length < 20) throw new UnsupportedFileError('PDF tidak berisi teks yang bisa dibaca (kemungkinan hasil scan/gambar).');
      return fromText(t);
    }
    case 'docx':
      return fromText(await docxText(data));
    case 'xlsx':
      return xlsxChunks(data);
    case 'csv':
      return chunkCsv(data.toString('utf8'));
    case 'txt':
    case 'md':
      return fromText(data.toString('utf8'));
    case 'doc':
    case 'xls':
      throw new UnsupportedFileError(`Format .${ext} lama tidak didukung. Simpan ulang sebagai .${ext}x lalu upload lagi.`);
    default:
      throw new UnsupportedFileError(`Format .${ext} tidak didukung. Gunakan PDF, DOCX, XLSX, CSV, atau TXT.`);
  }
}
