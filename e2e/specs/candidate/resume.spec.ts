import type { Page, Route } from "@playwright/test";
import {
  test,
  expect,
  storage,
  expectNoHorizontalOverflow,
} from "../../fixtures/test";

/**
 * Pick model and effort -> generate -> see output -> request a change -> see the changed
 * output.
 *
 * The `/api/resume-harness/*` responses are stubbed here on purpose. Running it
 * live would need Docker, the Agent Platform and metered provider keys, and it
 * would assert an LLM's prose rather than this screen's behaviour. The API
 * contract itself is covered end to end by `backend/test/resume-harness.e2e-spec.ts`,
 * once per harness; what is left to prove in a browser is that the screen picks
 * a harness, sends turns to the same session, and renders what comes back.
 */
test.use({ storageState: storage.candidate });
test.describe.configure({ mode: "serial" });

const OPTIONS = {
  tier: "PRO",
  models: [
    {
      model: "claude-sonnet-4-5",
      label: "Claude Sonnet 4.5",
      efforts: ["high", "low"],
      estimates: {
        high: { kind: "range", minCredits: 3, maxCredits: 40, label: "3–40 credits estimated" },
        low: { kind: "range", minCredits: 1, maxCredits: 15, label: "1–15 credits estimated" },
      },
    },
    {
      model: "gpt-5.6-luna",
      label: "GPT-5.6 Luna",
      efforts: ["low", "medium", "high", "xhigh", "max"],
    },
    // A different model offering only one effort.
    {
      model: "nova-micro",
      label: "Nova Micro",
      efforts: ["low"],
    },
    {
      model: "nova-lite",
      label: "Nova Lite",
      efforts: ["low"],
    },
  ],
  sandboxAvailable: true,
  // The screen gates on this rather than asking for the same facts again:
  // `missing` is required identity and blocks Start; `optionalGaps` only nudges.
  profile: {
    name: "Jordan Reyes",
    headline: "Senior Backend Engineer",
    roles: [],
    missing: [],
    optionalGaps: [],
    ready: true,
  },
};

const SESSION = {
  id: "sess-e2e-1",
  name: "Backend engineer résumé",
  targetRole: "Backend Engineer",
  jobDescription: "",
  sandboxId: "sbx-e2e-1",
  model: "claude-sonnet-4-5",
  effort: "high",
  modelLabel: OPTIONS.models[0].label,
  status: "active",
  latex: "",
  revision: 0,
  revisionCount: 0,
  turns: [] as any[],
  conversation: [] as any[],
  hasCurrentPdf: false,
  updatedAt: "2026-09-09T12:00:00.000Z",
  compiled: false,
};

/**
 * The seeded catalogue, trimmed to what the screen has to handle: templates
 * with different knob sets, so switching one has to drop a knob the other does
 * not declare.
 */
const TEMPLATES = [
  {
    key: "classic-serif",
    name: "Classic Serif",
    description: "Traditional, centred header.",
    previewSvg:
      '<svg viewBox="0 0 100 130"><rect width="100" height="130"/></svg>',
    constraints: ["Keep the centred header."],
    knobs: [
      {
        key: "density",
        label: "Density",
        defaultValue: "balanced",
        options: [
          { value: "compact", label: "Compact" },
          { value: "balanced", label: "Balanced" },
        ],
      },
      {
        key: "order",
        label: "Section order",
        defaultValue: "experience-first",
        options: [
          { value: "experience-first", label: "Experience first" },
          { value: "skills-first", label: "Skills first" },
        ],
      },
    ],
  },
  {
    key: "modern-sans",
    name: "Modern Sans",
    description: "Left-aligned header with a rule.",
    previewSvg:
      '<svg viewBox="0 0 100 130"><rect width="100" height="130"/></svg>',
    constraints: ["Keep the rule under the name."],
    knobs: [
      {
        key: "density",
        label: "Density",
        defaultValue: "balanced",
        options: [
          { value: "compact", label: "Compact" },
          { value: "balanced", label: "Balanced" },
        ],
      },
      // No `order` knob: switching here must drop it rather than show a control
      // this template cannot honour.
      {
        key: "accent",
        label: "Accent",
        defaultValue: "slate",
        options: [
          { value: "slate", label: "Slate" },
          { value: "navy", label: "Navy" },
        ],
      },
    ],
  },
];

const V1 =
  "\\documentclass{article}\n\\begin{document}\nJordan Reyes — Backend Engineer\n\\end{document}";
const V2 = `${V1.replace("\\end{document}", "")}\\section*{Kubernetes}\n\\end{document}`;

/** One-page PDF with hand-checked dark text, so a white canvas cannot pass. */
const PDF =
  "JVBERi0xLjcKJYGBgYEKCjYgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCAxNzYKPj4Kc3RyZWFtCnicdc69CgIxDADgPU/RWRDTXH5aEMHzThxchL6AiIqiw4n4/KaHi6CkCaUJzTdAWwBDjccZZpvj7XV8Xg77qWFOnNBSDjGFcgLiULYQx9EYjPxgKHeY81LXRsoatScUUrHs2RBSR8iNrrwvyn4X7dU0exWfoEUoVygT6AvsYPgnycakiURTiPRTovkjiWJS96Jw/d9VUXXUdfWVW3dUH1WB8UfpRs609spfojcS1z2/CmVuZHN0cmVhbQplbmRvYmoKCjcgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL1R5cGUgL09ialN0bQovTiA1Ci9GaXJzdCAyNgovTGVuZ3RoIDM3NAo+PgpzdHJlYW0KeJzVUlFLwzAQfs+vuEd9kFzTLmlkDOa2KshQNkFRfKhtGBVJpM1k/nvv2s3hg/gs5Uju7rvLd70vAQQFWQYpmBwyGKUKRmBSC+OxkHef7w7kbblxnZDXTd3BE2EQVvAs5CxsfYRETCbiiJ2VsXwLGzEUQcLgA+K2DfW2ci2Mi0VRIBpE1BmZRlRzOmdklkyRTzmV053MZHujmEkR0ynlisG0GWo432NH+/oFnYTVjJkP2Cwf/O93+a3F0EP9xcdOhFyGel5GByfzc4VKo00wyVOL6vGUfkfryhj+73A9/yb4Xyf8sWdeLy+5dayBfsty5bqwbStaO+OKQBm+XLm3DxebqjwzaHPiaXJLGutLjjlrMqVzNdL5PkfPyYebl1dX9W3YXezi5ToyvyHAsaWrm/Ii7EiZSJ9OFBirWJ9T70NkxfZa9ZGYsqf3+v0xDpMVcr19ib3LwUTIi7Jz/RhHnkTCV6Fu/AbkfeOnvmsOAe74Bbw+zSsKZW5kc3RyZWFtCmVuZG9iagoKOCAwIG9iago8PAovU2l6ZSA5Ci9Sb290IDIgMCBSCi9JbmZvIDMgMCBSCi9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9UeXBlIC9YUmVmCi9MZW5ndGggNDEKL1cgWyAxIDIgMiBdCi9JbmRleCBbIDAgOSBdCj4+CnN0cmVhbQp4nBXEwQ0AIAwDsUuKhPix/37M0RI/DHSbDUnJqdISF6Tz84MBXKIDOgplbmRzdHJlYW0KZW5kb2JqCgpzdGFydHhyZWYKNzQxCiUlRU9G";

/** Serialises a turn as the SSE frames the screen actually consumes. */
const sse = (session: unknown): string =>
  [
    `data: ${JSON.stringify({ type: "phase", phase: "writing" })}\n\n`,
    `data: ${JSON.stringify({ type: "phase", phase: "compiling" })}\n\n`,
    `data: ${JSON.stringify({ type: "result", session })}\n\n`,
  ].join("");

/** One stubbed backend, shared by the whole file. */
async function stubHarnessApi(
  page: Page,
  options?: { fetchedPageWarning?: string },
) {
  let turns = 0;
  let exists = false;
  let ats: any = null;
  // The stub holds session state because the screen's whole job here is to keep
  // one session moving — a stub that answered every call identically could not
  // tell a template switch from a no-op.
  let state = {
    ...SESSION,
    templateKey: "classic-serif",
    vibe: { density: "balanced", order: "experience-first" },
    canRevert: false,
  };
  let snapshot: typeof state | null = null;

  // Keep this UI-contract stub independent from a locally running Nest app;
  // AuthContext loads the candidate envelope on every protected page.
  await page.route("**/api/auth/me", (route: Route) =>
    route.fulfill({
      json: { user: { id: "candidate-e2e-1", role: "ROLE_CANDIDATE" } },
    }),
  );

  const turn = (patch: Record<string, unknown>) => {
    turns += 1;
    state = {
      ...state,
      ...patch,
      revision: turns,
      revisionCount: turns,
      compiled: true,
      hasCurrentPdf: true,
    } as typeof state;
    state.turns = [
      ...state.turns,
      {
        ...patch,
        revision: turns,
        latex: state.latex,
        compiled: true,
        hasPdf: true,
        kind: "instruction",
        createdAt: SESSION.updatedAt,
      },
    ];
    state.conversation = [
      ...state.conversation,
      {
        role: "user",
        text: String(patch.instruction || ""),
        createdAt: SESSION.updatedAt,
      },
      {
        role: "assistant",
        text: String(patch.summary || "Résumé updated."),
        revision: turns,
        createdAt: SESSION.updatedAt,
      },
    ];
    return { ...state, pdfBase64: PDF };
  };

  await page.route("**/api/resume-harness/options", (route: Route) =>
    route.fulfill({ json: OPTIONS }),
  );

  await page.route("**/api/resume-harness/budget", (route: Route) =>
    route.fulfill({
      json: {
        unit: "credits",
        tier: "PRO",
        limit: 400,
        spent: 75,
        remaining: 325,
        periodStart: "2026-09-01T00:00:00.000Z",
        periodEnd: "2026-10-01T00:00:00.000Z",
        resetAt: "2026-10-01T00:00:00.000Z",
        status: "healthy",
        lastRefreshedAt: "2026-09-21T00:00:00.000Z",
      },
    }),
  );

  await page.route("**/api/resume-harness/templates", (route: Route) =>
    route.fulfill({ json: TEMPLATES }),
  );

  await page.route("**/api/resume-harness/sessions", async (route: Route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: exists ? [state] : [] });
    const body = route.request().postDataJSON() || {};
    exists = true;
    state = {
      ...state,
      status: "active",
      jobUrl: body.jobUrl || "",
      jobDescription:
        body.jobDescription ||
        (body.jobUrl
          ? "Extracted Platform Engineer role requiring Kubernetes and Terraform."
          : ""),
      jobContextWarning: undefined,
      fetchedPageWarning: options?.fetchedPageWarning,
      templateKey: body.templateKey || "classic-serif",
      vibe: body.vibe || state.vibe,
      canRevert: false,
    };
    await route.fulfill({ status: 201, json: state });
  });

  await page.route(
    "**/api/resume-harness/sessions/*/turns/stream",
    (route: Route) => {
      const instruction = route.request().postDataJSON().instruction;
      if (/what else can you do/i.test(instruction)) {
        state = {
          ...state,
          conversation: [
            ...state.conversation,
            { role: "user", text: instruction, createdAt: SESSION.updatedAt },
            {
              role: "assistant",
              text: "I can tailor your summary, prioritize factual experience, and tighten the layout. Tell me which role or accomplishment you want to emphasize.",
              createdAt: SESSION.updatedAt,
            },
          ],
        };
        return route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body: sse({
            ...state,
            summary: state.conversation.at(-1).text,
            documentChanged: false,
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: sse(
          turn({
            instruction,
            latex: turns === 0 ? V1 : V2,
            summary:
              turns === 0
                ? "Created resume.tex."
                : "Added a Kubernetes section.",
          }),
        ),
      });
    },
  );

  await page.route(
    "**/api/resume-harness/sessions/*/template/stream",
    (route: Route) => {
      const { templateKey, vibe } = route.request().postDataJSON();
      snapshot = { ...state };
      const template = TEMPLATES.find((t) => t.key === templateKey)!;
      // The server drops knobs the new template does not declare; the stub has
      // to as well, or the screen's own merge would never be exercised.
      const kept: Record<string, string> = {};
      for (const knob of template.knobs) {
        const chosen = (vibe || state.vibe)[knob.key];
        kept[knob.key] = knob.options.some((o) => o.value === chosen)
          ? chosen
          : knob.defaultValue;
      }
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: sse(
          turn({
            templateKey,
            vibe: kept,
            canRevert: true,
            latex: `${V2}\n% ${template.name}`,
            summary: `Re-applied to ${template.name}.`,
          }),
        ),
      });
    },
  );

  await page.route(
    "**/api/resume-harness/sessions/*/vibe/stream",
    (route: Route) => {
      const { vibe } = route.request().postDataJSON();
      snapshot = { ...state };
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: sse(
          turn({
            vibe: { ...state.vibe, ...vibe },
            canRevert: true,
            latex: `${V2}\n% relaid out`,
            summary: "Re-applied the résumé to the new look.",
          }),
        ),
      });
    },
  );

  await page.route(
    "**/api/resume-harness/sessions/*/revert-look",
    (route: Route) => {
      if (!snapshot) {
        return route.fulfill({
          status: 409,
          json: { message: "Nothing to revert" },
        });
      }
      turns += 1;
      state = { ...snapshot, revision: turns, canRevert: false };
      snapshot = null;
      route.fulfill({
        status: 201,
        json: {
          ...state,
          summary: "Restored the previous look.",
          pdfBase64: PDF,
        },
      });
    },
  );

  await page.route("**/api/resume-harness/sessions/*/pdf", (route: Route) =>
    route.fulfill({ json: { pdfBase64: state.compiled ? PDF : null } }),
  );

  await page.route("**/api/resume-harness/sessions/*", (route: Route) => {
    if (route.request().method() === "DELETE") {
      exists = false;
    }
    if (route.request().method() === "PATCH") {
      state = { ...state, name: route.request().postDataJSON().name };
    }
    return route.fulfill({ json: state });
  });

  await page.route("**/api/resume-harness/sessions/*/end", (route: Route) => {
    state = { ...state, status: "ended" };
    return route.fulfill({ json: state });
  });

  await page.route(
    "**/api/resume-harness/sessions/*/archive",
    (route: Route) => {
      state = {
        ...state,
        status: "ended",
        archivedAt: "2026-09-09T13:00:00.000Z",
      } as typeof state;
      return route.fulfill({ json: state });
    },
  );

  await page.route(
    "**/api/resume-harness/sessions/*/restore",
    (route: Route) => {
      state = { ...state, archivedAt: undefined } as typeof state;
      return route.fulfill({ json: state });
    },
  );

  await page.route(
    "**/api/resume-harness/sessions/*/revisions/*/restore",
    (route: Route) => {
      const revision = Number(route.request().url().split("/").at(-2));
      const source = state.turns.find((entry) => entry.revision === revision);
      return route.fulfill({
        json: turn({
          ...source,
          kind: "restore",
          restoredFromRevision: revision,
          summary: `Restored revision ${revision}.`,
        }),
      });
    },
  );

  await page.route("**/api/ats/resume-sessions/*/latest", (route: Route) =>
    route.fulfill({ json: ats }),
  );

  await page.route("**/api/ats/sessions", (route: Route) => {
    const body = route.request().postDataJSON();
    ats = {
      id: "ats-e2e-1",
      resumeSessionId: state.id,
      sourceRevision: body.sourceRevision,
      currentRevision: state.revision,
      stale: false,
      status: "ready",
      model: state.model,
      effort: state.effort,
    };
    return route.fulfill({ status: 201, json: ats });
  });

  await page.route("**/api/ats/sessions/*/run", (route: Route) => {
    ats = {
      ...ats,
      sourceRevision: state.revision,
      currentRevision: state.revision,
      stale: false,
      status: "completed",
      semanticMatch: 78.5,
      subScores: {
        keywordMatch: 72.5,
        skillsCoverage: 81,
        sectionCompleteness: 90,
      },
      keywordGaps: ["Kubernetes", "Terraform"],
      injectableKeywords: ["Kubernetes"],
      suggestions: ["Add Kubernetes to a factual project bullet."],
      analyzedAt: "2026-09-09T12:30:00.000Z",
    };
    return route.fulfill({ json: ats });
  });
}

