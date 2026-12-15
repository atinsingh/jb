const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = resolve(__dirname, '..');

const baseProductionEnv = [
  'NEXT_PUBLIC_API_URL=https://jobocate.com',
  'NEXT_PUBLIC_SUPABASE_URL=https://project.supabase.co',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY=public-anon-key',
  'NODE_ENV=production',
  'PORT=8000',
  'MONGODB_URI=mongodb+srv://user:pass@db.example/jobocate',
  'SUPABASE_URL=https://project.supabase.co',
  'SUPABASE_JWKS_URL=https://project.supabase.co/auth/v1/.well-known/jwks.json',
  'SUPABASE_SERVICE_ROLE_KEY=server-only-key',
  'FRONTEND_URL=https://jobocate.com',
  'RESUME_SHARE_SECRET=resume-secret',
  'STRIPE_SECRET_KEY=sk_test_example',
  'STRIPE_WEBHOOK_SECRET=whsec_example',
  'SMTP_HOST=smtp.example.test',
  'SMTP_USER=mailer',
  'SMTP_PASSWORD=mail-secret',
  'LITELLM_BASE_URL=https://litellm.example.test',
  'LITELLM_MASTER_KEY=sk-litellm-example',
  'RESUME_SANDBOX_DRIVER=agent-platform',
  'AGENT_PLATFORM_URL=https://agents.example.test',
  'AGENT_PLATFORM_API_KEY=agent-secret',
  'DEFAULT_AUTOMATIC_MODEL_ALIAS=anthropic/claude-sonnet-4-6/low',
  'CANDIDATE_ATS_MAX_REVIEW_TURNS=3',
  'STORAGE_DRIVER=s3',
  'S3_BUCKET=jobocate',
  'S3_REGION=us-east-1',
  'S3_ENDPOINT=https://project.storage.supabase.co/storage/v1/s3',
  'S3_ACCESS_KEY_ID=s3-access',
  'S3_SECRET_ACCESS_KEY=s3-secret',
];

const secretValues = [
  'server-only-key', 'sk_test_example', 'whsec_example', 'mail-secret',
  'sk-litellm-example', 'agent-secret', 's3-secret', 'pass@db.example',
];

function validateProductionEnv(directory, lines) {
  mkdirSync(directory, { recursive: true });
  const envFile = join(directory, 'production.env');
  writeFileSync(envFile, lines.join('\n'));
  return spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'deploy-production.ps1'),
      '-ValidateOnly', '-ProductionEnvFile', envFile, '-RenderDirectory', join(directory, 'rendered')],
    { cwd: root, encoding: 'utf8' },
  );
}

