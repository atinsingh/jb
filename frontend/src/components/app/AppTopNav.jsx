"use client";

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Logo from '@/components/brand/Logo';
import useJbTheme from '@/components/theme/useJbTheme';
import { useAuth } from '@/context/AuthContext';

// V1 visibility only: other candidate routes remain available directly.
const NAV = [
  ['Dashboard', '/app/dashboard'],
  ['Jobs', '/jobs'],
  ['Concierge', '/app/concierge'],
  ['Resume', '/app/resume'],
  ['Library', '/app/resume-library'],
  ['Preferences', '/app/preferences'],
  ['Settings', '/app/settings'],
  ['Billing', '/app/billing'],
];

export default function AppTopNav({ items = NAV, navigationLabel = 'Candidate navigation', homeHref = '/app/resume', ...headerProps }) {
  const { pathname } = useRouter();
  const { theme, toggle } = useJbTheme();
  const { user, logout } = useAuth();
  const [loggingOut, setLoggingOut] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const menuButtonRef = useRef(null);
  const navRef = useRef(null);
  const openedByButton = useRef(false);
  useEffect(() => { setMenuOpen(false); }, [pathname]);
  useEffect(() => {
    if (!menuOpen || !openedByButton.current) return;
    openedByButton.current = false;
    navRef.current?.querySelector('a')?.focus();
  }, [menuOpen]);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      setMenuOpen(false);
      const active = document.activeElement;
      if (active === document.body || active === menuButtonRef.current || navRef.current?.contains(active)) menuButtonRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);
  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try { await logout(); } catch { setLoggingOut(false); }
  };
  return (
    <header className="app-v3-header" {...headerProps}>
      <div className="candidate-nav-row">
        <Link href={homeHref} aria-label="Jobocate" className="candidate-logo"><Logo size={22} /></Link>
        <nav ref={navRef} id={menuId} aria-label={navigationLabel} className={menuOpen ? 'is-open' : undefined}>
          {items.map(([label, href]) => <Link key={href} href={href} onClick={() => setMenuOpen(false)} aria-current={pathname === href || pathname.startsWith(`${href}/`) ? 'page' : undefined}>{label}</Link>)}
        </nav>
        <div className="candidate-nav-actions">
          <button ref={menuButtonRef} type="button" className="candidate-nav-menu" aria-label="Menu" aria-expanded={menuOpen} aria-controls={menuId} onClick={() => { openedByButton.current = !menuOpen; setMenuOpen(!menuOpen); }}>Menu</button>
          <button type="button" onClick={toggle} aria-label="Toggle theme">{theme === 'light' ? 'Light' : 'Dark'}</button>
          {user && <button type="button" onClick={handleLogout} disabled={loggingOut}>Log out</button>}
        </div>
      </div>
      <style jsx global>{`
        .app-v3-header { position: sticky; top: 0; z-index: 30; background: var(--jb-v3-bg); border-bottom: 1px solid var(--jb-v3-line); }
        .candidate-nav-row { max-width: 1200px; margin: auto; padding: 0 24px; min-height: 64px; display: flex; align-items: center; gap: 28px; }
        .candidate-logo { display: flex; flex: none; color: var(--jb-v3-fg); }
        .candidate-nav-row nav { display: flex; flex: 1; gap: 4px; overflow-x: auto; }
        .candidate-nav-row nav a { padding: 12px; border: 1px solid transparent; border-radius: 8px; color: var(--jb-v3-fg-2); white-space: nowrap; font-size: 13px; text-decoration: none; }
        .candidate-nav-row nav a[aria-current=page] { background: var(--jb-v3-accent-soft); color: var(--jb-v3-fg); }
        .candidate-nav-actions { display: flex; gap: 8px; }
        .candidate-nav-menu { display: none; }
        .candidate-nav-actions button { background: var(--jb-v3-panel); color: var(--jb-v3-fg-2); border: 1px solid var(--jb-v3-line-2); padding: 8px 10px; border-radius: 8px; font-size: 12px; cursor: pointer; white-space: nowrap; }
        .candidate-nav-row a:focus-visible, .candidate-nav-row button:focus-visible { outline: 2px solid var(--jb-v3-accent); outline-offset: 3px; }
        @media(max-width: 800px) {
          .candidate-nav-row { padding: 12px 16px; flex-wrap: wrap; gap: 12px; }
          .candidate-nav-actions { margin-left: auto; gap: 6px; }
          .candidate-nav-actions button { min-height: 44px; padding: 8px; }
          .candidate-nav-menu { display: block; }
          .candidate-nav-row nav { display: none; order: 3; flex: none; flex-basis: 100%; flex-direction: column; box-sizing: border-box; overflow: visible; padding: 4px; background: var(--jb-v3-panel); border: 1px solid var(--jb-v3-line); border-radius: 8px; }
          .candidate-nav-row nav.is-open { display: flex; }
          .candidate-nav-row nav a { display: flex; align-items: center; min-height: 44px; padding: 0 12px; font-size: 13px; }
        }
      `}</style>
    </header>
  );
}

export function AppShell({ children, style }) {
  return <div style={{ width: '100%', maxWidth: 1200, margin: '0 auto', padding: '32px 24px 48px', ...style }}>{children}</div>;
}