test.describe("résumé AI budget", () => {
  test("shows remaining allowance, reset, and the selected effort estimate", async ({ page }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate");

    await expect(page.getByTestId("ai-budget")).toContainText("325 of 400 remaining");
    await expect(page.getByTestId("ai-budget")).toContainText("3–40 credits estimated");
    await expect(page.getByTestId("ai-budget")).toContainText("resets");
  });

  test("disables model-running actions when the allowance is exhausted", async ({ page }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/budget", (route: Route) =>
      route.fulfill({
        json: {
          unit: "credits", tier: "FREE", limit: 50, spent: 50, remaining: 0,
          periodStart: "2026-09-01T00:00:00.000Z", periodEnd: "2026-10-01T00:00:00.000Z",
          resetAt: "2026-10-01T00:00:00.000Z", status: "exhausted",
          lastRefreshedAt: "2026-09-21T00:00:00.000Z",
        },
      }),
    );
    await page.goto("/app/resume?mode=generate");

    await expect(page.getByTestId("ai-budget")).toContainText("exhausted");
    await expect(page.getByTestId("start-session")).toBeDisabled();
  });
});

test.describe("Compare Resume manual workflow", () => {
  test("starts a corrected résumé in a generate template from the comparison fixes", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Jordan Reyes", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    const imported = {
      id: "correct-compare", name: "Imported profile", creationMethod: "imported",
      fullName: "Jordan Reyes", summary: "Built APIs.", skills: ["TypeScript"],
      experience: [{ title: "Engineer", company: "Acme", achievements: ["Built APIs."] }],
      certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "TypeScript engineer" },
    };
    await page.route("**/api/resume-builder/correct-compare/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/correct-compare/compare", (route: Route) =>
      route.fulfill({ json: {
        resumeId: imported.id,
        ats: { score: 72, findings: [], missingSections: [] },
        match: { coverage: 61 },
        aiContent: { composite: 47, signals: {} },
        annotations: [{ id: "fix-1", section: "experience", severity: "warning", color: "amber", quote: "Built APIs.", message: "Vague", fix: "Name the billing system." }],
      } }),
    );
    await page.route("**/api/resume-builder/correct-compare", (route: Route) => {
      if (route.request().url().endsWith("/correct")) return route.fallback();
      return route.fulfill({ json: imported });
    });
    await page.route("**/api/resume-builder/correct-compare/correct", (route: Route) =>
      route.fulfill({ json: {
        session: { id: "sess-e2e-1" },
        instruction: "Apply the review fixes. Name the billing system.",
      } }),
    );

    await page.goto("/app/resume?mode=compare&id=correct-compare", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
    await expect(page.getByLabel("Corrected résumé template")).toHaveValue("original-layout");
    const correction = page.waitForRequest((request) =>
      request.method() === "POST" && request.url().endsWith("/correct"));
    const turn = page.waitForRequest((request) =>
      request.method() === "POST" && request.url().includes("/turns/stream"));
    await page.getByTestId("compare-correct").click();
    expect((await correction).postDataJSON()).toEqual({ templateKey: "original-layout" });
    await expect(page).toHaveURL(/session=sess-e2e-1/);
    expect((await turn).postDataJSON().instruction).toContain("Name the billing system.");
  });

  test("keeps comparison results and extracted fields in a loading state until the comparison response arrives", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Jordan Reyes", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    let releaseComparison!: () => void;
    let comparisonHeld = new Promise<void>((resolve) => { releaseComparison = resolve; });
    const imported = {
      id: "pending-compare", name: "Imported profile", creationMethod: "imported",
      fullName: "Jordan Reyes", summary: "", skills: [],
      experience: [], certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "TypeScript engineer" },
    };
    await page.route("**/api/matching/recommendations**", (route: Route) =>
      route.fulfill({ json: { recommendations: [], total: 0 } }),
    );
    await page.route("**/api/resume-builder/pending-compare/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/pending-compare/compare", async (route: Route) => {
      await comparisonHeld;
      await route.fulfill({ json: {
        resumeId: imported.id, ats: { score: 72, findings: [], missingSections: ["skills", "education", "achievements"] }, match: { coverage: 61 },
        aiContent: { composite: 47, signals: {} }, annotations: [],
        details: { summary: "Backend engineer building containerised services.", experience: [{ title: "Engineer", company: "Example Co", description: "Built services.", achievements: ["Built services."] }] },
      } });
    });
    await page.route("**/api/resume-builder/pending-compare", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=pending-compare", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("comparison-pending")).toBeVisible();
    await expect(page.getByLabel("Summary")).toBeHidden();
    await expect(page.getByTestId("comparison-score-loading")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save resume details" })).toHaveCount(0);
    await expect(page.getByTestId("comparison-pending")).toContainText("Review still running");
    await expect(page.getByLabel("Job description")).toBeDisabled();
    expect(await page.getByTestId("compare-ats-score").count()).toBe(0);

    releaseComparison();
    await expect(page.getByTestId("comparison-pending")).toHaveCount(0);
    await page.getByText("Edit resume details", { exact: true }).click();
    await expect(page.getByLabel("Summary")).toBeEnabled();
    await expect(page.getByLabel("Summary")).toHaveValue("Backend engineer building containerised services.");
    await expect(page.getByLabel("Company 1")).toHaveValue("Example Co");
    await expect(page.getByLabel("Role description 1")).toHaveValue("");
    await expect(page.getByLabel("Role achievements 1")).toHaveValue("Built services.");
    await expect(page.getByTestId("comparison-missing-sections")).toContainText("Skills, Education, Achievements");
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
    await expect(page.getByTestId("compare-match-score")).toHaveText("61%");
    const preview = page.getByTestId("compare-document-preview").locator("canvas").first();
    await expect(preview).toBeVisible();
    comparisonHeld = new Promise<void>((resolve) => { releaseComparison = resolve; });
    await page.getByRole("button", { name: "Refresh comparison", exact: true }).click();
    await expect(page.getByTestId("comparison-pending")).toBeVisible();
    await expect(page.getByTestId("comparison-score-loading")).toBeVisible();
    await expect(page.getByTestId("compare-ats-score")).toHaveCount(0);
    expect(await preview.count()).toBe(1);
    releaseComparison();
    await expect(page.getByTestId("comparison-pending")).toHaveCount(0);
  });

  test("applies résumé details from the finished review when the heading is not Summary", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Alex Chen", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    const imported = {
      id: "equiv-compare", name: "Imported profile", creationMethod: "imported",
      fullName: "Alex Chen", summary: "", skills: [], experience: [],
      certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "Backend engineer" },
    };
    await page.route("**/api/matching/recommendations**", (route: Route) =>
      route.fulfill({ json: { recommendations: [], total: 0 } }),
    );
    await page.route("**/api/resume-builder/equiv-compare/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/equiv-compare/compare", (route: Route) =>
      route.fulfill({ json: {
        resumeId: imported.id, pending: true, review: { sessionId: "review-equiv" },
        ats: { score: 70, findings: [], missingSections: ["summary"] },
        match: { coverage: 40 }, aiContent: { composite: 20, signals: {} },
        annotations: [], details: {},
      } }),
    );
    await page.route("**/api/resume-builder/equiv-compare/compare/review/**", (route: Route) =>
      route.fulfill({ json: {
        status: "completed",
        annotations: [],
        details: { summary: "Designed distributed systems for billing." },
        missingSections: ["skills"],
      } }),
    );
    await page.route("**/api/resume-builder/equiv-compare", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=equiv-compare", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("comparison-missing-sections")).toContainText("Skills");
    await expect(page.getByTestId("comparison-missing-sections")).not.toContainText("Summary");
    await page.getByText("Edit resume details", { exact: true }).click();
    await expect(page.getByLabel("Summary")).toHaveValue("Designed distributed systems for billing.");
  });

  test("replaces the preliminary keyword job match with the agent review score when the review finishes (JOB-161)", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Alex Chen", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    const imported = {
      id: "score-compare", name: "Imported profile", creationMethod: "imported",
      fullName: "Alex Chen", summary: "Backend engineer", skills: [], experience: [],
      certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "Warehouse associate" },
    };
    let releaseReview = () => undefined;
    const reviewGate = new Promise<void>((resolve) => { releaseReview = resolve; });
    await page.route("**/api/matching/recommendations**", (route: Route) =>
      route.fulfill({ json: { recommendations: [], total: 0 } }),
    );
    await page.route("**/api/resume-builder/score-compare/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/score-compare/compare", (route: Route) =>
      route.fulfill({ json: {
        resumeId: imported.id, pending: true, review: { sessionId: "review-score" },
        ats: { score: 90, findings: [], missingSections: [] },
        match: { coverage: null, keywordCount: 0, matched: [], missing: [], preliminary: true, explanation: "No recognized job skills were found in the job description to score against." },
        aiContent: { composite: 20, signals: {} },
        annotations: [], details: {},
      } }),
    );
    await page.route("**/api/resume-builder/score-compare/compare/review/**", async (route: Route) => {
      await reviewGate;
      await route.fulfill({ json: {
        status: "completed", annotations: [], details: {}, missingSections: [],
        match: { coverage: 77, explanation: "Agent review of the job.", matched: ["Inventory"], missing: [], keywordCount: 1, preliminary: false },
      } });
    });
    await page.route("**/api/resume-builder/score-compare", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=score-compare", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("compare-match-score")).toHaveText("—");
    await expect(page.getByTestId("compare-match-card")).toContainText(/preliminary/i);
    releaseReview();
    await expect(page.getByTestId("compare-match-score")).toHaveText("77%");
    await expect(page.getByTestId("compare-match-card")).not.toContainText(/preliminary/i);
    await expect(page.getByTestId("comparison-score-reasons")).toContainText("Agent review of the job.");
    await expect(page.getByTestId("comparison-score-reasons")).not.toContainText("No recognized job skills");
  });

  test("replaces the preliminary ATS and content scores with the agent review scores when the review finishes (JOB-167)", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Alex Chen", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    const imported = {
      id: "scores-compare", name: "Imported profile", creationMethod: "imported",
      fullName: "Alex Chen", summary: "Backend engineer", skills: [], experience: [],
      certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "Warehouse associate" },
    };
    let releaseReview = () => undefined;
    const reviewGate = new Promise<void>((resolve) => { releaseReview = resolve; });
    await page.route("**/api/matching/recommendations**", (route: Route) =>
      route.fulfill({ json: { recommendations: [], total: 0 } }),
    );
    await page.route("**/api/resume-builder/scores-compare/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/scores-compare/compare", (route: Route) =>
      route.fulfill({ json: {
        resumeId: imported.id, pending: true, review: { sessionId: "review-scores" },
        ats: { score: 100, findings: [], missingSections: [], preliminary: true, explanation: "100% document compatibility from the file layout." },
        match: { coverage: 40, keywordCount: 2, matched: [], missing: [], preliminary: true, explanation: "Preliminary keyword check." },
        aiContent: { composite: 20, signals: {}, preliminary: true },
        annotations: [], details: {},
      } }),
    );
    await page.route("**/api/resume-builder/scores-compare/compare/review/**", async (route: Route) => {
      await reviewGate;
      await route.fulfill({ json: {
        status: "completed", annotations: [], details: {}, missingSections: [],
        ats: { score: 62, findings: [], preliminary: false, explanation: "62%: ATS review of this file. Deductions: Two-column layout (−20)." },
        match: { coverage: 57, matched: [], missing: [], keywordCount: 4, preliminary: false, explanation: "57%: job match from the written review of this posting." },
        aiContent: {
          composite: 71, preliminary: false, explanation: "71%: written review of this résumé's wording.",
          passages: [{ quote: "Backend engineer", reason: "Generic title with no concrete result." }],
          signals: { stockPhrases: { likelihood: 40, explanation: "Few stock phrases." } },
        },
      } });
    });
    await page.route("**/api/resume-builder/scores-compare", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=scores-compare", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("compare-ats-score")).toHaveText("100%");
    await expect(page.getByTestId("compare-ats-card")).toContainText(/preliminary/i);
    await expect(page.getByTestId("compare-ai-card")).toContainText(/preliminary/i);
    releaseReview();
    await expect(page.getByTestId("compare-ats-score")).toHaveText("62%");
    await expect(page.getByTestId("compare-match-score")).toHaveText("57%");
    await expect(page.getByTestId("compare-ai-score")).toHaveText("71%");
    await expect(page.getByTestId("compare-ats-card")).not.toContainText(/preliminary/i);
    await expect(page.getByTestId("compare-ai-card")).not.toContainText(/preliminary/i);
    await expect(page.getByTestId("comparison-score-reasons")).toContainText("Two-column layout");
    await expect(page.getByTestId("comparison-score-reasons")).toContainText("written review of this résumé");
    await page.getByTestId("ai-pattern-breakdown").getByText("Why 71%?").click();
    await expect(page.getByTestId("ai-content-passage")).toContainText("Generic title with no concrete result.");
    await expect(page.getByTestId("ai-pattern-breakdown")).toContainText("Pattern signals the review considered");
  });

  test("says there is no job match score when the review fails and the job names no known skills (JOB-161)", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Alex Chen", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    const imported = {
      id: "nomatch-compare", name: "Imported profile", creationMethod: "imported",
      fullName: "Alex Chen", summary: "Backend engineer", skills: [], experience: [],
      certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "Warehouse associate" },
    };
    await page.route("**/api/matching/recommendations**", (route: Route) =>
      route.fulfill({ json: { recommendations: [], total: 0 } }),
    );
    await page.route("**/api/resume-builder/nomatch-compare/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/nomatch-compare/compare", (route: Route) =>
      route.fulfill({ json: {
        resumeId: imported.id, pending: true, review: { sessionId: "review-nomatch" },
        ats: { score: 90, findings: [], missingSections: [] },
        match: { coverage: null, keywordCount: 0, matched: [], missing: [], preliminary: true, explanation: "No recognized job skills were found in the job description to score against." },
        aiContent: { composite: 20, signals: {} },
        annotations: [], details: {},
      } }),
    );
    await page.route("**/api/resume-builder/nomatch-compare/compare/review/**", (route: Route) =>
      route.fulfill({ json: { status: "failed", failureReason: "INSUFFICIENT_GROUNDED_COMMENTS" } }),
    );
    await page.route("**/api/resume-builder/nomatch-compare", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=nomatch-compare", { waitUntil: "domcontentloaded" });
    await expect(page.locator('div[role="alert"]').filter({ hasText: "no job match score" })).toBeVisible();
    await expect(page.getByTestId("compare-match-score")).toHaveText("—");
  });

  test("labels the scores as unavailable checks when the written review fails (JOB-167)", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Alex Chen", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    const imported = {
      id: "unavailable-compare", name: "Imported profile", creationMethod: "imported",
      fullName: "Alex Chen", summary: "Backend engineer", skills: [], experience: [],
      certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "TypeScript and AWS required." },
    };
    await page.route("**/api/matching/recommendations**", (route: Route) =>
      route.fulfill({ json: { recommendations: [], total: 0 } }),
    );
    await page.route("**/api/resume-builder/unavailable-compare/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/unavailable-compare/compare", (route: Route) =>
      route.fulfill({ json: {
        resumeId: imported.id, pending: true, review: { sessionId: "review-unavailable" },
        ats: { score: 100, findings: [], missingSections: [], preliminary: true, explanation: "100% document compatibility from the file layout." },
        match: { coverage: 40, keywordCount: 2, matched: [], missing: [], preliminary: true, explanation: "Preliminary keyword check." },
        aiContent: { composite: 20, signals: {}, preliminary: true },
        annotations: [], details: {},
      } }),
    );
    await page.route("**/api/resume-builder/unavailable-compare/compare/review/**", (route: Route) =>
      route.fulfill({ json: { status: "failed", failureReason: "INSUFFICIENT_GROUNDED_COMMENTS" } }),
    );
    await page.route("**/api/resume-builder/unavailable-compare", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=unavailable-compare", { waitUntil: "domcontentloaded" });
    await expect(page.locator('div[role="alert"]').filter({ hasText: "The scores shown are preliminary checks." })).toBeVisible();
    await expect(page.getByTestId("compare-ats-card")).toContainText("Document check (written review unavailable)");
    await expect(page.getByTestId("compare-ai-card")).toContainText("Pattern check (written review unavailable)");
    await expect(page.getByTestId("compare-match-card")).toContainText("Keyword check (written review unavailable)");
  });

  test("shows the scores and the pending panel while the review runs, and again on refresh", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Jordan Reyes", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    let releaseReview = () => undefined;
    let reviewGate = new Promise<void>((resolve) => { releaseReview = resolve; });
    let posts = 0;
    const imported = {
      id: "wait-compare", name: "Imported profile", creationMethod: "imported",
      fullName: "Jordan Reyes", summary: "Backend engineer", skills: ["TypeScript"],
      experience: [{ title: "Engineer", company: "Northwind", description: "Shipped the billing export in TypeScript.", achievements: [] }],
      certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "TypeScript engineer" },
    };
    await page.route("**/api/matching/recommendations**", (route: Route) => route.fulfill({
      json: { recommendations: [{ jobId: { _id: "job-1", title: "Backend engineer", companyName: "Northwind", location: "Remote" }, matchScore: 81 }], total: 1 },
    }));
    await page.route("**/api/matching/interest/**", (route: Route) => route.fulfill({ json: { match: { isInterested: true } } }));
    await page.route("**/api/resume-builder/wait-compare/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/wait-compare/compare", async (route: Route) => {
      posts += 1;
      await route.fulfill({ json: {
        resumeId: imported.id,
        pending: true,
        review: { sessionId: `sess-${posts}` },
        ats: { score: 72, findings: [], missingSections: [] },
        match: { coverage: 61 },
        aiContent: { composite: 47, signals: {} },
        annotations: [],
      } });
    });
    await page.route("**/api/resume-builder/wait-compare/compare/review/**", async (route: Route) => {
      await reviewGate;
      await route.fulfill({ json: { status: "completed", annotations: [] } });
    });
    await page.route("**/api/resume-builder/wait-compare", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=wait-compare", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
    await expect(page.getByTestId("comparison-pending")).toContainText("Review still running");
    await expect(page.getByTestId("compare-snake")).toHaveCount(0);

    releaseReview();
    await expect(page.getByTestId("comparison-pending")).toHaveCount(0);
    await expect(page.getByTestId("compare-snake")).toHaveCount(0);
    reviewGate = new Promise<void>((resolve) => { releaseReview = resolve; });
    await page.getByRole("button", { name: "Refresh comparison" }).click();
    await expect(page.getByTestId("comparison-pending")).toContainText("Review still running");
    releaseReview();
    await expect(page.getByTestId("comparison-pending")).toHaveCount(0);
  });

  test("shows only the progress panel during a compare: no wait game and no résumé-lines request (JOB-169)", async ({ page }) => {
    await stubHarnessApi(page);
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Riley Moss", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    let bitesRequests = 0;
    const imported = {
      id: "late-bites", name: "Fresh upload", creationMethod: "imported",
      fullName: "Riley Moss", summary: "", skills: [], experience: [],
      certifications: [], achievements: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "Backend engineer" },
    };
    await page.route("**/api/matching/recommendations**", (route: Route) =>
      route.fulfill({ json: { recommendations: [], total: 0 } }),
    );
    await page.route("**/api/resume-builder/late-bites/compare/source", (route: Route) =>
      route.fulfill({ body: source, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/late-bites/compare", (route: Route) =>
      route.fulfill({ json: {
        resumeId: imported.id, pending: true, review: { sessionId: "review-late" },
        ats: { score: 90, findings: [], missingSections: [] },
        match: { coverage: 50, preliminary: true }, aiContent: { composite: 20, signals: {} },
        annotations: [], details: {},
      } }),
    );
    await page.route("**/api/resume-builder/late-bites/compare/review/**", (route: Route) =>
      route.fulfill({ json: { status: "active" } }),
    );
    page.on("request", (request) => { if (request.url().includes("/compare/bites")) bitesRequests += 1; });
    await page.route("**/api/resume-builder/late-bites", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=late-bites", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("comparison-pending")).toContainText("Review still running");
    // Wait well past the point where a wait screen would have appeared and confirm only the progress panel shows.
    await expect(page.getByTestId("comparison-elapsed")).toHaveText(/^([5-9]|\d{2,})s$/, { timeout: 10000 });
    await expect(page.getByTestId("comparison-pending")).toBeVisible();
    await expect(page.getByTestId("compare-document-preview")).toBeVisible();
    await expect(page.getByTestId("compare-snake")).toHaveCount(0);
    expect(bitesRequests).toBe(0);
  });

  test("opens a library-imported PDF before job context and compares after it is added", async ({ page }) => {
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Jordan Reyes", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    let imported: any = null;
    let sourceRetained = false;
    let comparisons = 0;

    await stubHarnessApi(page);
    await page.route("**/api/resume/parse*", (route: Route) => route.fulfill({ json: {
      parsedData: { fullName: "Jordan Reyes", email: "jordan@example.com", summary: "Backend engineer", skills: ["TypeScript"] },
    } }));
    await page.route("**/api/resume-builder/import", (route: Route) => {
      imported = { ...route.request().postDataJSON(), id: "library-import-1", creationMethod: "imported", version: 1 };
      return route.fulfill({ json: imported });
    });
    await page.route("**/api/resume-builder", (route: Route) => route.fulfill({ json: imported ? [imported] : [] }));
    await page.route("**/api/resume-builder/library-import-1/compare/source", (route: Route) => {
      if (route.request().method() === "POST") {
        sourceRetained = true;
        return route.fulfill({ json: { filename: "profile.pdf" } });
      }
      return route.fulfill({ body: source, contentType: "application/pdf" });
    });
    await page.route("**/api/resume-builder/library-import-1/compare", (route: Route) => {
      comparisons += 1;
      return route.fulfill({ json: {
        resumeId: "library-import-1", ats: { score: 72, findings: [] },
        match: { coverage: 60, matched: [], missing: [] }, aiContent: { composite: 70, signals: {} }, annotations: [],
      } });
    });
    await page.route("**/api/resume-builder/library-import-1", (route: Route) => {
      if (route.request().method() === "PATCH") imported = { ...imported, ...route.request().postDataJSON() };
      return route.fulfill({ json: imported });
    });

    await page.goto("/app/resume-library", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Import Resume/i }).first().click();
    await page.locator('input[type="file"][accept=".pdf,.docx"]').setInputFiles({ name: "profile.pdf", mimeType: "application/pdf", buffer: source });
    await expect(page.getByText("Keep original format", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Rewrite with AI", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Target role (optional)")).toHaveCount(0);
    await page.getByRole("button", { name: "Import resume", exact: true }).click();
    await expect(page.getByTestId("resume-library-import-1")).toBeVisible();
    expect(imported).toMatchObject({ importMode: "keep_format" });
    expect(imported).not.toHaveProperty("targetRole");
    expect(sourceRetained).toBe(true);

    await page.getByTestId("resume-library-import-1").getByRole("button", { name: "Open resume" }).click();
    await expect(page.getByTestId("compare-document-preview")).toHaveCount(0);
    await page.getByText("Edit resume details", { exact: true }).click();
    await expect(page.getByLabel("Full name")).toHaveValue("Jordan Reyes");
    await expect(page.getByTestId("compare-ats-score")).toHaveText("—");
    expect(comparisons).toBe(0);
    await page.getByLabel("Job description").fill("TypeScript engineer wanted");
    await page.getByRole("button", { name: "Refresh comparison" }).click();
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
    await expect(page.getByTestId("compare-document-preview")).toBeVisible();
    expect(comparisons).toBe(1);
  });

  test("lets an older library import reattach its missing original file", async ({ page, guards }) => {
    guards.allowFailures(/\/api\/resume-builder\/legacy-import\/compare\/source$/);
    guards.allowConsoleErrors();
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Jordan Reyes", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    let retained = false;
    const imported = {
      id: "legacy-import", name: "Older import", creationMethod: "imported",
      fullName: "Jordan Reyes", summary: "Backend engineer", skills: [], experience: [],
      achievements: [], certifications: [], source: { originalFilename: "older.pdf", fileExtension: ".pdf" },
    };
    await stubHarnessApi(page);
    await page.route("**/api/resume-builder/legacy-import/compare/source", (route: Route) => {
      if (route.request().method() === "POST") {
        retained = true;
        return route.fulfill({ json: { filename: "older.pdf" } });
      }
      return retained
        ? route.fulfill({ body: source, contentType: "application/pdf" })
        : route.fulfill({ status: 404, json: { message: "Source file not found" } });
    });
    await page.route("**/api/resume-builder/legacy-import/compare", (route: Route) => route.fulfill({ json: {
      resumeId: "legacy-import", ats: { score: 72, findings: [] },
      match: { coverage: 60, matched: [], missing: [] },
      aiContent: { composite: 70, signals: {} }, annotations: [],
    } }));
    await page.route("**/api/resume-builder/legacy-import", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?id=legacy-import", { waitUntil: "domcontentloaded" });
    await page.getByLabel("Re-upload original resume").setInputFiles({ name: "older.pdf", mimeType: "application/pdf", buffer: source });
    await expect.poll(() => retained).toBe(true);
    // Reattaching fetches the original again and previews it straight away.
    await expect(page.getByTestId("compare-document-preview")).toBeVisible();
    await page.getByLabel("Job description").fill("Backend engineer wanted");
    await page.getByRole("button", { name: "Refresh comparison" }).click();
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
    await expect(page.getByTestId("compare-document-preview")).toBeVisible();
    await expect(page.getByTestId("compare-document-preview").locator("canvas").first()).toBeVisible();
    expect(retained).toBe(true);
  });

  test("keeps the resume open when a job URL needs a pasted description", async ({ page, guards }) => {
    guards.allowFailures(/\/api\/resume-builder\/imported-url\/compare$/);
    guards.allowConsoleErrors();
    const imported = {
      _id: "imported-url", id: "imported-url", name: "resume", creationMethod: "imported",
      summary: "Backend engineer", skills: [], experience: [], achievements: [], certifications: [],
      source: { originalFilename: "resume.pdf", jobUrl: "https://jobs.example.com/protected" },
    };
    let saved: any = imported;
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]).drawText("Backend engineer", { x: 50, y: 700, size: 12 });
    const source = Buffer.from(await pdf.save());
    await stubHarnessApi(page);
    await page.route("**/api/resume-builder/imported-url/compare/source", (route: Route) => route.fulfill({
      body: source, contentType: "application/pdf",
    }));
    await page.route("**/api/resume-builder/imported-url/compare", (route: Route) => {
      const body = route.request().postDataJSON() || {};
      if (!body.jobDescription && !saved.source.jobDescription) return route.fulfill({ status: 400, json: { message: "Paste the job description." } });
      return route.fulfill({ json: { resumeId: "imported-url", ats: { score: 72, findings: [] },
        match: { coverage: 60, matched: [], missing: [] }, aiContent: { composite: 70, signals: {} }, annotations: [] } });
    });
    await page.route("**/api/resume-builder/imported-url", (route: Route) => {
      if (route.request().method() === "PATCH") {
        saved = { ...saved, ...route.request().postDataJSON() };
      }
      return route.fulfill({ json: saved });
    });

    await page.goto("/app/resume?mode=compare&id=imported-url", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Paste the job description.")).toBeVisible();
    await page.getByLabel("Job description").fill("Backend engineer wanted");
    await page.getByRole("button", { name: "Refresh comparison" }).click();
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
  });

  test("shows repair comments on the uploaded DOCX text", async ({ page }) => {
    const JSZip = require(require.resolve("jszip", { paths: [require.resolve("../../../frontend/node_modules/docx-preview/package.json")] }));
    const zip = new JSZip();
    zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file("word/document.xml", '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Results-</w:t></w:r><w:r><w:t>driven engineer</w:t></w:r></w:p></w:body></w:document>');
    const source = await zip.generateAsync({ type: "nodebuffer" });
    const imported = {
      _id: "imported-docx", id: "imported-docx", name: "resume", creationMethod: "imported",
      summary: "Results-driven engineer", skills: [], experience: [], achievements: [], certifications: [],
      source: { originalFilename: "resume.docx", fileExtension: ".docx", jobDescription: "Engineer" },
    };
    await stubHarnessApi(page);
    await page.route("**/api/resume-builder/imported-docx/compare/source", (route: Route) => route.fulfill({
      body: source, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }));
    await page.route("**/api/resume-builder/imported-docx/compare", (route: Route) => route.fulfill({ json: {
      resumeId: "imported-docx", ats: { score: 70, findings: [] }, match: { coverage: 60, matched: [], missing: [] },
      aiContent: { composite: 80, signals: {} }, annotations: [
        { id: "ai-stock-phrases", section: "summary", severity: "critical", color: "red",
          quote: "Results-driven", message: "Generic phrase", fix: "Add a measured outcome." },
      ],
    } }));
    await page.route("**/api/resume-builder/imported-docx", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=imported-docx", { waitUntil: "domcontentloaded" });
    const highlight = page.getByTestId("document-highlight-ai-stock-phrases");
    await expect(highlight).toBeVisible();
    await highlight.hover();
    await expect(page.getByRole("tooltip")).toContainText("Add a measured outcome.");
  });

  test("highlights comments in the structured fallback for legacy DOC files", async ({ page }) => {
    const imported = {
      _id: "imported-doc", id: "imported-doc", name: "resume", creationMethod: "imported",
      fullName: "Jordan Reyes", summary: "Backend engineer focused on payments.", skills: ["TypeScript"],
      experience: [{ title: "Engineer", company: "Acme", achievements: ["Built payment services for clients."] }],
      education: [], projects: [], achievements: [], certifications: [], languages: [],
      source: { originalFilename: "resume.doc", fileExtension: ".doc", jobDescription: "Backend engineer" },
    };
    await stubHarnessApi(page);
    await page.route("**/api/resume-builder/imported-doc/compare/source", (route: Route) => route.fulfill({
      body: Buffer.from("legacy-doc-binary"), contentType: "application/msword",
    }));
    await page.route("**/api/resume-builder/imported-doc/compare", (route: Route) => route.fulfill({ json: {
      resumeId: "imported-doc", ats: { score: 76, findings: [] }, match: { coverage: 68, matched: ["typescript"], missing: [] },
      review: { source: "agent-session", sessionId: "candidate-ats-session-doc", harness: "opencode", modelAlias: "bedrock/nova-2-lite/low" },
      aiContent: { composite: 31, signals: {} },
      annotations: [{ id: "doc-agent-1", section: "experience", severity: "warning", color: "amber",
        quote: "Built payment services for clients.", message: "Impact is unclear", fix: "Add a truthful measured result." }],
    } }));
    await page.route("**/api/resume-builder/imported-doc", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume?mode=compare&id=imported-doc", { waitUntil: "domcontentloaded" });

    await expect(page.getByTestId("structured-document-fallback")).toBeVisible();
    const highlight = page.getByTestId("document-highlight-doc-agent-1");
    await expect(highlight).toBeVisible();
    await highlight.hover();
    await expect(page.getByRole("tooltip")).toContainText("Add a truthful measured result.");
  });

  test("highlights every grounded agent comment across the source PDF", async ({ page }) => {
    const { PDFDocument, StandardFonts } = require("../../../backend/node_modules/pdf-lib");
    const pdf = await PDFDocument.create();
    const pageOne = pdf.addPage([600, 800]);
    pageOne.drawText("Jordan Reyes", { x: 50, y: 740, size: 16, font: await pdf.embedFont(StandardFonts.Helvetica) });
    pageOne.drawText("Results-", { x: 50, y: 700, size: 12 });
    pageOne.drawText("driven engineer", { x: 94, y: 700, size: 12 });
    pageOne.drawText("Built payment APIs for 40 clients.", { x: 50, y: 670, size: 12 });
    pageOne.drawText("Reduced deployment time by 35 percent.", { x: 50, y: 645, size: 12 });
    pageOne.drawText("Created Kubernetes release automation.", { x: 50, y: 620, size: 12 });
    pageOne.drawText("Mentored three engineers across two teams.", { x: 50, y: 595, size: 12 });
    pageOne.drawText("Documented six production support workflows.", { x: 50, y: 570, size: 12 });
    const source = Buffer.from(await pdf.save());
    await stubHarnessApi(page);
    const imported = {
      _id: "imported-preview", id: "imported-preview", name: "resume", creationMethod: "imported",
      fullName: "Jordan Reyes", summary: "Results driven engineer", skills: ["TypeScript"],
      experience: [{ title: "Engineer", company: "Acme", achievements: [
        "Built payment APIs for 40 clients.",
        "Reduced deployment time by 35 percent.",
        "Created Kubernetes release automation.",
        "Mentored three engineers across two teams.",
        "Documented six production support workflows.",
      ] }], achievements: [], certifications: [],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "TypeScript engineer" },
    };
    const groundedAnnotations = [
      ["summary", "Results driven", "Replace the generic opener with your backend specialty."],
      ["experience", "Built payment APIs for 40 clients.", "Name the API domain and the outcome for those clients."],
      ["experience", "Reduced deployment time by 35 percent.", "Explain which automation produced this measured reduction."],
      ["experience", "Created Kubernetes release automation.", "Add scale and reliability impact while staying truthful."],
      ["experience", "Mentored three engineers across two teams.", "Describe the concrete result of the mentoring."],
      ["experience", "Documented six production support workflows.", "State how the workflows changed support performance."],
    ].map(([section, quote, fix], index) => ({
      id: `agent-${index + 1}`, section, quote, fix,
      severity: index === 0 ? "critical" : "warning",
      color: index === 0 ? "red" : "amber",
      message: `Agent review comment ${index + 1}`,
    }));
    await page.route("**/api/resume/parse*", (route: Route) => route.fulfill({ json: {
      parsedData: { fullName: "Jordan Reyes", summary: "Results-driven engineer", skills: ["TypeScript"] },
    } }));
    await page.route("**/api/resume-builder/import", (route: Route) => route.fulfill({ json: imported }));
    await page.route("**/api/resume-builder/imported-preview/compare/source", (route: Route) => {
      if (route.request().method() === "POST") return route.fulfill({ json: { filename: "resume.pdf" } });
      return route.fulfill({ body: source, contentType: "application/pdf" });
    });
    await page.route("**/api/resume-builder/imported-preview/compare", (route: Route) => route.fulfill({ json: {
      resumeId: "imported-preview", ats: { score: 45, findings: [] },
      match: { coverage: 61, matched: ["typescript"], missing: [], explanation: "The resume shows TypeScript but not all role requirements." },
      review: { source: "agent-session", sessionId: "candidate-ats-session-1", harness: "opencode", modelAlias: "bedrock/nova-2-lite/low" },
      aiContent: { composite: 47, signals: {
        sentenceLengthVariance: { likelihood: 42, explanation: "Sentence lengths vary naturally." },
        stockPhrases: { likelihood: 81, explanation: "A stock phrase was found." },
      } },
      annotations: groundedAnnotations,
    } }));
    await page.route("**/api/resume-builder/imported-preview", (route: Route) => route.fulfill({ json: imported }));

    await page.goto("/app/resume", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Compare Resume" }).click();
    await page.getByLabel("Existing resume").setInputFiles({ name: "resume.pdf", mimeType: "application/pdf", buffer: source });
    await page.getByLabel("Job description").fill("TypeScript engineer");
    await page.getByRole("button", { name: "Import and compare" }).click();
    const highlight = page.getByTestId("document-highlight-agent-1");
    await expect(highlight).toBeVisible();
    await highlight.hover();
    await expect(page.getByRole("tooltip")).toContainText("Replace the generic opener");
    await expect(page.locator('[data-testid^="document-highlight-agent-"]')).toHaveCount(6);
    await expect(page.getByTestId("compare-ats-score")).toHaveText("45%");
    await expect(page.getByTestId("compare-match-score")).toHaveText("61%");
    await expect(page.getByTestId("compare-ai-score")).toHaveText("47%");
    await expect(page.getByTestId("comparison-suggestion")).toHaveCount(6);
    await expect(page.getByTestId("comparison-suggestions")).toContainText(
      "State how the workflows changed support performance.",
    );
    await expect(page.getByTestId("comparison-review-source")).toHaveCount(0);
    await expect(page.getByTestId("compare-ats-card")).toContainText("Document compatibility");
    await expect(page.getByTestId("compare-ai-card")).toContainText("Content patterns score");
    await page.getByTestId("ai-pattern-breakdown").getByText("Why 47%?").click();
    await expect(page.getByTestId("ai-pattern-breakdown")).toContainText("Stock phrases");
    await expect(page.getByTestId("ai-pattern-breakdown")).toContainText("81%");
    const canvas = page.getByTestId("compare-document-preview").locator("canvas").first();
    await canvas.evaluate((element) => element.setAttribute("data-render-token", "kept"));
    await page.getByText("Edit resume details", { exact: true }).click();
    await page.getByLabel("Summary").fill("More specific summary");
    await expect(canvas).toHaveAttribute("data-render-token", "kept");
  });

  test("requires a resume and job context before starting", async ({ page }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Compare Resume" }).click();

    const start = page.getByRole("button", { name: "Import and compare" });
    await expect(start).toBeDisabled();
    await page.getByLabel("Existing resume").setInputFiles({
      name: "resume.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4"),
    });
    await expect(start).toBeDisabled();
    await page.getByText("Use a job link instead", { exact: true }).click();
    await page.getByLabel("Job URL").fill("https://jobs.example.com/engineer");
    await expect(start).toBeEnabled();
    await page.getByLabel("Job URL").fill("");
    await expect(start).toBeDisabled();
    await page.getByLabel("Job description").fill("TypeScript engineer");
    await expect(start).toBeEnabled();
  });

  test("keeps imported resumes editable and explains color-coded improvement areas", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    let restoredHarnessRequests = 0;
    page.on("request", (request) => {
      if (
        request.method() === "GET" &&
        request.url().includes("/api/resume-harness/sessions/resume-session-e2e")
      ) restoredHarnessRequests += 1;
    });
    await page.addInitScript(() =>
      sessionStorage.setItem("jobocate.resumeHarness.activeSessionId", "resume-session-e2e"),
    );
    const updates: any[] = [];
    let comparisons = 0;
    const comparisonRequests: any[] = [];
    const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
    const sourcePdf = await PDFDocument.create();
    sourcePdf.addPage([600, 800]).drawText("Results-driven engineer.", { x: 50, y: 700, size: 12 });
    const sourceBytes = Buffer.from(await sourcePdf.save());
    const imported = {
      _id: "imported-1",
      id: "imported-1",
      name: "Imported profile",
      creationMethod: "imported",
      fullName: "Jordan Reyes",
      email: "jordan@example.com",
      summary: "Results-driven engineer.",
      skills: ["TypeScript"],
      experience: [{
        _id: "mongoose-experience-id",
        title: "Engineer",
        role: "Engineer",
        company: "Example Co",
        startDate: "2023",
        endDate: "Present",
        dates: "2023 – Present",
        description: "Built the customer API.",
        achievements: [],
        bullets: ["Built the customer API."],
      }],
      education: [{ _id: "mongoose-education-id", degree: "BSc", institution: "Example University", startDate: "2019", endDate: "2023", gpa: "3.8", internalNote: "not editable" }],
      achievements: [],
      certifications: [{ _id: "mongoose-certification-id", name: "Cloud Certificate", issuer: "Example Institute", date: "2024", internalNote: "not editable" }],
      source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "Backend engineer" },
    };
    await page.route("**/api/resume-builder/imported-1/compare/source", (route: Route) =>
      route.fulfill({ body: sourceBytes, contentType: "application/pdf" }),
    );
    await page.route("**/api/resume-builder/imported-1/compare", (route: Route) => {
      comparisons += 1;
      comparisonRequests.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          resumeId: "imported-1",
          ats: { score: 72, findings: [] },
          match: null,
          aiContent: { composite: 78, signals: {} },
          annotations: [
            {
              id: "ai-stock-phrases",
              section: "summary",
              severity: "critical",
              color: "red",
              quote: "Results-driven",
              message: "Stock phrases can make this read as generic.",
              fix: "Replace it with a specific outcome from your work.",
            },
          ],
        },
      });
    });
    await page.route("**/api/resume-builder/imported-1", async (route: Route) => {
      if (route.request().method() === "PATCH") {
        updates.push(route.request().postDataJSON());
        await route.fulfill({ json: { ...imported, ...updates.at(-1) } });
        return;
      }
      await route.fulfill({ json: imported });
    });

    await page.goto("/app/resume", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Compare Resume" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Jobocate Generate Resume" })).toBeVisible();
    expect(restoredHarnessRequests).toBe(0);
    await page.getByRole("button", { name: "Compare Resume" }).click();
    await expect(page.getByTestId("compare-resume-upload")).toBeVisible();

    await page.goto("/app/resume?mode=compare&id=imported-1", {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByRole("heading", { name: "Compare Resume" })).toBeVisible();
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
    await expect(page.getByTestId("compare-ai-score")).toHaveText("78%");
    expect(comparisons).toBe(1);
    expect(comparisonRequests[0]?.forceRefresh).toBeUndefined();

    await page.getByText("Edit resume details", { exact: true }).click();
    const summaryAnnotation = page.getByTestId("annotation-summary");
    await summaryAnnotation.hover();
    await expect(page.getByRole("tooltip")).toContainText(
      "Replace it with a specific outcome",
    );

    await expect(page.getByLabel("Role description 1")).toHaveValue(
      "Built the customer API.",
    );
    await page.getByLabel("Role description 1").fill("Built and owned the customer API.");
    await page.getByRole("button", { name: "+ Add certification" }).click();
    await page.getByRole("button", { name: "Save resume details" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Certification name" })).toBeVisible();
    expect(updates).toHaveLength(0);
    await page.getByLabel("name 2").fill("AWS Certified");
    await page.getByLabel("issuer 2").fill("AWS");
    await page.getByLabel("Achievements", { exact: true }).fill("Conference speaker");
    await page.getByRole("button", { name: "Save resume details" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Resume details saved." })).toBeVisible();
    await expect(page.getByTestId("comparison-pending")).toHaveCount(0);
    await expect(page.getByTestId("compare-ats-score")).toHaveText("72%");
    expect(comparisons).toBe(1);
    expect(Object.keys(updates.at(-1)).sort()).toEqual([
      "fullName", "email", "phone", "location", "linkedin", "summary", "skills",
      "experience", "education", "achievements", "certifications",
    ].sort());
    expect(updates.at(-1).achievements).toEqual(["Conference speaker"]);
    expect(updates.at(-1).experience[0].description).toBe(
      "Built and owned the customer API.",
    );
    expect(updates.at(-1).experience[0]).toEqual({
      title: "Engineer", company: "Example Co", startDate: "2023", endDate: "Present",
      description: "Built and owned the customer API.", achievements: [],
    });
    expect(updates.at(-1).education[0]).toEqual({
      degree: "BSc", institution: "Example University", startDate: "2019", endDate: "2023", gpa: "3.8",
    });
    expect(updates.at(-1).certifications[0]).toEqual({
      name: "Cloud Certificate", issuer: "Example Institute", date: "2024",
    });
    await page.getByRole("button", { name: "Refresh comparison" }).click();
    await expect.poll(() => comparisons).toBe(2);
    expect(comparisonRequests[1]?.forceRefresh).toBeUndefined();
  });
});

test.describe("fetched page warning", () => {
  test("shows the warning above the instruction box", async ({ page }) => {
    await stubHarnessApi(page, {
      fetchedPageWarning: "Only the first link in that message was read.",
    });
    await page.goto("/app/resume?mode=generate", {
      waitUntil: "domcontentloaded",
    });
    await page.getByTestId("start-session").click();
    await expect(page.getByTestId("fetched-page-warning")).toHaveText(
      "Only the first link in that message was read.",
    );
  });
});

test.describe("résumé session operation integrity", () => {
  test.describe.configure({ mode: "default" });

  test("accepts a final SSE result with CRLF and no trailing blank line", async ({ page }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/sessions/*/turns/stream", (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify({ type: "result", session: {
          ...SESSION,
          conversation: [
            { role: "user", text: "Explain my résumé" },
            { role: "assistant", text: "Here is your résumé summary." },
          ],
        } })}`.replace(/\n/g, "\r\n"),
      }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Explain my résumé");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("turn-summary")).toContainText("Here is your résumé summary.");
  });

  test("shows the same saved agent actions after the stream ends and on reload", async ({ page }) => {
    await stubHarnessApi(page);
    let savedSession: any = SESSION;
    await page.route(`**/api/resume-harness/sessions/${SESSION.id}`, (route: Route) =>
      route.fulfill({ json: savedSession }),
    );
    await page.route("**/api/resume-harness/sessions/*/turns/stream", (route: Route) => {
      const instruction = route.request().postDataJSON().instruction;
      const session = {
        ...SESSION,
        conversation: [
          { role: "user", text: instruction },
          { role: "assistant", text: "I updated the résumé.", activities: [
            { id: "think-1", kind: "reasoning", label: "Checking candidate facts", status: "completed" },
            { id: "tool-1", kind: "tool", label: "Edit file", status: "completed" },
          ] },
        ],
      };
      savedSession = session;
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          `data: ${JSON.stringify({ type: "phase", phase: "writing" })}\n\n`,
          `data: ${JSON.stringify({ type: "token", text: "I updated" })}\n\n`,
          `data: ${JSON.stringify({ type: "activity", activity: { id: "tool-1", kind: "tool", label: "Edit file", status: "running" } })}\n\n`,
          `data: ${JSON.stringify({ type: "result", session })}\n\n`,
        ].join(""),
      });
    });
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Update my résumé");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("turn-summary")).toContainText("I updated the résumé.");
    await expect(page.getByTestId("saved-activity-log")).toContainText("Edit file");
    await expect(page.getByRole("region", { name: "Thinking" })).toContainText("Checking candidate facts");
    await expect(page.getByRole("region", { name: "Actions" })).toContainText("Edit file");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("saved-activity-log")).toContainText("Edit file");
    await expect(page.getByRole("region", { name: "Thinking" })).toContainText("Checking candidate facts");
  });

  test("renders assistant Markdown while leaving unsafe HTML and links inert", async ({ page }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/sessions/*/turns/stream", (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: sse({
          ...SESSION,
          conversation: [
            { role: "user", text: "What can you do?" },
            { role: "assistant", text: "## Options\n\n- **Tailor** a summary\n- Use `resume.tex`\n\n[Guide](https://example.com/guide) [unsafe](javascript:alert(1)) <script>window.__unsafe = true</script>" },
          ],
        }),
      }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("What can you do?");
    await page.getByTestId("send-instruction").click();
    const answer = page.getByTestId("turn-summary");
    await expect(answer.locator("h2")).toHaveText("Options");
    await expect(answer.locator("li")).toHaveCount(2);
    await expect(answer.locator("strong")).toHaveText("Tailor");
    await expect(answer.locator("code")).toHaveText("resume.tex");
    await expect(answer.getByRole("link", { name: "Guide" })).toHaveAttribute("href", "https://example.com/guide");
    await expect(answer.getByRole("link", { name: "unsafe" })).toHaveCount(0);
    await expect(answer.locator("script")).toHaveCount(0);
  });

  test("restores the saved first response when its final stream event is lost", async ({ page }) => {
    await stubHarnessApi(page);
    const instruction = "Build my résumé.";
    await page.route("**/api/resume-harness/sessions/*/turns/stream", (route: Route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: 'data: {"type":"phase","phase":"writing"}\n\n',
      }),
    );
    await page.route(`**/api/resume-harness/sessions/${SESSION.id}`, (route: Route) =>
      route.fulfill({
        json: {
          ...SESSION,
          revision: 1,
          revisionCount: 1,
          latex: V1,
          compiled: true,
          hasCurrentPdf: true,
          turns: [{ revision: 1, instruction, latex: V1, compiled: true, kind: "instruction" }],
          conversation: [
            { role: "user", text: instruction, createdAt: SESSION.updatedAt },
            { role: "assistant", text: "Created resume.tex.", revision: 1, createdAt: SESSION.updatedAt },
          ],
        },
      }),
    );

    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill(instruction);
    await page.getByTestId("send-instruction").click();

    await expect(page.getByTestId("session-revision")).toHaveText("1");
    await expect(page.getByText("Created resume.tex.")).toBeVisible();
  });

  test("revision history shows the original instruction alongside its summary", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    await page
      .getByTestId("instruction")
      .fill("Lead with my backend engineering work.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("1");
    const history = page.getByTestId("revision-history");
    await history.locator("summary").click();
    await expect(history).toContainText("Created resume.tex.");
    await expect(history).toContainText(
      "Lead with my backend engineering work.",
    );
  });
});

test.describe("résumé session history", () => {
  test("shows one create action and manages an AI resume as its linked session", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-builder", (route: Route) =>
      route.fulfill({
        json: [
          {
            id: "imported-1",
            name: "Imported profile",
            template: "modern",
            status: "ready",
            creationMethod: "ai_rewrite",
            source: {
              originalFilename: "profile.pdf",
              importedAt: SESSION.updatedAt,
            },
            createdAt: SESSION.updatedAt,
            updatedAt: SESSION.updatedAt,
            version: 1,
          },
        ],
      }),
    );

    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("past-sessions")).toHaveCount(0);
    await page.getByRole("button", { name: /Jobocate Generate Resume/ }).click();
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build my résumé.");
    await page.getByTestId("send-instruction").click();
    await page.getByTestId("end-session").click();

    await page.goto("/app/resume-library", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("button", { name: "Create Resume", exact: true }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "New agent résumé" }),
    ).toHaveCount(0);
    await expect(page.getByText("Job-tailored", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByText("Draft", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Ready", { exact: true })).toHaveCount(0);

    let generated = page.getByTestId(`resume-session-${SESSION.id}`);
    await expect(generated).toContainText("Backend engineer résumé");
    await expect(generated).toContainText("Generated");
    await expect(generated).not.toContainText("AI-generated");
    await expect(generated).toContainText("1 revision");
    await expect(generated).not.toContainText("Codex");
    await expect(generated).not.toContainText("anthropic/");
    await expect(page.getByTestId("resume-imported-1")).toContainText(
      "Imported",
    );

    const downloaded = page.waitForEvent("download");
    await generated.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Download PDF" }).click();
    expect((await downloaded).suggestedFilename()).toBe(
      "Backend engineer résumé.pdf",
    );

    await generated.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page
      .getByRole("textbox", { name: "Resume name" })
      .fill("Platform résumé");
    await page.getByRole("button", { name: "Save" }).click();
    generated = page.getByTestId(`resume-session-${SESSION.id}`);
    await expect(generated).toContainText("Platform résumé");

    await generated.getByRole("button", { name: "More actions" }).click();
    await page
      .getByRole("menuitem", { name: "Archive", exact: true })
      .click();
    await expect(generated).toHaveCount(0);
    await page.getByRole("button", { name: "Archived", exact: true }).click();
    generated = page.getByTestId(`resume-session-${SESSION.id}`);
    await expect(generated).toBeVisible();
    await generated.getByRole("button", { name: "More actions" }).click();
    await page
      .getByRole("menuitem", { name: "Restore", exact: true })
      .click();
    await page.getByRole("button", { name: "All", exact: true }).click();

    generated = page.getByTestId(`resume-session-${SESSION.id}`);
    await generated.getByRole("button", { name: "Open resume" }).click();
    await expect(page).toHaveURL(/\/app\/resume\?session=sess-e2e-1$/);
    await expect(page.getByTestId("pdf-preview")).toBeVisible();

    await page.goto("/app/resume-library", { waitUntil: "domcontentloaded" });
    generated = page.getByTestId(`resume-session-${SESSION.id}`);
    await generated.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await page.getByRole("button", { name: "Delete resume & session" }).click();
    await expect(generated).toHaveCount(0);
  });

  test("continues a session whose model is no longer offered on the default model", async ({ page }) => {
    await stubHarnessApi(page);
    // The session loads last, so nothing but the screen's own check can replace its model.
    await page.route(`**/api/resume-harness/sessions/${SESSION.id}`, async (route: Route) => {
      await optionsLoaded;
      await page.waitForTimeout(500);
      await route.fulfill({
        json: { ...SESSION, model: "claude-haiku-5-5", effort: "medium", status: "ended" },
      });
    });
    const optionsLoaded = page.waitForResponse("**/api/resume-harness/options");
    await page.goto(`/app/resume?session=${SESSION.id}`, { waitUntil: "domcontentloaded" });
    const continuing = page.waitForRequest(
      (request) => request.method() === "POST" && request.url().endsWith("/resume-harness/sessions"),
    );
    await page.getByRole("button", { name: "Continue from here" }).click();
    expect((await continuing).postDataJSON()).toMatchObject({
      model: OPTIONS.models[0].model,
      effort: OPTIONS.models[0].efforts[0],
      carryFromSessionId: SESSION.id,
    });
  });

  test("needs the model list to continue, offers a retry, and keeps the session's own model", async ({ page, guards }) => {
    guards.allowFailures(/\/api\/resume-harness\/options$/);
    guards.allowConsoleErrors();
    await stubHarnessApi(page);
    let up = false;
    await page.route("**/api/resume-harness/options", (route: Route) =>
      up ? route.fulfill({ json: OPTIONS }) : route.fulfill({ status: 503, json: { message: "Models unavailable" } }),
    );
    await page.route(`**/api/resume-harness/sessions/${SESSION.id}`, (route: Route) =>
      route.fulfill({ json: { ...SESSION, model: "gpt-5.6-luna", effort: "medium", status: "ended" } }),
    );
    await page.goto(`/app/resume?session=${SESSION.id}`, { waitUntil: "domcontentloaded" });
    const proceed = page.getByRole("button", { name: "Continue from here" });
    await expect(page.getByText("Models unavailable")).toBeVisible();
    await expect(proceed).toBeDisabled();
    up = true;
    await page.getByRole("button", { name: "Try again" }).click();
    const continuing = page.waitForRequest(
      (request) => request.method() === "POST" && request.url().endsWith("/resume-harness/sessions"),
    );
    await proceed.click();
    expect((await continuing).postDataJSON()).toMatchObject({ model: "gpt-5.6-luna", effort: "medium" });
  });

  test("reopens a persisted PDF, restores in place, and continues from it", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Jobocate Generate Resume/ }).click();
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build my résumé.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("1");
    await page.getByTestId("instruction").fill("Add Kubernetes.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("2");
    await page.getByTestId("end-session").click();
    await page.goto(`/app/resume?session=${SESSION.id}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByTestId("pdf-preview")).toBeVisible();
    await expect(
      page.locator('iframe[data-testid="pdf-preview"]'),
    ).toBeVisible();
    await expect(page.getByTestId("instruction")).toHaveCount(0);
    await expect(page.getByTestId("look-toggle")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Continue from here" }),
    ).toBeVisible();
    await page.getByTestId("revision-history").locator("summary").click();
    await page
      .getByRole("button", { name: "Restore revision 1", exact: true })
      .click();
    await expect(page).toHaveURL(/\/app\/resume\?session=sess-e2e-1$/);
    await expect(page.getByTestId("session-revision")).toHaveText("3");
    await expect(page.getByTestId("latex-source")).not.toContainText(
      "Kubernetes",
    );
    await expect(page.getByTestId("pdf-preview")).toBeVisible();
    await expect(page.getByTestId("revision-history")).toContainText(
      "Restored revision 1.",
    );
    const continuing = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().endsWith("/resume-harness/sessions"),
    );
    await page.getByRole("button", { name: "Continue from here" }).click();
    expect((await continuing).postDataJSON().carryFromSessionId).toBe(
      SESSION.id,
    );
    await expect(page.getByTestId("instruction")).toBeVisible();
    await expect(page.getByTestId("pdf-preview")).toBeVisible();
  });

  test("list failure leaves generation usable", async ({ page, guards }) => {
    guards.allowFailures(/\/api\/resume-harness\/sessions$/);
    guards.allowConsoleErrors();
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/sessions", (route: Route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            status: 503,
            json: { message: "History unavailable" },
          })
        : route.fallback(),
    );
    await page.route("**/api/resume-builder", (route: Route) =>
      route.fulfill({ json: [] }),
    );
    await page.goto("/app/resume-library", { waitUntil: "domcontentloaded" });
    await expect(page.locator("main").getByRole("alert")).toContainText(
      "temporarily unavailable",
    );
    await page
      .getByRole("button", { name: "Create Resume", exact: true })
      .click();
    await page.getByRole("button", { name: /Jobocate Generate Resume/ }).click();
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build my résumé.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("pdf-preview")).toBeVisible();
  });

  test("resume-builder failure does not hide AI-generated resumes", async ({
    page,
    guards,
  }) => {
    guards.allowFailures(/\/api\/resume-builder$/);
    guards.allowConsoleErrors();
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Jobocate Generate Resume/ }).click();
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build my résumé.");
    await page.getByTestId("send-instruction").click();
    await page.getByTestId("end-session").click();
    await page.route("**/api/resume-builder", (route: Route) =>
      route.fulfill({ status: 503, json: { message: "Imports unavailable" } }),
    );

    await page.goto("/app/resume-library", { waitUntil: "domcontentloaded" });

    await expect(page.locator("main").getByRole("alert")).toContainText(
      "Imported resumes are temporarily unavailable",
    );
    await expect(
      page.getByTestId(`resume-session-${SESSION.id}`),
    ).toContainText("Generated");
  });

  test("hiding or leaving the page keeps the active résumé session available", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-builder", (route: Route) =>
      route.fulfill({ json: [] }),
    );
    const ends: any[] = [];
    const deletes: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(`/${SESSION.id}/end`)) ends.push(request);
      if (request.method() === "DELETE") deletes.push(request.url());
    });
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    await expect(page.getByTestId("session-bar")).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
    });
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await page.goto("/app/resume-library", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByTestId(`resume-session-${SESSION.id}`),
    ).toBeVisible();
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("session-bar")).toBeVisible();
    expect(ends).toHaveLength(0);
    expect(deletes).toHaveLength(0);
  });
});

