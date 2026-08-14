'use client';

import { useEffect, useMemo, useState, useCallback } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import AppSidebar from '@/components/app/AppSidebar';
import { appRoute } from '@/components/app/appRoutes';
import { LoadingState, EmptyState, ErrorState } from '@/components/app/AppStates';
import { getMyApplications } from '@/services/trackerApi';
import PageHeader from '@/components/app/ui/PageHeader';
import Button from '@/components/app/ui/Button';
import Badge, { hueForLabel } from '@/components/app/ui/Badge';

/* -------------------------------------------------------------------------- */
/* Column definitions (from the design's renderVals()).                         */
/* Each column declares the backend statuses that map into it.                  */
/* -------------------------------------------------------------------------- */
const COLUMNS = [
  {
    key: 'applied',
    title: 'Applied',
    color: 'var(--jb-a-ink)',
    statuses: ['QUEUED', 'PENDING', 'APPLYING', 'APPLIED', 'SUBMITTED', 'AUTO_APPLIED'],
  },
  {
    key: 'review',
    title: 'In review',
    color: 'var(--jb-a-blue)',
    statuses: ['IN_REVIEW', 'VIEWED', 'SCREENING', 'RECRUITER_SCREEN', 'UNDER_REVIEW'],
  },
  {
    key: 'interviewing',
    title: 'Interviewing',
    color: 'var(--jb-a-status-warn)',
    statuses: ['INTERVIEW', 'INTERVIEWING', 'FINAL_ROUND', 'TECH_SCREEN', 'PHONE_SCREEN', 'ONSITE'],
  },
  {
    key: 'offers',
    title: 'Offers',
    color: 'var(--jb-a-accent-2)',
    statuses: ['OFFER', 'OFFERED', 'ACCEPTED', 'HIRED'],
  },
];

// Empty board derived from the static column config — the starting state
// before real applications load (and when the user has none).
const emptyColumns = () => COLUMNS.map((c) => ({ ...c, count: 0, cards: [] }));

/* ------------------------------------------------------------------ helpers */
const initials = (name) => {
  if (!name) return '?';
  const cleaned = String(name).trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2);
  return (parts[0][0] + parts[1][0]).toUpperCase();
};

const columnKeyForStatus = (status) => {
  const s = String(status || '').toUpperCase();
  for (const col of COLUMNS) {
    if (col.statuses.includes(s)) return col.key;
  }
  return 'applied'; // sensible default bucket
};

