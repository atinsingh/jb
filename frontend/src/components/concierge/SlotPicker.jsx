import { useEffect, useMemo, useState } from 'react';

const WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const dayKey = (date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/**
 * Two-week slot picker. loadSlots(fromIso, toIso) resolves ISO UTC start strings.
 */
export default function SlotPicker({ loadSlots, value, onChange, disabled }) {
  const [page, setPage] = useState(0);
  const [slots, setSlots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [prevLoadSlots, setPrevLoadSlots] = useState(() => loadSlots);

  // A new loadSlots (e.g. another session length) restarts at the current two weeks.
  if (prevLoadSlots !== loadSlots) {
    setPrevLoadSlots(() => loadSlots);
    setPage(0);
  }

  useEffect(() => {
    let cancelled = false;
    const start = Date.now() + page * WINDOW_MS;
    setLoading(true);
    setError('');
    Promise.resolve()
      .then(() => loadSlots(new Date(start).toISOString(), new Date(start + WINDOW_MS).toISOString()))
      .then((result) => {
        if (!cancelled) setSlots(Array.isArray(result) ? result : []);
      })
      .catch((err) => {
        if (!cancelled) {
          setSlots([]);
          setError(err?.message || 'Could not load times.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadSlots, page]);

  const groups = useMemo(() => {
    const byDay = new Map();
    [...slots]
      .sort((a, b) => new Date(a) - new Date(b))
      .forEach((iso) => {
        const date = new Date(iso);
        const key = dayKey(date);
        if (!byDay.has(key)) {
          byDay.set(key, {
            label: date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
            items: [],
          });
        }
        byDay.get(key).items.push(iso);
      });
    return [...byDay.values()];
  }, [slots]);

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <button type="button" disabled={disabled || loading || page === 0} onClick={() => setPage((p) => p - 1)}>
          Earlier
        </button>
        <button type="button" disabled={disabled || loading} onClick={() => setPage((p) => p + 1)}>
          Later
        </button>
      </div>

      {error ? <p role="alert" style={{ color: 'var(--jb-v3-fg)' }}>{error}</p> : null}
      {loading ? <p style={{ color: 'var(--jb-v3-fg-2)' }}>Loading times…</p> : null}
      {!loading && !error && groups.length === 0 ? (
        <p style={{ color: 'var(--jb-v3-fg-2)' }}>No open times in these two weeks.</p>
      ) : null}

      {!loading && groups.map((group) => (
        <div key={group.label + group.items[0]}>
          <h4 style={{ margin: '6px 0', fontSize: 13, color: 'var(--jb-v3-fg)' }}>{group.label}</h4>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {group.items.map((iso) => {
              const selected = value === iso;
              return (
                <button
                  key={iso}
                  type="button"
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => onChange(iso)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: `1px solid ${selected ? 'var(--jb-v3-fg)' : 'var(--jb-v3-line)'}`,
                    background: selected ? 'var(--jb-v3-fg)' : 'var(--jb-v3-control)',
                    color: selected ? 'var(--jb-v3-panel)' : 'var(--jb-v3-fg)',
                    fontSize: 13,
                  }}
                >
                  {new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      <p style={{ margin: 0, fontSize: 12, color: 'var(--jb-v3-fg-2)' }}>
        Times are shown in your time zone ({timeZone}).
      </p>
    </div>
  );
}