test.describe("LaTeX résumé — agent harness", () => {
  test("selects a model, generates, then changes the same résumé", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    // Runtime/provider routing is server-owned and never shown to candidates.
    await expect(page.getByTestId("harness-picker")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("Agent", { exact: true })).toHaveCount(0);
    await expect(page.locator('button[data-testid^="harness-"]')).toHaveCount(
      0,
    );
    await expect(page.getByTestId("resolved-alias")).toHaveCount(0);

    await page.getByTestId("start-session").click();

    await expect(page.getByTestId("session-harness")).toHaveCount(0);
    await expect(page.getByTestId("session-model")).toHaveCount(0);
    await expect(page.getByTestId("session-effort")).toHaveCount(0);

    // ---- generate ----
    await page
      .getByTestId("instruction")
      .fill("Build a résumé for a backend engineer.");
    await page.getByTestId("send-instruction").click();

    await expect(page.getByTestId("latex-source")).toContainText(
      "\\documentclass",
    );
    await expect(page.getByTestId("latex-source")).toContainText(
      "Jordan Reyes",
    );
    await expect(page.getByTestId("pdf-preview")).toBeVisible();
    await expect(page.getByTestId("session-revision")).toHaveText("1");

    // ---- request a change, see the changed output ----
    await page.getByTestId("instruction").fill("Add a Kubernetes section.");
    await page.getByTestId("send-instruction").click();

    await expect(page.getByTestId("latex-source")).toContainText("Kubernetes");
    // The original document survived — this is an edit, not a regeneration.
    await expect(page.getByTestId("latex-source")).toContainText(
      "Jordan Reyes",
    );
    await expect(page.getByTestId("session-revision")).toHaveText("2");
    // `.last()` because the transcript keeps every turn; the newest one is the
    // reply to the change just requested.
    await expect(page.getByTestId("turn-summary").last()).toContainText(
      "Kubernetes",
    );

    await expectNoHorizontalOverflow(page, "resume");
  });

  test("scores the current revision in the same workspace and marks it stale after an edit", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await page
      .getByTestId("job-description")
      .fill("Backend engineer with Kubernetes and Terraform experience.");
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build the résumé.");
    await page.getByTestId("send-instruction").click();

    await page.getByTestId("run-ats").click();
    await expect(page.getByTestId("ats-score")).toContainText("79/100");
    await expect(page.getByTestId("ats-gaps")).toContainText("Kubernetes");
    await expect(page.getByTestId("ats-suggestions")).toContainText(
      "Add Kubernetes to a factual project bullet.",
    );

    await page.getByTestId("instruction").fill("Make the summary shorter.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("ats-stale")).toBeVisible();

    await page.getByTestId("run-ats").click();
    await expect(page.getByTestId("ats-stale")).toHaveCount(0);
    await expect(page.getByTestId("ats-revision")).toHaveText("Revision 2");
  });

  test("treats an empty successful latest ATS response as not yet analyzed, not an outage", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.route("**/api/ats/resume-sessions/*/latest", (route: Route) =>
      route.fulfill({ status: 200, body: "" }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await page
      .getByTestId("job-description")
      .fill("Backend engineer with Kubernetes experience.");
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build the résumé.");
    const latest = page.waitForResponse((response) =>
      /\/api\/ats\/resume-sessions\/.*\/latest/.test(response.url()),
    );
    await page.getByTestId("send-instruction").click();
    await latest;

    await expect(page.getByTestId("ats-job-warning")).toHaveCount(0, {
      timeout: 2_000,
    });
    await expect(page.getByTestId("run-ats")).toHaveText("Analyze ATS match");
  });

  test("uses a job URL when pasted text is absent and does not show the missing-context warning", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    let startBody: any;
    await page.route("**/api/resume-harness/sessions", async (route: Route) => {
      if (route.request().method() === "POST")
        startBody = route.request().postDataJSON();
      await route.fallback();
    });
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await page
      .getByTestId("job-url")
      .fill("https://jobs.example.com/platform-engineer");
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build the résumé.");
    await page.getByTestId("send-instruction").click();

    expect(startBody).toMatchObject({
      jobUrl: "https://jobs.example.com/platform-engineer",
    });
    expect(startBody.jobDescription).toBeUndefined();
    await expect(page.getByTestId("ats-job-warning")).toHaveCount(0);
    await expect(page.getByTestId("run-ats")).toBeEnabled();
  });

  test("shows one non-fatal warning and no error when job context and ATS history are unavailable", async ({
    page,
    guards,
  }) => {
    await stubHarnessApi(page);
    guards.allowFailures(/\/api\/ats\/resume-sessions\/.*\/latest/);
    guards.allowConsoleErrors();
    await page.route("**/api/ats/resume-sessions/*/latest", (route: Route) =>
      route.fulfill({
        status: 503,
        json: { message: "ATS service unavailable" },
      }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build the résumé.");
    await page.getByTestId("send-instruction").click();

    await expect(page.getByTestId("ats-job-warning")).toHaveCount(1);
    await expect(page.getByTestId("ats-job-warning")).toContainText(
      /job description or job URL/i,
    );
    await expect(page.getByTestId("ats-error")).toHaveCount(0);
    await expect(page.getByTestId("harness-error")).toHaveCount(0);
  });

  test("keeps questions conversational and creates revisions only for document changes", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build the résumé.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("1");

    await page.getByTestId("instruction").fill("What else can you do?");
    await page.getByTestId("send-instruction").click();

    const reply = page.getByTestId("turn-summary").last();
    await expect(reply).toContainText("I can tailor your summary");
    await expect(reply).not.toContainText(/revision 1/i);
    await expect(page.getByTestId("session-revision")).toHaveText("1");
    await expect(page.getByTestId("revision-history")).toContainText(
      "Revision history (1)",
    );
  });

  test("uses the native PDF viewer instead of rasterizing revision canvases", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build the résumé.");
    await page.getByTestId("send-instruction").click();

    const preview = page.locator('iframe[data-testid="pdf-preview"]');
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute(
      "src",
      /^data:application\/pdf;base64,/,
    );
    await expect(page.locator('[data-testid^="pdf-page-"]')).toHaveCount(0);
    await expect(
      page.locator('[data-testid="pdf-preview"] canvas'),
    ).toHaveCount(0);

    await page.getByTestId("instruction").fill("Tighten the summary.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("2");
    await expect(preview).toBeVisible();
    await expect(page.locator('[data-testid^="pdf-page-"]')).toHaveCount(0);
  });

  test("offers a new session instead of a harness switch, and degrades when the platform is down", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await page.getByTestId("start-session").click();
    await expect(page.getByTestId("session-bar")).toBeVisible();

    // There is no control that switches harness on a live session, because
    // there is no such operation — only "start a new one".
    await expect(page.getByTestId("new-session")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^switch harness$/i }),
    ).toHaveCount(0);

    // Finish the session before checking the setup-screen outage state. Active
    // sessions now intentionally survive reloads, so leaving it open would
    // restore the workspace instead of returning to setup.
    await page.getByTestId("end-session").click();

    // Platform unreachable: the screen says so rather than offering a start
    // button that cannot work.
    await page.route("**/api/resume-harness/options", (route: Route) =>
      route.fulfill({ json: { ...OPTIONS, sandboxAvailable: false } }),
    );
    await expect(page).toHaveURL(/mode=generate/);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("platform-unavailable")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("start-session")).toBeDisabled();
  });
});

