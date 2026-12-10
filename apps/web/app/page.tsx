'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, getToken } from '@/lib/api';
import { getSocket } from '@/lib/socket';
import type { Business, ConversationDetail, ConversationListItem, Stats } from '@/lib/types';
import { TopBar } from '@/components/TopBar';
import { ConversationList, type StateFilter } from '@/components/ConversationList';
import { ChatPanel } from '@/components/ChatPanel';
import { InfoPanel } from '@/components/InfoPanel';

export default function InboxPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [items, setItems] = useState<ConversationListItem[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [search, setSearch] = useState('');
  const [state, setState] = useState<StateFilter>('all');
  const [businessId, setBusinessId] = useState('');
  const [infoOpen, setInfoOpen] = useState(false);
  const selRef = useRef<string | null>(null);
  selRef.current = selectedId;

  useEffect(() => {
    if (!getToken()) router.replace('/login');
    else setReady(true);
  }, [router]);

  const loadList = useCallback(async () => {
    const q = new URLSearchParams();
    if (search.trim()) q.set('q', search.trim());
    if (state !== 'all') q.set('state', state);
    if (businessId) q.set('businessId', businessId);
    const [list, st] = await Promise.all([api<ConversationListItem[]>(`/conversations?${q}`), api<Stats>('/conversations/stats')]);
    setItems(list);
    setStats(st);
  }, [search, state, businessId]);

  const loadDetail = useCallback(async (id: string | null) => {
    if (!id) return setDetail(null);
    const d = await api<ConversationDetail>(`/conversations/${id}`);
    if (selRef.current === id) setDetail(d);
  }, []);

  const refresh = useCallback(() => {
    loadList().catch(() => undefined);
    loadDetail(selRef.current).catch(() => undefined);
  }, [loadList, loadDetail]);

  useEffect(() => {
    if (!ready) return;
    api<Business[]>('/businesses').then(setBusinesses).catch(() => undefined);
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => loadList().catch(() => undefined), search ? 250 : 0);
    return () => clearTimeout(t);
  }, [ready, loadList, search]);

  useEffect(() => {
    if (ready) loadDetail(selectedId).catch(() => undefined);
  }, [ready, selectedId, loadDetail]);

  // Real-time updates, with a slow poll as a safety net if the socket drops.
  useEffect(() => {
    if (!ready) return;
    const s = getSocket();
    const onAny = (ev: { conversationId?: string }) => {
      loadList().catch(() => undefined);
      if (ev?.conversationId && ev.conversationId === selRef.current) loadDetail(ev.conversationId).catch(() => undefined);
    };
    s.on('conversation.state', onAny);
    s.on('message.new', onAny);
    s.on('message.status', onAny);
    const poll = setInterval(refresh, 15000);
    return () => {
      s.off('conversation.state', onAny);
      s.off('message.new', onAny);
      s.off('message.status', onAny);
      clearInterval(poll);
    };
  }, [ready, loadList, loadDetail, refresh]);

  if (!ready) return null;

  return (
    <div className="shell">
      <TopBar stats={stats} />
      <main className={`inbox ${selectedId ? 'has-sel' : ''}`}>
        <ConversationList
          items={items}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            setDetail(null);
          }}
          search={search}
          onSearch={setSearch}
          state={state}
          onState={setState}
          businesses={businesses}
          businessId={businessId}
          onBusiness={setBusinessId}
        />
        <ChatPanel detail={detail} onBack={() => setSelectedId(null)} onInfo={() => setInfoOpen(true)} onChanged={refresh} />
        <InfoPanel detail={detail} businesses={businesses} open={infoOpen} onClose={() => setInfoOpen(false)} onChanged={refresh} />
      </main>
    </div>
  );
}
