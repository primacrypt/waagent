import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { chunksFromFile, UnsupportedFileError } from '../src';

const fx = (n: string) => readFileSync(join(__dirname, 'fixtures', n));

describe('chunksFromFile', () => {
  it('Excel: one chunk per row on every sheet, formulas use their value, commas survive', async () => {
    const c = await chunksFromFile('katalog.xlsx', fx('katalog.xlsx'), 'product');
    expect(c.map((x) => x.content)).toEqual([
      'Produk: Knalpot Racing Full System\nHarga: 1850000\nStok: 6',
      'Produk: Silencer Titanium\nHarga: 1250000\nStok: 4',
      'Produk: Header Stainless, Vario 150\nHarga: 650000',
    ]);
    expect(c[2].metadata).toMatchObject({ sheet: 'Header', kind: 'xlsx_row', ordinal: 2 });
  });

  it('Word: FAQ pairs are detected when the document kind is FAQ', async () => {
    const c = await chunksFromFile('faq.docx', fx('faq.docx'), 'faq');
    expect(c).toHaveLength(2);
    expect(c[1].content).toBe('Pertanyaan: Garansi berapa lama?\nJawaban: Garansi las 6 bulan.');
  });

  it('PDF: text from all pages', async () => {
    const c = await chunksFromFile('Kebijakan.PDF', fx('kebijakan.pdf'), 'policy');
    const all = c.map((x) => x.content).join('\n');
    expect(all).toContain('maksimal 7 hari');
    expect(all).toContain('ongkir retur ditanggung pembeli');
  });

  it('rejects old and unknown formats with a readable message', async () => {
    await expect(chunksFromFile('lama.xls', Buffer.from('x'), 'product')).rejects.toBeInstanceOf(UnsupportedFileError);
    await expect(chunksFromFile('foto.jpg', Buffer.from('x'), 'product')).rejects.toThrow(/tidak didukung/);
  });
});