/**
 * The screen must never re-ask for something the account already answers.
 *
 * Identity is required and blocks generation; history is optional and only
 * nudges. Both are reported by the API from the candidate's own profile, so a
 * regression that reintroduced a "your name" input on this page would show up
 * here as a field that should not exist.
 */
test.describe("résumé — profile-sourced facts", () => {
  test("blocks hard on missing identity: no form, no start, clear route out", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/options", (route: Route) =>
      route.fulfill({
        json: {
          ...OPTIONS,
          profile: {
            ...OPTIONS.profile,
            missing: ["name", "linkedin", "location"],
            ready: false,
          },
        },
      }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    // The blocker is the page, not a footnote under it.
    const gate = page.getByTestId("required-gate");
    await expect(gate).toBeVisible();
    await expect(gate).toContainText(/full name/i);
    await expect(gate).toContainText(/linkedin/i);
    await expect(gate).toContainText(/location/i);

    // Each missing field is its own row, so it is obvious how many remain.
    await expect(page.getByTestId("gate-field-name")).toBeVisible();
    await expect(page.getByTestId("gate-field-linkedin")).toBeVisible();
    await expect(page.getByTestId("gate-field-location")).toBeVisible();

    // Filled ones are not listed as outstanding.
    await expect(page.getByTestId("gate-field-email")).toHaveCount(0);

    await expect(page.getByTestId("gate-cta")).toHaveAttribute(
      "href",
      "/app/settings",
    );

    // The setup form is not merely disabled — it is not offered at all, so
    // there is nothing to fill in that would not work.
    await expect(page.getByTestId("harness-picker")).toHaveCount(0);
    await expect(page.getByTestId("start-session")).toHaveCount(0);
  });

  test("generates anyway when only the optional history is absent", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/options", (route: Route) =>
      route.fulfill({
        json: {
          ...OPTIONS,
          profile: {
            ...OPTIONS.profile,
            optionalGaps: ["experience", "certifications"],
            ready: true,
          },
        },
      }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    // A thin résumé beats a blocked one — the gap is a nudge, not a gate.
    await expect(page.getByTestId("profile-gaps")).toContainText(
      /work experience/i,
    );
    await expect(page.getByTestId("start-session")).toBeEnabled();
  });

  test("asks only for per-résumé inputs, never for profile facts", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await expect(page.getByTestId("target-role")).toBeVisible();
    await expect(page.getByTestId("job-description")).toBeVisible();

    // These live in Settings. An input for any of them here would mean a second
    // copy that drifts from the account.
    for (const gone of [/your name/i, /work authorisation/i, /seniority/i]) {
      await expect(page.getByLabel(gone)).toHaveCount(0);
    }
  });
});

