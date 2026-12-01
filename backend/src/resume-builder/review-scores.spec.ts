import { scoreAiContent, scoreAts, scoreRequirements } from './review-scores';

// JOB-167: the review agent judges; code turns grounded judgments into scores.
const resume = [
  'Riley Moss',
  'Summary',
  'Backend engineer building payment services in TypeScript and Node.js.',
  'Experience',
  'Cut checkout latency 40% by caching tax lookups in Redis.',
  'Led the billing rewrite across three services.',
  'Leveraged cutting-edge synergies to drive impactful outcomes.',
  'Education',
  'BSc Computer Science, Example University, 2018',
].join('\n');
const job = [
  'Senior Backend Engineer',
  'Required: 5+ years building backend services in TypeScript or Node.js.',
  'Required: experience with Redis or another caching layer.',
  'Required: experience operating Kubernetes in production.',
  'Preferred: payments or billing domain experience.',
].join('\n');

describe('scoreAts', () => {
  it('scores 100 only when the rubric found nothing to deduct', () => {
    expect(scoreAts([], resume)).toEqual({ score: 100, deductions: [] });
  });

  it('subtracts clamped, grounded deductions and drops ones quoting text not in the résumé', () => {
    const result = scoreAts([
      { issue: 'Two-column layout splits experience from dates', points: 15 },
      { issue: 'Heading is not a standard section name', quote: 'Summary', points: 5 },
      { issue: 'Invented problem', quote: 'Managed a team of 50 engineers', points: 20 },
      { issue: 'Excessive penalty is capped', points: 90 },
      { issue: 'two-column layout splits experience from dates', points: 15 },
      { issue: '', points: 10 },
      { issue: 'Not a number', points: 'ten' },
    ], resume)!;
    expect(result.deductions.map((d) => d.issue)).toEqual([
      'Two-column layout splits experience from dates',
      'Heading is not a standard section name',
      'Excessive penalty is capped',
    ]);
    expect(result.deductions[2].points).toBe(25);
    expect(result.score).toBe(100 - 15 - 5 - 25);
  });

  it('never goes below 0 and returns null when the agent gave no rubric', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ issue: `Problem ${i}`, points: 25 }));
    expect(scoreAts(many, resume)!.score).toBe(0);
    expect(scoreAts(undefined, resume)).toBeNull();
    expect(scoreAts('none', resume)).toBeNull();
  });

  it('returns null, not a perfect score, when every submitted deduction is dropped', () => {
    expect(scoreAts([{ issue: 'Invented problem', quote: 'Managed a team of 50 engineers', points: 20 }], resume)).toBeNull();
    expect(scoreAts([{ issue: '', points: 5 }], resume)).toBeNull();
    expect(scoreAts([], resume)).toEqual({ score: 100, deductions: [] });
  });

  it('drops deductions that round to zero or less, and treats a whitespace-only quote as absent', () => {
    const result = scoreAts([
      { issue: 'Trivial', points: 0.4 },
      { issue: 'Negative', points: -3 },
      { issue: 'Blank quote', quote: '   ', points: 5 },
    ], resume)!;
    expect(result.deductions).toEqual([{ issue: 'Blank quote', points: 5 }]);
    expect(result.score).toBe(95);
  });

  it('dedupes issues that differ only by case or trailing punctuation', () => {
    const result = scoreAts([
      { issue: 'Two-column layout.', points: 10 },
      { issue: 'two-column layout', points: 10 },
    ], resume)!;
    expect(result.deductions).toHaveLength(1);
    expect(result.score).toBe(90);
  });

  it('does not ground a quote that occurs only inside a longer word', () => {
    expect(scoreAts([{ issue: 'Java gap', quote: 'Java', points: 5 }], 'Built JavaScript services.')).toBeNull();
  });
});

