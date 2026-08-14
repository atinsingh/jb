# App Screens 2a Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Re-skin five real screens (Job matches, Application tracker, Résumé workspace, Employer dashboard, Sign-in + Onboarding) onto the `--jb-a-*` light/blue/Space Grotesk token family and the `app/ui` primitives (`Card`, `Badge`, `Button`, `PageHeader`, `MatchScoreRing`) that Tasks 1–5 of the candidate-design-light-pivot plan already shipped — using the structure of the Claude Design mockup **"Jobocate 2a - App Screens.dc.html"** (project `App redesign inspiration research`, screens `3a`–`3e`) as the layout reference, not its literal ink/cream/cobalt palette.

**Architecture:** Each of these six files currently styles itself through one of three *other*, unrelated systems: the global Tailwind v4 `--color-jb-*` theme (`frontend/src/styles/globals.css` `@theme` block — green/cream, used site-wide including marketing, so it is NOT touched by this plan), raw hex literals inlined per-element (`employer/dashboard.jsx`), or a mix of both. None of them currently import `--jb-a-*` or the `app/ui` primitives. This plan does a per-file swap — same pattern Task 5 already used for `dashboard.jsx` — replacing every color/font reference with the `--jb-a-*` equivalent (adding zero new tokens; everything needed already exists from Task 1) and adopting `Card`/`Badge`/`Button`/`PageHeader`/`MatchScoreRing` wherever the mockup's structure calls for one. Data-fetching, state, and business logic in every file are untouched — only the JSX/visual layer changes.

**Tech Stack:** Next.js pages router, React (inline `style` objects for `--jb-a-*` consumers, matching `dashboard.jsx`'s existing convention; Tailwind utility classes only for non-color layout like flex/grid/spacing where a file already uses them), CSS custom properties.

**Spec:** `docs/superpowers/specs/2026-08-13-candidate-flow-design-unification.md` (palette/font direction) + the Claude Design mockup `Jobocate 2a - App Screens.dc.html` (layout structure — read via the `claude_design` MCP: project id `5f17d66d-b486-4a0a-8a73-1e05cf65fa59`, screens `3a` Matches, `3b` Tracker, `3c` Résumé builder, `3d` Employer dashboard, `3e` Sign in & Onboarding). This plan's task-by-task notes below reproduce every mockup value (copy, colors-as-tokens, sizes) needed — an implementer does not need to re-fetch the mockup.

## Global Constraints

- **`--color-jb-*` (globals.css `@theme` block) is legacy, not marketing's system, and is not touched by any task.** Tasks 1–5 below were originally scoped around a mistaken belief that this Tailwind theme was the marketing site's palette; a survey done before Tasks 7–9 were added established that marketing pages don't consume it at all (they use the separate `--jb-d-*` family below, via `PublicLayout.jsx`) — `--color-jb-*` was only ever consumed by the pre-migration versions of `matches.jsx`/`tracker.jsx`/`login.jsx`/`onboarding.jsx`, which Tasks 1, 2, and 5 move off it onto `--jb-a-*`. Once Tasks 1–5 land, nothing in the app references `--color-jb-*` anymore — that makes it dead CSS, which is a real cleanup opportunity but explicitly out of scope for this plan (YAGNI; flag it to the human, don't delete it here). Every color in the files Tasks 1–5 touch must resolve through `var(--jb-a-*)` or `var(--jb-font-*)` — never a `jb-*` Tailwind color utility, never a literal hex.
- **Tasks 7–9 (added after Tasks 1–6 were planned and Task 1 was already in flight, per explicit user direction to unify the whole UI including marketing) extend the same blue/Space Grotesk direction to the public marketing site**, which runs on a third, independent token family — `--jb-d-*` (`frontend/src/styles/tokens.css`), remapped through `PublicLayout.jsx`'s `.jb-dark` class to the unsuffixed `--jb-*` names `SiteNav.jsx`/`SiteFooter.jsx`/`primitives.jsx`/every marketing page consume. This has no equivalent of Tasks 1–5's approved unification spec — the marketing site's *current* green "Flight Plan" design has one (`docs/superpowers/specs/2026-07-31-flight-plan-dark-marketing-design.md`), but no spec for a blue direction exists yet. Task 7 below derives every new value directly from the already-approved `--jb-a-*` family (reuse, not fresh invention) precisely to keep this defensible without one; if the result doesn't look right live, that is exactly the kind of finding Task 9's visual pass exists to catch, treated as feedback on this plan's derivation rather than a new open-ended redesign.
- **Semantic colors (amber/warning, danger) are never touched, in marketing or app.** Only *brand* color (the green accent → blue) and the brand-tinted dark background move. `--jb-d-amber*`/`--jb-d-danger` keep their current values.
- **`--jb-employer`/`--jb-employer-text`/`--jb-employer-tint` are left exactly as they are (Task 7 does not touch `PublicLayout.jsx` lines 105–107).** They're already blue (`#7cc4ff` dark-mode, `#2b4acc` light-mode via `tokens.css:273-276`) and were deliberately kept "a distinct hue" from the marketing brand accent even before this plan; now that the base brand accent is also blue, that distinction still reads as intentional (a related-but-different blue for employer context) rather than as the color clash it would have been against green. Consolidating them into one exact value is a judgment call for a human with the live result in front of them, not a default this plan takes.
- **`AppSidebar.jsx` and `EmployerSidebar.jsx` are not touched.** The dark nav rail is an intentional, documented constant ("the product's spine," `frontend/src/styles/tokens.css` Task-1 comment) — it stays dark in the light system on purpose, even though the mockup happens to render its own illustrative rail in light `#FBFAF8`. Screens keep rendering these sidebars completely unchanged.
- **Zero literal hex/rgb in any file this plan modifies.** Verify per-task with `grep -oE "#[0-9A-Fa-f]{3,8}" <file>` — expected empty, same gate Task 5 used. (Per-company/per-status *data* colors like `bg`/`fg` on a match card are the one standing exception already established by `dashboard.jsx`'s `Badge` avatar `hue` prop — this plan uses `hueForLabel()` for those instead of inventing new inline hex.)
- **Résumé workspace scope is re-skin only.** `EditorSidebar.jsx` already has an explicit MVP stub ("Complex section editing (Experience, Education, etc.) would go here... For MVP, assuming JSON update or sub-forms") for every section except Personal Details and Summary. This plan does not implement that missing editing UI — restyling the stub's existing chrome (tabs, section list, template picker, color swatches, the placeholder copy itself) is in scope; writing new form fields for Experience/Education/Skills/Projects is not.
- **No new CSS custom properties.** Every token this plan needs (`--jb-a-stage`, `--jb-a-card`, `--jb-a-accent`, `--jb-a-avatar-*`, `--jb-a-shadow-*`, `--jb-a-glow-*`, `--jb-a-status-warn`, `--jb-a-blue*`, `--jb-font-display`/`-sans`/`-mono`, etc.) already exists from the light-pivot plan's Task 1. If a task below seems to need a color the palette doesn't have, pick the nearest existing token rather than adding one, and note the substitution in the commit message.
- **No new test framework.** Verification is build +, where an existing Playwright spec already covers the route, the E2E smoke suite (`e2e/support/routes.ts` / `e2e/specs/smoke`). Do not add Jest/RTL. **`eslint` is not installed anywhere in this repo** (confirmed during Task 1: no devDependency, no `node_modules/.bin/eslint` in this worktree or the main checkout, no `lint` script, and `npx eslint` fails even via its normal npm-registry fallback because this sandbox has no network egress) — every task's `npx eslint ...` verification step is dropped; `pnpm build` exiting 0 plus each task's grep checks are the bar.
- **Font weights:** `--jb-font-display` (Space Grotesk) ships 500 and 700 only — use 700 for page headings (`h1`/`h3` mockup headlines), 500 for smaller display accents. Never set `fontWeight: 400` on `--jb-font-display` (that was the old Instrument-Serif-only weight).

---

### Task 1: Migrate the Job Matches page (`3a`)

**Files:**
- Modify: `frontend/src/pages/app/matches.jsx` (targeted edits — `normalizeMatch`, `load`, `toggleInterest`, filter-state logic, and the `JobDetailModal`'s data-fetching stay exactly as they are; only Tailwind `jb-*` classes and the JSX layer change)

**Interfaces:**
- Consumes: `Card`, `Button`, `PageHeader` from `@/components/app/ui/{Card,Button,PageHeader}`; `Badge, { hueForLabel }` from `@/components/app/ui/Badge`; `MatchScoreRing` from `@/components/app/ui/MatchScoreRing`. Existing per-job fields already computed by `normalizeMatch`: `job.role`, `job.company`, `job.location`, `job.type`, `job.salary`, `job.match` (string like `"94%"` or `null`), `job.matchNum` (number or `null`), `job.lowConfidence` (bool), `job.tags` (array), `job.reason` (string), `job.eligibility`, `job.isNew`, `job.logo`/`job.logoUrl` (initials/avatar), `job.jobId`.

- [ ] **Step 1: Replace every `jb-*`/hex color class in the page shell, header, and title block with `--jb-a-*`**

Open `frontend/src/pages/app/matches.jsx`. In the outer `<div className="flex min-h-screen bg-jb-cream ...">` wrapper, drop all `bg-jb-cream text-jb-ink` color classes and set the stage color via inline style instead (layout/flex classes stay as Tailwind):

```jsx
<div className="flex min-h-screen font-sans [&_::-webkit-scrollbar]:w-2 [&_::-webkit-scrollbar]:h-2" style={{ background: 'var(--jb-a-stage)', color: 'var(--jb-a-ink)' }}>
```

In the sticky `<header>`, replace the `bg-[rgba(247,243,234,0.85)] border-jb-line` classes with inline style:

```jsx
<header className="sticky top-0 z-20 flex items-center flex-wrap gap-3 px-5 py-[15px] backdrop-blur-[10px]" style={{ background: 'color-mix(in srgb, var(--jb-a-header) 85%, transparent)', borderBottom: '1px solid var(--jb-a-line)' }}>
```

The eyebrow (`Workspace / Job Matches`) keeps its mono/uppercase Tailwind layout classes but swaps `text-jb-ink-faint` for `style={{ color: 'var(--jb-a-ink-muted)' }}`.

The search box (`bg-jb-paper border-jb-line-3 rounded-full`) becomes:

```jsx
<div className="flex items-center gap-[9px] rounded-full px-[15px] py-[9px] flex-[1_1_180px] max-w-[280px] min-w-0" style={{ background: 'var(--jb-a-control)', border: '1px solid var(--jb-a-line-strong)' }}>
```

with the `<input>`'s `text-jb-ink` replaced by `style={{ color: 'var(--jb-a-ink)' }}` and the placeholder/icon spans' `text-jb-ink-ghost` replaced by `style={{ color: 'var(--jb-a-ink-muted)' }}`.

Replace the `Auto-apply settings` `<Link>` (currently `border-jb-line-2 text-jb-ink`) with the `Button` primitive:

```jsx
<Button href={appRoute('App Auto-Apply.dc.html')} variant="secondary" style={{ borderRadius: 999, height: 40 }}>
  Auto-apply settings
</Button>
```

- [ ] **Step 2: Replace the page title block with `PageHeader` and re-token the copy**

Find the `<div className="flex items-end justify-between ...">` title block and its `<h1 className="font-display ...">` / `<p ...>`. Replace with:

```jsx
<div style={{ marginBottom: 22 }}>
  <PageHeader
    title={browsing ? 'Open roles' : 'Your matches'}
    level="h1"
  />
  <p style={{ fontSize: 15.5, color: 'var(--jb-a-ink-2)', margin: '10px 0 0' }}>
    {browsing ? (
      <>
        <b style={{ color: 'var(--jb-a-ink)' }}>{total} roles</b> you’re eligible for
        {targetCountries.length ? (
          <> · in or remote to {targetCountries.join(', ')}</>
        ) : candidateCountry ? (
          <> · in or remote to {candidateCountry}</>
        ) : (
          <> · <Link href="/app/preferences" style={{ color: 'var(--jb-a-accent)', fontWeight: 600 }}>set your job preferences</Link> to filter by location</>
        )}
        {query ? <> · “{query}”</> : null}
      </>
    ) : (
      <>
        <b style={{ color: 'var(--jb-a-ink)' }}>{total} roles</b> fit your profile · <span style={{ color: 'var(--jb-a-accent-2)', fontWeight: 600 }}>{newToday} new today</span>
      </>
    )}
  </p>
</div>
```

(`PageHeader`'s `title` prop takes a string or node — the existing conditional `browsing ? 'Open roles' : 'Your matches'` expression passes straight through unchanged.)

- [ ] **Step 3: Re-token the filter bar (`FilterChip`/`FilterDropdown`)**

The mockup (`3a`) renders filters as a quiet left column, but `matches.jsx`'s existing top filter bar already exposes the same five controls (All matches / Remote / Role / Min match / Seniority / This week) — keep the bar layout (it's more mobile-friendly than a fixed 268px column) and only re-token colors. In `FilterChip`, replace:

```jsx
className={`inline-flex items-center gap-[7px] font-sans text-[13.5px] font-semibold rounded-full px-[15px] py-2 cursor-pointer ${active ? 'text-jb-green-ink bg-jb-green border border-jb-green' : 'text-jb-ink-heading bg-jb-paper border border-jb-line-3'}`}
```

with:

```jsx
style={{
  display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13.5, fontWeight: 600,
  borderRadius: 999, padding: '8px 15px', cursor: 'pointer',
  color: active ? 'var(--jb-a-accent-ink)' : 'var(--jb-a-ink)',
  background: active ? 'var(--jb-a-accent)' : 'var(--jb-a-card)',
  border: `1px solid ${active ? 'var(--jb-a-accent)' : 'var(--jb-a-line-strong)'}`,
}}
```

(Drop the `className` prop on this element — keep `type="button"` and `onClick`.) Apply the same treatment in `FilterDropdown`'s trigger button (active state uses `var(--jb-a-blue-tint)` background / `var(--jb-a-blue-ink)` text / `var(--jb-a-blue-line)` border instead of the accent, so the two controls stay visually distinct — matches the mockup's "Filters" column using a lighter blue tint for the seniority/role chip states versus solid cobalt only on the primary "90%+" ring). The dropdown panel's `bg-jb-paper border-jb-line shadow-[...]` becomes `style={{ background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line)', borderRadius: 12, boxShadow: 'var(--jb-a-shadow-card)' }}`, and each option row's selected state uses `background: 'var(--jb-a-blue-tint)', color: 'var(--jb-a-blue-ink)'`.

- [ ] **Step 4: Rebuild each job row as a `Card` with `MatchScoreRing` and an avatar `Badge`**

Replace the row wrapper (currently `className={`${CARD} ...`}` where `CARD = 'bg-jb-paper border border-jb-line-2 rounded-[18px] p-[22px]'`) with:

```jsx
<Card
  key={job.id || i}
  onClick={() => job.jobId && setDetail(job)}
  style={{ padding: 22, cursor: job.jobId ? 'pointer' : 'default', transition: 'border-color 150ms' }}
