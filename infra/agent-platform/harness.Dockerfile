# Sandbox image for resume-harness sessions.
#
# One image carries all three harness CLIs plus a TeX install, so a session can
# pick any harness without the Agent Platform having to choose an image at
# provision time — and so the LaTeX build runs in the same place the harness
# does, which is what lets it read and fix its own compile errors.
#
# Build:  docker build -f infra/agent-platform/harness.Dockerfile \
#           -t jobocate/resume-harness:latest infra/agent-platform
#
# No credential is baked in. Every key reaches a container as an environment
# variable at provision time, and it is always a LiteLLM virtual key.

FROM node:20-bookworm-slim AS node-runtime

# Resume-Matcher is pinned because its internal score contract is the source of
# truth for JOB-101. This image already includes Python 3.13 and the installed
# `app` package; Jobocate adds the agent CLIs and TeX to the same container.
FROM ghcr.io/srbhr/resume-matcher:1.3.0

USER root
COPY --from=node-runtime /usr/local/ /usr/local/

# TeX Live: `recommended` covers the packages a resume realistically needs
# (fontspec, enumitem, geometry, hyperref, titlesec) without pulling the ~5GB
# full distribution. latexmk drives the build loop.
#
# LibreOffice renders a candidate's own Word résumé (JOB-170). The fonts are
# metric-compatible stand-ins for Calibri, Cambria, Arial and Times New Roman,
# common web fonts, and Latin Modern for PDFs that were written in LaTeX.
RUN apt-get update && apt-get install -y --no-install-recommends \
      texlive-latex-base \
      texlive-latex-recommended \
      texlive-latex-extra \
      texlive-fonts-recommended \
      latexmk \
      libreoffice-writer-nogui \
      fonts-crosextra-carlito \
      fonts-crosextra-caladea \
      fonts-liberation \
      fonts-dejavu-core \
      fonts-ebgaramond \
      fonts-lato \
      fonts-open-sans \
      fonts-roboto-unhinted \
      fonts-lmodern \
      poppler-utils \
      ca-certificates \
      curl \
      git \
    && rm -rf /var/lib/apt/lists/*

# The three harnesses. Pinned so a session's behaviour does not change under it
# mid-week; bump deliberately.
RUN npm install -g --no-fund --no-audit \
      @anthropic-ai/claude-code@2.1.267 \
      @openai/codex@0.154.0 \
      opencode-ai@1.18.30 \
    && npm cache clean --force

# OpenCode drives the proxy through the openai-compatible adapter declared in
# the generated opencode.json; preinstalling it keeps the first turn from
# spending time on a network fetch.
RUN npm install -g --no-fund --no-audit @ai-sdk/openai-compatible@2.0.75

COPY jobocate_ats.py /opt/resume-matcher/jobocate_ats.py
RUN chmod 0555 /opt/resume-matcher/jobocate_ats.py

COPY jobocate_docx.py jobocate_pdf.py /opt/jobocate/
COPY fonts-local.conf /etc/fonts/local.conf
RUN chmod 0555 /opt/jobocate/*.py && fc-cache -f

WORKDIR /workspace
RUN mkdir -p /workspace/build

# Non-root: the harness has no reason to write outside the workspace, and the
# sandbox is the isolation boundary the adapters rely on when they disable
# interactive approval.
RUN chown -R appuser:appuser /workspace
USER appuser

ENV HOME=/workspace \
    NODE_NO_WARNINGS=1 \
    DISABLE_TELEMETRY=1 \
    OPENCODE_DISABLE_AUTOUPDATE=1

CMD ["sleep", "infinity"]