/**
 * Model and effort are separate choices.
 *
 * The backend returns model capability metadata, so both dropdowns are derived
 * from the tier-permitted model list. Effort is its own control
 * because it is the dial a candidate reaches for — same model, more care, more
 * cost — and folded into one label it stops reading as a choice at all.
 */
test.describe("résumé — model and effort selection", () => {
  test("offers only capability-declared effort levels, including Luna", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByText("Generation settings", { exact: true }).click();

    await expect(page.getByTestId("model-select")).toHaveValue(
      "claude-sonnet-4-5",
    );
    await expect(page.getByTestId("effort-select")).toHaveValue("high");

    // Changing effort alone keeps the selected model.
    await page.getByTestId("effort-select").selectOption("low");

    await page.getByTestId("model-select").selectOption("gpt-5.6-luna");
    await expect(
      page.getByTestId("effort-select").locator("option"),
    ).toHaveText(["low", "medium", "high", "xhigh", "max"]);
    await page.getByTestId("effort-select").selectOption("max");
    await expect(page.getByTestId("effort-select")).toHaveValue("max");

    // A model with a single effort disables the control rather than pretending
    // there is a choice.
    await page.getByTestId("model-select").selectOption("nova-micro");
    await expect(page.getByTestId("effort-select")).toBeDisabled();

    await expect(
      page
        .getByTestId("model-select")
        .locator("option", { hasText: /Nova Lite/ }),
    ).toHaveCount(1);
    await page.getByTestId("model-select").selectOption("nova-lite");
  });

  test("starts with the selected Luna effort and no client-chosen runtime", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    let sent: any = null;
    await page.route("**/api/resume-harness/sessions", async (route: Route) => {
      if (route.request().method() === "GET") return route.fallback();
      sent = route.request().postDataJSON();
      await route.fulfill({ status: 201, json: SESSION });
    });

    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByText("Generation settings", { exact: true }).click();
    await page.getByTestId("model-select").selectOption("gpt-5.6-luna");
    await page.getByTestId("effort-select").selectOption("xhigh");
    await page.getByTestId("start-session").click();
    await expect(page.getByTestId("session-bar")).toBeVisible();

    expect(sent).toMatchObject({ model: "gpt-5.6-luna", effort: "xhigh" });
    expect(sent).not.toHaveProperty("alias");
    expect(sent).not.toHaveProperty("harness");
  });
});

