const RADIUS = 15;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function bandColor(score) {
  if (score >= 85) return 'var(--jb-a-accent-2)';
  if (score >= 60) return 'var(--jb-a-status-warn)';
  return 'var(--jb-a-danger-ink)';
}

export default function MatchScoreRing({ score, size = 36 }) {
  if (score == null || Number.isNaN(score)) {
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: size,
          height: size,
          fontSize: 13,
          color: 'var(--jb-a-ink-muted)',
        }}
      >
        —
      </span>
    );
  }

  const clamped = Math.max(0, Math.min(100, score));
  const offset = CIRCUMFERENCE * (1 - clamped / 100);

  return (
    <svg width={size} height={size} viewBox="0 0 36 36" role="img" aria-label={`${clamped}% match`}>
      <circle cx="18" cy="18" r={RADIUS} fill="none" stroke="var(--jb-a-line)" strokeWidth="4" />
      <circle
        cx="18"
        cy="18"
        r={RADIUS}
        fill="none"
        stroke={bandColor(clamped)}
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={CIRCUMFERENCE}
        strokeDashoffset={offset}
        transform="rotate(-90 18 18)"
      />
      <text
        x="18"
        y="22"
        textAnchor="middle"
        fontFamily="var(--jb-font-display)"
        fontSize="10.5"
        fontWeight="700"
        fill="var(--jb-a-ink)"
      >
        {clamped}
      </text>
    </svg>
  );
}