const prettyStatus = (status) => {
  const s = String(status || '').replace(/_/g, ' ').toLowerCase();
  if (!s) return 'Applied';
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const formatDate = (value) => {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const diffMs = now - d;
  const diffH = diffMs / 36e5;
  if (diffH >= 0 && diffH < 24) {
    const h = Math.max(1, Math.round(diffH));
    return `${h}h ago`;
  }
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const isOfferColumn = (key) => key === 'offers';
const isReviewColumn = (key) => key === 'review';

// Map one backend application record into a board card. The colour fields are
// per-record data (driven by which column the app lands in), so they ride as
// inline style on the card rather than as static utilities.
const toCard = (app, columnKey) => {
  const company =
    app.companyName || app.company || app.job?.company || app.job?.companyName || 'Company';
  const role = app.role || app.title || app.job?.title || app.job?.role || 'Application';
  const offer = isOfferColumn(columnKey);
  const review = isReviewColumn(columnKey);
  const dateRaw =
    app.updatedAt || app.appliedAt || app.createdAt || app.submittedAt || null;

  return {
    id: app.id || app._id || `${company}-${role}`,
    logo: initials(company),
    company,
    role,
    hue: hueForLabel(company),
    meta: offer ? '✦ Offer' : prettyStatus(app.status),
    metaTone: offer ? 'success' : review ? 'warn' : 'neutral',
    date: offer ? (app.salary || app.offerAmount || '') : formatDate(dateRaw),
  };
};

/* ----------------------------------------------------------------- skeleton */
function SkeletonColumn({ col }) {
  return (
    <div className="w-[300px] flex-shrink-0 flex flex-col">
      <div className="flex items-center gap-[9px] px-1 pb-3.5">
        {/* col.color is data → inline */}
        <span className="w-[9px] h-[9px] rounded-full" style={{ background: col.color }} />
        <span className="text-sm font-bold">{col.title}</span>
      </div>
      <div style={{ background: 'var(--jb-a-control)', border: '1px solid var(--jb-a-line)', borderRadius: 16, padding: 10, display: 'flex', flexDirection: 'column', gap: 10, minHeight: 160 }}>
        {[0, 1].map((i) => (
          <div key={i} style={{ background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line)', borderRadius: 13, padding: 14 }}>
            <div className="flex items-center gap-[11px] mb-[11px]">
              <span className="w-9 h-9 rounded-[9px] animate-jb-pulse" style={{ background: 'var(--jb-a-control)' }} />
              <div className="flex-1">
                <div className="h-[11px] w-[70%] rounded-md mb-[7px] animate-jb-pulse" style={{ background: 'var(--jb-a-control)' }} />
                <div className="h-[9px] w-[45%] rounded-md animate-jb-pulse" style={{ background: 'var(--jb-a-control)' }} />
              </div>
            </div>
            <div className="h-4 w-[40%] rounded-full animate-jb-pulse" style={{ background: 'var(--jb-a-control)' }} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- the page */
export default function AppTracker() {
  const [columns, setColumns] = useState(emptyColumns);
  const [view, setView] = useState('board'); // 'board' | 'list'
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadApplications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getMyApplications({ limit: 200 });
      const apps = Array.isArray(res?.applications)
        ? res.applications
        : Array.isArray(res)
          ? res
          : [];

      const buckets = COLUMNS.map((c) => ({ ...c, cards: [] }));
      const indexByKey = Object.fromEntries(buckets.map((b, i) => [b.key, i]));

      apps.forEach((app) => {
        const key = columnKeyForStatus(app.status);
        const idx = indexByKey[key] ?? 0;
        buckets[idx].cards.push(toCard(app, key));
      });

      const next = buckets.map((b) => ({ ...b, count: b.cards.length }));
      setColumns(next);
    } catch (err) {
      // Never fall back to fabricated data — surface the error, keep board empty.
      setError(err || new Error('Could not load applications'));
      setColumns(emptyColumns());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadApplications();
  }, [loadApplications]);

  // Live client-side filter across role + company.
  const filteredColumns = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return columns;
    return columns.map((col) => ({
      ...col,
      cards: col.cards.filter((c) =>
        (`${c.role} ${c.company}`).toLowerCase().includes(q)
      ),
    }));
  }, [columns, query]);

  const totalApplied = columns.reduce((sum, c) => sum + (c.count || c.cards.length), 0);
  const activeConversations = (columns.find((c) => c.key === 'interviewing')?.count) ??
    (columns.find((c) => c.key === 'interviewing')?.cards.length ?? 0);

  const flatList = useMemo(
    () =>
      filteredColumns.flatMap((col) =>
        col.cards.map((c) => ({ ...c, columnTitle: col.title, columnColor: col.color }))
      ),
    [filteredColumns]
  );

  const viewBtn = (on) => ({
    fontSize: 13, fontWeight: 600, cursor: 'pointer', border: 'none', borderRadius: 999, padding: '7px 15px',
    color: on ? 'var(--jb-a-accent-2)' : 'var(--jb-a-ink-muted)',
    background: on ? 'var(--jb-a-card)' : 'transparent',
    boxShadow: on ? 'var(--jb-a-shadow-card)' : 'none',
  });

  return (
    <>
      <Head>
        <title>Application tracker — Jobocate</title>
      </Head>

      <div className="flex min-h-screen font-sans [&_::-webkit-scrollbar]:w-2 [&_::-webkit-scrollbar]:h-2" style={{ background: 'var(--jb-a-stage)', color: 'var(--jb-a-ink)' }}>
        <AppSidebar active="tracker" />

        <main className="flex-1 min-w-0 flex flex-col">
          {/* HEADER */}
          <header className="sticky top-0 z-20 flex items-center flex-wrap gap-3 px-5 py-[15px] backdrop-blur-[10px]" style={{ background: 'color-mix(in srgb, var(--jb-a-header) 85%, transparent)', borderBottom: '1px solid var(--jb-a-line)' }}>
            <div className="font-mono text-[11.5px] tracking-[0.1em] uppercase" style={{ color: 'var(--jb-a-ink-muted)' }}>Workspace / Applications</div>
            <div className="flex-1 min-w-[12px]" />
            {/* flexible width + minWidth:0 so the search box shrinks on narrow
                viewports instead of forcing the header wider than the screen */}
            <div className="flex items-center gap-[9px] rounded-full px-[15px] py-[9px] flex-[1_1_160px] max-w-[260px] min-w-0" style={{ background: 'var(--jb-a-control)', border: '1px solid var(--jb-a-line-strong)' }}>
              <span className="text-sm" style={{ color: 'var(--jb-a-ink-muted)' }}>⌕</span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter applications…"
                aria-label="Filter applications"
                className="flex-1 border-none bg-transparent font-sans text-sm min-w-0 focus:outline-none"
                style={{ color: 'var(--jb-a-ink)' }}
              />
            </div>
            <div className="flex rounded-full p-[3px]" style={{ background: 'var(--jb-a-control)', border: '1px solid var(--jb-a-line-strong)' }}>
              <button onClick={() => setView('board')} style={viewBtn(view === 'board')}>Board</button>
              <button onClick={() => setView('list')} style={viewBtn(view === 'list')}>List</button>
            </div>
          </header>

          {/* TITLE */}
          <div className="px-8 pt-[30px] pb-5 w-full">
            <div style={{ marginBottom: 2 }}>
              <PageHeader title="Application tracker" level="h1" />
              <p style={{ fontSize: 15.5, color: 'var(--jb-a-ink-muted)', margin: '10px 0 0' }}>
                {totalApplied} application{totalApplied === 1 ? '' : 's'} ·{' '}
                <span style={{ color: 'var(--jb-a-accent-2)', fontWeight: 600 }}>{activeConversations} active conversation{activeConversations === 1 ? '' : 's'}</span>
              </p>
            </div>
          </div>

          {/* ERROR STATE */}
          {!loading && error && (
            <div className="px-8 pt-3 pb-10 w-full">
              <div style={{ background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line)', borderRadius: 16 }}>
                <ErrorState error={error} onRetry={loadApplications} />
              </div>
            </div>
          )}

          {/* BOARD VIEW */}
          {!error && view === 'board' && (
            // minWidth:0 lets this flex child shrink below its content width so
            // overflowX:auto actually scrolls the board instead of widening the
            // whole page (horizontal-scroll bug on mobile).
            <div className="flex-1 min-w-0 overflow-x-auto px-8 pt-3 pb-10 [&::-webkit-scrollbar]:h-2.5">
              <div className="flex gap-3.5 min-w-min">
                {loading
                  ? COLUMNS.map((col) => <SkeletonColumn key={col.key} col={col} />)
                  : filteredColumns.map((col) => (
                      <div key={col.key} className="w-[300px] flex-shrink-0 flex flex-col">
                        <div className="flex items-center gap-[9px] px-1 pb-3.5">
                          <span className="w-[9px] h-[9px] rounded-full" style={{ background: col.color }} />
                          <span className="text-sm font-bold">{col.title}</span>
                          <span className="font-mono text-xs" style={{ color: 'var(--jb-a-ink-muted)' }}>{col.count ?? col.cards.length}</span>
                          <div className="flex-1" />
                          <Link href={appRoute('App Matches.dc.html')} title="Add application" className="text-[18px] leading-none no-underline" style={{ color: 'var(--jb-a-ink-muted)' }}>+</Link>
                        </div>
                        <div style={{ background: 'var(--jb-a-control)', border: '1px solid var(--jb-a-line)', borderRadius: 16, padding: 10, display: 'flex', flexDirection: 'column', gap: 10, minHeight: 160 }}>
                          {col.cards.length === 0 ? (
                            <div className="px-3 py-[26px] text-center text-[12.5px]" style={{ color: 'var(--jb-a-ink-muted)' }}>
                              {query ? 'No matches here' : 'Nothing yet'}
                            </div>
                          ) : (
                            col.cards.map((c) => (
                              <Link
                                key={c.id}
                                href={appRoute('App Application Detail.dc.html')}
                                className="block transition-[border-color,transform] duration-150 hover:-translate-y-px"
                                style={{ background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line)', borderRadius: 13, padding: 14, boxShadow: 'var(--jb-a-shadow-card)', textDecoration: 'none', color: 'inherit' }}
                              >
                                <div className="flex items-center gap-[11px] mb-[11px]">
                                  <Badge variant="avatar" hue={c.hue} style={{ width: 36, height: 36, borderRadius: 9, fontSize: 13 }}>{c.logo}</Badge>
                                  <div className="flex-1 min-w-0">
                                    <div className="font-semibold text-sm whitespace-nowrap overflow-hidden text-ellipsis">{c.role}</div>
                                    <div className="text-xs" style={{ color: 'var(--jb-a-ink-muted)' }}>{c.company}</div>
                                  </div>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <Badge tone={c.metaTone}>{c.meta}</Badge>
                                  {c.date && <span className="text-[11.5px]" style={{ color: 'var(--jb-a-ink-muted)' }}>{c.date}</span>}
                                </div>
                              </Link>
                            ))
                          )}
                        </div>
                      </div>
                    ))}
              </div>
            </div>
          )}

          {/* LIST VIEW */}
          {!error && view === 'list' && (
            <div className="flex-1 px-8 pt-3 pb-10 w-full">
              {loading ? (
                <div className="flex flex-col gap-2.5">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-16 rounded-[13px] animate-jb-pulse" style={{ background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line)' }} />
                  ))}
                </div>
              ) : flatList.length === 0 ? (
                <div className="px-5 py-[60px] text-center" style={{ color: 'var(--jb-a-ink-muted)' }}>
                  <div className="font-display text-[26px] mb-2" style={{ color: 'var(--jb-a-ink)' }}>Nothing here yet</div>
                  <p className="text-[14.5px] mb-5">
                    {query ? 'No applications match your filter.' : 'Applications you submit will show up in your pipeline.'}
                  </p>
                  <Button href={appRoute('App Matches.dc.html')} style={{ borderRadius: 999 }}>Browse matches →</Button>
                </div>
              ) : (
                <div style={{ background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line)', borderRadius: 16, overflow: 'hidden' }}>
                  {flatList.map((c, i) => (
                    <Link
                      key={c.id}
                      href={appRoute('App Application Detail.dc.html')}
                      className="flex items-center gap-3.5 px-[18px] py-3.5 no-underline text-inherit"
                      style={i < flatList.length - 1 ? { borderBottom: '1px solid var(--jb-a-line)' } : undefined}
                    >
                      <Badge variant="avatar" hue={c.hue} style={{ width: 38, height: 38, borderRadius: 9, fontSize: 13 }}>{c.logo}</Badge>
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-[14.5px] whitespace-nowrap overflow-hidden text-ellipsis">{c.role}</div>
                        <div className="text-[12.5px]" style={{ color: 'var(--jb-a-ink-muted)' }}>{c.company}</div>
                      </div>
                      <span className="inline-flex items-center gap-[7px] text-[12.5px]" style={{ color: 'var(--jb-a-ink-muted)' }}>
                        <span className="w-2 h-2 rounded-full" style={{ background: c.columnColor }} />
                        {c.columnTitle}
                      </span>
                      <Badge tone={c.metaTone}>{c.meta}</Badge>
                      {c.date && <span className="text-[11.5px] w-16 text-right" style={{ color: 'var(--jb-a-ink-muted)' }}>{c.date}</span>}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </>
  );
}
