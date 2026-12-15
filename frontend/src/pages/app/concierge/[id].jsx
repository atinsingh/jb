'use client';

import { useCallback, useEffect, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import AppTopNav from '@/components/app/AppTopNav';
import { ErrorState } from '@/components/app/AppStates';
import SlotPicker from '@/components/concierge/SlotPicker';
import { getConciergeCoach, getConciergeSlots, buyConciergeHours, conciergeCad, conciergeDurationLabel, conciergeDurationPrice, initials } from '@/services/conciergeApi';

export default function AppConciergeCoach() {
  const router = useRouter();
  const id = typeof router.query.id === 'string' ? router.query.id : '';
  const [coach, setCoach] = useState(null);
  const [status, setStatus] = useState('loading');
  const [loadError, setLoadError] = useState(null);
  const [minutes, setMinutes] = useState(null);
  const [startsAt, setStartsAt] = useState('');
  const [slotsKey, setSlotsKey] = useState(0);
  const [buying, setBuying] = useState(false);
  const [payError, setPayError] = useState(null);
  const [pictureBroken, setPictureBroken] = useState(false);

  useEffect(() => {
    if (!router.isReady) return;
    setCoach(null);
    setMinutes(null);
    setStartsAt('');
    setPayError(null);
    setBuying(false);
    setPictureBroken(false);
    setLoadError(null);
    if (!id) { setStatus('missing'); return; }
    let cancelled = false;
    setStatus('loading');
    getConciergeCoach(id)
      .then((res) => {
        if (cancelled) return;
        setCoach(res?.coach || null);
        setStatus(res?.coach ? 'ready' : 'missing');
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err);
        setStatus(err?.status === 404 ? 'missing' : 'error');
      });
    return () => { cancelled = true; };
  }, [router.isReady, id]);

  const field = { background: 'var(--jb-v3-control)', color: 'var(--jb-v3-fg)', border: '1px solid var(--jb-v3-line)', borderRadius: 2, font: 'inherit' };
  const action = { font: 'inherit', fontWeight: 700, borderRadius: 2, padding: '10px 14px', cursor: 'pointer', textDecoration: 'none', display: 'inline-block' };
  const primaryAction = { ...action, color: 'var(--jb-v3-accent-ink)', background: 'var(--jb-v3-accent)', border: 'none' };
  const quietAction = { ...action, color: 'var(--jb-v3-fg)', background: 'var(--jb-v3-control)', border: '1px solid var(--jb-v3-line)' };

  const coachId = coach?.id;
  const selected = (coach?.durations || []).includes(minutes) ? minutes : (coach?.durations?.[0] ?? 0);
  // SlotPicker reloads whenever loadSlots changes, so this is keyed on the coach and length only.
  const loadSlots = useCallback(
    (from, to) => getConciergeSlots(coachId, selected, from, to).then((res) => res?.slots || []),
    [coachId, selected],
  );

  const buy = async () => {
    setBuying(true);
    setPayError(null);
    try {
      const result = await buyConciergeHours(coach.id, selected, startsAt);
      if (!result.url) throw new Error('Checkout is unavailable. Please try again.');
      window.location.assign(result.url);
    } catch (err) {
      const message = err?.message || 'Checkout failed';
      setPayError(/yourself/i.test(message)
        ? 'This concierge profile belongs to the account you are signed in with. Sign in as a different candidate to pay.'
        : message);
      setStartsAt('');
      setSlotsKey((key) => key + 1);
      setBuying(false);
    }
  };

  const title = coach ? `${coach.name} · Concierge — Jobocate` : 'Concierge — Jobocate';

  return (
    <>
      <Head><title>{title}</title></Head>
      <div id="jbapp" style={{ minHeight: '100vh', background: 'var(--jb-v3-bg)', color: 'var(--jb-v3-fg)', fontFamily: 'var(--jb-v3-font-display)' }}>
        <AppTopNav />
        <main style={{ width: '100%', maxWidth: 800, margin: '0 auto', padding: '32px 24px 64px' }}>
          {status === 'ready' && <p style={{ margin: '0 0 16px' }}><Link href="/app/concierge" style={{ color: 'var(--jb-v3-fg-2)', fontSize: 14 }}>← Back to coaches</Link></p>}
          {status === 'loading' && <p role="status">Loading coach…</p>}
          {status === 'missing' && (
            <p style={{ fontSize: 16 }}>This coach is not available. <Link href="/app/concierge" style={{ color: 'var(--jb-v3-fg)' }}>Back to coaches</Link></p>
          )}
          {status === 'error' && (
            <>
              <ErrorState error={loadError} />
              <p style={{ margin: '16px 0 0' }}><Link href="/app/concierge" style={{ color: 'var(--jb-v3-fg-2)', fontSize: 14 }}>← Back to coaches</Link></p>
            </>
          )}
          {status === 'ready' && coach && (
            <article style={{ display: 'grid', gap: 14, padding: 24, background: 'var(--jb-v3-panel)', border: '1px solid var(--jb-v3-line)', borderRadius: 2 }}>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
                {coach.picture && !pictureBroken ? (
                  <img src={coach.picture} alt={coach.name} onError={() => setPictureBroken(true)} style={{ width: 72, height: 72, borderRadius: '50%', objectFit: 'cover', flex: '0 0 72px' }} />
                ) : (
                  <span aria-hidden style={{ width: 72, height: 72, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--jb-v3-control)', color: 'var(--jb-v3-fg)', fontWeight: 700, fontSize: 22, flex: '0 0 72px' }}>{initials(coach.name)}</span>
                )}
                <div>
                  <h1 style={{ fontSize: 28, fontWeight: 650, letterSpacing: '-0.02em', margin: 0, color: 'var(--jb-v3-fg)' }}>{coach.name}</h1>
                  {coach.headline && <p style={{ margin: '4px 0 0', color: 'var(--jb-v3-fg-2)', fontSize: 15 }}>{coach.headline}</p>}
                </div>
              </div>
              {coach.bio && <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6, color: 'var(--jb-v3-fg-2)', whiteSpace: 'pre-line' }}>{coach.bio}</p>}
              <p style={{ margin: 0, fontSize: 14, color: 'var(--jb-v3-fg-2)' }}>
                {coach.yearsExperience != null ? `${coach.yearsExperience} years experience · ` : ''}CA${coach.hourlyRate}/hour
                {coach.timezone ? ` · ${coach.timezone}` : ''}
              </p>
              {coach.specialties?.length ? (
                <div>
                  <h2 style={{ fontSize: 14, margin: '0 0 6px', color: 'var(--jb-v3-fg-3)' }}>Specialties</h2>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, color: 'var(--jb-v3-fg)' }}>
                    {coach.specialties.map((specialty) => <li key={specialty}>{specialty}</li>)}
                  </ul>
                </div>
              ) : null}
              {coach.languages?.length ? (
                <p style={{ margin: 0, fontSize: 14, color: 'var(--jb-v3-fg-2)' }}>Languages: {coach.languages.join(', ')}</p>
              ) : null}
              <div>
                <h2 style={{ fontSize: 14, margin: '0 0 6px', color: 'var(--jb-v3-fg-3)' }}>Session lengths</h2>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, color: 'var(--jb-v3-fg)' }}>
                  {(coach.durations || []).map((m) => <li key={m}>{conciergeDurationLabel(m)} · CA${conciergeCad(conciergeDurationPrice(coach.hourlyRate, m))}</li>)}
                </ul>
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'var(--jb-v3-fg-2)', fontSize: 13 }}>
                  Duration
                  <select aria-label="Session length" value={selected || ''} onChange={(event) => { setMinutes(Number(event.target.value)); setStartsAt(''); }} style={{ ...field, padding: '8px 10px' }}>
                    {(coach.durations || []).map((m) => <option key={m} value={m}>{conciergeDurationLabel(m)} · CA${conciergeCad(conciergeDurationPrice(coach.hourlyRate, m))}</option>)}
                  </select>
                </label>
              </div>
              {(coach.durations || []).length ? (
                <SlotPicker key={slotsKey} loadSlots={loadSlots} value={startsAt} onChange={setStartsAt} disabled={buying} />
              ) : null}
              {startsAt ? (
                <p style={{ margin: 0, fontSize: 14 }}>
                  Chosen time: {new Date(startsAt).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                </p>
              ) : null}
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" onClick={buy} disabled={buying || !startsAt || !(coach.durations || []).length} style={primaryAction}>
                  {buying ? 'Opening checkout…' : `Pay CA$${conciergeCad(conciergeDurationPrice(coach.hourlyRate, selected))} and book`}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <Link href={`/app/messages?coach=${coach.id}`} style={quietAction}>Message</Link>
              </div>
              {payError && <p role="alert" style={{ margin: 0, color: 'var(--jb-v3-fg)' }}>{payError}</p>}
            </article>
          )}
        </main>
      </div>
    </>
  );
}
