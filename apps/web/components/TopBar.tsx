'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { setToken } from '@/lib/api';
import type { Stats } from '@/lib/types';

export function TopBar({ stats }: { stats?: Stats | null }) {
  const path = usePathname();
  const router = useRouter();
  return (
    <header className="topbar">
      <span className="logo">ORDexhaust AI</span>
      <nav>
        <Link href="/" className={path === '/' ? 'active' : ''}>
          Inbox
        </Link>
        <Link href="/studio" className={path.startsWith('/studio') ? 'active' : ''}>
          Training
        </Link>
        <Link href="/whatsapp" className={path.startsWith('/whatsapp') ? 'active' : ''}>
          WhatsApp
        </Link>
        <Link href="/settings" className={path.startsWith('/settings') ? 'active' : ''}>
          Pengaturan
        </Link>
        <Link href="/account" className={path.startsWith('/account') ? 'active' : ''}>
          Akun
        </Link>
      </nav>
      <span className="spacer" />
      {stats && (
        <div className="stats">
          <span>
            Aktif <b>{stats.active}</b>
          </span>
          <span>
            AI <b>{stats.ai_active}</b>
          </span>
          <span>
            Manusia <b>{stats.human_active}</b>
          </span>
          <span>
            Butuh admin <b style={{ color: stats.handoff_required ? 'var(--warn)' : undefined }}>{stats.handoff_required}</b>
          </span>
        </div>
      )}
      <button
        className="link-btn"
        onClick={() => {
          setToken(null);
          router.replace('/login');
        }}
      >
        Keluar
      </button>
    </header>
  );
}