describe('scoreRequirements', () => {
  const judged = [
    { requirement: '5+ years building backend services in TypeScript or Node.js', priority: 'required', status: 'met', evidence: 'Backend engineer building payment services in TypeScript and Node.js.' },
    { requirement: 'experience with Redis or another caching layer', priority: 'required', status: 'partial', evidence: 'caching tax lookups in Redis' },
    { requirement: 'experience operating Kubernetes in production', priority: 'required', status: 'missing' },
    { requirement: 'payments or billing domain experience', priority: 'preferred', status: 'met', evidence: 'Led the billing rewrite across three services.' },
  ];

  it('weights required over preferred and partial at half credit', () => {
    const result = scoreRequirements(judged, job, resume)!;
    // required weight 2, preferred 1: (2*1 + 2*0.5 + 2*0 + 1*1) / (2+2+2+1) = 4/7
    expect(result.coverage).toBe(Math.round((4 / 7) * 100));
    expect(result.matched).toEqual([
      '5+ years building backend services in TypeScript or Node.js',
      'experience with Redis or another caching layer',
      'payments or billing domain experience',
    ]);
    expect(result.missing).toEqual(['experience operating Kubernetes in production']);
    expect(result.requirements).toHaveLength(4);
  });

  it('downgrades a met requirement whose evidence is not in the résumé, and drops requirements not in the job', () => {
    const result = scoreRequirements([
      ...judged.slice(0, 3),
      { requirement: 'payments or billing domain experience', priority: 'preferred', status: 'met', evidence: 'Built Stripe integrations for 2M users' },
      { requirement: 'Ten years of Rust and Haskell expertise', priority: 'required', status: 'missing' },
    ], job, resume)!;
    expect(result.requirements.find((r) => r.requirement.startsWith('payments'))!.status).toBe('missing');
    expect(result.requirements.some((r) => /Rust/.test(r.requirement))).toBe(false);
    expect(result.coverage).toBe(Math.round((3 / 7) * 100));
  });

  it('returns null when fewer than 3 requirements survive grounding', () => {
    expect(scoreRequirements(judged.slice(0, 2), job, resume)).toBeNull();
    expect(scoreRequirements(undefined, job, resume)).toBeNull();
  });

  it('keeps short tech requirements such as "5+ years of Go" and "CI/CD pipelines" when the job lists them', () => {
    const jobWithStack = `${job}\nRequired: 5+ years of Go.\nRequired: CI/CD pipelines.`;
    const result = scoreRequirements([
      ...judged.slice(0, 2),
      { requirement: '5+ years of Go', priority: 'required', status: 'missing' },
      { requirement: 'CI/CD pipelines', priority: 'required', status: 'missing' },
    ], jobWithStack, resume)!;
    expect(result.requirements.map((r) => r.requirement)).toEqual(expect.arrayContaining(['5+ years of Go', 'CI/CD pipelines']));
  });

  it('drops a requirement whose words appear only in different job lines', () => {
    const splitJob = [
      'Senior Backend Engineer',
      'Required: 5+ years building backend services in TypeScript or Node.js.',
      'Required: experience with Redis or another caching layer.',
      'Preferred: payments or billing domain experience.',
      'Container orchestration runs on Kubernetes.',
      'Infrastructure is managed with Terraform.',
    ].join('\n');
    const result = scoreRequirements([
      ...judged.slice(0, 2),
      judged[3],
      { requirement: 'Kubernetes and Terraform', priority: 'required', status: 'missing' },
    ], splitJob, resume)!;
    expect(result.requirements.map((r) => r.requirement)).not.toContain('Kubernetes and Terraform');
    expect(result.requirements).toHaveLength(3);
  });

  it('downgrades evidence that matches only inside a longer word', () => {
    const jsResume = `${resume}\nBuilt internal tools in JavaScript.`;
    const result = scoreRequirements([
      ...judged.slice(0, 3),
      { requirement: 'payments or billing domain experience', priority: 'preferred', status: 'met', evidence: 'Built internal tools in Java' },
    ], job, jsResume)!;
    expect(result.requirements.find((r) => r.requirement.startsWith('payments'))!.status).toBe('missing');
  });

  it('downgrades single-word evidence, which is too thin to prove a met requirement', () => {
    const result = scoreRequirements([
      ...judged.slice(0, 3),
      { requirement: 'payments or billing domain experience', priority: 'preferred', status: 'met', evidence: 'billing' },
    ], job, resume)!;
    expect(result.requirements.find((r) => r.requirement.startsWith('payments'))!.status).toBe('missing');
  });

  it('dedupes requirements that differ only by case or trailing punctuation', () => {
    const result = scoreRequirements([
      ...judged,
      { requirement: '5+ YEARS BUILDING BACKEND SERVICES IN TYPESCRIPT OR NODE.JS.', priority: 'required', status: 'missing' },
    ], job, resume)!;
    expect(result.requirements).toHaveLength(4);
  });

  it('returns null when every met or partial claim fails evidence grounding (JOB-167)', () => {
    expect(scoreRequirements([
      { requirement: '5+ years building backend services in TypeScript or Node.js', priority: 'required', status: 'met', evidence: 'Node' },
      { requirement: 'experience with Redis or another caching layer', priority: 'required', status: 'partial', evidence: 'Redis' },
      { requirement: 'experience operating Kubernetes in production', priority: 'required', status: 'missing' },
      { requirement: 'payments or billing domain experience', priority: 'preferred', status: 'met', evidence: 'billing' },
    ], job, resume)).toBeNull();
  });

  it('grounds a requirement against a slash-joined job term and its parts (JOB-167)', () => {
    const result = scoreRequirements([
      ...judged.slice(0, 2),
      { requirement: 'AWS and Docker', priority: 'required', status: 'missing' },
    ], `${job}\nExperience with AWS/GCP and Docker`, resume)!;
    expect(result.requirements.map((r) => r.requirement)).toContain('AWS and Docker');
  });

  it('does not let a repeated requirement term inflate its job match (JOB-167)', () => {
    expect(scoreRequirements([
      ...judged.slice(0, 2),
      { requirement: 'Kafka, Kafka, Kafka and Redis', priority: 'required', status: 'missing' },
    ], `${job}\nExperience with Kafka.`, resume)).toBeNull();
  });
});