test('domain TLS uses the existing DigitalOcean DNS solver without changing other domain rules', () => {
  const script = readFileSync(join(root, 'scripts/deploy-production.ps1'), 'utf8');
  const helper = script.match(/function Ensure-DomainDnsSolver\s*\{[\s\S]*?\n\}/)?.[0];
  assert.ok(helper, 'Deployment must configure DNS validation for the new domain');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', `
    $ErrorActionPreference = 'Stop'
    $Domain = 'jobocate.com'
    $global:patchCount = 0
    $global:issuer = @{spec=@{acme=@{solvers=@(
      @{selector=@{dnsNames=@('pragra.io')};dns01=@{digitalocean=@{tokenSecretRef=@{name='digitalocean-dns-token';key='access-token'}}}},
      @{http01=@{ingress=@{class='nginx'}}}
    )}}}
    function kubectl {
      $global:LASTEXITCODE = 0
      if ($args[0] -eq 'get') { $global:issuer | ConvertTo-Json -Depth 20; return }
      $path = $args[[Array]::IndexOf($args, '--patch-file') + 1]
      $patch = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
      $rules = @($patch.spec.acme.solvers)
      if ($rules.Count -ne 3 -or $rules[0].selector.dnsNames[0] -ne $Domain) { throw 'Wrong DNS validation host' }
      if ($rules[0].dns01.digitalocean.tokenSecretRef.name -ne 'digitalocean-dns-token') { throw 'Must reuse the existing DNS credentials' }
      if ($rules[1].selector.dnsNames[0] -ne 'pragra.io' -or $rules[2].http01.ingress.class -ne 'nginx') { throw 'Changed another domain rule' }
      $global:issuer.spec.acme.solvers = $rules
      $global:patchCount++
    }
    ${helper}
    Ensure-DomainDnsSolver
    Ensure-DomainDnsSolver
    if ($global:patchCount -ne 1) { throw 'DNS solver configuration must be idempotent' }
  `], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('Windows PowerShell keeps pull output out of image digests and handles first deployment', () => {
  const script = readFileSync(join(root, 'scripts/deploy-production.ps1'), 'utf8');
  const checked = script.slice(script.indexOf('function Invoke-Checked'), script.indexOf('function Render-Manifest'));
  const current = script.slice(script.indexOf('function Get-CurrentImage'), script.indexOf('$previousFrontend ='));
  const digest = `registry.digitalocean.com/perfectum/jobocate-frontend@sha256:${'e'.repeat(64)}`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', `
    $ErrorActionPreference = 'Stop'
    $Namespace = 'jobocate-prod'
    function docker {
      $global:LASTEXITCODE = 0
      if ($args[0] -eq 'pull') { Write-Output 'Pulling image progress'; return }
      Write-Output '["${digest}","registry.digitalocean.com/other/image@sha256:${'f'.repeat(64)}"]'
    }
    function kubectl { $global:LASTEXITCODE = 0 }
    ${checked}
    ${current}
    $image = Get-PinnedImage 'tagged-image' 'registry.digitalocean.com/perfectum/jobocate-frontend'
    if ($image -ne '${digest}') { throw 'Pull output polluted the digest' }
    if ($null -ne (Get-CurrentImage 'jobocate-frontend' 'frontend')) { throw 'First deployment must have no prior image' }
  `], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('production deployment defaults to apex jobocate.com with same-origin API routing and digest-pinned images', () => {
  const temp = mkdtempSync(join(tmpdir(), 'jobocate-deploy-'));
  const productionEnv = join(temp, 'production.env');
  const frontendEnv = join(temp, 'prepared-frontend.env');
  const backendEnv = join(temp, 'prepared-backend.env');
  const renderDir = join(temp, 'rendered');

  writeFileSync(productionEnv, [...baseProductionEnv, ''].join('\n'));

  try {
    const prepared = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(root, 'scripts', 'prepare-production-env.ps1'),
        '-SourceFile',
        productionEnv,
        '-FrontendOutput',
        frontendEnv,
        '-BackendOutput',
        backendEnv,
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(prepared.status, 0, `${prepared.stdout}\n${prepared.stderr}`);
    assert.match(readFileSync(frontendEnv, 'utf8'), /^NEXT_PUBLIC_API_URL=/m);
    assert.doesNotMatch(readFileSync(frontendEnv, 'utf8'), /MONGODB_URI/);
    assert.match(readFileSync(backendEnv, 'utf8'), /^MONGODB_URI=/m);
    assert.doesNotMatch(readFileSync(backendEnv, 'utf8'), /NEXT_PUBLIC_/);

    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(root, 'scripts', 'deploy-production.ps1'),
        '-ValidateOnly',
        '-ProductionEnvFile',
        productionEnv,
        '-RenderDirectory',
        renderDir,
      ],
      { cwd: root, encoding: 'utf8' },
    );

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const manifest = readFileSync(join(renderDir, 'jobocate.yaml'), 'utf8');
    assert.match(manifest, /kind: Namespace/);
    assert.match(manifest, /kind: Ingress/);
    assert.match(manifest, /host: jobocate\.com/);
    assert.match(manifest, /path: \/api\s/);
    assert.match(manifest, /name: FRONTEND_URL\s+value: https:\/\/jobocate\.com/);
    assert.doesNotMatch(manifest, /jobocate\.pragra\.io/);
    assert.match(manifest, /readinessProbe:/);
    assert.match(manifest, /livenessProbe:/);
    assert.match(manifest, /resources:/);
    assert.match(manifest, /imagePullSecrets:/);
    assert.match(manifest, /@sha256:[a-f0-9]{64}/);
    assert.doesNotMatch(manifest, /kind: PersistentVolumeClaim/);
    assert.doesNotMatch(manifest, /mountPath: \/app\/uploads/);
    assert.doesNotMatch(manifest, /- name: uploads/);
    assert.match(manifest, /secretRef:\s*\n\s*name: jobocate-backend-env/);
    assert.match(manifest, /secretRef:\s*\n\s*name: livekit-keys/);
    assert.match(manifest, /jobocate\.com\/env-hash: "[a-f0-9]{16}"/);

    const livekit = readFileSync(join(renderDir, 'livekit.yaml'), 'utf8');
    assert.match(livekit, /kind: ConfigMap/);
    assert.match(livekit, /LIVEKIT_KEYS/);
    // The `livekit` Service would inject LIVEKIT_PORT=tcp://..., which livekit-server parses as its port and crashes.
    assert.match(livekit, /enableServiceLinks: false/);
    assert.match(livekit, /secretKeyRef/);
    assert.doesNotMatch(livekit, /^\s*keys:/m);
    assert.doesNotMatch(livekit, /kind: Secret/);
    for (const file of readdirSync(renderDir)) {
      const text = readFileSync(join(renderDir, file), 'utf8');
      for (const value of secretValues) assert.doesNotMatch(text, new RegExp(value), `${file} contains a secret value`);
    }

    const kubectl = spawnSync(
      'kubectl',
      ['apply', '--dry-run=client', '-f', join(renderDir, 'jobocate.yaml')],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(kubectl.status, 0, `${kubectl.stdout}\n${kubectl.stderr}`);

    const stateFile = join(temp, 'rollback.json');
    writeFileSync(
      stateFile,
      JSON.stringify({
        cluster: 'perfectum-k8s',
        namespace: 'jobocate-prod',
        frontendImage: `registry.digitalocean.com/perfectum/jobocate-frontend@sha256:${'c'.repeat(64)}`,
        backendImage: `registry.digitalocean.com/perfectum/jobocate-backend@sha256:${'d'.repeat(64)}`,
      }),
    );
    const rollback = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(root, 'scripts', 'rollback-production.ps1'),
        '-ValidateOnly',
        '-StateFile',
        stateFile,
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(rollback.status, 0, `${rollback.stdout}\n${rollback.stderr}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('combined production template contains both public and server values', () => {
  const text = readFileSync(
    join(root, '.env.production.example'),
    'utf8',
  );
  const keys = text
    .split(/\r?\n/)
    .map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1])
    .filter(Boolean);
  assert.ok(keys.length > 0);
  assert.ok(keys.some((key) => key.startsWith('NEXT_PUBLIC_')));
  assert.ok(keys.some((key) => !key.startsWith('NEXT_PUBLIC_')));
});

