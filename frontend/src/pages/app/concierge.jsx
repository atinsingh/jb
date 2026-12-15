'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import AppTopNav from '@/components/app/AppTopNav';
import { EmptyState, ErrorState } from '@/components/app/AppStates';
import SlotPicker from '@/components/concierge/SlotPicker';
import { getConciergeCoaches, getMyConciergeBookings, cancelConciergeBooking, reportConciergeMissed, getConciergeBookingSlots, rescheduleConciergeBooking, getConciergeCallAccess, conciergeDurationLabel, initials } from '@/services/conciergeApi';

const ConciergeCall = dynamic(() => import('@/components/concierge/ConciergeCall'), { ssr: false });

const whenLabel = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function AppConcierge() {
  const router = useRouter();
  const [coaches, setCoaches] = useState([]);
  const [feeRate, setFeeRate] = useState(0.2);
  const [coachError, setCoachError] = useState(null);
  const [payError, setPayError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [bookings, setBookings] = useState([]);
  const [bookingsLoaded, setBookingsLoaded] = useState(false);
  const [working, setWorking] = useState(null);
  const [brokenPictures, setBrokenPictures] = useState({});
  const [joinedId, setJoinedId] = useState(null);
  const [joinNotice, setJoinNotice] = useState(false);
  const [rescheduling, setRescheduling] = useState(null);
  const [rescheduleTo, setRescheduleTo] = useState('');
  const joinHandled = useRef(false);

  useEffect(() => {
    let cancelled = false;
    getConciergeCoaches()
      .then((res) => {
        if (cancelled) return;
        setCoaches(res?.coaches || []);
        setFeeRate(res?.feeRate ?? 0.2);
      })
      .catch((err) => { if (!cancelled) setCoachError(err); })
      .finally(() => { if (!cancelled) setLoading(false); });
    getMyConciergeBookings()
      .then((res) => { if (!cancelled) setBookings(res?.bookings || []); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setBookingsLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  // Coming back from checkout: the payment may have just created the booking.
  useEffect(() => {
    if (!router.isReady || !router.query.paid) return;
    getMyConciergeBookings()
      .then((res) => setBookings(res?.bookings || []))
      .catch(() => {});
  }, [router.isReady, router.query.paid]);

  // The booking email links here with ?join=<bookingId>; open that call once bookings are known.
  const joinParam = typeof router.query.join === 'string' ? router.query.join : '';
  useEffect(() => {
    if (!router.isReady || !joinParam || !bookingsLoaded || joinHandled.current) return;
    joinHandled.current = true;
    if (bookings.find((booking) => booking.id === joinParam)?.canJoin) setJoinedId(joinParam);
    else setJoinNotice(true);
  }, [router.isReady, joinParam, bookingsLoaded, bookings]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return coaches;
    return coaches.filter((coach) => [coach.name, coach.headline, coach.bio, ...(coach.specialties || []), ...(coach.languages || []), coach.timezone]
      .filter(Boolean).join(' ').toLowerCase().includes(q));
  }, [coaches, query]);

  const joinedBooking = bookings.find((booking) => booking.id === joinedId) || null;
  const loadRescheduleSlots = useCallback(
    (from, to) => getConciergeBookingSlots(rescheduling, from, to).then((res) => res?.slots || []),
    [rescheduling],
  );

  const changeBooking = async (id, action) => {
    setWorking(id);
    setPayError(null);
    try {
      await action(id);
      const res = await getMyConciergeBookings();
      setBookings(res?.bookings || []);
      return true;
    } catch (err) {
      setPayError({ id, message: err?.message || 'Could not update that booking' });
      return false;
    } finally {
      setWorking(null);
    }
  };

  const saveReschedule = async (id) => {
    const saved = await changeBooking(id, () => rescheduleConciergeBooking(id, rescheduleTo));
    if (saved) {
      setRescheduling(null);
      setRescheduleTo('');
    }
  };

  const keepCurrentTime = () => {
    setRescheduling(null);
    setRescheduleTo('');
  };

  const field = { background: 'var(--jb-v3-control)', color: 'var(--jb-v3-fg)', border: '1px solid var(--jb-v3-line)', borderRadius: 2, font: 'inherit' };
  const action = { font: 'inherit', fontWeight: 700, borderRadius: 2, padding: '10px 14px', cursor: 'pointer', textDecoration: 'none', display: 'inline-block' };
  const primaryAction = { ...action, color: 'var(--jb-v3-accent-ink)', background: 'var(--jb-v3-accent)', border: 'none' };
  const quietAction = { ...action, color: 'var(--jb-v3-fg)', background: 'var(--jb-v3-control)', border: '1px solid var(--jb-v3-line)' };

  return (
    <>
      <Head><title>Concierge · Find a coach — Jobocate</title></Head>
      <div id="jbapp" style={{ minHeight: '100vh', background: 'var(--jb-v3-bg)', color: 'var(--jb-v3-fg)', fontFamily: 'var(--jb-v3-font-display)' }}>
        <AppTopNav />
        <main style={{ width: '100%', maxWidth: 1200, margin: '0 auto', padding: '32px 24px 64px' }}>
          <p style={{ fontFamily: 'var(--jb-v3-font-mono)', fontSize: 11.5, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--jb-v3-fg-3)', margin: '0 0 8px' }}>Concierge</p>
          <h1 style={{ fontSize: 36, fontWeight: 650, letterSpacing: '-0.03em', margin: '0 0 8px', color: 'var(--jb-v3-fg)' }}>Find a coach</h1>
          <p style={{ fontSize: 15, lineHeight: 1.5, color: 'var(--jb-v3-fg-2)', margin: '0 0 20px' }}>
            Pick one of the lengths this concierge offers. You pay their hourly rate for that length. Jobocate keeps {Math.round(feeRate * 100)}%, and the coach is paid monthly on the 2nd. Choose a time on the coach&apos;s page, pay, and join the video call here when it starts.
          </p>
          <label style={{ display: 'block', marginBottom: 20 }}>
            <span className="jb-skip">Search coaches</span>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name, specialty, or language" aria-label="Search coaches" style={{ ...field, width: '100%', padding: '12px 14px', fontSize: 14 }} />
          </label>
          {router.query.paid && <p role="status">Payment received. Your session is booked. Join the call from your bookings below.</p>}
          {router.query.canceled && <p>Checkout canceled. You have not been charged.</p>}
          {joinedBooking && (
            <div style={{ margin: '0 0 20px' }}>
              <ConciergeCall
                key={joinedBooking.id}
                title={`Session with ${joinedBooking.counterpartName}`}
                getAccess={() => getConciergeCallAccess(joinedBooking.id)}
                onLeave={() => setJoinedId(null)}
              />
            </div>
          )}
          {joinNotice && <p role="status" style={{ margin: '0 0 20px' }}>This call opens 10 minutes before the start.</p>}
          {bookings.length > 0 && (
            <section aria-label="Your concierge bookings" style={{ margin: '0 0 20px', padding: 16, background: 'var(--jb-v3-panel)', border: '1px solid var(--jb-v3-line)', borderRadius: 2 }}>
              <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>Your bookings</h2>
              <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 10 }}>
                {bookings.map((booking) => {
                  const length = Number.isFinite(Number(booking.minutes)) ? conciergeDurationLabel(booking.minutes) : 'Paid session';
                  const busy = working === booking.id;
                  return (
                    <li key={booking.id} style={{ display: 'grid', gap: 8, padding: 12, border: '1px solid var(--jb-v3-line)', borderRadius: 2 }}>
                      <strong>{length} with {booking.counterpartName}</strong>
                      {booking.phase === 'returned' ? (
                        <p style={{ margin: 0, fontSize: 14 }}>Returned. This payment is not part of a payout.</p>
                      ) : booking.startsAt && (booking.phase === 'scheduled' || booking.phase === 'pending') ? (
                        <p style={{ margin: 0, fontSize: 14 }}>Scheduled for {whenLabel(booking.startsAt)}.</p>
                      ) : booking.phase === 'paid' ? (
                        <p style={{ margin: 0, fontSize: 14 }}>Paid to the coach on the monthly payout.</p>
                      ) : (
                        <p style={{ margin: 0, fontSize: 14 }}>Paid. Waiting for the session time.</p>
                      )}
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {booking.canJoin ? <button type="button" onClick={() => setJoinedId(booking.id)} style={primaryAction}>Join call</button> : null}
                        {booking.canReschedule ? <button type="button" onClick={() => { setRescheduling(booking.id); setRescheduleTo(''); }} disabled={busy} style={quietAction}>Reschedule</button> : null}
                        {booking.canCancel ? <button type="button" onClick={() => changeBooking(booking.id, cancelConciergeBooking)} disabled={busy} style={quietAction}>Cancel and refund</button> : null}
                        {booking.canReportMissed ? <button type="button" onClick={() => changeBooking(booking.id, reportConciergeMissed)} disabled={busy} style={quietAction}>This session did not happen</button> : null}
                        <Link href={`/app/messages?coach=${booking.counterpartId}`} style={quietAction}>Message</Link>
                      </div>
                      {rescheduling === booking.id && (
                        <div style={{ display: 'grid', gap: 8 }}>
                          <SlotPicker loadSlots={loadRescheduleSlots} value={rescheduleTo} onChange={setRescheduleTo} disabled={busy} />
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button type="button" onClick={() => saveReschedule(booking.id)} disabled={!rescheduleTo || busy} style={primaryAction}>{busy ? 'Saving…' : 'Save new time'}</button>
                            <button type="button" onClick={keepCurrentTime} disabled={busy} style={quietAction}>Keep current time</button>
                          </div>
                        </div>
                      )}
                      {payError?.id === booking.id && <p role="alert" style={{ margin: 0 }}>{payError.message}</p>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {coachError && <ErrorState error={coachError} />}
          {loading ? <p role="status">Loading coaches…</p> : visible.length === 0 ? (
            <EmptyState icon="◇" title={coaches.length ? 'No coaches match that search' : 'No coaches are available yet'} hint={coaches.length ? 'Try another name, specialty, or language.' : 'When a concierge publishes a profile, they show up here.'} />
          ) : visible.map((coach) => {
            const selected = router.query.coach === coach.id;
            return (
              <article id={`coach-${coach.id}`} key={coach.id} style={{ display: 'grid', gap: 8, padding: 18, marginBottom: 12, background: 'var(--jb-v3-panel)', border: `1px solid ${selected ? 'var(--jb-v3-accent)' : 'var(--jb-v3-line)'}`, borderRadius: 2 }}>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  {coach.picture && brokenPictures[coach.id] !== coach.picture ? (
                    <img src={coach.picture} alt={coach.name} onError={() => setBrokenPictures((previous) => ({ ...previous, [coach.id]: coach.picture }))} style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover', flex: '0 0 40px' }} />
                  ) : (
                    <span aria-hidden style={{ width: 40, height: 40, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--jb-v3-control)', color: 'var(--jb-v3-fg)', fontWeight: 700 }}>{initials(coach.name)}</span>
                  )}
                  <div>
                    <strong style={{ display: 'block', color: 'var(--jb-v3-fg)' }}><Link href={`/app/concierge/${coach.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>{coach.name}</Link></strong>
                    <span style={{ color: 'var(--jb-v3-fg-2)', fontSize: 14 }}>{coach.headline}</span>
                  </div>
                </div>
                {coach.bio && <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: 'var(--jb-v3-fg-2)' }}>{coach.bio}</p>}
                <p style={{ margin: 0, fontSize: 13, color: 'var(--jb-v3-fg-3)' }}>Pick a length and a time, then pay.</p>
                <span style={{ fontSize: 13, color: 'var(--jb-v3-fg-2)' }}>
                  CA${coach.hourlyRate}/hour
                  {coach.specialties?.length ? ` · ${coach.specialties.join(', ')}` : ''}
                  {coach.languages?.length ? ` · ${coach.languages.join(', ')}` : ''}
                  {coach.timezone ? ` · ${coach.timezone}` : ''}
                </span>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Link href={`/app/concierge/${coach.id}`} style={primaryAction}>Choose a time</Link>
                  <Link href={`/app/concierge/${coach.id}`} style={quietAction}>View profile</Link>
                  <Link href={`/app/messages?coach=${coach.id}`} style={quietAction}>Message</Link>
                </div>
              </article>
            );
          })}
        </main>
      </div>
    </>
  );
}
