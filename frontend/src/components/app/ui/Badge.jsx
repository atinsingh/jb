const AVATAR_HUES = ['blue', 'coral', 'violet'];

// Deterministic so the same company always gets the same badge color across
// renders and screens — a simple string hash, not cryptographic.
export function hueForLabel(label = '') {
  const str = String(label);
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0;
  }
  return AVATAR_HUES[Math.abs(hash) % AVATAR_HUES.length];
}

const AVATAR_HUE_STYLE = {
  blue: { background: 'var(--jb-a-avatar-blue-bg)', color: 'var(--jb-a-avatar-blue-ink)' },
  coral: { background: 'var(--jb-a-avatar-coral-bg)', color: 'var(--jb-a-avatar-coral-ink)' },
  violet: { background: 'var(--jb-a-avatar-violet-bg)', color: 'var(--jb-a-avatar-violet-ink)' },
};

export default function Badge({ tone = 'neutral', variant = 'pill', hue = 'blue', children, style, ...rest }) {
  if (variant === 'avatar') {
    const avatarBase = {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: 46,
      height: 46,
      flexShrink: 0,
      borderRadius: 12,
      fontFamily: 'var(--jb-font-display)',
      fontSize: 14,
      fontWeight: 700,
    };
    return (
      <span style={{ ...avatarBase, ...AVATAR_HUE_STYLE[hue], ...style }} {...rest}>
        {children}
      </span>
    );
  }

  const toneStyle = {
    neutral: {
      background: 'var(--jb-a-control)',
      border: '1px solid var(--jb-a-line)',
      color: 'var(--jb-a-ink-2)',
    },
    success: {
      background: 'var(--jb-a-chip-success-bg)',
      border: '1px solid var(--jb-a-tint-line)',
      color: 'var(--jb-a-accent-2)',
    },
    warn: {
      background: 'var(--jb-a-warn-bg)',
      border: '1px solid var(--jb-a-warn-line)',
      color: 'var(--jb-a-status-warn)',
    },
    danger: {
      background: 'var(--jb-a-danger-bg)',
      border: '1px solid var(--jb-a-danger-line)',
      color: 'var(--jb-a-danger-ink)',
    },
  }[tone];

  const base = {
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: 12.5,
    fontWeight: 600,
    padding: '3px 9px',
    borderRadius: 999,
  };

  return (
    <span style={{ ...base, ...toneStyle, ...style }} {...rest}>
      {children}
    </span>
  );
}
