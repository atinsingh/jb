# Production secrets audit — 2026-12-15

Scope: how secrets reach production for the main Jobocate deploy (`scripts/deploy-production.ps1`), the self-hosted LiveKit server (JOB-172), and the AI deploy (`scripts/deploy-ai-production.cjs`). Done before the first LiveKit deployment. Nothing was deployed during the audit.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **High** | Every backend secret was baked into the backend image. The deploy wrote `backend/.env.production`, and the Dockerfile copied it into the image. Those secrets are Mongo URI, Supabase service-role key, Stripe secret and webhook secret, S3 keys, SMTP password, LiteLLM master key and agent-platform key. Anyone who can pull an image from DOCR, or read a node's image cache, can read all of them. About 35 `jobocate-backend` tags in the registry carry them. | Fixed in code. **The exposed values still need rotating (see below).** |
| 2 | **High** | The LiveKit change made `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` mandatory, so a deploy from the current `.env.production` would stop at preflight. The existing deploy-contract test failed on exactly this. | Fixed: the keys are optional and generated once. |
| 3 | Medium | Secrets were applied client-side (`kubectl apply -f`). That copies each value in plaintext into the `kubectl.kubernetes.io/last-applied-configuration` annotation, which `kubectl describe`, backups and most tooling show without redaction. Affected: the DOCR pull secrets (main and sandbox namespaces), `jobocate-litellm` (AWS keys, LiteLLM master key, LiteLLM DB URL) and `jobocate-agent-platform`. | Fixed: server-side apply, then the annotation is removed. |
| 4 | Medium | The LiveKit API secret was rendered into a manifest on disk (a temp file) and mounted as a config file. | Fixed: LiveKit reads it from the `LIVEKIT_KEYS` env var, which comes from the `livekit-keys` Secret. Its config is now a ConfigMap with no secret in it. |
| 5 | Low | The DOCR pull secret was written to a temp file before apply. | Fixed: piped on stdin. |
| 6 | Medium | Secrets written as `stringData` are not tracked by server-side apply, so a key deleted from `.env.production` would stay in the Secret and keep reaching the pods. | Fixed: Secrets are sent as base64 `data`, so removed keys are pruned. |
| 7 | Low | The site sent `Permissions-Policy: camera=(), microphone=()`, which would block the in-site concierge calls. | Fixed earlier in 0e14674 (`camera=(self), microphone=(self)`), with an e2e test. |

Checked and fine:
- `.env.production`, `.env.local` and `.deploy-state/` are gitignored. No real env file appears in git history.
- The release archives in `.deploy-state` contain only `.env.production.example`.
- The frontend image holds only `NEXT_PUBLIC_*` values: API URL, Supabase URL and the Supabase anon key. The anon key is public by design and relies on Supabase row-level security.
- Rollback state files hold image digests only.

## How secrets flow now

```
.env.production (operator laptop, gitignored)
   ├─ NEXT_PUBLIC_*  → frontend/.env.production → frontend image (public by design)
   └─ everything else → Secret jobocate-backend-env ─┐  server-side apply,
LiveKit keys: .env.production if set, else the      │  JSON piped on stdin,
   existing Secret, else generated once (CSPRNG)    │  no temp file, no
   → Secret livekit-keys ───────────────────────────┤  last-applied copy
                                                    ▼
          backend Deployment: envFrom both Secrets
          livekit Deployment: LIVEKIT_KEYS from livekit-keys
```

- The backend image contains no env file. The backend's loader never overrides real process env and tolerates a missing file.
- A hash of the backend env and the LiveKit keys sits in a pod annotation. It is SHA-256 over many values together, truncated to 16 hex characters, so it doesn't reveal any of them. When a Secret changes, the hash changes and the pods restart with the new values.
- LiveKit keys are 16 and 48 characters from [A-Za-z0-9], drawn without modulo bias. They are reused on every deploy, so live calls don't break. To rotate them, delete the `livekit-keys` Secret, or set both keys in `.env.production`.
- LiveKit uses no third-party service. Signalling goes through `wss://jobocate.com/rtc` on the existing ingress and certificate. Media goes through the `jobocate-livekit` DigitalOcean network load balancer (TCP 7881, UDP 7882). Its IP is advertised directly, with no STUN.

## Verification done

- `node --test tests/deployment-contract.test.cjs`: 10/10 pass.
  - Before the fix, the out-of-the-box deploy test failed on the missing LiveKit keys.
  - New tests: no secret value from the test env appears in any rendered manifest; the Dockerfile no longer references `.env.production`; secrets are applied server-side; a half-set LiveKit key pair and a wrong `LIVEKIT_URL` are rejected.
  - `kubectl` was replaced by an offline stub, because the production kubeconfig credentials have expired.
- The backend image was built from the changed Dockerfile:
  - no `/app/.env*` exists in it
  - with `NODE_ENV=production`, the compiled loader picks up a value injected as process env