/**
 * The gate must fail closed.
 *
 * `ready` is the server's verdict on whether a résumé can be written at all.
 * Treating "absent" or "unknown" as permission is the wrong default: a stale
 * backend, a trimmed response or a partial failure would silently re-enable
 * generation for a profile that cannot support it, and the candidate would
 * discover it as a 403 after committing to a session. Only an explicit
 * `ready: true` opens the form.
 *
 * This is a regression test for exactly that bug — a deployed backend that
 * predated the `profile` block left Start fully enabled on an empty profile.
 */
test.describe("résumé — the required-field gate fails closed", () => {
  const withOptions = async (page: Page, json: unknown) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/options", (route: Route) =>
      route.fulfill({ json }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
  };

  test("blocks when the response carries no profile block at all", async ({
    page,
  }) => {
    const { profile, ...noProfile } = OPTIONS;
    await withOptions(page, noProfile);

    await expect(page.getByTestId("required-gate")).toBeVisible();
    await expect(page.getByTestId("start-session")).toHaveCount(0);
  });

  test("blocks when ready is missing from the profile", async ({ page }) => {
    await withOptions(page, {
      ...OPTIONS,
      profile: {
        name: "Jordan Reyes",
        roles: [],
        missing: [],
        optionalGaps: [],
      },
    });

    await expect(page.getByTestId("required-gate")).toBeVisible();
    await expect(page.getByTestId("start-session")).toHaveCount(0);
  });

  test("blocks while options are still loading", async ({ page }) => {
    await stubHarnessApi(page);
    // Never resolves: the pre-response state must not be an open form.
    await page.route("**/api/resume-harness/options", () => {});
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await expect(page.getByTestId("start-session")).toHaveCount(0);
  });

  test("opens only on an explicit ready:true", async ({ page }) => {
    await withOptions(page, OPTIONS);
    await expect(page.getByTestId("required-gate")).toHaveCount(0);
    await expect(page.getByTestId("start-session")).toBeEnabled();
  });
});

