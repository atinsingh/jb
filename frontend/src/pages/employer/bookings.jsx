'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { AppShell } from '@/components/app/AppTopNav';
import EmployerSidebar from '@/components/employer/EmployerSidebar';
import { ErrorState, LoadingState } from '@/components/employer/EmployerStates';
import SlotPicker from '@/components/concierge/SlotPicker';
import styles from '@/components/employer/EmployerWorkspace.module.css';
import { employerBillingApi } from '@/services/employerApi';
import { conciergeCad, conciergeDurationLabel } from '@/services/conciergeApi';

const ConciergeCall = dynamic(() => import('@/components/concierge/ConciergeCall'), { ssr: false });

const phaseLabel = {
  unscheduled: 'Not booked yet',
  scheduled: 'Scheduled',
  pending: 'Pending this month',
  paid: 'Paid',
  returned: 'Returned',
};

export default function EmployerBookings() {
  const router = useRouter();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState('');
  const [callId, setCallId] = useState(null);
  const [joinNotice, setJoinNotice] = useState('');
  const [rescheduleId, setRescheduleId] = useState(null);
  const [newStart, setNewStart] = useState(null);
  const handledJoin = useRef(false);

  const load = () => employerBillingApi.conciergeBookings()
    .then((res) => setData(res))
    .catch((err) => setError(err));

  useEffect(() => {
    let cancelled = false;
    load().finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  // The booking email links here with ?join=<id>. Open the call once, or say when it opens.
  useEffect(() => {
    const joinId = router.query.join;
    if (!data || !joinId || handledJoin.current) return;
    handledJoin.current = true;
    const booking = data.bookings?.find((item) => item.id === joinId);
    if (booking?.canJoin) setCallId(booking.id);
    else if (booking) setJoinNotice('This call opens 10 minutes before the start.');
  }, [data, router.query.join]);

  // Stable while one booking is being rescheduled, so SlotPicker does not reload on every pick.
  const loadSlots = useCallback(
    (from, to) => employerBillingApi.conciergeBookingSlots(rescheduleId, from, to).then((res) => res.slots),
    [rescheduleId],
  );

  const cancel = async (id) => {
    setBusy(id); setActionError('');
    try { await employerBillingApi.cancelConciergeBooking(id); await load(); }
    catch (err) { setActionError(err?.message || 'Could not cancel this booking.'); }
    finally { setBusy(''); }
  };

  const startReschedule = (id) => {
    setActionError(''); setRescheduleId(id); setNewStart(null);
  };

  const closeReschedule = () => { setRescheduleId(null); setNewStart(null); };

  const saveReschedule = async (id) => {
    setBusy(id); setActionError('');
    try {
      await employerBillingApi.rescheduleConciergeBooking(id, newStart);
      closeReschedule();
      await load();
    } catch (err) { setActionError(err?.message || 'Could not move this booking.'); }
    finally { setBusy(''); }
  };

  const callBooking = data?.bookings?.find((item) => item.id === callId);

  return (
    <>
      <Head><title>Bookings · Employer · Jobocate</title></Head>
      <div id="emapp" className={styles.workspace}>
        <EmployerSidebar />
        <AppShell>
          <main className={styles.main}>
            <header className={styles.heading}>
              <div>
                <p className={styles.eyebrow}>Concierge</p>
                <h1>Bookings</h1>
                <p className={styles.muted}>Payouts run on the 2nd, Toronto time, for sessions earned before this month. A session still inside its one-day dispute window is pending, not owed.</p>
              </div>
            </header>
            {loading ? <LoadingState label="Loading bookings…" tone="dark" /> : error ? <ErrorState error={error} tone="dark" /> : (
              <>
                <p>Owed on the next payout: CA${conciergeCad((data?.owedShareCents || 0) / 100)}. Pending this month: CA${conciergeCad((data?.pendingShareCents || 0) / 100)}.{data?.lastPayout ? ` Last payout CA$${conciergeCad(data.lastPayout.totalCents / 100)} on ${new Date(data.lastPayout.paidOutAt).toLocaleDateString()}.` : ''}</p>
                {callId ? (
                  <ConciergeCall
                    key={callId}
                    title={`Session with ${callBooking?.counterpartName || 'candidate'}`}
                    getAccess={() => employerBillingApi.conciergeCallAccess(callId)}
                    onLeave={() => setCallId(null)}
                  />
                ) : null}
                {joinNotice ? <p role="status">{joinNotice}</p> : null}
                {actionError ? <p role="alert" style={{ color: 'var(--jb-v3-fg)' }}>{actionError}</p> : null}
                {(data?.bookings || []).length === 0 ? <p>No concierge bookings yet.</p> : (
                  <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 12 }}>
                    {(data.bookings || []).map((booking) => (
                      <li key={booking.id} style={{ padding: 12, border: '1px solid var(--jb-v3-line)' }}>
                        <strong>{booking.counterpartName}</strong>
                        <p style={{ margin: '6px 0' }}>{Number.isFinite(Number(booking.minutes)) ? conciergeDurationLabel(booking.minutes) : 'Session'} · {phaseLabel[booking.phase] || booking.phase} · You receive CA${conciergeCad((booking.shareCents || 0) / 100)}</p>
                        {booking.startsAt ? <p style={{ margin: '6px 0' }}>{new Date(booking.startsAt).toLocaleString()} to {booking.endsAt ? new Date(booking.endsAt).toLocaleString() : 'an open end'}</p> : null}
                        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {booking.canJoin ? <button type="button" onClick={() => { setActionError(''); setCallId(booking.id); }}>Join call</button> : null}
                          {booking.canReschedule ? <button type="button" onClick={() => startReschedule(booking.id)} disabled={busy === booking.id}>Reschedule</button> : null}
                          {booking.canCancel ? <button type="button" onClick={() => cancel(booking.id)} disabled={busy === booking.id}>{busy === booking.id ? 'Canceling…' : 'Cancel and refund'}</button> : null}
                        </span>
                        {rescheduleId === booking.id ? (
                          <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
                            <SlotPicker key={booking.id} loadSlots={loadSlots} value={newStart} onChange={setNewStart} disabled={busy === booking.id} />
                            <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              <button type="button" onClick={() => saveReschedule(booking.id)} disabled={!newStart || busy === booking.id}>{busy === booking.id ? 'Saving…' : 'Save new time'}</button>
                              <button type="button" onClick={closeReschedule} disabled={busy === booking.id}>Keep current time</button>
                            </span>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </main>
        </AppShell>
      </div>
    </>
  );
}