test('production preflight rejects missing Compare retry configuration', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jobocate-preflight-'));
  try {
    const envFile = join(directory, 'production.env');
    const template = readFileSync(join(root, '.env.production.example'), 'utf8')
      .replace(/^CANDIDATE_ATS_MAX_REVIEW_TURNS=.*\r?\n/m, '')
      .replace(/^NEXT_PUBLIC_API_URL=.*$/m, 'NEXT_PUBLIC_API_URL=https://jobocate.com')
      .replace(/^FRONTEND_URL=.*$/m, 'FRONTEND_URL=https://jobocate.com');
    writeFileSync(envFile, template);
    const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts/deploy-production.ps1'), '-ValidateOnly', '-ProductionEnvFile', envFile, '-RenderDirectory', join(directory, 'rendered')], {cwd:root,encoding:'utf8'});
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /CANDIDATE_ATS_MAX_REVIEW_TURNS/);
  } finally { rmSync(directory, {recursive:true,force:true}); }
});

test('backend production template uses the Supabase S3 bucket', () => {
  const text = readFileSync(
    join(root, '.env.production.example'),
    'utf8',
  );
  assert.match(text, /^STORAGE_DRIVER=s3$/m);
  for (const key of [
    'S3_BUCKET',
    'S3_REGION',
    'S3_ENDPOINT',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
  ]) {
    assert.match(text, new RegExp(`^${key}=.+$`, 'm'));
  }
});

test('AI deploy does not need the Anthropic key, because no offered model uses it', () => {
  const script = readFileSync(join(root, 'scripts/deploy-ai-production.cjs'), 'utf8');
  assert.match(script, /\.\.\.\(values\.ANTHROPIC_API_KEY\?\['ANTHROPIC_API_KEY'\]:\[\]\)/);
  assert.doesNotMatch(readFileSync(join(root, '.env.production.example'), 'utf8'), /^ANTHROPIC_API_KEY=/m);
});

