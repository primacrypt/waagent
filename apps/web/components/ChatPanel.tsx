'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText } from '@/lib/api';
import { initials } from '@/lib/format';
import { STATE_LABEL, type ConversationDetail, type ConvEvent, type Message } from '@/lib/types';

const SOURCE_LABEL: Record<string, string> = { AI: 'AI', HUMAN_APP: 'dari HP', HUMAN_DASHBOARD: 'Dashboard', HISTORY: 'riwayat' };

const EVENT_TEXT: Record<string, (e: ConvEvent) => string | null> = {
  TAKEOVER: () => 'Diambil alih dari dashboard',
  HUMAN_MESSAGE: (e) => (e.from_state !== e.to_state ? (e.actor_type === 'APP_ECHO' ? 'Pemilik membalas dari HP, AI berhenti' : 'Admin membalas, AI berhenti') : null),
  RESUME: () => 'AI dilanjutkan',
  PAUSE: () => 'AI dijeda',
  CLOSE: () => 'Percakapan ditutup',
  HANDOFF: (e) => `AI meminta bantuan admin${e.payload?.reason ? `: ${String(e.payload.reason)}` : ''}`,
  BUSINESS_SWITCHED: () => 'Bisnis percakapan berubah',
  AI_SENT_DURING_TAKEOVER: () => 'Perhatian: satu balasan AI terkirim bersamaan dengan takeover',
};

type Item = { kind: 'msg'; at: string; m: Message } | { kind: 'event'; at: string; text: string };

function ticks(status: string | null) {
  if (status === 'read') return <span style={{ color: '#2563eb' }}>✓✓</span>;
  if (status === 'delivered') return <span>✓✓</span>;
  if (status === 'sent') return <span>✓</span>;
  if (status === 'failed') return <span style={{ color: 'var(--warn)' }}>gagal</span>;
  return null;
}

export function ChatPanel(p: { detail: ConversationDetail | null; onBack: () => void; onInfo: () => void; onChanged: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const conv = p.detail?.conversation;

  const items = useMemo<Item[]>(() => {
    if (!p.detail) return [];
    const msgs: Item[] = p.detail.messages.map((m) => ({ kind: 'msg', at: m.created_at, m }));
    const evs: Item[] = p.detail.events
      .map((e) => ({ e, text: EVENT_TEXT[e.type]?.(e) ?? null }))
      .filter((x): x is { e: ConvEvent; text: string } => Boolean(x.text))
      .map((x) => ({ kind: 'event', at: x.e.created_at, text: x.text }));
    return [...msgs, ...evs].sort((a, b) => a.at.localeCompare(b.at));
  }, [p.detail]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [items.length, conv?.id]);

  useEffect(() => setErr(null), [conv?.id]);

  if (!conv) {
    return (
      <section className="col chat">
        <div className="placeholder">Pilih percakapan di sebelah kiri.</div>
      </section>
    );
  }

  async function act(path: string, body?: unknown) {
    setBusy(true);
    setErr(null);
    try {
      await api(`/conversations/${conv!.id}/${path}`, { method: 'POST', body: body ?? {} });
      p.onChanged();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    const t = text.trim();
    if (!t) return;
    await act('reply', { text: t, idempotencyKey: crypto.randomUUID() });
    setText('');
  }

  const s = conv.state;
  let lastDay = '';

  return (
    <section className="col chat">
      <div className="chat-head">
        <button className="back" onClick={p.onBack} aria-label="Kembali">
          ‹
        </button>
        <div className="avatar">{initials(conv.profile_name, conv.wa_id)}</div>
        <div className="who">
          <div className="name">{conv.profile_name ?? `+${conv.wa_id}`}</div>
          <div className="sub">
            +{conv.wa_id}
            {conv.business_name ? ` · ${conv.business_name}` : ' · bisnis belum diketahui'}
          </div>
        </div>
        <button className="btn ghost info-btn" onClick={p.onInfo}>
          Info
        </button>
      </div>

      <div className="control-bar">
        <div className="status-text">
          <span className={`badge b-${s}`}>{STATE_LABEL[s]}</span>{' '}
          {s === 'AI_ACTIVE' && 'AI membalas otomatis.'}
          {s === 'HUMAN_ACTIVE' && 'AI berhenti. Manusia yang menangani.'}
          {s === 'HANDOFF_REQUIRED' && 'AI butuh bantuan admin.'}
          {s === 'AI_PAUSED' && 'AI dijeda, tidak membalas.'}
          {s === 'CLOSED' && 'Percakapan ditutup.'}
        </div>
        {(s === 'AI_ACTIVE' || s === 'HANDOFF_REQUIRED' || s === 'AI_PAUSED') && (
          <button className="btn takeover" disabled={busy} onClick={() => act('takeover')}>
            Ambil alih
          </button>
        )}
        {(s === 'HUMAN_ACTIVE' || s === 'HANDOFF_REQUIRED' || s === 'AI_PAUSED') && (
          <>
            <button className="btn ai" disabled={busy} onClick={() => act('resume', { mode: 'resume_continue' })} title="AI aktif lagi dan menjawab pertanyaan yang belum dijawab">
              Lanjutkan AI & jawab
            </button>
            <button className="btn" disabled={busy} onClick={() => act('resume', { mode: 'reply' })} title="AI aktif lagi dan menunggu pesan berikutnya">
              Lanjutkan AI
            </button>
          </>
        )}
        {s === 'AI_ACTIVE' && (
          <button className="btn" disabled={busy} onClick={() => act('pause')}>
            Jeda AI
          </button>
        )}
        {s !== 'CLOSED' && (
          <button className="btn ghost" disabled={busy} onClick={() => act('close')}>
            Tutup
          </button>
        )}
      </div>
      {err && <div className="error">{err}</div>}

      <div className="messages">
        {items.map((it, i) => {
          const day = new Date(it.at).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' });
          const sep = day !== lastDay ? <div className="day">{day}</div> : null;
          lastDay = day;
          if (it.kind === 'event')
            return (
              <div key={`e${i}`} style={{ display: 'contents' }}>
                {sep}
                <div className="sys-event">{it.text}</div>
              </div>
            );
          const m = it.m;
          return (
            <div key={m.id} style={{ display: 'contents' }}>
              {sep}
              <div className={`bubble ${m.direction === 'IN' ? 'in' : 'out'} src-${m.source}`}>
                {m.body ?? <i>[{m.type}]</i>}
                <div className="foot">
                  {SOURCE_LABEL[m.source] && <span className="src">{SOURCE_LABEL[m.source]}</span>}
                  <span>{new Date(m.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
                  {m.direction === 'OUT' && ticks(m.status)}
                </div>
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      {s !== 'CLOSED' && (
        <>
          <div className="composer">
            <textarea
              rows={1}
              placeholder="Tulis balasan…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(min-width: 761px)').matches) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button className="btn primary send" disabled={busy || !text.trim()} onClick={send} aria-label="Kirim">
              ➤
            </button>
          </div>
          {s === 'AI_ACTIVE' && <div className="composer-note">Mengirim balasan otomatis mengambil alih percakapan dari AI.</div>}
        </>
      )}
    </section>
  );
}