/**
 * Templates and the in-session vibe change.
 *
 * The behaviour worth protecting is that a look change is a *change to a live
 * session*, not a restart: the same session id, the same content, one more
 * revision. And that applying one is deliberate — nudging a select must not
 * start a turn that costs money and takes half a minute.
 */
test.describe("résumé — templates and vibe", () => {
  test("picks a template before starting and sends it with the session", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    let sent: any = null;
    await page.route("**/api/resume-harness/sessions", async (route: Route) => {
      if (route.request().method() === "GET") return route.fallback();
      sent = route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        json: {
          ...SESSION,
          templateKey: sent.templateKey,
          vibe: sent.vibe,
          canRevert: false,
        },
      });
    });

    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await expect(page.getByTestId("template-picker")).toBeVisible({
      timeout: 20_000,
    });
    // Every seeded template is offered, with a preview to choose between.
    await expect(page.getByTestId("template-card-classic-serif")).toBeVisible();
    await expect(page.getByTestId("template-card-modern-sans")).toBeVisible();
    await expect(
      page.getByTestId("template-preview-modern-sans").locator("svg"),
    ).toBeVisible();

    await page.getByTestId("template-card-modern-sans").click();
    // The knobs follow the template: modern-sans declares an accent, classic
    // declares a section order, and the picker must not offer the wrong one.
    await expect(page.getByTestId("setup-knob-accent")).toBeVisible();
    await expect(page.getByTestId("setup-knob-order")).toHaveCount(0);

    await page.getByTestId("setup-knob-accent").selectOption("navy");
    await page.getByTestId("start-session").click();
    await expect(page.getByTestId("session-bar")).toBeVisible();

    expect(sent.templateKey).toBe("modern-sans");
    expect(sent.vibe.accent).toBe("navy");
    await expect(page.getByTestId("session-template")).toHaveText(
      "Modern Sans",
    );
  });

  test("restores the active template, vibe and render after a reload", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    // Best-effort teardown may be lost; recover a sandbox still marked active.
    await page.route("**/api/resume-harness/sessions/*/end", (route) =>
      route.fulfill({ json: SESSION }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await page.getByTestId("template-card-modern-sans").click();
    await page.getByTestId("setup-knob-accent").selectOption("navy");
    await page.getByRole("button", { name: /Jobocate Generate Resume/ }).click();
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build my résumé.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("1");

    await page.reload({ waitUntil: "domcontentloaded" });

    await expect(page.getByTestId("session-bar")).toBeVisible();
    await expect(page.getByTestId("session-template")).toHaveText(
      "Modern Sans",
    );
    await expect(page.getByTestId("session-revision")).toHaveText("1");
    await expect(page.getByTestId("pdf-preview")).toBeVisible();
    await page.getByTestId("look-toggle").click();
    await expect(page.getByTestId("look-knob-accent")).toHaveValue("navy");
  });

  test("blocks a replacement start while an active session is still restoring", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/sessions/*/end", (route) =>
      route.fulfill({ json: SESSION }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();

    let releaseRestore!: () => void;
    const restoreReleased = new Promise<void>((resolve) => {
      releaseRestore = resolve;
    });
    await page.route(
      "**/api/resume-harness/sessions/*",
      async (route: Route) => {
        if (route.request().method() !== "GET") return route.fallback();
        await restoreReleased;
        return route.fulfill({ json: SESSION });
      },
    );

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("start-session")).toBeDisabled();
    releaseRestore();
    await expect(page.getByTestId("session-bar")).toBeVisible();
  });

  test("keeps the active session across reloads when PDF restoration is temporarily down", async ({
    page,
    guards,
  }) => {
    guards.allowFailures(/\/api\/resume-harness\/sessions\/.*\/pdf/);
    guards.allowConsoleErrors();
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/sessions/*/end", (route) =>
      route.fulfill({ json: SESSION }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Jobocate Generate Resume/ }).click();
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build my résumé.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("1");

    await page.route("**/api/resume-harness/sessions/*/pdf", (route: Route) =>
      route.fulfill({
        status: 503,
        json: { message: "PDF temporarily unavailable" },
      }),
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("session-bar")).toBeVisible();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("session-bar")).toBeVisible();
  });

  test("carries the résumé into a new server-routed session", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    const starts: any[] = [];
    await page.route("**/api/resume-harness/sessions", async (route: Route) => {
      if (route.request().method() === "GET") return route.fallback();
      const body = route.request().postDataJSON();
      starts.push(body);
      await route.fulfill({
        status: 201,
        json: {
          ...SESSION,
          model: body.model,
          effort: body.effort,
          templateKey: "classic-serif",
          vibe: { density: "balanced", order: "experience-first" },
          canRevert: false,
        },
      });
    });

    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });
    await page.getByTestId("start-session").click();
    const ending = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().endsWith(`/${SESSION.id}/end`),
    );
    await page.getByTestId("new-session").click();
    await ending;

    await page.getByTestId("template-card-modern-sans").click();
    await page.getByTestId("start-session").click();

    expect(starts).toHaveLength(2);
    expect(starts[1]).toMatchObject({
      model: "claude-sonnet-4-5",
      effort: "high",
      carryFromSessionId: SESSION.id,
      templateKey: "modern-sans",
    });
    expect(starts[1]).not.toHaveProperty("harness");
    await expect(page.getByTestId("session-harness")).toHaveCount(0);
  });

  test("changes the look mid-session, keeping the same session and the content", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await page.getByTestId("start-session").click();
    await page
      .getByTestId("instruction")
      .fill("Build a résumé for a backend engineer.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("1");

    await page.getByTestId("look-toggle").click();

    // Nothing has moved yet, so there is nothing to apply — a turn costs money.
    await expect(page.getByTestId("apply-look")).toBeDisabled();
    await expect(page.getByTestId("look-status")).toContainText(
      /current look/i,
    );

    await page.getByTestId("look-knob-density").selectOption("compact");
    await expect(page.getByTestId("apply-look")).toBeEnabled();
    await page.getByTestId("apply-look").click();

    // Same session, one more revision — this is a change, not a restart.
    await expect(page.getByTestId("session-revision")).toHaveText("2");
    await expect(page.getByTestId("latex-source")).toContainText(
      "Jordan Reyes",
    );
    await expect(page.getByTestId("turn-summary").last()).toContainText(
      /new look/i,
    );
    await expect(page.getByTestId("look-current")).toContainText("Compact");

    await expectNoHorizontalOverflow(page, "resume-look");
  });

  test("switches template mid-session and steps back to the previous look", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    await page.getByRole("button", { name: /Jobocate Generate Resume/ }).click();
    await page.getByTestId("start-session").click();
    await page.getByTestId("instruction").fill("Build my résumé.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("session-revision")).toHaveText("1");

    await page.getByTestId("look-toggle").click();
    // Nothing to go back to until something has changed.
    await expect(page.getByTestId("revert-look")).toBeDisabled();

    await page.getByTestId("look-template-modern-sans").click();
    await expect(page.getByTestId("look-status")).toContainText(
      /re-applied, not rewritten/i,
    );
    await page.getByTestId("apply-look").click();

    await expect(page.getByTestId("session-template")).toHaveText(
      "Modern Sans",
    );
    await expect(page.getByTestId("session-revision")).toHaveText("2");
    // Content carried across the switch rather than being regenerated.
    await expect(page.getByTestId("latex-source")).toContainText(
      "Jordan Reyes",
    );

    // One step back is now offered, and taking it restores the earlier look.
    await expect(page.getByTestId("look-revert-available")).toBeVisible();
    await page.getByTestId("revert-look").click();

    await expect(page.getByTestId("session-template")).toHaveText(
      "Classic Serif",
    );
    await expect(page.getByTestId("revert-look")).toBeDisabled();
  });

  test("offers no look controls when the catalogue is empty, and still generates", async ({
    page,
  }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/templates", (route: Route) =>
      route.fulfill({ json: [] }),
    );
    await page.goto("/app/resume?mode=generate", { waitUntil: "domcontentloaded" });

    // A missing catalogue is a note, not a blocker: the agent has its own
    // layout, and refusing to write a résumé over typography would be absurd.
    await expect(page.getByTestId("templates-empty")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId("template-picker")).toHaveCount(0);
    await expect(page.getByTestId("start-session")).toBeEnabled();
  });
});

