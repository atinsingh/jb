export type ProfileRole = {
  title: string;
  company: string;
  location: string;
  startDate: string;
  endDate: string;
  current: boolean;
};

const CURRENT_END = /^(present|current|now|ongoing)$/i;

/** Self-entered profile roles only (User.experience); description and achievements never leave the profile. */
export function profileExperience(experience: unknown): ProfileRole[] {
  if (!Array.isArray(experience)) return [];
  return experience
    .filter(isRecord)
    .map((row) => {
      const endDate = text(row.endDate);
      const current = row.current === true || CURRENT_END.test(endDate);
      return {
        title: text(row.title),
        company: text(row.company),
        location: text(row.location),
        startDate: text(row.startDate),
        endDate: current ? '' : endDate,
        current,
      };
    })
    .filter((role) => role.title || role.company)
    .sort(byRecency);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// Current roles first, then by end date (start date when the end is blank or unreadable), most recent first.
// Roles without a readable date keep their entered order at the end of their group.
function byRecency(a: ProfileRole, b: ProfileRole): number {
  if (a.current !== b.current) return a.current ? -1 : 1;
  const left = sortKey(a);
  const right = sortKey(b);
  const leftOk = !Number.isNaN(left);
  const rightOk = !Number.isNaN(right);
  if (leftOk && rightOk) return right - left;
  if (leftOk !== rightOk) return leftOk ? -1 : 1;
  return 0;
}

function sortKey(role: ProfileRole): number {
  const end = parseDate(role.endDate);
  return Number.isNaN(end) ? parseDate(role.startDate) : end;
}

// Explicit YYYY, YYYY-MM and MM/YYYY first (Date.parse reads these inconsistently), then Date.parse.
function parseDate(value: string): number {
  let match = /^(\d{4})(?:-(\d{1,2}))?$/.exec(value);
  if (match) return monthStart(Number(match[1]), match[2] ? Number(match[2]) : 1);
  match = /^(\d{1,2})\/(\d{4})$/.exec(value);
  if (match) return monthStart(Number(match[2]), Number(match[1]));
  return Date.parse(value);
}

function monthStart(year: number, month: number): number {
  return month >= 1 && month <= 12 ? Date.UTC(year, month - 1, 1) : NaN;
}