describe('scoreAiContent', () => {
  it('keeps a likelihood backed by quoted passages from the résumé', () => {
    const result = scoreAiContent({
      likelihood: 72.4,
      passages: [
        { quote: 'Leveraged cutting-edge synergies to drive impactful outcomes.', reason: 'Generic stacked buzzwords with no concrete result.' },
        { quote: 'Spearheaded transformative initiatives', reason: 'Not in the résumé.' },
      ],
    }, resume)!;
    expect(result.score).toBe(72);
    expect(result.passages).toHaveLength(1);
  });

  it('rejects a high likelihood with no grounded passage, but accepts a low one', () => {
    expect(scoreAiContent({ likelihood: 80, passages: [{ quote: 'Not in the résumé at all', reason: 'x' }] }, resume)).toBeNull();
    expect(scoreAiContent({ likelihood: 12, passages: [] }, resume)).toEqual({ score: 12, passages: [] });
    expect(scoreAiContent({ likelihood: 'high' }, resume)).toBeNull();
    expect(scoreAiContent(undefined, resume)).toBeNull();
  });

  it('returns null when every supplied passage fails grounding, even at a low likelihood', () => {
    expect(scoreAiContent({ likelihood: 12, passages: [{ quote: 'Not in the résumé at all', reason: 'x' }] }, resume)).toBeNull();
  });

  it('drops passage quotes too short or too thin to show a pattern', () => {
    const withResume = `${resume}\nBuilt payments with Redis caching.`;
    expect(scoreAiContent({ likelihood: 30, passages: [{ quote: 'with', reason: 'Filler word' }] }, withResume)).toBeNull();
    expect(scoreAiContent({ likelihood: 30, passages: [{ quote: 'Education', reason: 'Heading only' }] }, resume)).toBeNull();
  });

  it('dedupes passages that differ only by case or trailing punctuation', () => {
    const result = scoreAiContent({
      likelihood: 70,
      passages: [
        { quote: 'Leveraged cutting-edge synergies to drive impactful outcomes.', reason: 'Buzzwords.' },
        { quote: 'leveraged cutting-edge synergies to drive impactful outcomes', reason: 'Same passage again.' },
      ],
    }, resume)!;
    expect(result.passages).toHaveLength(1);
  });
});
