import { Turn } from './chat-export';

export type StyleCategory = 'greeting' | 'price_objection' | 'closing' | 'complaint' | 'recommendation' | 'product_question' | 'general';

export interface StyleExample {
  category: StyleCategory;
  customerText: string;
  ownerReply: string;
}

export interface StyleGuide {
  sampleSize: number;
  avgReplyWords: number;
  medianReplyWords: number;
  emojiPerReply: number;
  topEmoji: string[];
  addressTerms: string[]; // kak, kakak, gan, sis, bapak, ibu...
  selfReference: string[]; // saya, aku, kami
  greetings: string[];
  closings: string[];
  formality: 'santai' | 'semi-formal' | 'formal';
  usesExclamation: number; // share of replies
}

const CATEGORY_RULES: Array<[StyleCategory, RegExp]> = [
  ['complaint', /\b(komplain|rusak|kecewa|cacat|salah kirim|belum (sampai|datang)|refund|retur|lama banget|parah)\b/i],
  ['price_objection', /\b(mahal|diskon|kurang(in)?|nego|potongan|promo|lebih murah|harga pas)\b/i],
  ['closing', /\b(transfer|tf|bayar|rekening|order|pesan|checkout|ambil|jadi beli|cod|ongkir)\b/i],
  ['recommendation', /\b(rekomendasi|rekomen|saran|cocok|bagus (yang|mana)|mending|pilih (yang|mana))\b/i],
  ['product_question', /\b(harga|berapa|stok|ready|ukuran|size|warna|bahan|tersedia|ada (gak|ga|nggak|tidak))\b/i],
  ['greeting', /^(halo|hallo|hai|hi|p|pagi|siang|sore|malam|assalamu|permisi|selamat)\b/i],
];

export function categorize(customerText: string): StyleCategory {
  for (const [cat, re] of CATEGORY_RULES) if (re.test(customerText)) return cat;
  return 'general';
}

/** Pair each customer turn with the owner's next turn. */
export function extractExamples(turns: Turn[], opts: { minReplyChars?: number; maxReplyChars?: number } = {}): StyleExample[] {
  const min = opts.minReplyChars ?? 2;
  const max = opts.maxReplyChars ?? 1200;
  const out: StyleExample[] = [];
  for (let i = 0; i + 1 < turns.length; i++) {
    const c = turns[i];
    const o = turns[i + 1];
    if (c.author !== 'customer' || o.author !== 'owner') continue;
    const reply = o.text.trim();
    if (reply.length < min || reply.length > max) continue;
    out.push({ category: categorize(c.text), customerText: c.text.trim().slice(0, 1000), ownerReply: reply });
  }
  return out;
}

const EMOJI = /\p{Extended_Pictographic}/gu;
const count = <T>(xs: T[]) => {
  const m = new Map<T, number>();
  xs.forEach((x) => m.set(x, (m.get(x) ?? 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

export function buildStyleGuide(ownerReplies: string[]): StyleGuide {
  const replies = ownerReplies.filter((r) => r.trim().length > 0);
  const words = replies.map((r) => r.split(/\s+/).filter(Boolean).length).sort((a, b) => a - b);
  const emojis = replies.flatMap((r) => r.match(EMOJI) ?? []);
  const lower = replies.map((r) => r.toLowerCase());
  const tokens = lower.flatMap((r) => r.match(/[a-z]+/g) ?? []);
  const pick = (cands: string[]) => count(tokens.filter((t) => cands.includes(t))).filter(([, n]) => n >= 2).map(([t]) => t);
  const firstWords = count(lower.map((r) => (r.match(/^[a-z]+(\s[a-z]+)?/) ?? [''])[0]).filter(Boolean));
  const lastWords = count(lower.map((r) => (r.match(/([a-z]+\s)?[a-z]+(?=[^a-z]*$)/) ?? [''])[0]).filter(Boolean));
  const formalHits = tokens.filter((t) => ['bapak', 'ibu', 'anda', 'terima', 'kasih', 'mohon', 'silakan'].includes(t)).length;
  const casualHits = tokens.filter((t) => ['kak', 'gan', 'sis', 'aku', 'yaa', 'yah', 'nih', 'dong', 'deh', 'sih', 'aja', 'gak', 'ga', 'udah'].includes(t)).length;
  const ratio = casualHits / Math.max(1, formalHits + casualHits);
  return {
    sampleSize: replies.length,
    avgReplyWords: Math.round((words.reduce((s, x) => s + x, 0) / Math.max(1, words.length)) * 10) / 10,
    medianReplyWords: words.length ? words[Math.floor(words.length / 2)] : 0,
    emojiPerReply: Math.round((emojis.length / Math.max(1, replies.length)) * 100) / 100,
    topEmoji: count(emojis).slice(0, 5).map(([e]) => e),
    addressTerms: pick(['kak', 'kakak', 'ka', 'gan', 'sis', 'bapak', 'ibu', 'bu', 'pak', 'mas', 'mbak', 'bund', 'bunda', 'say']),
    selfReference: pick(['saya', 'aku', 'kami', 'kita', 'admin', 'min']),
    greetings: firstWords.filter(([w]) => /^(halo|hallo|hai|hi|pagi|siang|sore|malam|selamat|waalaikum|iya|baik|siap|oke|ok)/.test(w)).slice(0, 5).map(([w]) => w),
    closings: lastWords.filter(([, n]) => n >= 2).slice(0, 5).map(([w]) => w),
    formality: ratio > 0.6 ? 'santai' : ratio > 0.3 ? 'semi-formal' : 'formal',
    usesExclamation: Math.round((replies.filter((r) => r.includes('!')).length / Math.max(1, replies.length)) * 100) / 100,
  };
}

export function describeStyleGuide(g: StyleGuide): string {
  const parts = [
    `Gaya bahasa: ${g.formality}.`,
    `Panjang balasan biasanya sekitar ${g.medianReplyWords} kata; jangan jauh lebih panjang.`,
    g.addressTerms.length ? `Sapaan untuk pelanggan: ${g.addressTerms.join(', ')}.` : '',
    g.selfReference.length ? `Menyebut diri sendiri: ${g.selfReference.join(', ')}.` : '',
    g.emojiPerReply > 0 ? `Emoji sekitar ${g.emojiPerReply} per balasan, yang sering: ${g.topEmoji.join(' ')}.` : 'Hampir tidak memakai emoji.',
    g.greetings.length ? `Pembuka yang sering dipakai: ${g.greetings.join(', ')}.` : '',
    g.closings.length ? `Penutup yang sering dipakai: ${g.closings.join(', ')}.` : '',
  ];
  return parts.filter(Boolean).join(' ');
}
