/**
 * Parser for WhatsApp "Export chat" .txt files (Android and iOS, Indonesian and English locales).
 *   Android: "10/12/26 14.05 - Budi: Halo kak"   or "12/10/2026, 2:05 PM - Budi: Hi"
 *   iOS:     "[10/12/26 14.05.33] Budi: Halo kak"
 */
export interface ExportLine {
  at: Date | null;
  author: string;
  text: string;
}

const ANDROID = /^(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}),?\s+(\d{1,2}[.:]\d{2}(?:[.:]\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?)\s+-\s+([^:]+?):\s([\s\S]*)$/;
const IOS = /^‎?\[(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}),?\s+(\d{1,2}[.:]\d{2}(?:[.:]\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?)\]\s+([^:]+?):\s([\s\S]*)$/;

const SYSTEM_TEXT = [
  /<media (tidak disertakan|omitted)>/i,
  /^‎?(image|video|audio|sticker|document) omitted$/i,
  /^‎?(gambar|video|audio|stiker|dokumen) tidak disertakan$/i,
  /pesan ini telah dihapus|this message was deleted|you deleted this message|anda menghapus pesan ini/i,
  /^null$/,
];

function parseDate(d: string, t: string, dayFirst: boolean): Date | null {
  const [a, b, c] = d.split(/[/.-]/).map(Number);
  const day = dayFirst ? a : b;
  const month = dayFirst ? b : a;
  const year = c < 100 ? 2000 + c : c;
  const m = t.match(/(\d{1,2})[.:](\d{2})(?:[.:](\d{2}))?\s?([AaPp])?/);
  if (!m) return null;
  let h = Number(m[1]);
  if (m[4]) {
    const pm = m[4].toLowerCase() === 'p';
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  const dt = new Date(year, month - 1, day, h, Number(m[2]), Number(m[3] ?? 0));
  return isNaN(dt.getTime()) ? null : dt;
}

export function parseChatExport(raw: string, opts: { dayFirst?: boolean } = {}): ExportLine[] {
  const dayFirst = opts.dayFirst ?? true; // Indonesian locale default
  const out: ExportLine[] = [];
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const m = line.match(IOS) ?? line.match(ANDROID);
    if (m) {
      out.push({ at: parseDate(m[1], m[2], dayFirst), author: m[3].replace(/‎|‪|‬/g, '').trim(), text: m[4] });
    } else if (out.length && line.trim() !== '' && !/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(line)) {
      out[out.length - 1].text += '\n' + line; // continuation of a multi-line message
    }
  }
  return out.filter((l) => !SYSTEM_TEXT.some((r) => r.test(l.text.trim())));
}

export interface Turn {
  author: 'customer' | 'owner';
  text: string;
  at: Date | null;
}

/** Merge consecutive lines from the same side into turns. */
export function toTurns(lines: ExportLine[], ownerNames: string[]): Turn[] {
  const owners = new Set(ownerNames.map((n) => n.trim().toLowerCase()));
  const turns: Turn[] = [];
  for (const l of lines) {
    const author = owners.has(l.author.toLowerCase()) ? 'owner' : 'customer';
    const last = turns[turns.length - 1];
    if (last && last.author === author) last.text += '\n' + l.text;
    else turns.push({ author, text: l.text, at: l.at });
  }
  return turns;
}