>
```

Replace `CompanyAvatar` usage with the `Badge` avatar variant when there's no real logo image — keep `CompanyAvatar` itself (it already handles the `logoUrl`-with-fallback case via `onError`), but re-token its frame: change `border-[#eee7d9]` to `style={{ border: '1px solid var(--jb-a-line)' }}` and pass `bg={AVATAR_HUE_STYLE-driven}`. Concretely, at the top of the component file add:

```jsx
import { hueForLabel } from '@/components/app/ui/Badge';
```

and in the render, replace the `<CompanyAvatar logoUrl={job.logoUrl} initials={job.logo} bg={job.bg} fg={job.fg} />` call with:

```jsx
<CompanyAvatar logoUrl={job.logoUrl} initials={job.logo} hue={hueForLabel(job.company)} />
```

then update `CompanyAvatar`'s implementation to resolve colors from `hue` via the same `AVATAR_HUE_STYLE`-shaped map `Badge.jsx` uses (import isn't exported from `Badge.jsx` beyond `hueForLabel`, so inline the three-hue map locally in `matches.jsx`):

```jsx
const AVATAR_HUE_STYLE = {
  blue: { background: 'var(--jb-a-avatar-blue-bg)', color: 'var(--jb-a-avatar-blue-ink)' },
  coral: { background: 'var(--jb-a-avatar-coral-bg)', color: 'var(--jb-a-avatar-coral-ink)' },
  violet: { background: 'var(--jb-a-avatar-violet-bg)', color: 'var(--jb-a-avatar-violet-ink)' },
};

function CompanyAvatar({ logoUrl, initials, hue }) {
  const [ok, setOk] = useState(!!logoUrl);
  const hueStyle = AVATAR_HUE_STYLE[hue] || AVATAR_HUE_STYLE.blue;
  return (
    <span
      style={{
        width: 52, height: 52, flexShrink: 0, borderRadius: 13, overflow: 'hidden',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 17,
        border: '1px solid var(--jb-a-line)',
        background: ok ? 'var(--jb-a-card)' : hueStyle.background,
        color: hueStyle.color,
      }}
    >
      {ok ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt="" onError={() => setOk(false)} style={{ width: '100%', height: '100%', objectFit: 'contain', padding: 7 }} />
      ) : (
        initials
      )}
    </span>
  );
}
```

(This drops the old `bg`/`fg` per-job tint fields — `normalizeMatch`'s `bg`/`fg`/`TINTS` computation becomes dead code; remove the `TINTS` constant and the `bg`/`fg` fields from `normalizeMatch`'s return object, since nothing reads them once this step lands.)

Replace the "NEW" badge span with `<Badge tone="success">NEW</Badge>`. Replace the tag pills (`text-xs font-medium text-jb-ink-muted bg-[#f4efe4]`) with `<Badge key={ti} tone="neutral">{t}</Badge>`.

Replace the match-score block (currently a raw `<div>` showing `job.match` as text) with `MatchScoreRing`:

```jsx
<div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
  <MatchScoreRing score={job.matchNum} size={44} />
  {job.lowConfidence && (
    <span style={{ fontSize: 10.5, color: 'var(--jb-a-ink-muted)' }}>estimate</span>
  )}
</div>
```

(`job.source`'s "via X" fallback badge, shown when there's no score at all, becomes `<Badge tone="neutral">via {job.source}</Badge>`.)

Re-token the save (♡) button — `border-jb-line-3 bg-jb-paper text-jb-ink-subtle` (off) / `border-jb-green bg-jb-green-tint text-jb-green-text` (on) — to:

```jsx
style={{
  width: 40, height: 40, borderRadius: 11, cursor: 'pointer', fontSize: 16,
  border: `1px solid ${on ? 'var(--jb-a-tint-line)' : 'var(--jb-a-line-strong)'}`,
  background: on ? 'var(--jb-a-tint)' : 'var(--jb-a-card)',
  color: on ? 'var(--jb-a-accent-2)' : 'var(--jb-a-ink-muted)',
}}
```

Replace the `Apply →` link/anchor pair with `<Button href={...} style={{ borderRadius: 11 }}>Apply →</Button>` (external-URL branch keeps `<a>` but wrapped in the same visual treatment — copy `Button`'s `primary` variant style object inline since `Button` doesn't accept a raw `<a href>` external target).

Re-token the expandable eligibility/reason panel: `border-jb-soft-2` → `style={{ borderTop: '1px solid var(--jb-a-line)' }}`; `EligBadge`'s two states become `<Badge tone="success">` / `<Badge tone="warn">`; the "Why it fits" eyebrow's `text-jb-green` → `style={{ color: 'var(--jb-a-accent-2)' }}`; body text `text-jb-ink-muted` → `style={{ color: 'var(--jb-a-ink-2)' }}`.

- [ ] **Step 5: Re-token empty states, skeleton, and the load-more button**

`EmptyState`/`ErrorState` cards: wrap in `<Card style={{ padding: '20px 30px' }}>` instead of the `CARD` class string. `SkeletonCard`'s shimmer gradient (`#F1EBDD`/`#F7F2E7`) becomes `linear-gradient(90deg, var(--jb-a-control) 25%, var(--jb-a-card) 37%, var(--jb-a-control) 63%)`. The "Load N more" button (`bg-jb-paper border-jb-line-input`) becomes `<Button variant="secondary" onClick={...} style={{ borderRadius: 999 }}>Load {Math.min(remaining, 60)} more {browsing ? 'roles' : 'matches'}</Button>`.

- [ ] **Step 6: Re-token the `JobDetailModal`**

Same substitutions as Steps 1–4 applied to the modal's header, eligibility-reason chips, match-factor bars (`bg-jb-green` fill → `background: 'var(--jb-a-accent-2)'`, track `bg-jb-soft-2` → `background: 'var(--jb-a-line)'`), skills chips (`Badge tone="success"` for matched, `tone="neutral"` for missing), job-description prose (`JD_PROSE`'s `[&_a]:text-jb-green-text` etc. → the equivalent `--jb-a-*` colors inline via a `<style jsx>` block scoped to the modal, since Tailwind arbitrary-variant selectors can't consume CSS custom properties directly — write:

```jsx
<style jsx>{`
  .jd-prose :global(a) { color: var(--jb-a-accent); }
  .jd-prose :global(b), .jd-prose :global(strong) { color: var(--jb-a-ink); }
`}</style>
```

