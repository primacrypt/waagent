'use client';
import { initials, timeLabel } from '@/lib/format';
import { STATE_LABEL, type Business, type ConversationListItem, type ConvState } from '@/lib/types';

export type StateFilter = 'all' | ConvState;

const FILTERS: Array<[StateFilter, string]> = [
  ['all', 'Semua'],
  ['HANDOFF_REQUIRED', 'Butuh admin'],
  ['AI_ACTIVE', 'AI'],
  ['HUMAN_ACTIVE', 'Manusia'],
  ['AI_PAUSED', 'Dijeda'],
];

export function ConversationList(p: {
  items: ConversationListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  search: string;
  onSearch: (s: string) => void;
  state: StateFilter;
  onState: (s: StateFilter) => void;
  businesses: Business[];
  businessId: string;
  onBusiness: (id: string) => void;
}) {
  return (
    <section className="col list-col">
      <div className="list-head">
        <input className="search" placeholder="Cari nama atau nomor" value={p.search} onChange={(e) => p.onSearch(e.target.value)} />
        <div className="filters">
          {FILTERS.map(([k, label]) => (
            <button key={k} className={`chip ${p.state === k ? 'on' : ''}`} onClick={() => p.onState(k)}>
              {label}
            </button>
          ))}
        </div>
        {p.businesses.length > 1 && (
          <div className="filters">
            <button className={`chip ${p.businessId === '' ? 'on' : ''}`} onClick={() => p.onBusiness('')}>
              Semua bisnis
            </button>
            {p.businesses.map((b) => (
              <button key={b.id} className={`chip ${p.businessId === b.id ? 'on' : ''}`} onClick={() => p.onBusiness(b.id)}>
                {b.name}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="list">
        {p.items.length === 0 && <div className="empty">Belum ada percakapan.</div>}
        {p.items.map((c) => (
          <div key={c.id} className={`row ${c.id === p.selectedId ? 'sel' : ''}`} onClick={() => p.onSelect(c.id)}>
            <div className="avatar">{initials(c.profile_name, c.wa_id)}</div>
            <div className="main">
              <div className="top">
                <span className="name">{c.profile_name ?? `+${c.wa_id}`}</span>
                <span className="time">{timeLabel(c.last_message_at)}</span>
              </div>
              <div className="preview">{c.last_body ?? '[media]'}</div>
              <div className="meta">
                <span className={`badge b-${c.state}`}>{STATE_LABEL[c.state]}</span>
                {c.business_name && <span className="biz">{c.business_name}</span>}
                <span style={{ flex: 1 }} />
                {c.unread_count > 0 && <span className="unread">{c.unread_count}</span>}
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
