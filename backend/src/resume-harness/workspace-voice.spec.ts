import { hideWorkspaceFiles, WORKSPACE_VOICE_RULE } from './workspace-voice';

describe('hideWorkspaceFiles', () => {
  it('replaces sandbox filenames with the words a person can understand', () => {
    expect(hideWorkspaceFiles('JOB.txt requires AWS that RESUME.txt does not show')).toBe(
      'the job description requires AWS that the résumé does not show',
    );
    expect(hideWorkspaceFiles('Read ORIGINAL_RESUME.pdf and CANDIDATE.md')).toBe(
      'Read the original résumé and the candidate profile',
    );
    expect(WORKSPACE_VOICE_RULE).toMatch(/never name workspace files/i);
  });

  it('hides the Word layout files behind the word résumé', () => {
    expect(
      hideWorkspaceFiles('Edited resume.txt, rebuilt build/resume.docx, base.docx is unchanged'),
    ).toBe('Edited the résumé, rebuilt the résumé, the résumé is unchanged');
  });

  it('scrubs AI_SIGNALS.json and names it in the shared voice rule (JOB-167)', () => {
    expect(hideWorkspaceFiles('Matches the pattern in AI_SIGNALS.json')).toBe('Matches the pattern in the writing signals');
    expect(WORKSPACE_VOICE_RULE).toMatch(/AI_SIGNALS\.json/);
  });
});