test('AI manifest pre-pulls the pinned sandbox image on every node outside the sandbox quota (JOB-161)', () => {
  const manifest = readFileSync(join(root, 'deploy/kubernetes/ai.template.yaml'), 'utf8');
  const docs = manifest.split(/^---$/m);
  const prepull = docs.find((doc) => /^kind: DaemonSet$/m.test(doc) && /__SANDBOX_IMAGE__/.test(doc));
  assert.ok(prepull, 'a DaemonSet pulls __SANDBOX_IMAGE__ onto each node');
  // The sandbox namespace quota allows 6 pods; one pre-pull pod per node must not consume it.
  assert.match(prepull, /^  namespace: __NAMESPACE__$/m);
  assert.doesNotMatch(prepull, /namespace: __NAMESPACE__-sandboxes/);
  assert.match(prepull, /initContainers:[\s\S]*image: __SANDBOX_IMAGE__/);
  assert.match(prepull, /imagePullSecrets: \[\{name: registry-__REGISTRY__\}\]/);
  assert.match(prepull, /runAsNonRoot: true/);

  const script = readFileSync(join(root, 'scripts/deploy-ai-production.cjs'), 'utf8');
  assert.match(script, /'__SANDBOX_IMAGE__':\s*sandboxImage/, 'the deploy script renders the pinned sandbox digest');
  const waits = script.indexOf("'daemonset/jobocate-sandbox-image-prepull'");
  const cutover = script.indexOf("secret('jobocate-agent-platform'");
  assert.ok(waits > 0 && waits < cutover, 'the pre-pull finishes before the gateway is pointed at the new sandbox image');
});

test('backend secrets stay out of the image and secrets are applied server-side', () => {
  const dockerfile = readFileSync(join(root, 'backend/Dockerfile'), 'utf8');
  const dockerignore = readFileSync(join(root, '.dockerignore'), 'utf8');
  const deployScript = readFileSync(join(root, 'scripts/deploy-production.ps1'), 'utf8');
  const aiScript = readFileSync(join(root, 'scripts/deploy-ai-production.cjs'), 'utf8');
  assert.doesNotMatch(dockerfile, /\.env\.production/);
  assert.doesNotMatch(dockerignore, /!backend\/\.env\.production/);
  assert.doesNotMatch(deployScript, /kubectl apply -f \$secretFile/);
  assert.match(deployScript, /--server-side/);
  assert.match(aiScript, /--server-side/);
  // stringData is not tracked by server-side apply, so a key removed from .env.production would linger.
  assert.doesNotMatch(deployScript, /stringData/);
  assert.doesNotMatch(aiScript, /stringData/);
  assert.match(aiScript, /last-applied-configuration-/);
});

test('LiveKit keys are either both set or both left to the deploy', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jobocate-livekit-'));
  try {
    const onlyKey = validateProductionEnv(join(directory, 'only-key'), [...baseProductionEnv, 'LIVEKIT_API_KEY=abcdefgh12345678']);
    assert.notEqual(onlyKey.status, 0);
    assert.match(onlyKey.stdout + onlyKey.stderr, /Set both LIVEKIT_API_KEY and LIVEKIT_API_SECRET/);

    const wrongUrl = validateProductionEnv(join(directory, 'wrong-url'), [...baseProductionEnv, 'LIVEKIT_URL=wss://example.com']);
    assert.notEqual(wrongUrl.status, 0);
    assert.match(wrongUrl.stdout + wrongUrl.stderr, /LIVEKIT_URL must be wss:\/\/jobocate\.com/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('deploy env reader unquotes values like dotenv, so Secrets match what the backend used to read', () => {
  const temp = mkdtempSync(join(tmpdir(), 'jobocate-envmap-'));
  const envFile = join(temp, 'quoted.env');
  writeFileSync(envFile, ['A="mongodb+srv://u:p@h/db"', "B='single'", 'C=plain', 'D="keeps \'inner\' quotes"', 'E="unbalanced', ''].join('\n'));
  try {
    const script = [
      '$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:DEPLOY_SCRIPT, [ref]$null, [ref]$null)',
      "$fn = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Read-EnvMap' }, $true) | Select-Object -First 1",
      '. ([scriptblock]::Create($fn.Extent.Text))',
      '$m = Read-EnvMap $env:ENV_FILE',
      "'A','B','C','D','E' | ForEach-Object { '{0}|{1}' -f $_, $m[$_] }",
    ].join('; ');
    // Paths travel by env so spaces or metacharacters in them cannot break the -Command string.
    const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      env: { ...process.env, DEPLOY_SCRIPT: join(root, 'scripts', 'deploy-production.ps1'), ENV_FILE: envFile },
    });
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trim().split(/\r?\n/);
    assert.deepEqual(lines, ['A|mongodb+srv://u:p@h/db', 'B|single', 'C|plain', "D|keeps 'inner' quotes", 'E|"unbalanced']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