and add `className="jd-prose"` alongside the existing `JD_PROSE` utility-layout classes, after stripping its two color-bearing arbitrary variants), and the footer Apply button (`Button` primary via inline style, same as Step 4's external-link pattern).

- [ ] **Step 7: Verify**

Run: `cd frontend && npx eslint src/pages/app/matches.jsx && pnpm build`
Expected: no lint errors, build exits 0.

Run: `grep -oE "#[0-9A-Fa-f]{3,8}" frontend/src/pages/app/matches.jsx`
Expected: empty (every color now resolves through a token or a per-company `hue`/status field).

Run: `grep -n "jb-cream\|jb-green\|jb-ink\|jb-paper\|jb-line\|jb-deep\|jb-soft\|jb-amber\|jb-danger" frontend/src/pages/app/matches.jsx`
Expected: empty.

- [ ] **Step 8: Commit**

```bash
git add frontend/src/pages/app/matches.jsx
git commit -m "feat(matches): migrate to --jb-a-* tokens and app-ui primitives"
```

---

### Task 2: Migrate the Application Tracker page (`3b`)

**Files:**
- Modify: `frontend/src/pages/app/tracker.jsx` (targeted edits — `COLUMNS`, `loadApplications`, `toCard`, filter/view-state logic stay exactly as they are; only colors and the JSX layer change)

**Interfaces:**
- Consumes: `PageHeader`, `Button` from `@/components/app/ui/{PageHeader,Button}`; `Badge, { hueForLabel }` from `@/components/app/ui/Badge`. `COLUMNS[i].color` currently holds a literal hex per column — this task re-values those four to `--jb-a-*` references.

- [ ] **Step 1: Re-value `COLUMNS`' per-column colors to tokens**

Find:

```jsx
const COLUMNS = [
  { key: 'applied', title: 'Applied', color: '#1B1A16', statuses: [...] },
  { key: 'review', title: 'In review', color: '#C9622E', statuses: [...] },
  { key: 'interviewing', title: 'Interviewing', color: '#1FA463', statuses: [...] },
  { key: 'offers', title: 'Offers', color: '#5BD08C', statuses: [...] },
];
```

Replace the four `color` values only (keep every `statuses` array and `key`/`title` unchanged) with, in order: `'var(--jb-a-ink)'` (Applied — neutral), `'var(--jb-a-blue)'` (In review — informational), `'var(--jb-a-status-warn)'` (Interviewing — amber, "getting close," matching the light-pivot dashboard's own `funnelRows` color choice for this exact stage name), `'var(--jb-a-accent-2)'` (Offers — success green). These four CSS-var strings work directly as inline `style={{ background: col.color }}` values, same as today.

- [ ] **Step 2: Re-value `toCard`'s per-card colors**

Find:

```jsx
const toCard = (app, columnKey) => {
  ...
  return {
    id: app.id || app._id || `${company}-${role}`,
    logo: initials(company),
    company,
    role,
    bg: offer ? '#EAF6EE' : '#F4EFE4',
    fg: offer ? '#157A49' : '#1B1A16',
    meta: offer ? '✦ Offer' : prettyStatus(app.status),
    metaColor: offer ? '#0C2C1C' : review ? '#C9622E' : '#5A544A',
    metaBg: offer ? '#9BE3B6' : review ? '#FBEEE5' : '#F1ECE0',
    date: offer ? (app.salary || app.offerAmount || '') : formatDate(dateRaw),
  };
};
```

Replace with:

```jsx
const toCard = (app, columnKey) => {
  ...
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
```

(Requires `import { hueForLabel } from '@/components/app/ui/Badge';` at the top of the file. The `bg`/`fg`/`metaColor`/`metaBg` fields are replaced by `hue` — consumed by the avatar `Badge` — and `metaTone` — consumed by the pill `Badge`'s `tone` prop.)

- [ ] **Step 3: Re-token the page shell, header, and title — same pattern as Task 1 Step 1–2**

Apply the identical stage/header/search-box/view-toggle substitutions used in Task 1 Step 1 (swap `bg-jb-cream`/`text-jb-ink`/`bg-jb-paper`/`border-jb-line*` for the `--jb-a-*` equivalents listed there). Replace the `Board`/`List` view-toggle buttons' `viewBtn()` helper:

```jsx
const viewBtn = (on) => ({
  fontSize: 13, fontWeight: 600, cursor: 'pointer', border: 'none', borderRadius: 999, padding: '7px 15px',
  color: on ? 'var(--jb-a-accent-2)' : 'var(--jb-a-ink-muted)',
  background: on ? 'var(--jb-a-card)' : 'transparent',
  boxShadow: on ? 'var(--jb-a-shadow-card)' : 'none',
});
```

(now returns a style object — update its two call sites from `className={viewBtn(...)}` to `style={viewBtn(...)}`). Replace the title block with `PageHeader` exactly as Task 1 Step 2, `title="Application tracker" level="h1"`, subtitle text built the same way (`{totalApplied} application{s} · {activeConversations} active conversation{s}`, `active conversation` count in `var(--jb-a-accent-2)`).

- [ ] **Step 4: Re-token the board columns and cards**

Column header dot/title/count (`col.color` inline background already re-tokened in Step 1; `text-jb-ink-subtle` count → `style={{ color: 'var(--jb-a-ink-muted)' }}`). Column body wrapper (`bg-jb-soft border-jb-line rounded-2xl`) →

```jsx
style={{ background: 'var(--jb-a-control)', border: '1px solid var(--jb-a-line)', borderRadius: 16, padding: 10, display: 'flex', flexDirection: 'column', gap: 10, minHeight: 160 }}
```

Each card (`bg-jb-paper border-jb-line-2 rounded-[13px]`) →

```jsx
style={{ background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line)', borderRadius: 13, padding: 14, boxShadow: 'var(--jb-a-shadow-card)', textDecoration: 'none', color: 'inherit' }}
```

Card avatar (currently a plain `<span style={{ background: c.bg, color: c.fg }}>`) becomes `<Badge variant="avatar" hue={c.hue} style={{ width: 36, height: 36, borderRadius: 9, fontSize: 13 }}>{c.logo}</Badge>` (the smaller `width`/`height`/`fontSize`/`borderRadius` override the avatar variant's 46px default to match the tracker card's tighter footprint). Card meta pill (currently inline `style={{ color: c.metaColor, background: c.metaBg }}`) becomes `<Badge tone={c.metaTone}>{c.meta}</Badge>`. Card date text `text-jb-ink-ghost` → `style={{ color: 'var(--jb-a-ink-muted)' }}`.

- [ ] **Step 5: Re-token the list view**

Same avatar/meta-badge substitutions as Step 4 applied to the flat-list rows; row divider `border-jb-soft-2` → `style={{ borderBottom: '1px solid var(--jb-a-line)' }}`; empty-state "Browse matches →" button becomes `<Button href={appRoute('App Matches.dc.html')}>Browse matches →</Button>`.

- [ ] **Step 6: Re-token the skeleton loaders**

`SkeletonColumn`'s pulse blocks (`bg-[#EFE9DC]`) → `background: 'var(--jb-a-control)'`; column dot uses `col.color` (already a token from Step 1).

- [ ] **Step 7: Verify**

Run: `cd frontend && npx eslint src/pages/app/tracker.jsx && pnpm build`
Expected: no lint errors, build exits 0.

Run: `grep -oE "#[0-9A-Fa-f]{3,8}" frontend/src/pages/app/tracker.jsx`
Expected: empty.

Run: `grep -n "jb-cream\|jb-green\|jb-ink\|jb-paper\|jb-line\|jb-deep\|jb-soft" frontend/src/pages/app/tracker.jsx`
Expected: empty.

- [ ] **Step 8: Commit**

```bash
git add frontend/src/pages/app/tracker.jsx
git commit -m "feat(tracker): migrate to --jb-a-* tokens and app-ui primitives"
```

---

### Task 3: Migrate the Résumé workspace chrome (`3c`)

**Files:**
- Modify: `frontend/src/components/resume-builder/EditorSidebar.jsx` (visual chrome only — the MVP-stub sections, `handleInputChange`, and drag/sort logic stay exactly as they are)

**Interfaces:**
- Consumes: `Badge` from `@/components/app/ui/Badge` (for the warning-dot-equivalent on incomplete sections). No new props added to `EditorSidebar` — its existing `{ resume, onUpdate, activeTab, setActiveTab }` signature is unchanged, so `resume.jsx` (its parent) needs no edits.

- [ ] **Step 1: Re-token the tab bar**

Find:

```jsx
<div className="flex border-b border-gray-200 mb-4">
    <button
        onClick={() => setActiveTab('content')}
        className={`flex-1 py-3 text-sm font-medium border-b-2 ${activeTab === 'content' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
    >
        Content
    </button>
    <button
        onClick={() => setActiveTab('design')}
        className={`flex-1 py-3 text-sm font-medium border-b-2 ${activeTab === 'design' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
    >
        Design
    </button>
    <button
        onClick={() => setActiveTab('settings')}
        className={`flex-1 py-3 text-sm font-medium border-b-2 ${activeTab === 'settings' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
    >
        Settings
    </button>
</div>
```

Replace with (drop the `border-gray-200`/`indigo-600`/`gray-500` Tailwind classes for inline `--jb-a-*` styles, keep the `flex`/`py-3`/`text-sm` layout classes):

```jsx
const tabStyle = (on) => ({
    borderBottom: `2px solid ${on ? 'var(--jb-a-accent)' : 'transparent'}`,
    color: on ? 'var(--jb-a-accent)' : 'var(--jb-a-ink-muted)',
});
```

```jsx
<div className="flex mb-4" style={{ borderBottom: '1px solid var(--jb-a-line)' }}>
    <button onClick={() => setActiveTab('content')} className="flex-1 py-3 text-sm font-medium" style={tabStyle(activeTab === 'content')}>Content</button>
    <button onClick={() => setActiveTab('design')} className="flex-1 py-3 text-sm font-medium" style={tabStyle(activeTab === 'design')}>Design</button>
    <button onClick={() => setActiveTab('settings')} className="flex-1 py-3 text-sm font-medium" style={tabStyle(activeTab === 'settings')}>Settings</button>
</div>
```

(Define `tabStyle` once above the component's `return`, alongside the existing `sectionsOrder` derivation.)

- [ ] **Step 2: Re-token `SortableSection`**

Find:

```jsx
<div
    className={`bg-white border rounded-lg overflow-hidden ${isActive ? 'border-indigo-600 ring-1 ring-indigo-600' : 'border-gray-200 hover:border-gray-300'}`}
>
    <div className="flex items-center p-3 bg-gray-50 cursor-pointer" onClick={onClick}>
        <div {...attributes} {...listeners} className="mr-3 text-gray-400 hover:text-gray-600 cursor-grab active:cursor-grabbing">
            <Bars3Icon className="w-5 h-5" />
        </div>
        <span className="font-medium text-gray-700 flex-1">{label}</span>
        {isActive ? <ChevronUpIcon className="w-4 h-4 text-gray-500" /> : <ChevronDownIcon className="w-4 h-4 text-gray-500" />}
    </div>
</div>
```

Replace with:

```jsx
<div
    className="rounded-lg overflow-hidden"
    style={{ background: 'var(--jb-a-card)', border: `1px solid ${isActive ? 'var(--jb-a-accent)' : 'var(--jb-a-line)'}` }}
>
    <div className="flex items-center p-3 cursor-pointer" style={{ background: 'var(--jb-a-control)' }} onClick={onClick}>
        <div {...attributes} {...listeners} className="mr-3 cursor-grab active:cursor-grabbing" style={{ color: 'var(--jb-a-ink-muted)' }}>
            <Bars3Icon className="w-5 h-5" />
        </div>
        <span className="font-medium flex-1" style={{ color: 'var(--jb-a-ink-2)' }}>{label}</span>
        {isActive ? <ChevronUpIcon className="w-4 h-4" style={{ color: 'var(--jb-a-ink-muted)' }} /> : <ChevronDownIcon className="w-4 h-4" style={{ color: 'var(--jb-a-ink-muted)' }} />}
    </div>
</div>
```

(Drop the `ring-1 ring-indigo-600` active treatment — the border-color change already signals selection, matching how `Card`'s own `accentLeft` pattern signals state elsewhere in this design system without a ring.)

- [ ] **Step 3: Re-token the expanded section's form fields and placeholder copy**

Find every `className="w-full p-2 border rounded"` (four `<input>`s under `sectionId === 'personal'`) and the summary `<textarea className="w-full p-2 border rounded h-32">`. Replace `border` with an inline style so focus/border color come from tokens:

```jsx
style={{ border: '1px solid var(--jb-a-line-strong)', borderRadius: 8, background: 'var(--jb-a-card)', color: 'var(--jb-a-ink)' }}
```

(keep the `w-full p-2` / `h-32` Tailwind layout classes, drop `border rounded` from the class string since border/radius now come from the style object). The expanded-panel left rail `border-l-2 border-indigo-100` → `style={{ borderLeft: '2px solid var(--jb-a-line)' }}`.

The MVP-stub copy block (`sectionId !== 'personal' && sectionId !== 'summary'`) keeps its exact text unchanged (`Complex section editing (Experience, Education, etc.) would go here...`) — only re-token its classes: `text-sm text-gray-500` → `style={{ color: 'var(--jb-a-ink-muted)' }}`, and the `+ Add Item` button's `text-indigo-600 hover:underline` → `style={{ color: 'var(--jb-a-accent)' }}` with `className="mt-2 hover:underline"`.

- [ ] **Step 4: Re-token the Design tab**

Template picker tiles (`border rounded cursor-pointer ... ${resume?.template === t ? 'border-indigo-600 bg-indigo-50' : 'hover:bg-gray-50'}`) →

```jsx
style={{
  border: `1px solid ${resume?.template === t ? 'var(--jb-a-accent)' : 'var(--jb-a-line)'}`,
  background: resume?.template === t ? 'var(--jb-a-tint)' : 'transparent',
}}
className="p-2 rounded cursor-pointer text-center capitalize"
```

Color-swatch ring (`ring-2 ring-offset-2 ${resume?.theme?.color === c ? 'ring-gray-400' : 'ring-transparent'}`) →

```jsx
style={{ backgroundColor: c, boxShadow: resume?.theme?.color === c ? '0 0 0 2px var(--jb-a-stage), 0 0 0 4px var(--jb-a-ink-muted)' : 'none' }}
className="w-8 h-8 rounded-full cursor-pointer"
```

(the swatch colors themselves — `#000000`, `#4f46e5`, `#ca8a04`, `#16a34a`, `#dc2626` — are per-item *data*, the actual resume accent choices offered to the user, not chrome; leave that array's five literal hex values as-is, matching the standing exception this plan's Global Constraints section already carves out for per-item data colors).

- [ ] **Step 5: Verify**

Run: `cd frontend && npx eslint src/components/resume-builder/EditorSidebar.jsx && pnpm build`
Expected: no lint errors, build exits 0.

Run: `grep -oE "#[0-9A-Fa-f]{3,8}" frontend/src/components/resume-builder/EditorSidebar.jsx`
Expected: exactly the five swatch-array hex values from Step 4 and nothing else.

Run: `grep -n "indigo\|gray-[0-9]" frontend/src/components/resume-builder/EditorSidebar.jsx`
Expected: empty.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/resume-builder/EditorSidebar.jsx
git commit -m "feat(resume-builder): re-skin EditorSidebar chrome onto --jb-a-* tokens"
```

---

### Task 4: Migrate the Employer dashboard (`3d`)

**Files:**
- Modify: `frontend/src/pages/employer/dashboard.jsx` (targeted edits — `load()`, the count-up-animation `useEffect`, and every `stats`/`funnel`/`jobs`/`interviews`/`activity` derivation stay exactly as they are; only the `FUNNEL_COLORS` constant, `typeStyle`/`tone` helpers, and the JSX layer change)

**Interfaces:**
- Consumes: `Card`, `Button`, `PageHeader` from `@/components/app/ui/{Card,Button,PageHeader}`; `Badge` from `@/components/app/ui/Badge`.

- [ ] **Step 1: Re-value `FUNNEL_COLORS`, `typeStyle`, and `tone`**

Find:

```jsx
const FUNNEL_COLORS = ['#5C7CEF', '#4263EB', '#364FC7', '#2A3E9E', '#1FA463'];
```

Replace with (five stages: Applicants neutral-ink, Screened blue, Interview accent-blue, Offer a lighter blue tint, Hired success-green — matching the mockup's `empFunnel` progression from ink through blue variants to amber-labeled "Hired" in its own color comment, adapted onto this palette's actual blue+green tokens rather than inventing new hex):

```jsx
const FUNNEL_COLORS = ['var(--jb-a-ink)', 'var(--jb-a-blue)', 'var(--jb-a-accent)', 'var(--jb-a-blue-ink)', 'var(--jb-a-accent-2)'];
```

Find:

```jsx
const typeStyle = (t) =>
  t === 'Video'
    ? { color: '#364FC7', bg: '#EDF0FE', border: '#C7D2FB' }
    : t === 'Onsite'
    ? { color: '#157A49', bg: '#EAF6EE', border: '#CDE9D6' }
    : { color: '#9A6A2E', bg: '#FBF1E2', border: '#EAD9BE' };
```

Replace with:

```jsx
const typeStyle = (t) =>
  t === 'Video'
    ? { color: 'var(--jb-a-blue-ink)', bg: 'var(--jb-a-blue-tint)', border: 'var(--jb-a-blue-line)' }
    : t === 'Onsite'
    ? { color: 'var(--jb-a-accent-2)', bg: 'var(--jb-a-chip-success-bg)', border: 'var(--jb-a-tint-line)' }
    : { color: 'var(--jb-a-status-warn)', bg: 'var(--jb-a-warn-bg)', border: 'var(--jb-a-warn-line)' };
```

Find:

```jsx
const tone = (t) => {
  if (t === 'indigo') return { dotBg: '#EDF0FE', dotBorder: '#C7D2FB', icon: '•', iconColor: '#4263EB' };
  if (t === 'green') return { dotBg: '#EAF6EE', dotBorder: '#CDE9D6', icon: '✓', iconColor: '#157A49' };
  return { dotBg: '#F2ECE0', dotBorder: '#E1D9C9', icon: '•', iconColor: '#A79E8F' };
};
```

Replace with:

```jsx
const tone = (t) => {
  if (t === 'indigo') return { dotBg: 'var(--jb-a-blue-tint)', dotBorder: 'var(--jb-a-blue-line)', icon: '•', iconColor: 'var(--jb-a-blue-ink)' };
  if (t === 'green') return { dotBg: 'var(--jb-a-chip-success-bg)', dotBorder: 'var(--jb-a-tint-line)', icon: '✓', iconColor: 'var(--jb-a-accent-2)' };
  return { dotBg: 'var(--jb-a-control)', dotBorder: 'var(--jb-a-line-strong)', icon: '•', iconColor: 'var(--jb-a-ink-muted)' };
};
```

- [ ] **Step 2: Re-token the page shell and header**

Find the `<div id="emapp" style={{ background: '#F7F3EA', ... color: '#1B1A16' }}>` wrapper — replace `background` with `'var(--jb-a-stage)'` and `color` with `'var(--jb-a-ink)'`. In the `<header>` style object, replace `background: 'rgba(247,243,234,0.85)'` with `'color-mix(in srgb, var(--jb-a-header) 85%, transparent)'` and `borderBottom: '1px solid #E7E0D2'` with `'1px solid var(--jb-a-line)'`. The eyebrow text's `color: '#9A9286'` → `'var(--jb-a-ink-muted)'`.

Replace the `Post a job` `<Link className="em-post" style={{ background: '#4263EB', color: '#FFFFFF', ... }}>` with the `Button` primitive:

```jsx
<Button href={appRoute('Employer Post Job.dc.html')} style={{ borderRadius: 999 }}>
  <span style={{ fontSize: 15, fontWeight: 400 }}>＋</span> Post a job
</Button>
```

(this removes the need for the `.em-post:hover` rule in the page's `<style jsx global>` block — delete that one rule, keep the `::-webkit-scrollbar` and `.em-job:hover`/`.em-iv:hover` rules, updating their hardcoded hex the same way: `#e1d9c9` → cannot reference a CSS var inside a `styled-jsx` template literal's plain string the way inline `style` can, so replace the two remaining hex-bearing rules' selectors to instead toggle via a class already resolvable through the token — simplest fix is to delete `#emapp a.em-iv:hover { border-color: #4263eb; }` and instead move that hover to inline `onMouseEnter`/`onMouseLeave` is out of scope for a re-skin; instead just repoint the literal to the token's current computed value is not possible in a global stylesheet block, so leave `.em-job:hover`'s opacity rule as-is (no color), and change `.em-iv:hover`'s hardcoded `#4263eb` to the design system's blue accent's literal value pulled from `tokens.css` `--jb-a-accent: #3b5bff` directly in this one unavoidable case — CSS custom properties in `styled-jsx` template strings work identically to plain CSS (both are real stylesheets at runtime), so `border-color: var(--jb-a-accent);` is valid and preferred over a literal; use that instead):

```jsx
<style jsx global>{`
  #emapp ::-webkit-scrollbar { width: 8px; }
  #emapp ::-webkit-scrollbar-thumb { background: var(--jb-a-line-strong); border-radius: 8px; }
  #emapp a.em-job:hover { opacity: 0.85; }
  #emapp a.em-iv:hover { border-color: var(--jb-a-accent); }
`}</style>
```

(`styled-jsx` `<style jsx global>` blocks are plain CSS at runtime, so `var(--jb-a-*)` resolves correctly there — no different from the inline-`style` usage everywhere else in this file. The earlier parenthetical was working through why the literal existed; the actual fix is exactly this one-line substitution, same mechanism as every other hex-to-var swap in this task.)

- [ ] **Step 3: Re-token the greeting and wrap the stat/funnel/two-column sections in `Card`**

Greeting `<h1>`: drop `fontWeight: 400` → `700` (Space Grotesk, per Global Constraints), keep everything else. Subtext `color: '#5A544A'` → `'var(--jb-a-ink-2)'`; the date span `color: '#8A8378'` → `'var(--jb-a-ink-muted)'`.

Each of the five stat cards (currently raw `<div style={{ background: '#FFFEFB', border: '1px solid #E6DECF', borderRadius: 16, padding: 20 }}>`): replace with `<Card key={s.label} style={{ padding: 20 }}>`. Inner label `color: '#9A9286'` → `'var(--jb-a-ink-muted)'`; value `color: '#1B1A16'` → `'var(--jb-a-ink)'`; `s.trendColor` values (currently per-stat literal hex set in `setStatTargets`, e.g. `'#4263EB'`, `'#157A49'`, `'#8A8378'`) — re-value those three call sites in `load()`'s `setStatTargets([...])` array to `'var(--jb-a-ink-muted)'` (Active jobs), `'var(--jb-a-accent)'` (New applicants), `'var(--jb-a-ink-muted)'` (In interview), `'var(--jb-a-accent-2)'` (Hired) respectively.

The funnel container: replace the raw `<div style={{ background: '#FFFEFB', border: '1px solid #E6DECF', borderRadius: 18, padding: 24, ... }}>` with `<Card style={{ padding: 24 }}>`. Its `h2` stays plain (no token change needed — inherits `var(--jb-a-ink)` from the `Card`'s `color`). The "All open roles · last 30 days" eyebrow `color: '#8A8378'` → `'var(--jb-a-ink-muted)'`. Each funnel row's label `color: '#5A544A'` → `'var(--jb-a-ink-2)'`; the track `background: '#F4EFE4'` → `'var(--jb-a-control)'`; the fill's `f.color` already comes from the re-valued `FUNNEL_COLORS` (Step 1); the count text stays `color: '#FFFFFF'` (white-on-fill is correct for every `FUNNEL_COLORS` token except the palest one — verify contrast visually in Step 8's manual check, and if the `--jb-a-blue-ink` stage reads too dark-on-dark, swap that one row's text color to `var(--jb-a-ink)` instead of white during the manual check, not before); `f.convColor` (currently three literal hex set in the `funnel` derivation's `convColor: i === 0 ? '#A79E8F' : ... '#157A49' : '#8A8378'`) → re-value to `'var(--jb-a-ink-muted)'` (first), `'var(--jb-a-accent-2)'` (last/Hired), `'var(--jb-a-ink-2)'` (middle rows).

"Jobs needing attention" / "Recent activity" / "Today's interviews" containers: same `<Card style={{ padding: 22 }}>` swap as the funnel container. Their `h2`s' implicit black inherits from `Card`. "All jobs →" / "All →" links `color: '#4263EB'` → `'var(--jb-a-accent)'`. Job row divider `j.divider` (currently `'#F2ECE0'`/`'transparent'` computed in the `jobs` derivation) → `'var(--jb-a-line)'`/`'transparent'`. Job title `color: '#1B1A16'` → inherit (drop the explicit color, `Card` already sets `var(--jb-a-ink)`); meta `color: '#8A8378'` → `'var(--jb-a-ink-muted)'`; `j.note` ("view pipeline") `color: '#C9622E'` → `'var(--jb-a-status-warn)'`; new-count pill — replace the raw `<span style={{ ..., color: '#FFFFFF', background: '#4263EB', ... }}>{j.newCount} new</span>` with `<Badge tone="neutral" style={{ background: 'var(--jb-a-accent)', color: 'var(--jb-a-accent-ink)' }}>{j.newCount} new</Badge>` (an explicit style override on `Badge` is fine — `Badge`'s own implementation spreads `style` last precisely so callers can do this); arrow glyph `color: '#C9BFAC'` → `'var(--jb-a-ink-muted)'`.

Activity dots use `a.dotBg`/`a.dotBorder`/`a.iconColor` (already re-tokened via `tone()` in Step 1); connector line `background: '#EFE8DA'` → `'var(--jb-a-line)'`; activity text `color: '#3A352C'` → `'var(--jb-a-ink-2)'`; timestamp `color: '#A79E8F'` → `'var(--jb-a-ink-muted)'`.

Interview cards: replace the raw `<Link className="em-iv" style={{ ..., background: '#FBF9F4', border: '1px solid #E6DECF', borderRadius: 13, ... }}>` with the same style object but `background: 'var(--jb-a-card-alt)', border: '1px solid var(--jb-a-line)'` (keep `borderRadius: 13`, `textDecoration: 'none'`, and the `em-iv` className for the hover rule from Step 2). Time `color: '#1B1A16'` → `'var(--jb-a-ink)'`; am/pm `color: '#A79E8F'` → `'var(--jb-a-ink-muted)'`; divider `background: '#E6DECF'` → `'var(--jb-a-line)'`; name `color: '#1B1A16'` → `'var(--jb-a-ink)'`; type badge uses `iv.typeColor`/`typeBg`/`typeBorder` (already re-tokened via `typeStyle()` in Step 1); role/round meta `color: '#8A8378'` → `'var(--jb-a-ink-muted)'`.

- [ ] **Step 4: Verify**

Run: `cd frontend && npx eslint src/pages/employer/dashboard.jsx && pnpm build`
Expected: no lint errors, build exits 0.

Run: `grep -oE "#[0-9A-Fa-f]{3,8}" frontend/src/pages/employer/dashboard.jsx`
Expected: empty.

- [ ] **Step 5: Run the E2E smoke check for this route**

Ensure the live stack is available (Mongo/backend/frontend — Playwright's `webServer` config boots it if not already running).

Run: `cd e2e && npx playwright test specs/smoke --grep "employer" --reporter=list`
Expected: PASS if an employer-dashboard smoke spec exists in `e2e/support/routes.ts`; if no matching spec exists, skip this step and rely on Step 6's manual check instead — do not add a new spec (out of scope for a re-skin).

- [ ] **Step 6: Manual spot-check**

Start the stack and open `/employer/dashboard` signed in as an employer. Confirm: stat cards, funnel, jobs list, activity feed, and interview cards render with the light stage background and blue/green accents (no leftover cream/tan `#F7F3EA`-family colors); the funnel bar's white count-up numbers stay legible against every one of the five `FUNNEL_COLORS` fills — if the fourth stage (`--jb-a-blue-ink`, the darkest blue) reads too close to black-on-black, switch that single row's text color to `var(--jb-a-ink)` per Step 3's note.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/pages/employer/dashboard.jsx
git commit -m "feat(employer-dashboard): migrate to --jb-a-* tokens and app-ui primitives"
```

---

### Task 5: Migrate Sign-in and Onboarding (`3e`)

**Files:**
- Modify: `frontend/src/pages/app/login.jsx` (targeted edits — `handleEmailLogin`, `startOAuth`, `landingFor`, and the `asEmployer`/`copy` branching stay exactly as they are; only colors and the JSX layer change)
- Modify: `frontend/src/pages/app/onboarding.jsx` (targeted edits — all data-fetching/`updateUserPreferences`/step-navigation logic stays exactly as it is; only colors and the JSX layer change)

**Interfaces:**
- Consumes: `Button`, `PageHeader` from `@/components/app/ui/{Button,PageHeader}`. Neither file currently imports any `app/ui` primitive or `--jb-a-*` token — both add these imports fresh.
- This is the one scope call this plan makes without a prior precedent to follow: `login.jsx`/`onboarding.jsx` currently render on the global `--color-jb-*` (green/cream) Tailwind theme, same family as pre-migration `matches.jsx`/`tracker.jsx`, not on `--jb-a-*` (which its own `tokens.css` header comment scopes to "the signed-in content area, `/app/*`"). This task moves both onto `--jb-a-*` anyway, because (a) the 2a mockup explicitly renders its Sign-in/Onboarding screen (`3e`) in the same unified language as the four authenticated screens, and (b) the user asked for "current light/blue/Space Grotesk tokens" applied to this whole mockup, sign-in and onboarding included. If this reads wrong once live (e.g. it fights with the still-green marketing site these pages link out to), that's a one-file-at-a-time revert, not a structural problem — nothing in Tasks 1–4 depends on this task.

- [ ] **Step 1: Re-token `login.jsx`'s page shell and form side**

Find the outer `<div className="grid grid-cols-1 md:grid-cols-2 min-h-screen bg-jb-cream font-sans text-jb-ink">` — drop `bg-jb-cream text-jb-ink`, add `style={{ background: 'var(--jb-a-stage)', color: 'var(--jb-a-ink)' }}`.

The status badge (`border-jb-line-input`, `accentDot`/`accentText` currently `bg-[#4263EB]`/`text-[#4263EB]` for employer vs `bg-jb-green`/`text-jb-green` for candidate): re-derive both as tokens —

```jsx
const accentColor = asEmployer ? 'var(--jb-a-blue-ink)' : 'var(--jb-a-accent-2)';
```

replacing the two separate `accentDot`/`accentText` Tailwind-class strings; use `style={{ background: accentColor }}` on the dot span and `style={{ color: accentColor }}` on any text that referenced `accentText`. The badge pill's `border-jb-line-input` → `style={{ border: '1px solid var(--jb-a-line-strong)' }}`; its label `text-jb-ink-muted` → `style={{ color: 'var(--jb-a-ink-muted)' }}`.

Heading: keep `font-display` layout classes, drop the implied `font-normal` (this page never set an explicit weight — Tailwind's `font-display` utility resolves to whatever `--font-display` computes, which after the light-pivot Task 1 change is Space Grotesk; explicitly add `style={{ fontWeight: 700 }}` so it doesn't inherit the browser default 400). Subtext `text-jb-ink-muted` → `style={{ color: 'var(--jb-a-ink-2)' }}`.

OAuth buttons (`oauthBtnClass`: `bg-jb-paper border-jb-line-input`): replace the class string with

```jsx
const oauthBtnStyle = { background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line-strong)', color: 'var(--jb-a-ink)' };
```

applied via `style={oauthBtnStyle}` (keep the `flex-1 flex items-center justify-center gap-[9px] rounded-xl p-3 cursor-pointer font-sans text-sm font-semibold` layout classes).

Divider lines `bg-jb-line-3` → `style={{ background: 'var(--jb-a-line)' }}`; "or with email" text `text-jb-ink-ghost` → `style={{ color: 'var(--jb-a-ink-muted)' }}`.

Field labels `text-jb-ink-heading` → `style={{ color: 'var(--jb-a-ink)' }}`; "Forgot?" link `text-jb-green-text` → `style={{ color: 'var(--jb-a-accent)' }}`. `fieldClass` (currently Tailwind `text-jb-ink bg-jb-paper border-jb-line-input ... focus:border-jb-green focus:shadow-[...]`) becomes a style object plus a small local `<style jsx>` for the focus ring (Tailwind's `focus:` variant can't target a CSS-var border color cleanly the same way a literal utility can, but a plain CSS `:focus` rule can):

```jsx
const fieldStyle = { width: '100%', fontSize: 15, color: 'var(--jb-a-ink)', background: 'var(--jb-a-card)', border: '1px solid var(--jb-a-line-strong)', borderRadius: 12, padding: '13px 15px' };
```

```jsx
<style jsx>{`
  .jb-field:focus { outline: none; border-color: var(--jb-a-accent); box-shadow: 0 0 0 3px var(--jb-a-tint); }
`}</style>
```

apply `className="jb-field"` + `style={fieldStyle}` to both `<input>`s in place of `fieldClass`.

Error banner `text-jb-danger bg-jb-danger-tint border-jb-danger-line` → `style={{ color: 'var(--jb-a-danger-ink)', background: 'var(--jb-a-danger-bg)', border: '1px solid var(--jb-a-danger-line)' }}`.

Primary submit button (`bg-jb-ink text-jb-cream`): replace with the `Button` primitive —

```jsx
<Button onClick={handleEmailLogin} disabled={submitting} style={{ width: '100%', borderRadius: 999, fontSize: 16, padding: 15 }}>
  {submitting ? 'Signing in…' : 'Log in'} <span style={{ fontSize: 18 }}>→</span>
</Button>
```

"New here? Create an account" `text-jb-ink-muted` / `accentText` → `'var(--jb-a-ink-2)'` / `accentColor` (the same variable defined earlier in Step 1). Footer copyright `text-jb-ink-ghost` → `style={{ color: 'var(--jb-a-ink-muted)' }}`.

- [ ] **Step 2: Re-token `login.jsx`'s brand side**

The brand panel currently uses `bg-jb-deep` plus its own literal near-black hex (`#1e1c15`, `#2c2a22`, `#fbf8f1`, `#f2ede2`) — this is the one panel in the whole app intentionally rendered dark-on-dark regardless of stage theme (same "constant, not themed" reasoning as the nav rail), so re-token it onto the `--jb-a-invert*` family rather than `--jb-a-stage`:

Panel background `bg-jb-deep` → `style={{ background: 'var(--jb-a-invert)' }}`. Radial glow overlay (`rgba(31,164,99,0.32)`/`rgba(31,164,99,0.18)`, the green marketing glow) → swap both green rgba stops for the blue glow tokens added in the light-pivot plan: `radial-gradient(circle at 80% 10%, var(--jb-a-glow-accent), transparent 55%), radial-gradient(circle at 10% 100%, var(--jb-a-glow-accent), transparent 50%)`. Aside label `text-jb-green-on-dark` → `style={{ color: 'var(--jb-a-accent-2)' }}` (this text sits on the dark invert panel, where accent-2/green still reads as the "live" signal color — unchanged semantic, just tokened). Stat card `bg-[#1e1c15] border-[#2c2a22]` → `style={{ background: 'var(--jb-a-invert-panel)', border: '1px solid var(--jb-a-line)' }}`; "While you were away" label `text-[#fbf8f1]` → `style={{ color: 'var(--jb-a-invert-ink)' }}`; stat tiles `bg-jb-deep` → `style={{ background: 'var(--jb-a-invert)' }}`; stat values `text-[#fbf8f1]` / `text-jb-green-on-dark` → `'var(--jb-a-invert-ink)'` / `'var(--jb-a-accent-2)'`; stat sub-labels `text-jb-ink-subtle` → `style={{ color: 'var(--jb-a-invert-muted)' }}`.

Promise statement `text-[#f2ede2]` → `style={{ color: 'var(--jb-a-invert-ink)' }}` (keep `font-display` class, add `style={{ fontWeight: 500 }}` — this is a sub-heading-weight display use per Global Constraints). Trust line `text-jb-ink-faint` → `style={{ color: 'var(--jb-a-invert-muted)' }}`; its leading checkmark `accentText` → `accentColor`.

- [ ] **Step 3: Re-token `onboarding.jsx`'s shell, stepper, and heading — read the file fully first**

`onboarding.jsx` is 623 lines with five sub-sections per step (résumé upload, profile confirm, preferences: roles/locations/salary/remote toggle/auto-apply toggle) plus a compact mobile stepper via a `<style jsx>` block. Apply the exact same category of substitution as Steps 1–2 throughout: every `text-jb-*`/`bg-jb-*`/literal-hex color (the file already has hardcoded hex like `'#9A9286'`, `'#5A544A'`, `'#F2EDE2'` visible in the earlier grep — same family as `employer/dashboard.jsx`'s ad hoc hex, not Tailwind classes, so treat each inline `style={{ color: '#XXXXXX' }}` the same way Task 4 Step 3 treated `employer/dashboard.jsx`'s literals: `'#9A9286'`→`'var(--jb-a-ink-muted)'`, `'#5A544A'`→`'var(--jb-a-ink-2)'`, `'#F2EDE2'` (on the dark right-rail panel, mirroring `login.jsx`'s brand side)→`'var(--jb-a-invert-ink)'`) becomes its `--jb-a-*` equivalent, using the same mapping table established in Steps 1–2 of this task and Step 3 of Task 4 (muted grays → `ink-muted`, mid grays → `ink-2`, near-black headings → `ink`, the green "done"/progress accents → `accent-2`, any blue-leaning informational accents → `blue`/`blue-ink`/`blue-tint`, the dark right-rail marketing panel → the `invert*` family).

Replace the `STEP_TITLES`/stepper circles' done/current/upcoming states (currently colored inline per the earlier grep's `#9A9286` sighting) with: done = `background: 'var(--jb-a-accent-2)', color: 'var(--jb-a-accent-2-ink)'`; current = `border: '1.5px solid var(--jb-a-accent)', color: 'var(--jb-a-accent)'`; upcoming = `border: '1.5px solid var(--jb-a-line-strong)', color: 'var(--jb-a-ink-muted)'` — this exact three-state pattern matches the mockup's own `steps` data (`ring`/`fill`/`fg` per state) almost verbatim, just resolved through tokens instead of the mockup's literal `#2B4ACC`.

Each step's `<h1>` heading (`fontFamily: 'var(--jb-font-display)', fontWeight: 400`) → `fontWeight: 700` (Space Grotesk, per Global Constraints — this file already correctly uses the `--jb-font-display` var, it only has the stale weight-400 left over from Instrument Serif).

- [ ] **Step 4: Re-token the Preferences step's controls**

The base-salary-floor slider fill and the "Draft applications for my best matches" auto-apply toggle callout (the mockup's `3e` shows this exact control: a blue-tinted card with a toggle) — find their current literal colors (green-family, matching the file's existing `jb-green`/hardcoded-green usage for toggles) and re-token: track fill → `'var(--jb-a-accent)'`; the auto-apply callout card background → `'var(--jb-a-blue-tint)'` with `border: '1px solid var(--jb-a-blue-line)'` (matching the mockup's `#EEF1FD` tint card exactly, just via the token); its body text → `'var(--jb-a-blue-ink)'`; the toggle knob itself → `background: 'var(--jb-a-accent)'` when on.

Role/location pill chips (selected vs. unselected states — same `pill()`-shaped two-state pattern as the mockup's `obRoles`/`obLocs`): selected → `background: 'var(--jb-a-accent)', color: 'var(--jb-a-accent-ink)', border: '1px solid var(--jb-a-accent)'`; unselected → `background: 'var(--jb-a-card)', color: 'var(--jb-a-ink-2)', border: '1px solid var(--jb-a-line-strong)'`.

- [ ] **Step 5: Re-token the footer nav and the dark right-rail panel**

"Back" button → `Button` `variant="ghost"` or a plain re-tokened link (`color: 'var(--jb-a-ink-2)'`) depending on what the current markup is (a `<button>` vs `<Link>` — preserve whichever it already is, only re-token color). "Step X of 3" label → `'var(--jb-a-ink-muted)'`. Primary "Continue"/"See my matches" button → the `Button` primitive, same substitution pattern as `login.jsx` Step 1's submit button.

The right-rail dark marketing panel (visible in the earlier grep at line 592, `fontFamily: 'var(--jb-font-display)', fontSize: 38, color: '#F2EDE2'`, plus its own `steps` mini-stepper mirroring the top one) — apply the exact `--jb-a-invert*` mapping from Step 2.

- [ ] **Step 6: Verify both files**

Run: `cd frontend && npx eslint src/pages/app/login.jsx src/pages/app/onboarding.jsx && pnpm build`
Expected: no lint errors, build exits 0.

Run: `grep -oE "#[0-9A-Fa-f]{3,8}" frontend/src/pages/app/login.jsx frontend/src/pages/app/onboarding.jsx`
Expected: empty for both files (the one standing exception, the OAuth Google conic-gradient / LinkedIn brand-blue swatch in `login.jsx`, is third-party brand identity, not this design system's palette — leave `#EA4335`/`#FBBC05`/`#34A853`/`#4285F4`/`#0A66C2` exactly as they are; if the grep flags only those, that's expected and correct).

Run: `grep -n "jb-cream\|jb-green\|jb-ink\|jb-paper\|jb-line\|jb-deep\|jb-soft\|jb-danger" frontend/src/pages/app/login.jsx frontend/src/pages/app/onboarding.jsx`
Expected: empty for both files.

- [ ] **Step 7: Run the E2E smoke check**

Run: `cd e2e && npx playwright test specs/smoke --grep "login|onboarding" --reporter=list`
Expected: PASS if matching specs exist in `e2e/support/routes.ts`; otherwise rely on Step 8's manual check.

- [ ] **Step 8: Manual spot-check**

Start the stack. Open `/app/login` (both default and `?as=employer`) and `/app/onboarding` (all three steps) signed out / mid-onboarding. Confirm: light stage background, Space Grotesk bold headings, blue CTA buttons, no leftover green/cream from the marketing palette anywhere except the intentionally-dark right-rail panels (which now use the `--jb-a-invert*` blue-glow treatment instead of the old green glow).

- [ ] **Step 9: Commit**

```bash
git add frontend/src/pages/app/login.jsx frontend/src/pages/app/onboarding.jsx
git commit -m "feat(auth): migrate login and onboarding to --jb-a-* tokens and app-ui primitives"
```

---

### Task 6: Whole-set verification

**Files:** none modified — verification only.

**Interfaces:** none.

- [ ] **Step 1: Full build**

Run: `cd frontend && pnpm build`
Expected: exits 0, all six touched pages/components listed in the build output with no warnings introduced by this plan.

- [ ] **Step 2: (dropped)**

`eslint` is not installed in this repo (see Global Constraints) — this step is a no-op, kept only so later step numbers in this task match earlier references to it.

- [ ] **Step 3: Repo-wide stray-hex sweep across just this plan's files**

Run: `grep -noE "#[0-9A-Fa-f]{3,8}" frontend/src/pages/app/matches.jsx frontend/src/pages/app/tracker.jsx frontend/src/components/resume-builder/EditorSidebar.jsx frontend/src/pages/employer/dashboard.jsx frontend/src/pages/app/login.jsx frontend/src/pages/app/onboarding.jsx`
Expected: only the two documented, intentional exceptions — `EditorSidebar.jsx`'s five resume-accent-color swatch values (Task 3 Step 4) and `login.jsx`'s OAuth brand-mark colors (Task 5 Step 6).

- [ ] **Step 4: Full E2E smoke suite**

Run: `cd e2e && npx playwright test specs/smoke --reporter=list`
Expected: PASS — no regressions on any route this plan touched or left alone.

- [ ] **Step 5: Manual cross-screen check**

With the stack running, click through: `/app/login` → onboarding (all 3 steps) → `/app/dashboard` (already shipped) → `/app/matches` → `/app/tracker` → `/app/resume` → sign out → `/app/login?as=employer` → `/employer/dashboard`. Confirm one consistent visual language across all of them (light stage, Space Grotesk headings, blue accent, colorful avatar badges where companies appear) with no jarring green/cream page in between, and that the dark nav rails (`AppSidebar`/`EmployerSidebar`) and the two dark auth/onboarding side-panels are the only intentionally-dark surfaces left.

No commit for this task — it's a verification gate over Tasks 1–5's commits.

---

### Task 7: Repaint the marketing `--jb-d-*` token family from green to blue

**Files:**
- Modify: `frontend/src/styles/tokens.css` (both `--jb-d-*` blocks: the default dark block, lines ~37–79 and its header contrast comment at lines ~24–33; the `[data-jb-theme='light']` override block, lines ~186–222 and its header comment at lines ~179–184)
- Modify: `frontend/src/components/layout/PublicLayout.jsx` (the light-theme footer-lock override, lines 116–137; the three stale `font-weight: 400` display-heading rules — this file line 143)
- Modify: `frontend/src/components/site/SiteFooter.jsx` (one stale `font-weight: 400` at line 161)
- Modify: `frontend/src/components/site/primitives.jsx` (one stale `font-weight: 400` at line 76 — this is the shared `.jb-display` heading primitive nearly every marketing page uses, so this one fix has the widest reach in this task)

**Interfaces:**
- Produces: every `--jb-d-*` token, re-valued. No new token names — same set that exists today, just re-pointed. `--jb-d-accent`/`-hi`/`-tint`/`-focus`, `--jb-d-bg`/`-gradient`/`-footer`/`-panel`/`-panel-solid`/`-glass`/`-glass-hi`, and the `--jb-d-ink*`/`--jb-d-line*` families all change value; `--jb-d-amber*` and `--jb-d-danger` do not (Global Constraints — semantic, not brand).
- Consumes: nothing new — this task only edits `tokens.css`/`PublicLayout.jsx`/`SiteFooter.jsx`/`primitives.jsx`; every marketing page and `SiteNav.jsx` picks up the new values automatically through the existing `.jb-dark` remap (`PublicLayout.jsx:71-111`) with zero changes to those files (that's Task 8's job, only for the handful of pages with their own literal hex).

- [ ] **Step 1: Re-value the default (dark) `--jb-d-*` block**

In `frontend/src/styles/tokens.css`, find:

```css
  --jb-d-bg: #0d2418;
  --jb-d-gradient: linear-gradient(178deg, #0d2418 0%, #123424 40%, #17452e 100%);
  --jb-d-footer: #091a11;
  --jb-d-panel: rgba(9, 26, 17, 0.55);      /* manifest, job rows, plan cards */
  --jb-d-panel-solid: rgba(9, 26, 17, 0.6); /* arrivals, form cards */
  --jb-d-glass: rgba(242, 236, 219, 0.07);  /* waypoint / feature cards */
  --jb-d-glass-hi: rgba(242, 236, 219, 0.06);
```

Replace with:

```css
  --jb-d-bg: #0a0a0a;
  --jb-d-gradient: linear-gradient(178deg, #0a0a0a 0%, #0e1226 45%, #0a0c18 100%);
  --jb-d-footer: #060608;
  --jb-d-panel: rgba(10, 10, 10, 0.55);     /* manifest, job rows, plan cards */
  --jb-d-panel-solid: rgba(10, 10, 10, 0.6); /* arrivals, form cards */
  --jb-d-glass: rgba(245, 245, 243, 0.07);  /* waypoint / feature cards */
  --jb-d-glass-hi: rgba(245, 245, 243, 0.06);
```

(`--jb-d-bg`/`-footer` match `--jb-a-invert`'s near-black; the gradient's three stops move from forest-green tones to near-black-with-a-blue-undertone, per the direction to recolor the background, not just the accent. `--jb-d-glass*` swap their RGB base from the old cream ink `242,236,219` to the new invert ink `245,245,243` — same alphas, so translucency is unchanged, only the tint underneath it.)

Find:

```css
  --jb-d-ink: #f2ecdb;
  --jb-d-ink-85: rgba(242, 236, 219, 0.85);
  --jb-d-ink-70: rgba(242, 236, 219, 0.7);
  --jb-d-ink-65: rgba(242, 236, 219, 0.65);
  --jb-d-ink-55: rgba(242, 236, 219, 0.55);
  --jb-d-ink-45: rgba(242, 236, 219, 0.45); /* microcopy only, never body */
```

Replace with:

```css
  --jb-d-ink: #f5f5f3;
  --jb-d-ink-85: rgba(245, 245, 243, 0.85);
  --jb-d-ink-70: rgba(245, 245, 243, 0.7);
  --jb-d-ink-65: rgba(245, 245, 243, 0.65);
  --jb-d-ink-55: rgba(245, 245, 243, 0.55);
  --jb-d-ink-45: rgba(245, 245, 243, 0.45); /* microcopy only, never body */
```

(`#f5f5f3` is `--jb-a-invert-ink`'s exact value — same off-white already approved for the app side's dark surfaces.)

Find:

```css
  --jb-d-accent: #8fd6a3;
  --jb-d-accent-hi: #a9e4b8;
  --jb-d-accent-tint: rgba(143, 214, 163, 0.1);
  --jb-d-amber: #ffb52e;
  --jb-d-amber-hi: #ffc75c;
  --jb-d-danger: #e07856; /* the ✕ marks in the comparison block */
```

Replace with:

```css
  --jb-d-accent: #3b5bff;
  --jb-d-accent-hi: #6b83ff;
  --jb-d-accent-tint: rgba(59, 91, 255, 0.1);
  --jb-d-amber: #ffb52e;
  --jb-d-amber-hi: #ffc75c;
  --jb-d-danger: #e07856; /* the ✕ marks in the comparison block */
```

(`--jb-d-accent` is `--jb-a-accent`'s exact blue. `--jb-d-accent-tint` matches `--jb-a-glow-accent` exactly. `--jb-d-amber*`/`--jb-d-danger` are unchanged — semantic, per Global Constraints.)

Find:

```css
  --jb-d-line: rgba(242, 236, 219, 0.12);
  --jb-d-line-card: rgba(242, 236, 219, 0.15);
  --jb-d-line-glass: rgba(242, 236, 219, 0.18);
  --jb-d-line-strong: rgba(242, 236, 219, 0.2);
  --jb-d-line-input: rgba(242, 236, 219, 0.25);
  --jb-d-line-dashed: rgba(242, 236, 219, 0.3);
  --jb-d-line-btn: rgba(242, 236, 219, 0.4);
```

Replace with:

```css
  --jb-d-line: rgba(245, 245, 243, 0.12);
  --jb-d-line-card: rgba(245, 245, 243, 0.15);
  --jb-d-line-glass: rgba(245, 245, 243, 0.18);
  --jb-d-line-strong: rgba(245, 245, 243, 0.2);
  --jb-d-line-input: rgba(245, 245, 243, 0.25);
  --jb-d-line-dashed: rgba(245, 245, 243, 0.3);
  --jb-d-line-btn: rgba(245, 245, 243, 0.4);
```

Find:

```css
  --jb-d-focus: #8fd6a3;
```

Replace with:

```css
  --jb-d-focus: #3b5bff;
```

- [ ] **Step 2: Update the dark block's header contrast comment**

Find (near the top of the file, before `:root {`):

```
     Contrast, measured against the darkest gradient stop (#0d2418):
       --jb-d-ink        13.6:1
       --jb-d-ink-70      9.1:1
       --jb-d-ink-55      6.6:1   <- lightest allowed for text a user must read
       --jb-d-accent      9.7:1
     Green and amber fills always take --jb-d-bg as their text colour: #f2ecdb
     on #8fd6a3 is 1.9:1, while #0d2418 on #8fd6a3 is 10.4:1.
     -------------------------------------------------------------------------
```

Replace with:

```
     Contrast, measured against the darkest gradient stop (#0a0a0a) — approximate,
     re-derived for this repaint; verify with a contrast checker before merge:
       --jb-d-ink        ~19:1
       --jb-d-ink-70      ~9:1
       --jb-d-ink-55      ~6:1   <- lightest allowed for text a user must read
       --jb-d-accent      ~5:1  — DECORATIVE at this size on the darkest stop;
                                   the same caution the file-header comment
                                   already gives --jb-accent applies here too.
     Blue and amber fills take --jb-d-bg or --jb-d-ink as their text colour
     depending on which clears AA — re-verify both directions before merge.
     -------------------------------------------------------------------------
```

Also update the section title line "FLIGHT PLAN — dark marketing surface" — this direction is no longer forest-green, so append a note:

```
     FLIGHT PLAN — dark marketing surface (re-painted blue, see
     docs/superpowers/plans/2026-08-13-app-screens-2a-migration.md Task 7 —
     no dedicated spec exists yet for this direction; values are derived
     directly from the already-approved --jb-a-* family)
```

- [ ] **Step 3: Re-value the light-theme `--jb-d-*` override block**

Find:

```css
  --jb-d-bg: #fcf5ec;
  --jb-d-gradient: linear-gradient(178deg, #fcf5ec 0%, #f7f1e6 45%, #f2ece0 100%);
```

Replace with:

```css
  --jb-d-bg: #fcfcfa;
  --jb-d-gradient: linear-gradient(178deg, #fcfcfa 0%, #f8f8f6 45%, #f4f4f2 100%);
```

(`#fcfcfa` is `--jb-a-stage`'s exact value — the light marketing background now matches the app's light stage exactly, closing the gap between two backgrounds that were already visually close.)

Find:

```css
  --jb-d-ink: #1b1a16;
  --jb-d-ink-85: #3e3a33;
  --jb-d-ink-70: #5a544a;
  --jb-d-ink-65: #5a544a;
  --jb-d-ink-55: #6b6459;
  --jb-d-ink-45: #8a8378;
```

Replace with:

```css
  --jb-d-ink: #0a0a0a;
  --jb-d-ink-85: #333333;
  --jb-d-ink-70: #5c5c5c;
  --jb-d-ink-65: #666666;
  --jb-d-ink-55: #7a7a7a;
  --jb-d-ink-45: #9b9b9b;
```

(`--jb-d-ink` matches `--jb-a-ink` exactly; `-70` matches `--jb-a-ink-2`; `-45` matches `--jb-a-ink-muted` — reusing the already-approved app ink scale instead of inventing a fourth one.)

Find:

```css
  --jb-d-accent: #12724d;
  --jb-d-accent-hi: #0b5a3c;
  --jb-d-accent-tint: rgba(18, 114, 77, 0.08);
  --jb-d-amber: #9a5b00;
  --jb-d-amber-hi: #7c4900;
  --jb-d-danger: #b23b1e;
```

Replace with:

```css
  --jb-d-accent: #3b5bff;
  --jb-d-accent-hi: #2743d1;
  --jb-d-accent-tint: rgba(59, 91, 255, 0.08);
  --jb-d-amber: #9a5b00;
  --jb-d-amber-hi: #7c4900;
  --jb-d-danger: #b23b1e;
```

Find:

```css
  --jb-d-line: rgba(27, 26, 22, 0.1);
  --jb-d-line-card: rgba(27, 26, 22, 0.14);
  --jb-d-line-glass: rgba(27, 26, 22, 0.14);
  --jb-d-line-strong: rgba(27, 26, 22, 0.2);
  --jb-d-line-input: rgba(27, 26, 22, 0.24);
  --jb-d-line-dashed: rgba(27, 26, 22, 0.28);
  --jb-d-line-btn: rgba(27, 26, 22, 0.34);
```

Replace with:

```css
  --jb-d-line: rgba(10, 10, 10, 0.1);
  --jb-d-line-card: rgba(10, 10, 10, 0.14);
  --jb-d-line-glass: rgba(10, 10, 10, 0.14);
  --jb-d-line-strong: rgba(10, 10, 10, 0.2);
  --jb-d-line-input: rgba(10, 10, 10, 0.24);
  --jb-d-line-dashed: rgba(10, 10, 10, 0.28);
  --jb-d-line-btn: rgba(10, 10, 10, 0.34);
```

Find:

```css
  --jb-d-focus: #2c5fcb;
```

Replace with:

```css
  --jb-d-focus: #3b5bff;
```

(This one was already blue before this task — unify it to the exact same blue as the new accent instead of a near-miss shade, now that there's no green to distinguish it from.)

`--jb-d-panel`/`--jb-d-panel-solid` (`#fffefb`) and `--jb-d-glass`/`--jb-d-glass-hi` (`rgba(27, 26, 22, ...)`) in this block are already neutral (not green-tinted) — leave them exactly as they are.

- [ ] **Step 4: Update the light block's header contrast comment**

Find:

```
     Contrast, measured on --jb-d-bg (#fcf5ec):
       --jb-d-ink       15.9:1
       --jb-d-ink-70     6.8:1
       --jb-d-ink-55     5.3:1   <- lightest allowed for text a user must read
       --jb-d-accent     5.0:1   (also the fill colour, with cream text on it)
```

Replace with:

```
     Contrast, measured on --jb-d-bg (#fcfcfa) — approximate, re-derived for
     this repaint; verify with a contrast checker before merge:
       --jb-d-ink       ~19:1
       --jb-d-ink-70     ~7:1
       --jb-d-ink-55     ~5:1   <- lightest allowed for text a user must read
       --jb-d-accent    ~4.6:1  (also the fill colour, with white text on it —
                                  this is the same blue already shipped as
                                  --jb-a-accent across every app screen on an
                                  equivalent near-white background in Tasks 1-5,
                                  so this repaint carries no new contrast risk
                                  beyond what's already live)
```

- [ ] **Step 5: Update `PublicLayout.jsx`'s light-theme footer-lock override to match the new dark-block values**

Find (lines 116–137):

```jsx
        html[data-jb-theme='light'] .jb-dark .jbfoot {
          --jb-d-ink: #f2ecdb;
          --jb-d-ink-85: rgba(242, 236, 219, 0.85);
          --jb-d-ink-70: rgba(242, 236, 219, 0.7);
          --jb-d-ink-65: rgba(242, 236, 219, 0.65);
          --jb-d-ink-55: rgba(242, 236, 219, 0.55);
          --jb-d-ink-45: rgba(242, 236, 219, 0.45);
          --jb-d-accent: #8fd6a3;
          --jb-d-line: rgba(242, 236, 219, 0.12);
          --jb-d-line-card: rgba(242, 236, 219, 0.15);
          --jb-d-focus: #8fd6a3;
          --jb-ink: var(--jb-d-ink);
          --jb-ink-body: var(--jb-d-ink-70);
          --jb-ink-muted: var(--jb-d-ink-65);
          --jb-ink-subtle: var(--jb-d-ink-55);
          --jb-on-dark: var(--jb-d-ink);
          --jb-on-dark-muted: var(--jb-d-ink-55);
          --jb-accent: var(--jb-d-accent);
          --jb-accent-text: var(--jb-d-accent);
          --jb-border: var(--jb-d-line-card);
          --jb-border-soft: var(--jb-d-line);
        }
```

Replace with:

```jsx
        html[data-jb-theme='light'] .jb-dark .jbfoot {
          --jb-d-ink: #f5f5f3;
          --jb-d-ink-85: rgba(245, 245, 243, 0.85);
          --jb-d-ink-70: rgba(245, 245, 243, 0.7);
          --jb-d-ink-65: rgba(245, 245, 243, 0.65);
          --jb-d-ink-55: rgba(245, 245, 243, 0.55);
          --jb-d-ink-45: rgba(245, 245, 243, 0.45);
          --jb-d-accent: #3b5bff;
          --jb-d-line: rgba(245, 245, 243, 0.12);
          --jb-d-line-card: rgba(245, 245, 243, 0.15);
          --jb-d-focus: #3b5bff;
          --jb-ink: var(--jb-d-ink);
          --jb-ink-body: var(--jb-d-ink-70);
          --jb-ink-muted: var(--jb-d-ink-65);
          --jb-ink-subtle: var(--jb-d-ink-55);
          --jb-on-dark: var(--jb-d-ink);
          --jb-on-dark-muted: var(--jb-d-ink-55);
          --jb-accent: var(--jb-d-accent);
          --jb-accent-text: var(--jb-d-accent);
          --jb-border: var(--jb-d-line-card);
          --jb-border-soft: var(--jb-d-line);
        }
```

(This block exists so the footer stays visually dark even when a visitor is on the site's light theme — it hardcodes a copy of the dark block's values rather than reading them, so it must be updated in lockstep with Step 1's dark-block edit or the footer will revert to green in light mode.)

- [ ] **Step 6: Fix the three stale `font-weight: 400` display-heading rules**

In `frontend/src/components/layout/PublicLayout.jsx`, find:

```jsx
        .jb-dark h1,
        .jb-dark h2,
        .jb-dark h3 {
          font-family: var(--jb-font-display);
          font-weight: 400;
          letter-spacing: -0.01em;
        }
```

Replace `font-weight: 400;` with `font-weight: 700;` (Space Grotesk ships 500/700, never 400 — same Global Constraint Tasks 1–5 already follow).

In `frontend/src/components/site/SiteFooter.jsx` line 161 (`.jbfoot__logo`), and in `frontend/src/components/site/primitives.jsx` line 76 (`.jb-display`), make the identical change: `font-weight: 400;` → `font-weight: 700;`.

- [ ] **Step 7: Verify**

Run: `cd frontend && pnpm build`
Expected: exits 0, no CSS parse errors.

Run: `grep -c "font-weight: 400" frontend/src/components/layout/PublicLayout.jsx frontend/src/components/site/SiteFooter.jsx frontend/src/components/site/primitives.jsx`
Expected: `0` for all three files (confirms Step 6 didn't miss one and nothing else in these files coincidentally matches).

- [ ] **Step 8: Commit**

```bash
git add frontend/src/styles/tokens.css frontend/src/components/layout/PublicLayout.jsx frontend/src/components/site/SiteFooter.jsx frontend/src/components/site/primitives.jsx
git commit -m "feat(marketing): repaint --jb-d-* from green/forest to blue/near-black, fix stale Instrument-Serif font weights"
```

---

### Task 8: Spot-fix literal hex on the marketing pages Task 7's token repaint can't reach

**Files:**
- Modify: `frontend/src/pages/employers/pricing.jsx` (25 literal hex — highest count)
- Modify: `frontend/src/pages/features/auto-apply.jsx` (28 literal hex — highest count)
- Modify: `frontend/src/pages/blog/index.jsx` (24 literal hex)
- Modify: `frontend/src/pages/customers/index.jsx` (21 literal hex)
- Modify: `frontend/src/pages/enterprise.jsx` (20 literal hex)
- Modify: `frontend/src/pages/demo.jsx` (19 literal hex)

**Interfaces:**
- Consumes: the `--jb-d-*` tokens Task 7 re-valued, and the unsuffixed `--jb-*` names (`--jb-accent`, `--jb-ink`, `--jb-border`, etc.) that `PublicLayout.jsx`'s `.jb-dark` remap already points at them — the same tokens every other marketing page already uses. No new tokens.

- [ ] **Step 1: Triage each file's literal hex before editing**

These six files were flagged by a pre-task survey purely on hex-literal *count* — that count includes legitimate non-brand hex this task must NOT touch: `rgba()` shadow/overlay values that happen to encode neutral black/white (`rgba(0,0,0,0.1)` etc. — these aren't brand color, leave them), third-party brand marks (company logos in `customers/index.jsx`, OAuth-style marks if any), and `sc-if`/data-driven per-item colors analogous to the app-side `hueForLabel` exception. For each file, run:

```bash
grep -noE "#[0-9A-Fa-f]{3,8}" frontend/src/pages/employers/pricing.jsx frontend/src/pages/features/auto-apply.jsx frontend/src/pages/blog/index.jsx frontend/src/pages/customers/index.jsx frontend/src/pages/enterprise.jsx frontend/src/pages/demo.jsx
```

and read each matched line in context. Any hex that is a green/forest-family value (approximately `#0d2418`, `#123424`, `#17452e`, `#8fd6a3`, `#a9e4b8`, `#12724d`, `#0b5a3c`, `#f2ecdb`, `#fcf5ec`, `#f7f1e6`, `#f2ece0`, or a close visual match to Task 7's *old* `--jb-d-*` values) is brand color that should have been a token reference in the first place — replace it with the matching `--jb-d-*` var (now blue, per Task 7) or the unsuffixed `--jb-accent`/`--jb-ink`/etc. equivalent, matching whichever the surrounding rule already uses elsewhere in the same file. Any hex that is a genuinely one-off illustrative color unrelated to brand (a company logo swatch, a chart data color) is data, not chrome — leave it, and note it in your report so the reviewer doesn't flag it as a miss.

- [ ] **Step 2: Apply the fixes file by file**

For each of the six files, replace every brand-family literal hex identified in Step 1 with its token equivalent. Follow the exact pattern Tasks 1–5 already established for app pages: a background-color hex becomes `var(--jb-d-bg)`/`var(--jb-ink)`-family as appropriate, a green accent hex becomes `var(--jb-d-accent)` (now blue), a green-tinted rgba becomes `var(--jb-d-accent-tint)`. Where a file uses Tailwind arbitrary-value classes like `bg-[#8fd6a3]` rather than inline `style`, convert to `style={{ background: 'var(--jb-d-accent)' }}` (or the unsuffixed `--jb-accent` if that's the convention the rest of that file already follows) rather than trying to reference a CSS custom property inside a Tailwind arbitrary-value class (Tailwind v4 does support `bg-[var(--jb-d-accent)]` syntax — either form is acceptable, pick whichever the surrounding code in that file already leans toward for consistency within the file).

- [ ] **Step 3: Verify**

Run: `cd frontend && pnpm build`
Expected: exits 0.

Run: `grep -noE "#[0-9A-Fa-f]{3,8}" frontend/src/pages/employers/pricing.jsx frontend/src/pages/features/auto-apply.jsx frontend/src/pages/blog/index.jsx frontend/src/pages/customers/index.jsx frontend/src/pages/enterprise.jsx frontend/src/pages/demo.jsx`
Expected: only the hex values your Step 1 triage explicitly identified as legitimate non-brand data — list exactly which ones in your report, so the reviewer can check the list against the diff instead of re-triaging from scratch.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/pages/employers/pricing.jsx frontend/src/pages/features/auto-apply.jsx frontend/src/pages/blog/index.jsx frontend/src/pages/customers/index.jsx frontend/src/pages/enterprise.jsx frontend/src/pages/demo.jsx
git commit -m "fix(marketing): replace brand-color hex literals with --jb-d-* tokens on the six highest-hex-count marketing pages"
```

---

### Task 9: Playwright CLI verification across the whole UI (app + marketing)

**Files:** none modified — verification only, using the Playwright CLI (`npx playwright`) directly, not the MCP browser tool, per explicit user direction.

**Interfaces:** none. Depends on Tasks 1–8 all being `complete` in the ledger.

- [ ] **Step 1: Confirm the E2E harness and start the stack**

Run: `cd e2e && cat playwright.config.ts | grep -A5 webServer` to confirm what the `webServer` block boots automatically (per Task 4/5's steps, it self-starts backend/frontend if not already running). If it does not auto-start, start the stack per this repo's normal dev flow before proceeding (`pnpm dev` from the repo root, or `dev:backend`/`dev:frontend`).

- [ ] **Step 2: Run the existing E2E smoke suite**

Run: `cd e2e && npx playwright test specs/smoke --reporter=list`
Expected: PASS — every route it already covers, including any marketing routes, renders without console/network errors.

- [ ] **Step 3: Write and run a one-off Playwright screenshot sweep that REUSES the existing route manifest**

**Do not hardcode a route list.** A survey done while Task 5 was in flight found this repo already has a mature E2E harness that makes a parallel list unnecessary and actively harmful (it would drift):

- `e2e/support/routes.ts` exports `PUBLIC_ROUTES`, `AUTH_ROUTES`, `CANDIDATE_ROUTES`, `EMPLOYER_ROUTES` — **102 routes total**, each a `RouteSpec` with `path`, `name`, `audience`, and optional `skip`/`allowFailures`/`expectText`. Every marketing page this plan touches is already in `PUBLIC_ROUTES` (`/`, `/about`, `/pricing`, `/demo`, `/enterprise`, `/employers`, `/employers/pricing`, `/customers`, `/blogs`, all five `/features/*`, all the legal pages), and every app screen Tasks 1–5 touched is in the candidate/employer lists.
- `e2e/fixtures/test.ts` exports a `test` with a `guards` fixture plus `storage`, `expectNoHorizontalOverflow`, `expectPageRendered` helpers. The guards already fail a test on console errors, failed API responses, and horizontal overflow — which is exactly the "is anything broken" half of this task's job, already automated.
- `e2e/specs/smoke/routes.spec.ts` already runs all of that across the whole manifest (that's Step 2 above).

So Step 2 covers correctness. Step 3 only needs to add what the harness does NOT do: capture images for a human/controller to eyeball for *visual* consistency. Create `e2e/specs/tmp-visual-sweep.spec.ts` importing from the existing harness rather than reinventing it:

```ts
import { test } from '../../fixtures/test';
import {
  PUBLIC_ROUTES,
  CANDIDATE_ROUTES,
  EMPLOYER_ROUTES,
  type RouteSpec,
} from '../../support/routes';

// Every surface this plan repainted, drawn from the one manifest so it cannot
// drift from what the smoke suite covers.
const SWEEP: RouteSpec[] = [...PUBLIC_ROUTES, ...CANDIDATE_ROUTES, ...EMPLOYER_ROUTES];

for (const route of SWEEP) {
  test(`screenshot ${route.name} (${route.path})`, async ({ page, guards }) => {
    if (route.skip) test.skip(true, route.skip);
    if (route.allowFailures?.length) {
      guards.allowFailures(...route.allowFailures);
      guards.allowConsoleErrors();
    }
    await page.goto(route.path, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => {});
    const slug = route.path.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'home';
    await page.screenshot({ path: `tmp-screens/${slug}.png`, fullPage: true });
  });
}
```

Authenticated routes: `CANDIDATE_ROUTES`/`EMPLOYER_ROUTES` need a signed-in session. Task 4's implementer already used a stored employer auth session successfully in this sandbox, so the fixture pattern works — check how `e2e/specs/candidate/` and `e2e/specs/employer/` specs obtain their storage state (the `storage` export from `fixtures/test`) and apply the same `test.use({ storageState: ... })` pattern here, splitting the sweep into per-audience `test.describe` blocks. If you cannot get auth working quickly, fall back to sweeping `PUBLIC_ROUTES` only and note it — the app screens were already visually spot-checked in Tasks 4 and 5, so marketing is the genuinely-unverified half.

Run: `cd e2e && npx playwright test specs/tmp-visual-sweep.spec.ts --reporter=list`
Expected: screenshots captured to `e2e/tmp-screens/`, no guard failures.

- [ ] **Step 4: Review the screenshots for visual consistency**

Read the captured screenshots for the marketing routes and the five app-screen routes side by side. Confirm: one consistent blue/Space-Grotesk/light-or-near-black language across all of them (no leftover green anywhere — the accent, the dark-theme gradient, the footer, and every marketing page's own literal-hex brand color from Task 8 should all read as the same blue), headings render in Space Grotesk at the correct weight (700, not a synthetic-bold-looking 400), and no page shows the horizontal-overflow or broken-layout signature of a token that resolved to `undefined` (a `var(--jb-d-accent)` typo would render as invisible/transparent, not an error — visually scan for anything that looks unstyled).

If anything reads wrong (per Task 7's Global Constraint note: this repaint has no prior approved spec, so a real visual miss here is expected feedback, not a bug in the strict sense), record it in your report as a specific, actionable finding (file, token, what's wrong) rather than a vague "doesn't look right" — the fix loop needs something concrete to act on.

- [ ] **Step 5: Clean up the throwaway spec**

```bash
rm -f e2e/specs/tmp-visual-sweep.spec.ts
rm -rf e2e/tmp-screens
```

(The spec and screenshots were a one-time verification aid, not a permanent addition to the suite — Global Constraints forbid growing test infrastructure beyond what already exists. If Step 4 found real issues, keep the screenshots that show them until the fix lands, then delete.)

No commit for this task unless Step 4 found issues that get fixed — those fixes are their own scoped follow-up commits, reviewed the same way as any other finding in this plan's fix loop.
