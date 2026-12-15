import { useEffect, useState } from 'react';
import { LiveKitRoom, VideoConference } from '@livekit/components-react';
import '@livekit/components-styles';

/**
 * In-app video call for a concierge session. Load with next/dynamic (ssr: false).
 * getAccess() resolves { url, token } from the backend (LiveKit room join).
 */
export default function ConciergeCall({ getAccess, onLeave, title }) {
  const [access, setAccess] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => getAccess())
      .then((result) => {
        if (!cancelled) setAccess(result);
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || 'Could not join the call.');
      });
    return () => {
      cancelled = true;
    };
    // getAccess is expected to be stable for the lifetime of the call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section aria-label={title || 'Video call'}>
      {error ? (
        <div>
          <p role="alert" style={{ color: 'var(--jb-v3-fg)' }}>{error}</p>
          <button type="button" onClick={onLeave}>Close</button>
        </div>
      ) : !access ? (
        <p style={{ color: 'var(--jb-v3-fg-2)' }}>Connecting…</p>
      ) : (
        <LiveKitRoom
          serverUrl={access.url}
          token={access.token}
          connect
          video
          audio
          data-lk-theme="default"
          onDisconnected={onLeave}
          style={{ height: '70vh' }}
        >
          <VideoConference />
        </LiveKitRoom>
      )}
    </section>
  );
}