test('cancels a running agent turn and keeps the saved session available', async ({ page }) => {
  await stubHarnessApi(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let operationId = '';
  await page.route(`**/api/resume-harness/sessions/${SESSION.id}/turns/stream`, async r => {
    operationId = r.request().headers()['x-ai-operation-id'];
    await held;
    await r.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"error","code":"AI_OPERATION_CANCELLED","message":"Operation cancelled."}\n\n' });
  });
  await page.route('**/api/ai-operations/*/cancel', async r => {
    expect(operationId).toBeTruthy();
    expect(r.request().url()).toContain(operationId);
    release();
    await r.fulfill({ json: { status: 'cancelled' } });
  });
  await page.goto('/app/resume?mode=generate');
  await page.getByTestId('start-session').click();
  await page.getByTestId('instruction').fill('Build my résumé');
  await page.getByTestId('send-instruction').click();
  await page.getByRole('button', { name: 'Cancel generation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel generation', exact: true })).toBeHidden();
  await expect(page.getByTestId('instruction')).toBeVisible();
});

/** JOB-170 v2: "Keep my layout" edits the candidate's own Word file. */
const WORD_SESSION = {
  ...SESSION,
  id: "sess-word-1",
  keepsOriginalLayout: true,
  latex: "p1 (heading): Jordan Reyes",
  revision: 1,
  revisionCount: 1,
  compiled: true,
  hasCurrentPdf: true,
};

async function stubImportedResume(page: Page, id: string, original: boolean) {
  const { PDFDocument } = require("../../../backend/node_modules/pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]).drawText("Jordan Reyes", { x: 50, y: 700, size: 12 });
  const source = Buffer.from(await pdf.save());
  const imported = {
    id, name: "Imported profile", creationMethod: "imported",
    fullName: "Jordan Reyes", summary: "Built APIs.", skills: ["TypeScript"],
    experience: [{ title: "Engineer", company: "Acme", achievements: ["Built APIs."] }],
    certifications: [], achievements: [],
    source: { originalFilename: "resume.pdf", fileExtension: ".pdf", jobDescription: "TypeScript engineer" },
  };
  await page.route(`**/api/resume-builder/${id}/compare/source`, (route: Route) =>
    original
      ? route.fulfill({ body: source, contentType: "application/pdf" })
      : route.fulfill({ status: 404, json: { message: "No original file." } }),
  );
  await page.route(`**/api/resume-builder/${id}/compare`, (route: Route) =>
    route.fulfill({ json: {
      resumeId: id,
      ats: { score: 72, findings: [], missingSections: [] },
      match: { coverage: 61 },
      aiContent: { composite: 47, signals: {} },
      annotations: [],
    } }),
  );
  await page.route(`**/api/resume-builder/${id}`, (route: Route) => route.fulfill({ json: imported }));
}

test.describe("Compare Resume keeps the candidate's own layout (JOB-170)", () => {
  test("uses Keep my layout by default, then applies the review to the opened original", async ({ page }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/sessions/sess-word-1", (route: Route) =>
      route.fulfill({ json: { ...WORD_SESSION, conversation: [] } }));
    await stubImportedResume(page, "keep-layout", true);
    await page.route("**/api/resume-builder/keep-layout/correct", (route: Route) =>
      route.fulfill({ json: { session: { id: "sess-word-1" }, instruction: "Apply the review fixes." } }),
    );
    await page.goto("/app/resume?mode=compare&id=keep-layout", { waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("Corrected résumé template")).toHaveValue("original-layout");
    await expect(page.getByText("Keeps your own résumé and changes only what the review asks for. You can download it as Word or PDF.")).toBeVisible();
    const correction = page.waitForRequest((request) =>
      request.method() === "POST" && request.url().endsWith("/correct"));
    const turn = page.waitForRequest((request) =>
      request.method() === "POST" && request.url().includes("/sess-word-1/turns/stream"));
    await page.getByTestId("compare-correct").click();
    expect((await correction).postDataJSON()).toEqual({ templateKey: "original-layout" });
    expect((await turn).postDataJSON().instruction).toBe("Apply the review fixes.");
  });

  test("offers no Keep my layout option when the résumé has no original file", async ({ page, guards }) => {
    guards.allowFailures(/\/keep-layout-none\/compare\/source$/);
    guards.allowConsoleErrors();
    await stubHarnessApi(page);
    await stubImportedResume(page, "keep-layout-none", false);
    await page.goto("/app/resume?mode=compare&id=keep-layout-none", { waitUntil: "domcontentloaded" });
    const template = page.getByLabel("Corrected résumé template");
    await expect(template).toHaveValue("classic-serif");
    await expect(template.locator("option", { hasText: "Keep my layout" })).toHaveCount(0);
  });

  test("shows the server's reason when the original cannot be edited, and lets a template be picked", async ({ page, guards }) => {
    guards.allowFailures(/\/keep-layout-refused\/correct$/);
    guards.allowConsoleErrors();
    await stubHarnessApi(page);
    await stubImportedResume(page, "keep-layout-refused", true);
    const corrections: unknown[] = [];
    await page.route("**/api/resume-builder/keep-layout-refused/correct", async (route: Route) => {
      corrections.push(route.request().postDataJSON());
      if (corrections.length === 1) {
        return route.fulfill({ status: 400, json: { message: "This file has columns, so it cannot be edited in Word. Choose a template instead." } });
      }
      return route.fulfill({ json: { session: { id: "sess-e2e-1" }, instruction: "Apply the review fixes." } });
    });
    await page.goto("/app/resume?mode=compare&id=keep-layout-refused", { waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("Corrected résumé template")).toHaveValue("original-layout");
    await page.getByTestId("compare-correct").click();
    await expect(page.getByText("This file has columns, so it cannot be edited in Word.")).toBeVisible();
    const template = page.getByLabel("Corrected résumé template");
    await expect(template).toBeEnabled();
    await template.selectOption("modern-sans");
    await page.getByTestId("compare-correct").click();
    await expect(page).toHaveURL(/session=sess-e2e-1/);
    expect(corrections).toEqual([{ templateKey: "original-layout" }, { templateKey: "modern-sans" }]);
  });

  test("a Word-layout session shows its own layout, downloads Word, and a carried session keeps it", async ({ page }) => {
    await stubHarnessApi(page);
    await page.route("**/api/resume-harness/sessions/sess-word-1", (route: Route) => route.fulfill({ json: WORD_SESSION }));
    await page.route("**/api/resume-harness/sessions/sess-word-1/pdf", (route: Route) => route.fulfill({ json: { pdfBase64: PDF } }));
    await page.route("**/api/resume-harness/sessions/sess-word-1/docx", (route: Route) =>
      route.fulfill({ json: { docxBase64: Buffer.from("word-bytes").toString("base64") } }),
    );
    const starts: any[] = [];
    await page.route("**/api/resume-harness/sessions", async (route: Route) => {
      if (route.request().method() === "GET") return route.fallback();
      starts.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, json: { ...WORD_SESSION, id: "sess-word-2" } });
    });

    await page.goto("/app/resume?session=sess-word-1", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("session-template")).toHaveText("Your own layout");
    await expect(page.getByTestId("look-panel")).toHaveCount(0);
    await expect(page.getByTestId("latex-source")).toHaveCount(0);
    const download = page.waitForEvent("download");
    await page.getByTestId("download-docx").click();
    expect((await download).suggestedFilename()).toBe("backend-engineer.docx");

    await page.getByTestId("new-session").click();
    await expect(page.getByText("Keeps your own layout")).toBeVisible();
    await expect(page.getByTestId("template-picker")).toHaveCount(0);
    await page.getByTestId("start-session").click();
    await expect(page.getByTestId("session-template")).toHaveText("Your own layout");
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ carryFromSessionId: "sess-word-1" });
    expect(starts[0]).not.toHaveProperty("templateKey");
    expect(starts[0]).not.toHaveProperty("vibe");
  });

  test("a Word turn that returns no PDF drops the old file, and downloads wait while the turn runs", async ({ page }) => {
    await stubHarnessApi(page);
    const opened = { ...WORD_SESSION, turns: [{ kind: "restore", revision: 1, restoredFromRevision: 1, compiled: true }] };
    await page.route("**/api/resume-harness/sessions/sess-word-1", (route: Route) => route.fulfill({ json: opened }));
    await page.route("**/api/resume-harness/sessions/sess-word-1/pdf", (route: Route) => route.fulfill({ json: { pdfBase64: PDF } }));
    await page.route("**/api/resume-harness/sessions/sess-word-1/docx", (route: Route) =>
      route.fulfill({ json: { docxBase64: Buffer.from("word-bytes").toString("base64") } }),
    );
    let releaseTurn!: () => void;
    const turnHeld = new Promise<void>((resolve) => { releaseTurn = resolve; });
    await page.route("**/api/resume-harness/sessions/sess-word-1/turns/stream", async (route: Route) => {
      await turnHeld;
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: sse({ ...WORD_SESSION, revision: 2, revisionCount: 2, hasCurrentPdf: false, compiled: false }),
      });
    });

    await page.goto("/app/resume?session=sess-word-1", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("session-template")).toHaveText("Your own layout");
    // The opening restore is the original file, not a chat message.
    await expect(page.getByTestId("transcript").getByTestId("turn-summary")).toHaveCount(0);
    await expect(page.getByTestId("transcript").getByText("Restore revision 1.")).toHaveCount(0);

    await expect(page.getByTestId("download-pdf")).toBeVisible();
    await expect(page.getByTestId("download-docx")).toBeVisible();
    await page.getByTestId("instruction").fill("Tighten the summary.");
    await page.getByTestId("send-instruction").click();
    await expect(page.getByTestId("download-pdf")).toBeDisabled();
    await expect(page.getByTestId("download-docx")).toBeDisabled();

    releaseTurn();
    await expect(page.getByTestId("download-pdf")).toHaveCount(0);
    await expect(page.getByTestId("download-docx")).toHaveCount(0);
  });

  test("a template picked before the original file finishes loading is kept", async ({ page }) => {
    await stubHarnessApi(page);
    await stubImportedResume(page, "late-source", true);
    let releaseSource!: () => void;
    const sourceHeld = new Promise<void>((resolve) => { releaseSource = resolve; });
    await page.route("**/api/resume-builder/late-source/compare/source", async (route: Route) => {
      await sourceHeld;
      await route.fulfill({ body: Buffer.from(PDF, "base64"), contentType: "application/pdf" });
    });
    await page.goto("/app/resume?mode=compare&id=late-source", { waitUntil: "domcontentloaded" });
    const template = page.getByLabel("Corrected résumé template");
    await expect(template).toBeVisible();
    await template.selectOption("modern-sans");

    const served = page.waitForResponse((response) => response.url().endsWith("/late-source/compare/source"));
    releaseSource();
    await served;
    await expect(template.locator("option", { hasText: "Keep my layout" })).toHaveCount(1);
    await expect(template).toHaveValue("modern-sans");
  });
});
