'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  compareResume,
  getResumeById,
  importResume,
  prepareCompareCorrection,
  uploadCompareSource,
  getCompareReview,
  getCompareSource,
  getOriginalLayout,
  updateResume,
} from '@/services/resumeApi';
import { compareCorrectionKey, getResumeTemplates } from '@/services/resumeHarnessApi';
import { uploadResume } from '@/services/api';
import CompareDocumentPreview, { placeComment } from './CompareDocumentPreview';

const colors = {
  red: { border: '#D9485F', bg: 'color-mix(in srgb, #D9485F 8%, transparent)', label: 'Fix first' },
  amber: { border: '#D99018', bg: 'color-mix(in srgb, #D99018 9%, transparent)', label: 'Improve' },
  blue: { border: '#4263EB', bg: 'color-mix(in srgb, #4263EB 7%, transparent)', label: 'Review' },
};
const emptyAnnotations = [];

const input = {
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  border: '1px solid var(--jb-v3-line)',
  borderRadius: 10,
  background: 'var(--jb-v3-panel)',
  color: 'var(--jb-v3-fg)',
  padding: '10px 12px',
  font: 'inherit',
};

const button = {
  border: 'none',
  borderRadius: 10,
  padding: '10px 15px',
  font: 'inherit',
  fontSize: 13,
  fontWeight: 700,
  cursor: 'pointer',
  color: 'var(--jb-v3-accent-ink)',
  background: 'var(--jb-v3-accent)',
};

function parsedResume(parsed) {
  return {
    fullName: parsed.fullName || parsed.name || '',
    email: parsed.email || '',
    phone: parsed.phone || '',
    location: parsed.location || '',
    linkedin: parsed.linkedin || '',
    summary: parsed.summary || '',
    skills: Array.isArray(parsed.skills) ? parsed.skills : [],
    experience: (Array.isArray(parsed.experience) ? parsed.experience : []).map((entry) => ({
      title: entry.title || entry.role || '',
      company: entry.company || '',
      location: entry.location || '',
      startDate: entry.startDate || entry.start || String(entry.duration || '').split(/\s+(?:-|–|—|to)\s+/i)[0] || '',
      endDate: entry.endDate || entry.end || String(entry.duration || '').split(/\s+(?:-|–|—|to)\s+/i)[1] || '',
      current: Boolean(entry.current),
      description: entry.description || '',
      achievements: Array.isArray(entry.achievements)
        ? entry.achievements
        : Array.isArray(entry.bullets) ? entry.bullets : [],
    })),
    achievements: Array.isArray(parsed.achievements) ? parsed.achievements : [],
    certifications: Array.isArray(parsed.certifications) ? parsed.certifications : [],
    education: Array.isArray(parsed.education) ? parsed.education : [],
  };
}

