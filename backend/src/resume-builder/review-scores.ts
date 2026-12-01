// JOB-167: the review agent judges; these pure functions turn its grounded
// judgments into scores. Anything the agent cannot quote from the source is dropped.

export interface AtsDeduction { issue: string; quote?: string; points: number }
export interface RequirementJudgment { requirement: string; priority: 'required' | 'preferred'; status: 'met' | 'partial' | 'missing'; evidence?: string }
export interface AiPassage { quote: string; reason: string }

const STOPWORDS = new Set([
  'and', 'the', 'with', 'for', 'or', 'any', 'another', 'experience', 'years',
  'of', 'a', 'an', 'in', 'to', 'on', 'by', 'from', 'is', 'are', 'plus', 'using',
]);
const CREDIT: Record<RequirementJudgment['status'], number> = { met: 1, partial: 0.5, missing: 0 };
const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;

function comparable(value: string): string {
  return String(value || '').normalize('NFKD').toLowerCase()
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
}

/** Identical items differ only by case or trailing sentence punctuation. */
function dedupeKey(value: string): string {
  return comparable(value).replace(/[.,;:!?]+$/, '');
}

/** True when `text` occurs in `haystack` with no letter or digit touching either end. */
function occursAsWords(haystack: string, text: string): boolean {
  if (!text) return false;
  for (let at = haystack.indexOf(text); at >= 0; at = haystack.indexOf(text, at + 1)) {
    const before = haystack[at - 1];
    const after = haystack[at + text.length];
    if (!(before && WORD_CHAR.test(before)) && !(after && WORD_CHAR.test(after))) return true;
  }
  return false;
}

function isGrounded(quote: string, haystack: string): boolean {
  const text = comparable(quote);
  return text.length >= 4 && occursAsWords(haystack, text);
}

/** Evidence and passages must be a real phrase: 12+ characters, two words, one not a stopword. */
function isSubstantiallyGrounded(quote: string, haystack: string): boolean {
  const text = comparable(quote);
  return text.length >= 12 && text.split(' ').length >= 2 && tokens(text).length > 0 && isGrounded(quote, haystack);
}

function tokens(text: string): string[] {
  return text.normalize('NFKD').toLowerCase()
    .split(/[\s,;()]+/)
    .map((token) => token.replace(/^[^\p{L}\p{N}\p{M}]+/u, '').replace(/[^\p{L}\p{N}\p{M}+#]+$/u, ''))
    .filter((token) => (token.length >= 2 || token === 'c' || token === 'r') && !STOPWORDS.has(token));
}

/** A slash-joined job term such as AWS/GCP also matches as each of its parts. */
function lineTerms(line: string): Set<string> {
  return new Set(tokens(line).flatMap((token) => (token.includes('/') ? [token, ...token.split('/')] : [token])));
}

/** Grounded when the whole requirement appears in the job, or one job line carries most of its terms. */
function isInJob(text: string, jobComparable: string, jobLines: Set<string>[]): boolean {
  const significant = [...new Set(tokens(text))];
  if (!significant.length) return false;
  if (occursAsWords(jobComparable, comparable(text))) return true;
  return jobLines.some((line) => {
    const matches = significant.filter((token) => line.has(token)).length;
    return matches / significant.length >= 0.7 && (significant.length < 2 || matches >= 2);
  });
}

export function scoreAts(deductions: unknown, resumeText: string): { score: number; deductions: AtsDeduction[] } | null {
  if (!Array.isArray(deductions)) return null;
  const haystack = comparable(resumeText);
  const seen = new Set<string>();
  const kept: AtsDeduction[] = [];
  for (const item of deductions) {
    if (!item || typeof item !== 'object') continue;
    const { issue, quote, points } = item as Record<string, unknown>;
    const text = typeof issue === 'string' ? issue.trim() : '';
    if (!text || typeof points !== 'number' || !Number.isFinite(points)) continue;
    const quoted = typeof quote === 'string' ? quote.trim() : quote == null ? '' : null;
    if (quoted === null || (quoted && !isGrounded(quoted, haystack))) continue;
    const weight = Math.min(25, Math.round(points));
    if (weight <= 0) continue;
    const key = dedupeKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ issue: text, points: weight, ...(quoted ? { quote: quoted } : {}) });
  }
  if (deductions.length > 0 && kept.length === 0) return null;
  const total = kept.reduce((sum, deduction) => sum + deduction.points, 0);
  return { score: Math.max(0, 100 - total), deductions: kept };
}

export function scoreRequirements(items: unknown, jobText: string, resumeText: string): {
  coverage: number;
  requirements: RequirementJudgment[];
  matched: string[];
  missing: string[];
} | null {
  if (!Array.isArray(items)) return null;
  const jobComparable = comparable(jobText);
  const jobLines = jobText.split(/\r?\n|\. |; /).map(lineTerms);
  const haystack = comparable(resumeText);
  const seen = new Set<string>();
  const requirements: RequirementJudgment[] = [];
  let claimed = 0;
  let grounded = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const { requirement, priority, status, evidence } = item as Record<string, unknown>;
    const text = typeof requirement === 'string' ? requirement.trim() : '';
    if (!text || (priority !== 'required' && priority !== 'preferred')) continue;
    if (status !== 'met' && status !== 'partial' && status !== 'missing') continue;
    if (!isInJob(text, jobComparable, jobLines)) continue;
    const key = dedupeKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    const supported = typeof evidence === 'string' && isSubstantiallyGrounded(evidence, haystack);
    if (status !== 'missing') {
      claimed += 1;
      if (supported) grounded += 1;
    }
    const finalStatus: RequirementJudgment['status'] = status !== 'missing' && !supported ? 'missing' : status;
    requirements.push({
      requirement: text,
      priority,
      status: finalStatus,
      ...(finalStatus !== 'missing' && typeof evidence === 'string' ? { evidence: evidence.trim() } : {}),
    });
  }
  // Every claimed match was ungrounded: publishing that as all-missing would hide a judgment the model did make.
  if (claimed > 0 && grounded === 0) return null;
  if (requirements.length < 3) return null;
  let earned = 0;
  let total = 0;
  for (const requirement of requirements) {
    const weight = requirement.priority === 'required' ? 2 : 1;
    total += weight;
    earned += weight * CREDIT[requirement.status];
  }
  return {
    coverage: Math.round((100 * earned) / total),
    requirements,
    matched: requirements.filter((r) => r.status !== 'missing').map((r) => r.requirement),
    missing: requirements.filter((r) => r.status === 'missing').map((r) => r.requirement),
  };
}

export function scoreAiContent(value: unknown, resumeText: string): { score: number; passages: AiPassage[] } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { likelihood, passages } = value as Record<string, unknown>;
  if (typeof likelihood !== 'number' || !Number.isFinite(likelihood)) return null;
  const haystack = comparable(resumeText);
  const supplied = Array.isArray(passages) ? passages : [];
  const seen = new Set<string>();
  const kept: AiPassage[] = [];
  for (const item of supplied) {
    if (!item || typeof item !== 'object') continue;
    const { quote, reason } = item as Record<string, unknown>;
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (!text || typeof quote !== 'string' || !isSubstantiallyGrounded(quote, haystack)) continue;
    const key = dedupeKey(quote);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ quote: quote.trim(), reason: text });
  }
  if (supplied.length > 0 && kept.length === 0) return null;
  const score = Math.max(0, Math.min(100, Math.round(likelihood)));
  if (score >= 50 && kept.length === 0) return null;
  return { score, passages: kept };
}
