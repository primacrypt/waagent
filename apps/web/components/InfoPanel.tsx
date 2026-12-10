'use client';
import { useState } from 'react';
import { api, errorText } from '@/lib/api';
import { STATE_LABEL, type Business, type ConversationDetail } from '@/lib/types';

const EVENT_LABEL: Record<string, string> = {
  CREATED: 'Percakapan dibuat',
  HUMAN_MESSAGE: 'Manusia membalas',
  TAKEOVER: 'Diambil alih',
  RESUME: 'AI dilanjutkan',
  PAUSE: 'AI dijeda',
  CLOSE: 'Ditutup',
  HANDOFF: 'AI minta bantuan',
  BUSINESS_SWITCHED: 'Bisnis diubah',
  AI_OUTBOUND_CANCELLED: 'Balasan AI dibatalkan',
  AI_SENT_DURING_TAKEOVER: 'AI terkirim saat takeover',
  CUSTOMER_REOPEN: 'Dibuka lagi oleh pelanggan',
};

function windowLeft(lastCustomer: string | null): string {
  if (!lastCustomer) return 'belum ada pesan pelanggan';
  const ms = new Date(lastCustomer).getTime() + 24 * 3600 * 1000 - Date.now();
  if (ms <= 0) return 'tertutup (hanya template)';
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return `${h} jam ${m} menit lagi`;
}

export function InfoPanel(p: { detail: ConversationDetail | null; businesses: Business[]; open: boolean; onClose: () => void; onChanged: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const d = p.detail;
  const c = d?.conversation;

  // Customer messages that came after the last outgoing message = still unanswered.
  const unanswered = d ? d.messages.slice(d.messages.map((m) => m.direction).lastIndexOf('OUT') + 1).filter((m) => m.source === 'CUSTOMER') : [];

  async function setBusiness(businessId: string) {
    setErr(null);
    try {
      await api(`/conversations/${c!.id}/business`, { body: { businessId } });
      p.onChanged();
    } catch (e) {
      setErr(errorText(e));
    }
  }

  return (
    <aside className={`col info-col ${p.open ? 'open' : ''}`}>
      <div className="info">
        <button className="btn ghost sheet-close" onClick={p.onClose}>
          Tutup ✕
        </button>
        {!c ? (
          <div className="empty">Detail pelanggan tampil di sini.</div>
        ) : (
          <>
            <div>
              <h3>Pelanggan</h3>
              <dl className="kv card">
                <dt>Nama</dt>
                <dd>{c.profile_name ?? '-'}</dd>
                <dt>Nomor</dt>
                <dd>+{c.wa_id}</dd>
                <dt>Sejak</dt>
                <dd>{new Date(c.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}</dd>
              </dl>
            </div>

            <div>
              <h3>Bisnis</h3>
              <div className="card" style={{ display: 'grid', gap: 8 }}>
                <select className="search" value={c.active_business_id ?? ''} onChange={(e) => e.target.value && setBusiness(e.target.value)}>
                  <option value="">Belum diketahui</option>
                  {p.businesses.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                {err && <div className="error">{err}</div>}
              </div>
            </div>

            <div>
              <h3>Status AI</h3>
              <dl className="kv card">
                <dt>Status</dt>
                <dd>
                  <span className={`badge b-${c.state}`}>{STATE_LABEL[c.state]}</span>
                </dd>
                <dt>Versi</dt>
                <dd>v{c.state_version}</dd>
                <dt>Jendela 24 jam</dt>
                <dd>{windowLeft(c.last_customer_message_at)}</dd>
                {d?.lastAiRun && (
                  <>
                    <dt>AI terakhir</dt>
                    <dd>
                      {d.lastAiRun.decision ?? 'error'} · {d.lastAiRun.latencyMs ?? '-'} ms
                    </dd>
                  </>
                )}
              </dl>
            </div>

            <div>
              <h3>Belum terjawab</h3>
              <div className="card" style={{ fontSize: 13.5 }}>
                {unanswered.length === 0 ? (
                  <span style={{ color: 'var(--muted)' }}>Tidak ada.</span>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {unanswered.map((m) => (
                      <li key={m.id}>{m.body}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div>
              <h3>Referensi knowledge (balasan AI terakhir)</h3>
              <div className="card" style={{ display: 'grid', gap: 8, fontSize: 13 }}>
                {!d?.lastAiRun?.references.length ? (
                  <span style={{ color: 'var(--muted)' }}>Tidak ada.</span>
                ) : (
                  d.lastAiRun.references.map((r) => (
                    <div key={r.id}>
                      <b>{r.title}</b>
                      <div style={{ color: 'var(--muted)', whiteSpace: 'pre-wrap' }}>{r.excerpt}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div>
              <h3>Riwayat status</h3>
              <div className="card timeline">
                {d!.events.slice(0, 12).map((e, i) => (
                  <div key={i}>
                    <span>
                      {EVENT_LABEL[e.type] ?? e.type.toLowerCase().replace(/_/g, ' ')}
                      {e.to_state && e.from_state !== e.to_state ? ` → ${STATE_LABEL[e.to_state as keyof typeof STATE_LABEL] ?? e.to_state}` : ''}
                    </span>
                    <span>{new Date(e.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