function CompareUpload({ onOpen }) {
  const [file, setFile] = useState(null);
  const [jobDescription, setJobDescription] = useState('');
  const [jobUrl, setJobUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const start = async () => {
    if (!file || (!jobDescription.trim() && !jobUrl.trim()) || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await uploadResume(file, { fastCompare: true });
      const parsed = result?.parsedData || result?.parsed || result || {};
      const heuristic = parsed._source === 'heuristic';
      const created = await importResume({
        name: file.name.replace(/\.[^.]+$/, '') || 'Imported Resume',
        importMode: 'keep_format',
        template: 'modern',
        ...(heuristic ? {} : parsedResume(parsed)),
        source: {
          originalFilename: file.name,
          fileExtension: (file.name.match(/\.[^.]+$/) || [''])[0].toLowerCase(),
          mimeType: file.type || '',
          fileSize: file.size,
          parseStatus: heuristic ? 'pending' : 'parsed',
          parseConfidence: heuristic ? 0 : 0.9,
          jobDescription: jobDescription.trim(),
          jobUrl: jobUrl.trim(),
        },
      });
      const id = created.id || created._id;
      await uploadCompareSource(id, file);
      onOpen(id);
    } catch (cause) {
      setError(cause?.message || 'Could not import this resume.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-testid="compare-resume-upload" style={{ maxWidth: 760 }}>
      <h2 style={{ fontSize: 22, margin: '0 0 8px', fontWeight: 500 }}>Compare Resume</h2>
      <p style={{ color: 'var(--jb-v3-fg-3)', lineHeight: 1.55 }}>
        Upload your resume and add the role you have in mind. Get clear scores and practical feedback.
      </p>
      <div style={{ border: '1px solid var(--jb-v3-line)', borderRadius: 14, padding: 26, background: 'var(--jb-v3-panel)' }}>
        <label style={{ display: 'block', overflow: 'hidden', minWidth: 0, border: '1px dashed var(--jb-v3-line-2)', borderRadius: 10, padding: 24, fontSize: 13, fontWeight: 600 }}>
          <span style={{ display: 'block', marginBottom: 12 }}>01 / Your resume</span>
        <input
          aria-label="Existing resume"
          type="file"
          accept=".pdf,.docx"
          disabled={busy}
          onChange={(event) => setFile(event.target.files?.[0] || null)}
          style={{ width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: 13 }}
        />
          <span style={{ display: 'block', marginTop: 12, color: 'var(--jb-v3-fg-3)', fontWeight: 400, fontSize: 12 }}>PDF or DOCX · up to 5 MB</span>
        </label>
        <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginTop: 24 }}>
          02 / The role
          <textarea aria-label="Job description" value={jobDescription} onChange={(event) => setJobDescription(event.target.value)} disabled={busy} rows={5} placeholder="Paste the job description" style={{ ...input, marginTop: 10, resize: 'vertical' }} />
        </label>
        <details style={{ marginTop: 14, fontSize: 13 }}>
          <summary style={{ cursor: 'pointer', color: 'var(--jb-v3-fg-2)' }}>Use a job link instead</summary>
          <input aria-label="Job URL" type="url" value={jobUrl} onChange={(event) => setJobUrl(event.target.value)} disabled={busy} placeholder="https://company.com/jobs/role" style={{ ...input, marginTop: 10 }} />
        </details>
        {error && <div role="alert" style={{ color: 'var(--jb-v3-danger)', marginTop: 10 }}>{error}</div>}
        <button type="button" onClick={start} disabled={!file || (!jobDescription.trim() && !jobUrl.trim()) || busy} style={{ ...button, marginTop: 16, opacity: !file || (!jobDescription.trim() && !jobUrl.trim()) || busy ? 0.5 : 1 }}>
          {busy ? 'Opening your resume…' : 'Import and compare'}
        </button>
      </div>
    </section>
  );
}

function AnnotationMarker({ section, annotations }) {
  const [tip, setTip] = useState(null);
  if (!annotations.length) return null;
  const priority = { red: 3, amber: 2, blue: 1 };
  const color = annotations.reduce(
    (current, item) => priority[item.color] > priority[current] ? item.color : current,
    'blue',
  );
  const tone = colors[color];
  const open = (event) => setTip(placeComment(event.currentTarget.getBoundingClientRect()));
  const tooltipStyle = tip ? {
    position: 'fixed', zIndex: 1000, top: tip.top, left: tip.left, width: tip.width,
    maxHeight: tip.maxHeight, overflowY: 'auto', pointerEvents: 'none',
    padding: 12, border: '1px solid ' + tone.border, borderRadius: 10,
    background: 'var(--jb-v3-panel)', color: 'var(--jb-v3-fg)',
    boxShadow: '0 12px 34px color-mix(in srgb, var(--jb-v3-fg) 16%, transparent)',
    lineHeight: 1.45,
  } : null;
  return (
    <span
      className="comparison-annotation"
      data-testid={'annotation-' + section}
      tabIndex={0}
      onMouseEnter={open}
      onMouseLeave={() => setTip(null)}
      onFocus={open}
      onBlur={() => setTip(null)}
      style={{ position: 'relative', color: tone.border, fontSize: 11, fontWeight: 800, cursor: 'help' }}
    >
      {'● ' + tone.label}
      {tip ? (
        <span role="tooltip" className="comparison-tooltip" style={tooltipStyle}>
          {annotations.map((item) => (
            <span key={item.id} style={{ display: 'block', marginBottom: 8 }}>
              {item.quote ? <strong>{item.quote + ' — '}</strong> : null}
              {item.message + ' '}
              <strong>{item.fix}</strong>
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

function Section({ section, title, annotations, children }) {
  const own = annotations.filter((item) => item.section === section);
  const priority = { red: 3, amber: 2, blue: 1 };
  const color = own.reduce(
    (current, item) => priority[item.color] > priority[current] ? item.color : current,
    'blue',
  );
  const tone = own.length ? colors[color] : null;
  return (
    <section style={{ border: `1px solid ${tone?.border || 'var(--jb-v3-line)'}`, background: tone?.bg || 'var(--jb-v3-panel)', borderRadius: 10, padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
        <h3 style={{ fontSize: 15, margin: 0 }}>{title}</h3>
        <AnnotationMarker section={section} annotations={own} />
      </div>
      {children}
    </section>
  );
}

const lines = (value) => String(value || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);

const sectionLabels = {
  personal: 'Contact details',
  summary: 'Summary',
  experience: 'Work experience',
  skills: 'Skills',
  education: 'Education',
  projects: 'Projects',
  achievements: 'Achievements',
  certifications: 'Certifications',
  languages: 'Languages',
};

const aiSignalLabels = {
  sentenceLengthVariance: 'Sentence variation',
  vocabularyDiversity: 'Vocabulary diversity',
  repetitiveSentenceOpeners: 'Repeated sentence openings',
  stockPhrases: 'Stock phrases',
  punctuationBulletSectionRegularity: 'Formatting regularity',
  readability: 'Readability pattern',
};

/** Caption for a score the written review finalizes: preliminary while it runs, marked unavailable once it has stopped. */
function reviewCaption(assessment, preliminary, finalText, preliminaryText, unavailableText) {
  if (!preliminary) return finalText;
  return assessment?.pending ? `${preliminaryText} — final score when the review finishes` : unavailableText;
}

function AiPatternBreakdown({ result }) {
  const signals = Object.entries(result?.signals || {}).filter(([, signal]) =>
    Number.isFinite(signal?.likelihood),
  );
  // Once the review has scored the wording, its quoted passages explain the number;
  // the pattern signals were only inputs to that judgment.
  const reviewed = result?.preliminary === false;
  const passages = reviewed && Array.isArray(result?.passages) ? result.passages : [];
  if (!signals.length && !passages.length) return null;

  return (
    <details data-testid="ai-pattern-breakdown" style={{ margin: '-3px 0 12px', fontSize: 11.5 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Why {result.composite}%?</summary>
      <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
        {passages.map((passage, index) => (
          <div key={`passage-${index}`} data-testid="ai-content-passage" style={{ borderLeft: '2px solid var(--jb-v3-accent-line)', paddingLeft: 8 }}>
            <div>“{passage.quote}”</div>
            <div style={{ color: 'var(--jb-v3-fg-3)', lineHeight: 1.4, marginTop: 2 }}>{passage.reason}</div>
          </div>
        ))}
        {reviewed && signals.length > 0 && <div style={{ color: 'var(--jb-v3-fg-3)', marginTop: 4 }}>Pattern signals the review considered:</div>}
        {signals.map(([key, signal]) => (
          <div key={key} style={{ borderLeft: '2px solid var(--jb-v3-line)', paddingLeft: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span>{aiSignalLabels[key] || key}</span>
              <strong>{signal.likelihood}%</strong>
            </div>
            {signal.explanation && (
              <div style={{ color: 'var(--jb-v3-fg-3)', lineHeight: 1.4, marginTop: 2 }}>{signal.explanation}</div>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

function withoutDuplicatedExperienceText(document) {
  if (!Array.isArray(document?.experience)) return document;
  return {
    ...document,
    experience: document.experience.map((entry) => {
      const bullets = Array.isArray(entry.achievements) ? entry.achievements.join(' ') : '';
      const normalized = (value) => String(value || '').replace(/\s+/g, ' ').trim();
      return bullets && normalized(entry.description) === normalized(bullets)
        ? { ...entry, description: '' }
        : entry;
    }),
  };
}

function SuggestionList({ annotations }) {
  const priority = { red: 3, amber: 2, blue: 1 };
  const ordered = [...annotations].sort((left, right) =>
    (priority[right.color] || 0) - (priority[left.color] || 0),
  );

  return (
    <section data-testid="comparison-suggestions" style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
        <h4 style={{ margin: 0, fontSize: 13 }}>Review suggestions</h4>
        <span style={{ fontSize: 11, color: 'var(--jb-v3-fg-3)' }}>{annotations.length} total</span>
      </div>
      <p style={{ fontSize: 11, lineHeight: 1.45, color: 'var(--jb-v3-fg-3)', margin: '6px 0 9px' }}>
        Start with the highest-priority edits.
      </p>
      {ordered.length ? (
        <div style={{ display: 'grid', gap: 7, maxHeight: 330, overflowY: 'auto', paddingRight: 3 }}>
          {ordered.map((item, index) => {
            const tone = colors[item.color] || colors.blue;
            return (
              <article
                key={item.id}
                data-testid="comparison-suggestion"
                style={{ borderLeft: `3px solid ${tone.border}`, background: tone.bg, padding: '9px 10px' }}
              >
                <div style={{ fontSize: 10, color: 'var(--jb-v3-fg-3)', marginBottom: 4, textTransform: 'uppercase' }}>
                  {index + 1}. {sectionLabels[item.section] || item.section} · {tone.label}
                </div>
                <div style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.4 }}>{item.message}</div>
                <div style={{ fontSize: 11.5, lineHeight: 1.45, marginTop: 3 }}>{item.fix}</div>
                {item.quote && (
                  <div style={{ fontSize: 10.5, color: 'var(--jb-v3-fg-3)', marginTop: 4 }}>
                    Source text: “{item.quote}”
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--jb-v3-fg-3)' }}>No fixes were found.</div>
      )}
    </section>
  );
}

function ComparisonLoading({ scores = false }) {
  return (
    <div
      data-testid={scores ? 'comparison-score-loading' : 'comparison-fields-loading'}
      aria-hidden="true"
      style={{ display: 'grid', gap: 12 }}
    >
      {scores ? (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 9 }}>
            {[0, 1, 2].map((index) => (
              <div key={index} className="compare-loading-panel" style={{ gridColumn: index === 2 ? '1 / -1' : undefined, height: 70 }}>
                <span className="compare-loading-line" style={{ width: '52%' }} />
                <span className="compare-loading-line" style={{ width: '35%', height: 22 }} />
              </div>
            ))}
          </div>
          <div className="compare-loading-panel" style={{ height: 130 }}>
            <span className="compare-loading-line" style={{ width: '48%' }} />
            <span className="compare-loading-line" style={{ width: '94%' }} />
            <span className="compare-loading-line" style={{ width: '78%' }} />
            <span className="compare-loading-line" style={{ width: '86%' }} />
          </div>
        </>
      ) : (
        <>
          <div className="compare-loading-panel" style={{ minHeight: 330 }}>
            <span className="compare-loading-line" style={{ width: '42%', height: 20 }} />
            {[88, 94, 75, 90, 67, 83, 91, 72].map((width, index) => (
              <span key={index} className="compare-loading-line" style={{ width: `${width}%` }} />
            ))}
          </div>
          {['Contact details', 'Summary', 'Work experience', 'Skills'].map((title) => (
            <div key={title} className="compare-loading-panel" style={{ minHeight: 90 }}>
              <span className="compare-loading-line" style={{ width: 120 }} />
              <span className="compare-loading-line" style={{ width: '93%' }} />
              <span className="compare-loading-line" style={{ width: '68%' }} />
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function validateDetails(resume) {
  const invalidExperience = (resume.experience || []).findIndex((entry) =>
    !String(entry.title || '').trim() || !String(entry.company || '').trim(),
  );
  if (invalidExperience >= 0) {
    return `Job title and company are required for work experience ${invalidExperience + 1}.`;
  }
  const invalidCertification = (resume.certifications || []).findIndex((item) =>
    !String(item.name || '').trim(),
  );
  if (invalidCertification >= 0) {
    return `Certification name is required for certification ${invalidCertification + 1}.`;
  }
  return '';
}

function normalizeCustomSections(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((section) => ({
      heading: String(section?.heading || section?.title || ''),
      items: Array.isArray(section?.items) ? section.items.map((item) => String(item || '')) : [],
    }));
  }
  if (typeof raw === 'object') {
    return Object.entries(raw).map(([heading, value]) => ({
      heading: String(heading || ''),
      items: Array.isArray(value) ? value.map((item) => String(item || '')) : value ? [String(value)] : [],
    }));
  }
  return [];
}

export default function CompareResumeWorkspace({ resumeId, onOpen, onComparisonSettled, onCorrected }) {
  const [resume, setResume] = useState(null);
  const [assessment, setAssessment] = useState(null);
  const [jobDescription, setJobDescription] = useState('');
  const [jobUrl, setJobUrl] = useState('');
  const [busy, setBusy] = useState(Boolean(resumeId));
  const [comparing, setComparing] = useState(Boolean(resumeId));
  const [message, setMessage] = useState('');
  const [validationError, setValidationError] = useState('');
  const [sourceBlob, setSourceBlob] = useState(null);
  const [sourceError, setSourceError] = useState('');
  const [sourceBusy, setSourceBusy] = useState(false);
  const [templates, setTemplates] = useState([]);
  const [templateKey, setTemplateKey] = useState('');
  const [originalLayout, setOriginalLayout] = useState(null);
  const [correcting, setCorrecting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const compareRequest = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    // Strict mode runs this cleanup once before the real mount.
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const followReview = useCallback(async (id, result, request) => {
    const live = () => mounted.current && request === compareRequest.current;
    if (!result || !live()) return;
    if (Object.keys(result.details || {}).length) {
      setResume((current) => withoutDuplicatedExperienceText({ ...current, ...result.details }));
    }
    setAssessment(result);
    if (!result.pending || !result.review?.sessionId) return;
    for (;;) {
      if (!live()) return;
      let status;
      try {
        status = await getCompareReview(id, result.review.sessionId);
      } catch (cause) {
        if (!live()) return;
        setMessage(cause?.message || 'Comparison is temporarily unavailable.');
        setAssessment((current) => (current ? { ...current, pending: false } : current));
        return;
      }
      if (!live()) return;
      if (status?.status === 'completed') {
        if (status.details && Object.keys(status.details).length) {
          setResume((current) => withoutDuplicatedExperienceText({ ...(current || {}), ...status.details }));
        }
        setAssessment((current) => {
          const base = current || result;
          const missingSections = Array.isArray(status.missingSections)
            ? status.missingSections
            : base.ats?.missingSections;
          return {
            ...base,
            pending: false,
            annotations: status.annotations || [],
            ...(status.match ? { match: status.match } : {}),
            ats: status.ats ? { ...status.ats, missingSections } : { ...base.ats, missingSections },
            ...(status.aiContent ? { aiContent: status.aiContent } : {}),
          };
        });
        return;
      }
      if (status?.status === 'failed') {
        setMessage(result.match?.coverage == null
          ? 'The written review did not finish, so there is no job match score for this posting. The other scores are preliminary checks.'
          : 'The written review did not finish. The scores shown are preliminary checks.');
        setAssessment((current) => (current ? { ...current, pending: false } : current));
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (!live()) return;
    }
  }, []);

  useEffect(() => {
    if (!assessment || templates.length) return undefined;
    let cancelled = false;
    getResumeTemplates()
      .then((list) => {
        if (cancelled) return;
        const rows = Array.isArray(list) ? list : [];
        setTemplates(rows);
      })
      .catch(() => {
        if (!cancelled) setTemplates([]);
      });
    return () => { cancelled = true; };
  }, [assessment, templates.length]);

  // A different résumé or a newly uploaded original needs a fresh layout check.
  useEffect(() => { setOriginalLayout(null); setTemplateKey(''); }, [resumeId, sourceBlob]);

  useEffect(() => {
    if (!assessment || originalLayout) return undefined;
    let cancelled = false;
    getOriginalLayout(resumeId)
      .then((layout) => {
        if (!cancelled) setOriginalLayout(layout || { available: false });
      })
      .catch(() => {
        if (!cancelled) setOriginalLayout({ available: false });
      });
    return () => { cancelled = true; };
  }, [assessment, originalLayout, resumeId]);

  const layoutAvailable = originalLayout?.available === true;
  const layoutChecking = !!assessment && originalLayout === null;
  const chosenKey = templateKey === 'original-layout' && !layoutAvailable ? '' : templateKey;
  const selectedKey = chosenKey || (layoutAvailable ? 'original-layout' : templates[0]?.key || '');
  const layoutHint = layoutAvailable
    ? (selectedKey === 'original-layout' ? "Applies the review's fixes to your own résumé's layout." : '')
    : originalLayout?.reason || '';

  const correct = async () => {
    if (!resumeId || correcting) return;
    setCorrecting(true);
    setMessage('');
    try {
      const prepared = await prepareCompareCorrection(resumeId, selectedKey ? { templateKey: selectedKey } : {});
      window.sessionStorage.setItem(compareCorrectionKey(prepared.session.id), prepared.instruction);
      onCorrected?.(prepared.session.id);
    } catch (cause) {
      setMessage(cause?.message || 'A corrected résumé could not be started.');
    } finally {
      setCorrecting(false);
    }
  };

  const runComparison = useCallback(async (id = resumeId, jd = jobDescription, url = jobUrl) => {
    if (!id) return;
    const request = ++compareRequest.current;
    setBusy(true);
    setComparing(true);
    setAssessment(null);
    setMessage('');
    try {
      const context = { jobDescription: jd.trim(), jobUrl: url.trim() };
      if (resume && (context.jobDescription !== (resume.source?.jobDescription || '') || context.jobUrl !== (resume.source?.jobUrl || ''))) {
        const updated = await updateResume(id, { source: { ...resume.source, ...context } });
        if (request !== compareRequest.current) return;
        setResume(withoutDuplicatedExperienceText(updated));
      }
      const result = await compareResume(id, context);
      await followReview(id, result, request);
    } catch (cause) {
      if (request !== compareRequest.current) return;
      setMessage(cause?.message || 'Comparison is temporarily unavailable.');
    } finally {
      if (request === compareRequest.current) {
        void onComparisonSettled?.();
        setComparing(false);
        setBusy(false);
      }
    }
  }, [resumeId, jobDescription, jobUrl, resume, onComparisonSettled, followReview]);

  useEffect(() => {
    if (!resumeId) return;
    let cancelled = false;
    const request = ++compareRequest.current;
    setBusy(true);
    setComparing(true);
    setAssessment(null);
    setMessage('');
    getResumeById(resumeId)
      .then((document) => {
        if (cancelled) return;
        setResume(withoutDuplicatedExperienceText(document));
        setJobDescription(document.source?.jobDescription || '');
        setJobUrl(document.source?.jobUrl || '');
        if (!document.source?.jobDescription?.trim() && !document.source?.jobUrl?.trim()) {
          if (!cancelled && request === compareRequest.current) setComparing(false);
          return null;
        }
        return compareResume(resumeId, {});
      })
      .then(async (result) => {
        if (cancelled || request !== compareRequest.current || !result) return;
        await followReview(resumeId, result, request);
      })
      .catch((cause) => !cancelled && request === compareRequest.current && setMessage(cause?.message || 'Could not open this resume.'))
      .finally(() => {
        if (!cancelled && request === compareRequest.current) {
          void onComparisonSettled?.();
          setComparing(false);
          setBusy(false);
        }
      });
    return () => { cancelled = true; };
  }, [resumeId, onComparisonSettled, followReview]);

  useEffect(() => {
    if (!comparing) {
      setElapsed(0);
      return undefined;
    }
    const started = Date.now();
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [comparing]);

  useEffect(() => {
    if (!resumeId) return;
    let cancelled = false;
    setSourceBlob(null);
    setSourceError('');
    getCompareSource(resumeId)
      .then((blob) => !cancelled && setSourceBlob(blob))
      .catch((cause) => !cancelled && setSourceError(cause?.message || 'Could not open the uploaded resume.'));
    return () => { cancelled = true; };
  }, [resumeId]);

  const reattachSource = async (file) => {
    if (!file) return;
    setSourceBusy(true);
    setSourceError('');
    try {
      await uploadCompareSource(resumeId, file);
      const [document, blob] = await Promise.all([getResumeById(resumeId), getCompareSource(resumeId)]);
      setResume(withoutDuplicatedExperienceText(document));
      setSourceBlob(blob);
    } catch (cause) {
      setSourceError(cause?.message || 'Could not attach the original resume.');
    } finally {
      setSourceBusy(false);
    }
  };

  const annotations = assessment?.annotations || emptyAnnotations;
  const update = (patch) => setResume((current) => ({ ...current, ...patch }));
  const patchExperience = (index, patch) => update({
    experience: resume.experience.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item),
  });
  const addExperience = () => update({
    experience: [...(resume.experience || []), { title: '', company: '', startDate: '', endDate: '', achievements: [] }],
  });
  const patchEducation = (index, patch) => update({
    education: (resume.education || []).map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item),
  });
  const addEducation = () => update({
    education: [...(resume.education || []), { degree: '', institution: '', startDate: '', endDate: '' }],
  });
  const addCertification = () => update({
    certifications: [...(resume.certifications || []), { name: '', issuer: '', date: '' }],
  });
  const patchProject = (index, patch) => update({
    projects: (resume.projects || []).map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item),
  });
  const addProject = () => update({
    projects: [...(resume.projects || []), { name: '', description: '', technologies: [], url: '' }],
  });
  const patchLanguage = (index, patch) => update({
    languages: (resume.languages || []).map((item, itemIndex) => itemIndex === index
      ? { ...(typeof item === 'string' ? { language: item, proficiency: '' } : item), ...patch }
      : item),
  });
  const addLanguage = () => update({
    languages: [...(resume.languages || []), { language: '', proficiency: '' }],
  });
  const customSections = useMemo(() => normalizeCustomSections(resume?.customSections), [resume?.customSections]);
  const patchCustomSection = (index, patch) => update({
    customSections: customSections.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item),
  });
  const addCustomSection = () => update({
    customSections: [...customSections, { heading: '', items: [] }],
  });
  const summaryCounts = useMemo(() => ({
    red: annotations.filter((item) => item.color === 'red').length,
    amber: annotations.filter((item) => item.color === 'amber').length,
    blue: annotations.filter((item) => item.color === 'blue').length,
  }), [annotations]);

  const save = async () => {
    const invalid = validateDetails(resume);
    setValidationError(invalid);
    if (invalid) return;
    setBusy(true);
    setMessage('');
    try {
      const payload = {
        fullName: resume.fullName || '', email: resume.email || '', phone: resume.phone || '',
        location: resume.location || '', linkedin: resume.linkedin || '', summary: resume.summary || '',
        skills: resume.skills || [],
        experience: (resume.experience || []).map(({ title, company, location, startDate, endDate, current, description, achievements }) => ({
          title, company, location, startDate, endDate, current, description, achievements,
        })),
        education: (resume.education || []).map(({ degree, institution, location, startDate, endDate, gpa, description }) => ({
          degree, institution, location, startDate, endDate, gpa, description,
        })),
        achievements: resume.achievements || [],
        certifications: (resume.certifications || []).map(({ name, issuer, date, expiryDate, credentialId, credentialUrl }) => ({
          name, issuer, date, expiryDate, credentialId, credentialUrl,
        })),
        ...(resume.headline ? { headline: resume.headline } : {}),
        ...(resume.github ? { github: resume.github } : {}),
        ...(resume.website ? { website: resume.website } : {}),
        ...(Array.isArray(resume.projects) && resume.projects.length ? {
          projects: resume.projects.map(({ name, description, technologies, url, startDate, endDate }) => ({
            name, description, technologies, url, startDate, endDate,
          })),
        } : {}),
        ...(Array.isArray(resume.languages) && resume.languages.length ? {
          languages: resume.languages.map((entry) => (typeof entry === 'string'
            ? { language: entry, proficiency: '' }
            : { language: entry.language || '', proficiency: entry.proficiency || '' })),
        } : {}),
        ...(customSections.length ? {
          customSections: customSections
            .map((section) => ({ heading: section.heading.trim(), items: (section.items || []).map((item) => item.trim()).filter(Boolean) }))
            .filter((section) => section.heading && section.items.length),
        } : {}),
      };
      setResume(withoutDuplicatedExperienceText(await updateResume(resumeId, payload)));
      setMessage('Resume details saved. The review still reflects the uploaded file; Compare again to refresh the results.');
    } catch (cause) {
      setMessage(cause?.message || 'Could not save resume details.');
    } finally {
      setBusy(false);
    }
  };

  if (!resumeId) return <CompareUpload onOpen={onOpen} />;
  if (!resume) return <div>{busy ? 'Opening imported resume…' : message}</div>;

  return (
    <div>
      <style jsx global>{`
        .compare-loading-panel { display: grid; align-content: start; gap: 11px; padding: 16px; border: 1px solid var(--jb-v3-line); background: var(--jb-v3-panel); border-radius: 3px; }
        .compare-loading-line { display: block; height: 11px; border-radius: 3px; background: linear-gradient(100deg, var(--jb-v3-line) 15%, color-mix(in srgb, var(--jb-v3-line) 35%, var(--jb-v3-panel)) 48%, var(--jb-v3-line) 80%); background-size: 220% 100%; animation: compare-loading-sweep 1.5s ease-in-out infinite; }
        .compare-loading-track { height: 3px; overflow: hidden; background: var(--jb-v3-line); margin-top: 11px; }
        .compare-loading-track::after { content: ''; display: block; width: 38%; height: 100%; background: var(--jb-v3-accent); animation: compare-loading-travel 1.5s ease-in-out infinite; }
        @keyframes compare-loading-sweep { from { background-position: 110% 0; } to { background-position: -110% 0; } }
        @keyframes compare-loading-travel { from { transform: translateX(-100%); } to { transform: translateX(270%); } }
        @media (prefers-reduced-motion: reduce) { .compare-loading-line, .compare-loading-track::after { animation: none; } }
        .compare-resume-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 370px); gap: 18px; align-items: start; }
        .compare-resume-layout > * { min-width: 0; }
        @media (max-width: 900px) {
          .compare-resume-layout { grid-template-columns: minmax(0, 1fr); }
          .compare-resume-aside { position: static !important; }
        }
      `}</style>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 20, alignItems: 'flex-start', marginBottom: 18 }}>
        <div>
          <h2 style={{ fontSize: 26, margin: '0 0 5px' }}>Compare Resume</h2>
          <div style={{ color: 'var(--jb-v3-fg-3)', fontSize: 13 }}>{resume.name}</div>
          {!comparing && <div style={{ color: 'var(--jb-v3-fg-3)', fontSize: 11, marginTop: 4 }}>Original document and comparison</div>}
        </div>

      </div>

      {message && <div role="alert" style={{ marginBottom: 14, color: message.startsWith('Resume details saved.') ? 'var(--jb-v3-fg-2)' : 'var(--jb-v3-danger)' }}>{message}</div>}
      {comparing && (
        <div role="status" aria-live="polite" data-testid="comparison-pending" style={{ marginBottom: 14, padding: '13px 15px', border: '1px solid var(--jb-v3-accent-line)', background: 'var(--jb-v3-panel)' }}>
          <div style={{ fontSize: 13, fontWeight: 700 }}>Review still running. Stay on this page.</div>
          <div data-testid="comparison-elapsed" style={{ fontSize: 11.5, color: 'var(--jb-v3-fg-3)', marginTop: 4 }}>{elapsed}s</div>

          <div className="compare-loading-track" aria-hidden="true" />
        </div>
      )}
      {!comparing && !assessment && !jobDescription.trim() && !jobUrl.trim() && (
        <div role="status" style={{ marginBottom: 14, color: 'var(--jb-v3-fg-2)' }}>
          Add a job description or job URL to compare this resume.
        </div>
      )}
      {validationError && <div role="alert" style={{ marginBottom: 14, color: 'var(--jb-v3-danger)' }}>{validationError}</div>}
      <div className="compare-resume-layout" aria-busy={comparing}>
        <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
          <>
          {sourceBlob ? (
            <CompareDocumentPreview blob={sourceBlob} filename={resume.source?.originalFilename || 'resume.pdf'} annotations={comparing ? emptyAnnotations : annotations} resume={resume} />
          ) : sourceError ? (
            <div role="status" style={{ padding: 12, border: '1px solid var(--jb-v3-line)' }}>
              <div>{sourceError} Re-upload the original PDF or DOCX to preview it here.</div>
              <label style={{ display: 'block', marginTop: 10, fontSize: 13 }}>
                Re-upload original resume
                <input type="file" accept=".pdf,.doc,.docx" disabled={sourceBusy} onChange={(event) => reattachSource(event.target.files?.[0])} style={{ display: 'block', marginTop: 6, maxWidth: '100%', minWidth: 0 }} />
              </label>
            </div>
          ) : !assessment && !message ? (
            <div role="status" style={{ padding: 12, border: '1px solid var(--jb-v3-line)' }}>Run the comparison to see the highlighted original document.</div>
          ) : null}
          <details data-testid="comparison-edit-details" style={{ border: '1px solid var(--jb-v3-line)', borderRadius: 12, padding: 18 }}>
            <summary style={{ cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>Edit resume details</summary>
            <div style={{ display: 'grid', gap: 12, marginTop: 18 }}>
          <Section section="personal" title="Contact details" annotations={annotations}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {['fullName', 'email', 'phone', 'location', 'linkedin'].map((key) => (
                <label key={key} style={{ fontSize: 12, color: 'var(--jb-v3-fg-2)' }}>
                  {key === 'fullName' ? 'Full name' : key.charAt(0).toUpperCase() + key.slice(1)}
                  <input value={resume[key] || ''} onChange={(event) => update({ [key]: event.target.value })} style={{ ...input, marginTop: 5 }} />
                </label>
              ))}
            </div>
          </Section>
          <Section section="summary" title="Summary" annotations={annotations}>
            <textarea aria-label="Summary" rows={5} value={resume.summary || ''} onChange={(event) => update({ summary: event.target.value })} style={{ ...input, resize: 'vertical' }} />
          </Section>
          <Section section="experience" title="Work experience" annotations={annotations}>
            <div style={{ display: 'grid', gap: 10 }}>
              {(resume.experience || []).map((entry, index) => (
                <div key={index} style={{ border: '1px solid var(--jb-v3-line)', padding: 12 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <input aria-label={`Job title ${index + 1}`} value={entry.title || ''} onChange={(event) => patchExperience(index, { title: event.target.value })} placeholder="Job title" style={input} />
                    <input aria-label={`Company ${index + 1}`} value={entry.company || ''} onChange={(event) => patchExperience(index, { company: event.target.value })} placeholder="Company" style={input} />
                    <input aria-label={`Start date ${index + 1}`} value={entry.startDate || ''} onChange={(event) => patchExperience(index, { startDate: event.target.value })} placeholder="Start date" style={input} />
                    <input aria-label={`End date ${index + 1}`} value={entry.endDate || ''} onChange={(event) => patchExperience(index, { endDate: event.target.value })} placeholder="End date" style={input} />
                  </div>
                  <textarea aria-label={`Role description ${index + 1}`} rows={3} value={entry.description || ''} onChange={(event) => patchExperience(index, { description: event.target.value })} placeholder="Role description" style={{ ...input, marginTop: 8 }} />
                  <textarea aria-label={`Role achievements ${index + 1}`} rows={3} value={(entry.achievements || []).join('\n')} onChange={(event) => patchExperience(index, { achievements: lines(event.target.value) })} placeholder="One achievement per line" style={{ ...input, marginTop: 8 }} />
                </div>
              ))}
              <button type="button" onClick={addExperience} style={{ ...button, color: 'var(--jb-v3-accent)', background: 'transparent', border: '1px dashed var(--jb-v3-accent-line)' }}>+ Add work experience</button>
            </div>
          </Section>
          <Section section="skills" title="Skills" annotations={annotations}>
            <textarea aria-label="Skills" rows={3} value={(resume.skills || []).join('\n')} onChange={(event) => update({ skills: lines(event.target.value) })} placeholder="One skill per line" style={input} />
          </Section>
          <Section section="achievements" title="Achievements" annotations={annotations}>
            <textarea aria-label="Achievements" rows={3} value={(resume.achievements || []).join('\n')} onChange={(event) => update({ achievements: lines(event.target.value) })} placeholder="One standalone achievement per line" style={input} />
          </Section>
          <Section section="certifications" title="Certifications" annotations={annotations}>
            <div style={{ display: 'grid', gap: 9 }}>
              {(resume.certifications || []).map((certificate, index) => (
                <div key={index} style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr .7fr', gap: 8 }}>
                  {['name', 'issuer', 'date'].map((key) => (
                    <input key={key} aria-label={`${key} ${index + 1}`} value={certificate[key] || ''} onChange={(event) => update({ certifications: resume.certifications.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: event.target.value } : item) })} placeholder={key} style={input} />
                  ))}
                </div>
              ))}
              <button type="button" onClick={addCertification} style={{ ...button, color: 'var(--jb-v3-accent)', background: 'transparent', border: '1px dashed var(--jb-v3-accent-line)' }}>+ Add certification</button>
            </div>
          </Section>
          <Section section="education" title="Education" annotations={annotations}>
            <div style={{ display: 'grid', gap: 10 }}>
              {(resume.education || []).map((entry, index) => (
                <div key={index} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input aria-label={`Degree ${index + 1}`} value={entry.degree || ''} onChange={(event) => patchEducation(index, { degree: event.target.value })} placeholder="Degree" style={input} />
                  <input aria-label={`Institution ${index + 1}`} value={entry.institution || ''} onChange={(event) => patchEducation(index, { institution: event.target.value })} placeholder="Institution" style={input} />
                  <input aria-label={`Education start date ${index + 1}`} value={entry.startDate || ''} onChange={(event) => patchEducation(index, { startDate: event.target.value })} placeholder="Start date" style={input} />
                  <input aria-label={`Education end date ${index + 1}`} value={entry.endDate || ''} onChange={(event) => patchEducation(index, { endDate: event.target.value })} placeholder="End date" style={input} />
                </div>
              ))}
              <button type="button" onClick={addEducation} style={{ ...button, color: 'var(--jb-v3-accent)', background: 'transparent', border: '1px dashed var(--jb-v3-accent-line)' }}>+ Add education</button>
            </div>
          </Section>
          <Section section="projects" title="Projects" annotations={annotations}>
            <div style={{ display: 'grid', gap: 10 }}>
              {(resume.projects || []).map((project, index) => (
                <div key={index} style={{ border: '1px solid var(--jb-v3-line)', padding: 12, display: 'grid', gap: 8 }}>
                  <input aria-label={`Project name ${index + 1}`} value={project.name || ''} onChange={(event) => patchProject(index, { name: event.target.value })} placeholder="Project name" style={input} />
                  <textarea aria-label={`Project description ${index + 1}`} rows={2} value={project.description || ''} onChange={(event) => patchProject(index, { description: event.target.value })} placeholder="Project description" style={input} />
                </div>
              ))}
              <button type="button" onClick={addProject} style={{ ...button, color: 'var(--jb-v3-accent)', background: 'transparent', border: '1px dashed var(--jb-v3-accent-line)' }}>+ Add project</button>
            </div>
          </Section>
          <Section section="languages" title="Languages" annotations={annotations}>
            <div style={{ display: 'grid', gap: 9 }}>
              {(resume.languages || []).map((entry, index) => {
                const item = typeof entry === 'string' ? { language: entry, proficiency: '' } : entry;
                return (
                  <div key={index} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <input aria-label={`Language ${index + 1}`} value={item.language || ''} onChange={(event) => patchLanguage(index, { language: event.target.value })} placeholder="Language" style={input} />
                    <input aria-label={`Proficiency ${index + 1}`} value={item.proficiency || ''} onChange={(event) => patchLanguage(index, { proficiency: event.target.value })} placeholder="Proficiency" style={input} />
                  </div>
                );
              })}
              <button type="button" onClick={addLanguage} style={{ ...button, color: 'var(--jb-v3-accent)', background: 'transparent', border: '1px dashed var(--jb-v3-accent-line)' }}>+ Add language</button>
            </div>
          </Section>
          <section style={{ border: '1px solid var(--jb-v3-line)', background: 'var(--jb-v3-panel)', borderRadius: 10, padding: 16 }}>
            <h3 style={{ fontSize: 15, margin: '0 0 12px' }}>Additional sections</h3>
            <div style={{ display: 'grid', gap: 10 }}>
              {customSections.map((section, index) => (
                <div key={index} style={{ border: '1px solid var(--jb-v3-line)', padding: 12, display: 'grid', gap: 8 }}>
                  <input aria-label={`Section heading ${index + 1}`} value={section.heading || ''} onChange={(event) => patchCustomSection(index, { heading: event.target.value })} placeholder="Section heading (e.g. Publications, Open Source)" style={input} />
                  <textarea aria-label={`Section items ${index + 1}`} rows={3} value={(section.items || []).join('\n')} onChange={(event) => patchCustomSection(index, { items: lines(event.target.value) })} placeholder="One item per line" style={input} />
                </div>
              ))}
              <button type="button" onClick={addCustomSection} style={{ ...button, color: 'var(--jb-v3-accent)', background: 'transparent', border: '1px dashed var(--jb-v3-accent-line)' }}>+ Add section</button>
            </div>
          </section>
            <button type="button" onClick={save} disabled={busy} style={button}>{busy ? 'Saving…' : 'Save resume details'}</button>
            </div>
          </details>
          </>
        </div>

        <aside className="compare-resume-aside" style={{ position: 'sticky', top: 18, border: '1px solid var(--jb-v3-line)', borderRadius: 10, padding: 16, background: 'var(--jb-v3-panel)' }}>
          <h3 style={{ margin: '0 0 12px', fontSize: 15 }}>Comparison</h3>
          {comparing && !assessment ? <ComparisonLoading scores /> : <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 9, marginBottom: 14 }}>
            <Score label="ATS Match Percentage" value={assessment?.ats?.score} suffix="%" testId="compare-ats-score" cardTestId="compare-ats-card" caption={reviewCaption(assessment, assessment?.ats?.preliminary, 'Document compatibility', 'Preliminary document check', 'Document check (written review unavailable)')} />
            <Score label="Job Match" value={assessment?.match?.coverage} suffix="%" testId="compare-match-score" cardTestId="compare-match-card" caption={reviewCaption(assessment, assessment?.match?.preliminary, 'Required skills covered', 'Preliminary keyword check', 'Keyword check (written review unavailable)')} />
            <Score label="Content patterns" value={assessment?.aiContent?.composite} suffix="%" testId="compare-ai-score" cardTestId="compare-ai-card" caption={assessment?.aiContent?.preliminary === undefined ? 'Content patterns score' : reviewCaption(assessment, assessment.aiContent.preliminary, 'Writing review', 'Preliminary pattern check', 'Pattern check (written review unavailable)')} wide />
          </div>
          {(assessment?.ats?.explanation || assessment?.match?.explanation || assessment?.aiContent?.explanation) && (
            <details data-testid="comparison-score-reasons" style={{ fontSize: 11.5, margin: '0 0 12px' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>How scoring works</summary>
              {assessment?.ats?.explanation ? <p><strong>ATS:</strong> {assessment.ats.explanation}</p> : null}
              {assessment?.match?.explanation ? <p><strong>Job match:</strong> {assessment.match.explanation}</p> : null}
              {assessment?.aiContent?.explanation ? <p><strong>Content:</strong> {assessment.aiContent.explanation}</p> : null}
            </details>
          )}
          <AiPatternBreakdown result={assessment?.aiContent} />
          {!!assessment?.ats?.missingSections?.length && (
            <section data-testid="comparison-missing-sections" style={{ marginBottom: 14, padding: 10, borderLeft: `3px solid ${colors.amber.border}`, background: colors.amber.bg }}>
              <strong style={{ fontSize: 12 }}>Missing resume sections</strong>
              <p style={{ fontSize: 11.5, lineHeight: 1.45, margin: '5px 0 0' }}>
                {assessment.ats.missingSections.map((section) => sectionLabels[section] || section).join(', ')}. Add truthful details where available; absent sections cannot be highlighted in the original file.
              </p>
            </section>
          )}
          <div style={{ display: 'flex', gap: 8, fontSize: 11, marginBottom: 14 }}>
            <span style={{ color: colors.red.border }}>{summaryCounts.red} fix first</span>
            <span style={{ color: colors.amber.border }}>{summaryCounts.amber} improve</span>
            <span style={{ color: colors.blue.border }}>{summaryCounts.blue} review</span>
          </div>
          <SuggestionList annotations={annotations} />
          </>}
          <label style={{ fontSize: 12, fontWeight: 700 }}>
            Job description
            <textarea value={jobDescription} onChange={(event) => setJobDescription(event.target.value)} disabled={comparing} rows={6} style={{ ...input, marginTop: 6, resize: 'vertical', opacity: comparing ? 0.6 : 1 }} />
          </label>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginTop: 10 }}>
            Job URL
            <input type="url" value={jobUrl} onChange={(event) => setJobUrl(event.target.value)} disabled={comparing} style={{ ...input, marginTop: 6, opacity: comparing ? 0.6 : 1 }} />
          </label>
          <button type="button" onClick={() => runComparison()} disabled={busy || (!jobDescription.trim() && !jobUrl.trim())} style={{ ...button, width: '100%', marginTop: 10, opacity: busy || (!jobDescription.trim() && !jobUrl.trim()) ? 0.55 : 1 }}>
            {comparing ? 'Comparing…' : 'Refresh comparison'}
          </button>
          {assessment && (
            <div style={{ marginTop: 14 }}>
              {(!!templates.length || layoutAvailable) && (
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700 }}>
                  Template
                  <select aria-label="Corrected résumé template" value={selectedKey} onChange={(event) => setTemplateKey(event.target.value)} disabled={correcting} style={{ ...input, marginTop: 6 }}>
                    {layoutAvailable && <option value="original-layout">Keep my layout</option>}
                    {templates.map((template) => <option key={template.key} value={template.key}>{template.name}</option>)}
                  </select>
                </label>
              )}
              {layoutHint && <div style={{ fontSize: 12, color: 'var(--jb-v3-fg-2)', marginTop: 6 }}>{layoutHint}</div>}
              <button type="button" data-testid="compare-correct" onClick={correct} disabled={correcting || comparing || layoutChecking} style={{ ...button, width: '100%', marginTop: 10, opacity: correcting || comparing || layoutChecking ? 0.55 : 1 }}>
                {correcting ? 'Starting corrected résumé…' : 'Generate corrected résumé'}
              </button>
            </div>
          )}

        </aside>
      </div>
    </div>
  );
}

function Score({ label, value, suffix = '', testId, cardTestId, caption, wide = false }) {
  return (
    <div data-testid={cardTestId} style={{ border: '1px solid var(--jb-v3-line)', padding: 11, gridColumn: wide ? '1 / -1' : undefined }}>
      <div style={{ fontSize: 10, color: 'var(--jb-v3-fg-3)', textTransform: 'uppercase' }}>{label}</div>
      <div data-testid={testId} style={{ fontSize: 23, fontWeight: 700 }}>{value == null ? '—' : `${value}${suffix}`}</div>
      <div style={{ fontSize: 10, color: 'var(--jb-v3-fg-3)' }}>{caption}</div>
    </div>
  );
}