- LiveKit `v1.13.11` (digest-pinned) ran locally as uid 1000 with a read-only filesystem and all capabilities dropped:
  - keys supplied only via `LIVEKIT_KEYS`
  - health check returned 200
  - the right key was accepted and a wrong secret was rejected
- `agy` (gemini-4-neon-high) security review:
  - Pass 1: two findings, both assuming an earlier LiveKit release runs in the cluster. None does (0e14674 was never deployed), so they don't apply.
  - Pass 2: the `stringData` pruning issue (finding 6), fixed.
  - Pass 3: "No high or medium findings."
- Existing concierge and employer-workspace e2e tests: 16/16 pass (from the LiveKit preparation step).

## Not verified / residual risk

- No real `kubectl` dry run or apply against the cluster yet (expired credentials). The first real deploy is the first end-to-end run of the new secret path and the LiveKit load balancer.
- DigitalOcean network load balancers (needed for UDP) are in public preview and IPv4-only.
- Without a TURN server, users on networks that block both UDP 7882 and TCP 7881 can't connect media.
- Not verified whether DOKS encrypts Kubernetes Secrets at rest. Anyone with `get secret` RBAC in `jobocate-prod` can read them, so limit that role.
- The backend and LiveKit both use `Recreate`, so each rollout has a short downtime, as before.

## What you need to do

Before deploying:
1. Refresh cluster access: `doctl kubernetes cluster kubeconfig save perfectum-k8s`.
2. Nothing else is required. LiveKit keys are generated on the first deploy.

After the deploy succeeds (because of finding 1):
3. **Rotate every backend secret** that was in `.env.production`: Mongo user password, Supabase service-role key, Stripe secret key and webhook secret, S3 access keys, SMTP password, `RESUME_SHARE_SECRET`, LiteLLM master key, agent-platform key. Then deploy again so the new values land in `jobocate-backend-env`.
   - Rotating `RESUME_SHARE_SECRET` invalidates existing résumé share links.
4. Delete the old `jobocate-backend` tags from DOCR, then run registry garbage collection, so the images carrying the old values are gone.
5. Run the AI deploy once more, so `jobocate-litellm` and `jobocate-agent-platform` are re-applied server-side and lose their plaintext annotations. Also rotate the AWS keys and the LiteLLM DB password, which sat in those annotations.

## Deployment record — 2026-12-15

Deployed from `5ea0631`. It took three fixes found during the rollout, each tested, `agy`-reviewed and committed:

1. `1e38e0e`: the wait for the LiveKit load balancer IP crashed while the IP was still pending. Windows PowerShell 5.1 turns empty native output cast to `[string]` into `$null`. The site was not affected.
2. `1faabe0`: LiveKit crash-looped, because the `livekit` Service makes Kubernetes inject `LIVEKIT_PORT=tcp://…`, which LiveKit reads as its port. Fixed with `enableServiceLinks: false`. The site was not affected.
3. `5ea0631`: the backend failed to start because the quoted `MONGODB_URI` kept its quotes once it came from the Secret instead of dotenv. **The API was down for about 20 minutes** (`/health` returned 503). Service was restored by removing the quotes in the live Secret. The env reader now unquotes like dotenv, and all 56 production keys read identically to `dotenv.parse`.

Verified live after the deploy:
- site 200, `/health` 200, production smoke checks passed
- the backend pod has no env file
- `/rtc` reaches LiveKit
- the backend's keys can create and delete a LiveKit room
- LiveKit advertises the load balancer IP, and TCP 7881 is reachable from the internet
- `Permissions-Policy` allows camera and microphone
- `jobocate-backend-env`, `livekit-keys` and the registry secret carry no plaintext annotation copy

Follow-up on 2026-12-16:
- The AI deploy was rerun with the running images (no AI code change). `jobocate-litellm`, `jobocate-agent-platform` and the sandbox registry Secret no longer carry a plaintext annotation.
- `SMTP_SECURE=false` (port 587 uses STARTTLS) is now live. The backend starts with no email error, and an SMTP login from the production pod succeeds.

Still open:
- The rotation steps above are still owed.
- `SMTP_FROM` is unset, so mail is sent from the Brevo relay login (`…@smtp-brevo.com`). Brevo normally rejects that as a sender. Set `SMTP_FROM` to a sender verified in Brevo, then redeploy.

## Deployment record — 2026-12-24

Deployed from `36787f8`: JOB-177 (Compare Resume may return no suggestions) and `402b14e` (internal accounts keep Pro without a Stripe subscription). Backend and frontend only; the AI services and LiveKit were not changed.

Verified live after the deploy:
- site 200, `/health` 200, production smoke checks passed (the authenticated model-routing and credit checks were skipped because `JOBOCATE_SMOKE_ACCESS_TOKEN` is unset)
- the new backend and frontend pods are running, with no errors in the backend log
- the running backend contains the new review prompt

Rollback state: `.deploy-state/rollback-20261224-111550.json`. The "Still open" items above are unchanged.
