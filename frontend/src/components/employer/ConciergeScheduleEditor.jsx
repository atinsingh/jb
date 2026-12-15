'use client';

import { useState } from 'react';
import styles from '@/components/employer/EmployerWorkspace.module.css';

const DAYS = [
  { day: 1, name: 'Monday' },
  { day: 2, name: 'Tuesday' },
  { day: 3, name: 'Wednesday' },
  { day: 4, name: 'Thursday' },
  { day: 5, name: 'Friday' },
  { day: 6, name: 'Saturday' },
  { day: 0, name: 'Sunday' },
];
const field = { border: '1px solid var(--jb-v3-line-2)', borderRadius: 8, background: 'var(--jb-v3-control)', color: 'var(--jb-v3-fg)', padding: '7px 9px', font: 'inherit', fontSize: 13 };
const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' };
const heading = { margin: 0, fontSize: 13, fontWeight: 500, color: 'var(--jb-v3-fg)' };
const muted = { margin: 0, color: 'var(--jb-v3-fg-3)', fontSize: 13 };
const dayRow = { display: 'grid', gridTemplateColumns: '120px minmax(0, 1fr)', gap: 12, alignItems: 'start', padding: '10px 0', borderTop: '1px solid var(--jb-v3-line)' };

const toMinutes = (time) => { const [hours, minutes] = time.split(':').map(Number); return hours * 60 + minutes; };
const toTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
// New windows start an hour after the previous one ends, capped so the end never reads as 24:00 in a time input.
const nextWindow = (windows) => {
  const last = windows[windows.length - 1];
  if (!last) return { start: '09:00', end: '17:00' };
  const start = Math.min(last.end ? toMinutes(last.end) + 60 : 9 * 60, 22 * 60);
  return { start: toTime(start), end: toTime(start + 60) };
};
const suffix = (index) => (index === 0 ? '' : ` ${index + 1}`);
const byDate = (a, b) => a.override.date.localeCompare(b.override.date);

export default function ConciergeScheduleEditor({ weeklyHours, dateOverrides, onChange }) {
  const [newDate, setNewDate] = useState('');
  const setWeekly = (next) => onChange({ weeklyHours: next, dateOverrides });
  const setOverrides = (next) => onChange({ weeklyHours, dateOverrides: next });

  const editWeekly = (index, key, value) => setWeekly(weeklyHours.map((window, i) => (i === index ? { ...window, [key]: value } : window)));
  const removeWeekly = (index) => setWeekly(weeklyHours.filter((_, i) => i !== index));
  const addWeekly = (day) => setWeekly([...weeklyHours, { day, ...nextWindow(weeklyHours.filter((window) => window.day === day)) }]);

  const sortedOverrides = dateOverrides.map((override, index) => ({ override, index })).sort(byDate);
  const setOverrideWindows = (index, windows) => setOverrides(dateOverrides.map((override, i) => (i === index ? { ...override, windows } : override)));
  const editOverrideWindow = (index, windows, windowIndex, key, value) => setOverrideWindows(index, windows.map((window, i) => (i === windowIndex ? { ...window, [key]: value } : window)));
  const removeOverride = (index) => setOverrides(dateOverrides.filter((_, i) => i !== index));
  const addOverride = () => {
    if (!newDate || dateOverrides.some((override) => override.date === newDate)) return;
    setOverrides([...dateOverrides, { date: newDate, windows: [] }]);
    setNewDate('');
  };

  return (
    <div style={{ display: 'grid', gap: 22 }}>
      <div>
        <h3 style={heading}>Weekly hours</h3>
        {DAYS.map(({ day, name }) => {
          const windows = weeklyHours.map((window, index) => ({ window, index })).filter(({ window }) => window.day === day);
          return (
            <div key={day} style={dayRow}>
              <span style={{ fontSize: 13, color: 'var(--jb-v3-fg)', paddingTop: 7 }}>{name}</span>
              <div style={{ display: 'grid', gap: 8 }}>
                {windows.length === 0 && <p style={muted}>Unavailable</p>}
                {windows.map(({ window, index }, k) => (
                  <div key={index} style={rowStyle}>
                    <input type="time" step="900" aria-label={`${name} start${suffix(k)}`} value={window.start} onChange={(event) => editWeekly(index, 'start', event.target.value)} style={field} />
                    <span style={muted}>to</span>
                    <input type="time" step="900" aria-label={`${name} end${suffix(k)}`} value={window.end} onChange={(event) => editWeekly(index, 'end', event.target.value)} style={field} />
                    <button type="button" className={styles.button} aria-label={`Remove ${name} hours`} onClick={() => removeWeekly(index)}>Remove</button>
                  </div>
                ))}
                <div><button type="button" className={styles.button} onClick={() => addWeekly(day)}>Add hours on {name}</button></div>
              </div>
            </div>
          );
        })}
      </div>

      <div>
        <h3 style={heading}>Date changes</h3>
        {sortedOverrides.length === 0 && <p style={muted}>No date changes.</p>}
        {sortedOverrides.map(({ override, index }) => {
          const unavailable = override.windows.length === 0;
          const base = override.date;
          return (
            <div key={`${override.date}-${index}`} style={dayRow}>
              <span style={{ fontSize: 13, color: 'var(--jb-v3-fg)', paddingTop: 7 }}>{base}</span>
              <div style={{ display: 'grid', gap: 8 }}>
                <label style={{ ...rowStyle, fontSize: 13, color: 'var(--jb-v3-fg)' }}>
                  <input type="checkbox" checked={unavailable} onChange={(event) => setOverrideWindows(index, event.target.checked ? [] : [{ start: '09:00', end: '17:00' }])} />
                  <span>Unavailable all day</span>
                </label>
                {override.windows.map((window, k) => (
                  <div key={k} style={rowStyle}>
                    <input type="time" step="900" aria-label={`${base} start${suffix(k)}`} value={window.start} onChange={(event) => editOverrideWindow(index, override.windows, k, 'start', event.target.value)} style={field} />
                    <span style={muted}>to</span>
                    <input type="time" step="900" aria-label={`${base} end${suffix(k)}`} value={window.end} onChange={(event) => editOverrideWindow(index, override.windows, k, 'end', event.target.value)} style={field} />
                    <button type="button" className={styles.button} aria-label={`Remove ${base} hours`} onClick={() => setOverrideWindows(index, override.windows.filter((_, i) => i !== k))}>Remove</button>
                  </div>
                ))}
                {!unavailable && <div><button type="button" className={styles.button} onClick={() => setOverrideWindows(index, [...override.windows, nextWindow(override.windows)])}>Add hours on {base}</button></div>}
                <div><button type="button" className={styles.button} onClick={() => removeOverride(index)}>Remove date change</button></div>
              </div>
            </div>
          );
        })}
        <div style={{ ...rowStyle, paddingTop: 10, borderTop: '1px solid var(--jb-v3-line)' }}>
          <input type="date" aria-label="Date to change" value={newDate} onChange={(event) => setNewDate(event.target.value)} style={field} />
          <button type="button" className={styles.button} onClick={addOverride}>Add date change</button>
        </div>
      </div>
    </div>
  );
}
