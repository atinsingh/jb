'use client';

/**
 * Jobocate logo — the single source of truth for the brand mark.
 *
 * The design system's mark: a bracketed "[J]" (the J-hook is the accent) next to
 * a lowercase `jobocate` JetBrains Mono wordmark. Use this everywhere instead of
 * hand-coding a wordmark, so the logo can never drift between pages again.
 *
 *   theme="light"  → marketing / cream surfaces (dark wordmark)
 *   theme="dark"   → app rail / dark surfaces (light wordmark)
 *   accent         → override the J-hook color (defaults to the brand green)
 *   mark           → render only the bracket mark (no wordmark)
 */
export default function Logo({
  theme = 'light',
  size = 24,
  accent,
  mark = false,
  className = '',
  style = {},
}) {
  const dark = theme === 'dark';
  // The bracket reads as a frame without competing with the wordmark; the hook
  // carries the brand accent. Values track the --jb-a-* system so the mark stays
  // in step with the product's chrome. On dark surfaces the hook uses a lifted
  // blue: the brand accent is too dark to read confidently against near-black.
  const bracket = dark ? 'rgba(245, 245, 243, 0.65)' : '#B0A79A';
  const hook = accent || (dark ? 'var(--jb-a-accent-on-dark)' : 'var(--jb-a-accent)');
  const word = dark ? 'var(--jb-a-invert-ink)' : 'var(--jb-a-ink)';

  return (
    <span
      className={className}
      role="img"
      aria-label="Jobocate"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 9, lineHeight: 1, ...style }}
    >
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M10.5 5H6.5a1.5 1.5 0 0 0-1.5 1.5v19A1.5 1.5 0 0 0 6.5 27h4" stroke={bracket} strokeWidth="2.4" strokeLinecap="round" />
        <path d="M21.5 5h4A1.5 1.5 0 0 1 27 6.5v19a1.5 1.5 0 0 1-1.5 1.5h-4" stroke={bracket} strokeWidth="2.4" strokeLinecap="round" />
        <path d="M19 8v9.8a4.6 4.6 0 0 1-9.2 0" stroke={hook} strokeWidth="2.8" strokeLinecap="round" />
      </svg>
      {!mark && (
        <span
          style={{
            // Sans, not mono. The mono wordmark read as a terminal string next
            // to the display serif headings and sat visually smaller than its
            // point size suggested.
            fontFamily: 'var(--jb-font-sans)',
            fontWeight: 600,
            fontSize: Math.round(size * 0.68),
            letterSpacing: '-0.02em',
            color: word,
          }}
        >
          jobocate
        </span>
      )}
    </span>
  );
}
