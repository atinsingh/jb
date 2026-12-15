[CmdletBinding()]
param(
  [string]$Domain = 'jobocate.com',
  [string]$DnsZone = 'jobocate.com',
  [string]$DnsRecord = '@',
  [string]$Cluster = 'perfectum-k8s',
  [string]$Registry = 'perfectum',
  [string]$Namespace = 'jobocate-prod',
  [string]$Tag,
  [string]$ProductionEnvFile,
  [string]$RenderDirectory,
  [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$OutputEncoding = New-Object Text.UTF8Encoding($false) # Secret values piped to kubectl must be UTF-8.

$RepoRoot = Split-Path $PSScriptRoot -Parent
if (-not $ProductionEnvFile) { $ProductionEnvFile = Join-Path $RepoRoot '.env.production' }
if (-not $RenderDirectory) { $RenderDirectory = Join-Path $RepoRoot '.deploy-state/rendered' }
$TemplateFile = Join-Path $RepoRoot 'deploy/kubernetes/jobocate.template.yaml'
$LiveKitNetworkTemplate = Join-Path $RepoRoot 'deploy/kubernetes/livekit-network.template.yaml'
$LiveKitTemplate = Join-Path $RepoRoot 'deploy/kubernetes/livekit.template.yaml'

function Assert-Command([string]$Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Required command '$Name' is not installed or is not on PATH."
  }
}

function Read-EnvMap([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "Missing production env file: $Path"
  }
  $result = @{}
  foreach ($line in Get-Content -LiteralPath $Path) {
    if ($line -match '^\s*#' -or $line -match '^\s*$') { continue }
    $match = [regex]::Match($line, '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$')
    if (-not $match.Success) { throw "Invalid env line in ${Path}: $line" }
    $value = $match.Groups[2].Value.Trim()
    # Unquote like dotenv: these values now reach pods via a Secret, not dotenv.
    # shortcut: no \n escape expansion inside double quotes, add it if a value ever needs one.
    if ($value -match '^(["''`])(.*)\1$') { $value = $Matches[2] }
    $result[$match.Groups[1].Value] = $value
  }
  return $result
}

function Assert-RequiredKeys([hashtable]$Values, [string[]]$Keys, [string]$Label) {
  $missing = @($Keys | Where-Object {
    -not $Values.ContainsKey($_) -or [string]::IsNullOrWhiteSpace([string]$Values[$_])
  })
  if ($missing.Count -gt 0) {
    throw "$Label is missing required values: $($missing -join ', ')"
  }
}

function Assert-SafeProductionValues([hashtable]$Values, [string]$Label) {
  foreach ($entry in $Values.GetEnumerator()) {
    if ([string]$entry.Value -match '(?i)(localhost|127\.0\.0\.1|replace-me|your-project-ref|jobocate\.example)') {
      throw "$Label contains a development or placeholder value for $($entry.Key)."
    }
  }
}

function Invoke-Checked([scriptblock]$Command, [string]$Failure) {
  & $Command
  if ($LASTEXITCODE -ne 0) { throw $Failure }
}

function Get-PinnedImage([string]$TaggedImage, [string]$Repository) {
  Invoke-Checked { docker pull $TaggedImage } "Could not pull the published image $TaggedImage." | Out-Host
  $raw = & docker image inspect $TaggedImage --format '{{json .RepoDigests}}'
  if ($LASTEXITCODE -ne 0) { throw "Could not inspect $TaggedImage." }
  $digests = $raw | ConvertFrom-Json
  $match = $digests | Where-Object { $_ -like "$Repository@sha256:*" } | Select-Object -First 1
  if (-not $match -or $match -notmatch '@sha256:[a-f0-9]{64}$') {
    throw "The registry did not return an immutable digest for $TaggedImage."
  }
  return [string]$match
}

function Get-ShortHash([string]$Text) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    return (-join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)) | ForEach-Object { $_.ToString('x2') })).Substring(0, 16)
  } finally { $sha.Dispose() }
}

# Backend pods read these from the jobocate-backend-env Secret; LiveKit keys come from livekit-keys.
function Get-BackendSecretMap {
  $map = @{}
  foreach ($entry in $backendEnv.GetEnumerator()) {
    if ($entry.Key -notin @('LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET')) { $map[$entry.Key] = [string]$entry.Value }
  }
  return $map
}

function Get-BackendEnvHash([hashtable]$LiveKit) {
  $lines = [Collections.Generic.List[string]]::new()
  foreach ($entry in (Get-BackendSecretMap).GetEnumerator()) { $lines.Add("$($entry.Key)=$($entry.Value)") }
  $lines.Add("LIVEKIT_API_KEY=$($LiveKit.LIVEKIT_API_KEY)")
  $lines.Add("LIVEKIT_API_SECRET=$($LiveKit.LIVEKIT_API_SECRET)")
  $sorted = $lines.ToArray()
  [Array]::Sort($sorted, [StringComparer]::Ordinal)
  return (Get-ShortHash ($sorted -join "`n"))
}

# Server-side apply keeps the values out of kubectl.kubernetes.io/last-applied-configuration.
function Remove-LastApplied([string]$Kind, [string]$Name, [string]$Ns) {
  try { & kubectl annotate $Kind $Name -n $Ns 'kubectl.kubernetes.io/last-applied-configuration-' *> $null } catch {}
}

function Apply-SecretFromMap([string]$Name, [hashtable]$Map) {
  # Base64 data (not string data): server-side apply only prunes keys it owns under data.
  $data = @{}
  foreach ($entry in $Map.GetEnumerator()) { $data[$entry.Key] = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$entry.Value)) }
  $secret = @{
    apiVersion = 'v1'
    kind = 'Secret'
    metadata = @{ name = $Name; namespace = $Namespace }
    type = 'Opaque'
    data = $data
  }
  $json = $secret | ConvertTo-Json -Depth 5 -Compress
  $json | & kubectl apply --server-side --force-conflicts --field-manager=jobocate-deploy -f -
  if ($LASTEXITCODE -ne 0) { throw "Could not apply the $Name Secret." }
  Remove-LastApplied 'secret' $Name $Namespace
}

function New-RandomAlphanumeric([int]$Length) {
  $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $builder = New-Object Text.StringBuilder
  $byte = New-Object byte[] 1
  try {
    while ($builder.Length -lt $Length) {
      $rng.GetBytes($byte)
      # 248 = 4 x 62: discarding bytes at or above it keeps every character equally likely.
      if ($byte[0] -lt 248) { [void]$builder.Append($alphabet[$byte[0] % 62]) }
    }
  } finally { $rng.Dispose() }
  return $builder.ToString()
}

function New-LiveKitKeyPair {
  return @{
    LIVEKIT_API_KEY = (New-RandomAlphanumeric 16)
    LIVEKIT_API_SECRET = (New-RandomAlphanumeric 48)
  }
}

# Keeps the keys from .env.production, else the existing livekit-keys Secret, else generates them once.
function Get-LiveKitKeys {
  if ($backendEnv.ContainsKey('LIVEKIT_API_KEY')) {
    return @{ LIVEKIT_API_KEY = $backendEnv.LIVEKIT_API_KEY; LIVEKIT_API_SECRET = $backendEnv.LIVEKIT_API_SECRET }
  }
  $raw = & kubectl get secret livekit-keys -n $Namespace --ignore-not-found -o json
  if ($LASTEXITCODE -ne 0) { throw 'Could not read the livekit-keys Secret.' }
  if ($raw) {
    $secret = ((@($raw)) -join "`n") | ConvertFrom-Json
    $data = @{}
    if ($secret.PSObject.Properties.Name -contains 'data') {
      foreach ($property in $secret.data.PSObject.Properties) { $data[$property.Name] = $property.Value }
    }
    if ($data.ContainsKey('LIVEKIT_API_KEY') -and $data.ContainsKey('LIVEKIT_API_SECRET')) {
      return @{
        LIVEKIT_API_KEY = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($data.LIVEKIT_API_KEY))
        LIVEKIT_API_SECRET = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($data.LIVEKIT_API_SECRET))
      }
    }
  }
  return (New-LiveKitKeyPair)
}

function Render-Manifest(
  [string]$FrontendImage,
  [string]$BackendImage,
  [hashtable]$LiveKit
) {
  $text = Get-Content -LiteralPath $TemplateFile -Raw
  $replacements = @{
    '__NAMESPACE__' = $Namespace
    '__REGISTRY__' = $Registry
    '__HOST__' = $Domain
    '__FRONTEND_IMAGE__' = $FrontendImage
    '__BACKEND_IMAGE__' = $BackendImage
    '__BACKEND_ENV_HASH__' = (Get-BackendEnvHash $LiveKit)
  }
  foreach ($entry in $replacements.GetEnumerator()) {
    $text = $text.Replace([string]$entry.Key, [string]$entry.Value)
  }
  if ($text -match '__[A-Z_]+__') { throw 'The rendered manifest still contains template tokens.' }
  New-Item -ItemType Directory -Path $RenderDirectory -Force | Out-Null
  $path = Join-Path $RenderDirectory 'jobocate.yaml'
  [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false)))
  return $path
}

function Write-RenderedTemplate([string]$TemplatePath, [hashtable]$Replacements, [string]$OutputPath) {
  $text = Get-Content -LiteralPath $TemplatePath -Raw
  foreach ($entry in $Replacements.GetEnumerator()) {
    $text = $text.Replace([string]$entry.Key, [string]$entry.Value)
  }
  if ($text -match '__[A-Z_]+__') { throw "The rendered $(Split-Path $TemplatePath -Leaf) still contains template tokens." }
  [IO.File]::WriteAllText($OutputPath, $text, (New-Object Text.UTF8Encoding($false)))
  return $OutputPath
}

function Render-LiveKitNetwork {
  New-Item -ItemType Directory -Path $RenderDirectory -Force | Out-Null
  return Write-RenderedTemplate $LiveKitNetworkTemplate @{ '__NAMESPACE__' = $Namespace } (Join-Path $RenderDirectory 'livekit-network.yaml')
}

# Holds no secret: the keys reach LiveKit through the livekit-keys Secret (LIVEKIT_KEYS env).
function Render-LiveKit([string]$NodeIp, [hashtable]$LiveKit) {
  New-Item -ItemType Directory -Path $RenderDirectory -Force | Out-Null
  $replacements = @{
    '__NAMESPACE__' = $Namespace
    '__LIVEKIT_NODE_IP__' = $NodeIp
    '__LIVEKIT_CONFIG_HASH__' = (Get-ShortHash "$($LiveKit.LIVEKIT_API_KEY):$($LiveKit.LIVEKIT_API_SECRET):$NodeIp")
  }
  return Write-RenderedTemplate $LiveKitTemplate $replacements (Join-Path $RenderDirectory 'livekit.yaml')
}

function Wait-LiveKitMediaIp {
  $deadline = (Get-Date).AddMinutes(10)
  while ((Get-Date) -lt $deadline) {
    $raw = & kubectl get service livekit-media -n $Namespace -o 'jsonpath={.status.loadBalancer.ingress[*].ip}'
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the LiveKit media service.' }
    $ip = "$raw".Trim() # PS 5.1: [string] of empty native output is $null, interpolation gives ""
    if ($ip -match '^\d{1,3}(?:\.\d{1,3}){3}$') { return $ip }
    Start-Sleep -Seconds 10
  }
  throw 'The LiveKit media load balancer did not receive a public IPv4 address within 10 minutes.'
}

function Ensure-DomainDnsSolver {
  $issuer = & kubectl get clusterissuer letsencrypt-prod -o json | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the certificate issuer.' }
  $solvers = @($issuer.spec.acme.solvers)
  $dnsSolvers = @($solvers | Where-Object { $_.PSObject.Properties.Name -contains 'dns01' })
  if ($dnsSolvers | Where-Object { $_.selector.dnsNames -contains $Domain }) { return }
  $digitalOcean = $dnsSolvers | Where-Object { $_.dns01.PSObject.Properties.Name -contains 'digitalocean' } | Select-Object -First 1
  if (-not $digitalOcean) { return } # Keep the issuer's existing HTTP validation when no DNS credential is configured.
  $rule = @{ dns01 = $digitalOcean.dns01; selector = @{ dnsNames = @($Domain) } }
  $patch = @{ spec = @{ acme = @{ solvers = @($rule) + $solvers } } } | ConvertTo-Json -Depth 20
  $patchFile = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($patchFile, $patch, (New-Object Text.UTF8Encoding($false)))
    & kubectl patch clusterissuer letsencrypt-prod --type=merge --patch-file $patchFile
    if ($LASTEXITCODE -ne 0) { throw 'Could not configure domain DNS validation.' }
  } finally { Remove-Item -LiteralPath $patchFile -Force -ErrorAction SilentlyContinue }
}

if ($Domain -notmatch '^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$') { throw 'Domain is invalid.' }
if ($DnsZone -notmatch '^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$') { throw 'DnsZone is invalid.' }
if ($DnsRecord -ne '@' -and $DnsRecord -notmatch '^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$') { throw 'DnsRecord is invalid.' }
$dnsHost = if ($DnsRecord -eq '@') { $DnsZone } else { "$DnsRecord.$DnsZone" }
if ($dnsHost -ne $Domain) { throw 'DnsRecord and DnsZone must form Domain.' }
if ($Namespace -notmatch '^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$') { throw 'Namespace is invalid.' }
if ($Registry -notmatch '^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$') { throw 'Registry is invalid.' }

$productionEnv = Read-EnvMap $ProductionEnvFile
$frontendEnv = @{}
$backendEnv = @{}
foreach ($entry in $productionEnv.GetEnumerator()) {
  if ($entry.Key -like 'NEXT_PUBLIC_*') { $frontendEnv[$entry.Key] = $entry.Value }
  else { $backendEnv[$entry.Key] = $entry.Value }
}
$frontendKeys = @('NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY')
$backendKeys = @(
  'NODE_ENV', 'PORT', 'MONGODB_URI', 'SUPABASE_URL', 'SUPABASE_JWKS_URL',
  'SUPABASE_SERVICE_ROLE_KEY', 'FRONTEND_URL', 'RESUME_SHARE_SECRET',
  'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'SMTP_HOST', 'SMTP_USER',
  'SMTP_PASSWORD', 'LITELLM_BASE_URL', 'LITELLM_MASTER_KEY',
  'RESUME_SANDBOX_DRIVER', 'AGENT_PLATFORM_URL', 'AGENT_PLATFORM_API_KEY',
  'DEFAULT_AUTOMATIC_MODEL_ALIAS', 'CANDIDATE_ATS_MAX_REVIEW_TURNS', 'STORAGE_DRIVER', 'S3_BUCKET', 'S3_REGION',
  'S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'
)
Assert-RequiredKeys $frontendEnv $frontendKeys 'Frontend production env'
Assert-RequiredKeys $backendEnv $backendKeys 'Backend production env'

$privateFrontendKeys = @($frontendEnv.Keys | Where-Object { $_ -notlike 'NEXT_PUBLIC_*' })
if ($privateFrontendKeys.Count -gt 0) {
  throw "Frontend production env may contain public NEXT_PUBLIC_* values only: $($privateFrontendKeys -join ', ')"
}
if (@($backendEnv.Keys | Where-Object { $_ -like 'NEXT_PUBLIC_*' }).Count -gt 0) {
  throw 'Backend production env must not duplicate browser-facing NEXT_PUBLIC_* values.'
}
if ($backendEnv.NODE_ENV -ne 'production') { throw 'Backend NODE_ENV must be production.' }
if ($backendEnv.CANDIDATE_ATS_MAX_REVIEW_TURNS -notmatch '^[1-5]$') {
  throw 'CANDIDATE_ATS_MAX_REVIEW_TURNS must be an integer from 1 to 5.'
}
if ($backendEnv.RESUME_SANDBOX_DRIVER -ne 'agent-platform') {
  throw 'Kubernetes deployment requires RESUME_SANDBOX_DRIVER=agent-platform; DOKS nodes do not expose a Docker daemon to the backend pod.'
}
if ($backendEnv.STORAGE_DRIVER -ne 's3') {
  throw 'Kubernetes deployment requires STORAGE_DRIVER=s3 for the Supabase bucket; pod-local uploads are not persistent.'
}
if ($frontendEnv.NEXT_PUBLIC_API_URL.TrimEnd('/') -ne "https://$Domain") {
  throw "NEXT_PUBLIC_API_URL must be https://$Domain; frontend calls already add /api."
}
if ($backendEnv.FRONTEND_URL.TrimEnd('/') -ne "https://$Domain") {
  throw "FRONTEND_URL must be https://$Domain."
}
if (-not $backendEnv.ContainsKey('LIVEKIT_URL')) { $backendEnv['LIVEKIT_URL'] = "wss://$Domain" }
if ($backendEnv.LIVEKIT_URL.TrimEnd('/') -ne "wss://$Domain") {
  throw "LIVEKIT_URL must be wss://$Domain; the browser reaches LiveKit signalling through /rtc on this host."
}
$hasLiveKitKey = $backendEnv.ContainsKey('LIVEKIT_API_KEY')
$hasLiveKitSecret = $backendEnv.ContainsKey('LIVEKIT_API_SECRET')
if ($hasLiveKitKey -ne $hasLiveKitSecret) {
  throw 'Set both LIVEKIT_API_KEY and LIVEKIT_API_SECRET, or neither (the deploy then keeps or generates them).'
}
if ($hasLiveKitKey -and $backendEnv.LIVEKIT_API_KEY -notmatch '^[A-Za-z0-9]{8,64}$') {
  throw 'LIVEKIT_API_KEY must be 8 to 64 letters or digits.'
}
if ($hasLiveKitSecret -and $backendEnv.LIVEKIT_API_SECRET -notmatch '^[A-Za-z0-9]{32,128}$') {
  throw 'LIVEKIT_API_SECRET must be 32 to 128 letters or digits.'
}
if (-not $ValidateOnly) {
  Assert-SafeProductionValues $frontendEnv 'Frontend production env'
  Assert-SafeProductionValues $backendEnv 'Backend production env'
}

$frontendRepository = "registry.digitalocean.com/$Registry/jobocate-frontend"
$backendRepository = "registry.digitalocean.com/$Registry/jobocate-backend"

if ($ValidateOnly) {
  Assert-Command 'kubectl'
  $frontendImage = "$frontendRepository@sha256:$('a' * 64)"
  $backendImage = "$backendRepository@sha256:$('b' * 64)"
  $liveKit = New-LiveKitKeyPair # Throwaway keys, in memory only.
  $manifest = Render-Manifest $frontendImage $backendImage $liveKit
  Invoke-Checked { kubectl apply --dry-run=client -f $manifest } 'Rendered Kubernetes manifest failed client validation.'
  $liveKitNetworkManifest = Render-LiveKitNetwork
  Invoke-Checked { kubectl apply --dry-run=client -f $liveKitNetworkManifest } 'Rendered LiveKit network manifest failed client validation.'
  $liveKitManifest = Render-LiveKit '203.0.113.10' $liveKit
  Invoke-Checked { kubectl apply --dry-run=client -f $liveKitManifest } 'Rendered LiveKit manifest failed client validation.'
  Write-Host "Deployment contract is valid: $manifest" -ForegroundColor Green
  exit 0
}

foreach ($tool in @('docker', 'doctl', 'kubectl', 'git')) { Assert-Command $tool }
if (-not $Tag) {
  $Tag = (& git -C $RepoRoot rev-parse --short=12 HEAD).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Could not derive the image tag from Git.' }
}
if ($Tag -eq 'latest' -or $Tag -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
  throw 'Tag must be an immutable, Docker-compatible value and cannot be latest.'
}

$frontendTagged = "${frontendRepository}:$Tag"
$backendTagged = "${backendRepository}:$Tag"

Write-Host 'Authenticating Docker with DigitalOcean Container Registry...' -ForegroundColor Cyan
if (-not $env:DOCKER_CONFIG) {
  $env:DOCKER_CONFIG = Join-Path $RepoRoot '.deploy-state/docker-config'
  New-Item -ItemType Directory -Path $env:DOCKER_CONFIG -Force | Out-Null
}
Invoke-Checked { doctl registry login --expiry-seconds 1800 } 'DigitalOcean registry login failed.'

$preparedFrontendEnv = Join-Path $RepoRoot 'frontend/.env.production'
& (Join-Path $PSScriptRoot 'prepare-production-env.ps1') -SourceFile $ProductionEnvFile -FrontendOutput $preparedFrontendEnv
try {
  Write-Host "Building immutable frontend image $frontendTagged" -ForegroundColor Cyan
  Invoke-Checked { docker build --pull --file (Join-Path $RepoRoot 'frontend/Dockerfile') --tag $frontendTagged (Join-Path $RepoRoot 'frontend') } 'Frontend image build failed.'
  Write-Host "Building immutable backend image $backendTagged" -ForegroundColor Cyan
  Invoke-Checked { docker build --pull --file (Join-Path $RepoRoot 'backend/Dockerfile') --tag $backendTagged $RepoRoot } 'Backend image build failed.'
  $runtimeCheck = "const fs=require('fs');fs.accessSync('logs',fs.constants.W_OK);fs.accessSync('config/stripe-catalog.yaml',fs.constants.R_OK);const {AiBudgetPolicyService}=require('./dist/src/ai-budget/ai-budget-policy.service');new AiBudgetPolicyService();console.log('Backend runtime permissions and policies: OK');"
  Invoke-Checked { docker run --rm --entrypoint node $backendTagged -e $runtimeCheck } 'Backend runtime permission or policy validation failed.'
} finally {
  Remove-Item -LiteralPath $preparedFrontendEnv -Force -ErrorAction SilentlyContinue
}

Invoke-Checked { docker push $frontendTagged } 'Frontend image push failed.'
Invoke-Checked { docker push $backendTagged } 'Backend image push failed.'
$frontendImage = Get-PinnedImage $frontendTagged $frontendRepository
$backendImage = Get-PinnedImage $backendTagged $backendRepository

Write-Host "Loading kubeconfig for $Cluster..." -ForegroundColor Cyan
Invoke-Checked { doctl kubernetes cluster kubeconfig save $Cluster --expiry-seconds 3600 } 'Could not load the DOKS kubeconfig.'
Invoke-Checked { kubectl get ingressclass nginx } 'The nginx ingress class is not installed.'
Invoke-Checked { kubectl get clusterissuer letsencrypt-prod } 'The letsencrypt-prod ClusterIssuer is not installed.'
Ensure-DomainDnsSolver

$ingressIp = (& kubectl get service ingress-nginx-controller -n ingress-nginx -o 'jsonpath={.status.loadBalancer.ingress[0].ip}').Trim()
if ($LASTEXITCODE -ne 0 -or $ingressIp -notmatch '^\d{1,3}(?:\.\d{1,3}){3}$') {
  throw 'Could not resolve the nginx ingress public IP.'
}
$dnsRows = & doctl compute domain records list $DnsZone -o json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw "Could not read DNS records for $DnsZone." }
$dns = $dnsRows | Where-Object { $_.type -eq 'A' -and $_.name -eq $DnsRecord } | Select-Object -First 1
if (-not $dns) {
  Invoke-Checked { doctl compute domain records create $DnsZone --record-type A --record-name $DnsRecord --record-data $ingressIp --record-ttl 300 } "Could not create DNS for $Domain."
} elseif ($dns.data -ne $ingressIp) {
  Invoke-Checked { doctl compute domain records update $DnsZone --record-id $dns.id --record-type A --record-name $DnsRecord --record-data $ingressIp --record-ttl 300 } "Could not update DNS for $Domain."
}

$existingNamespace = & kubectl get namespace $Namespace --ignore-not-found -o name
if ($LASTEXITCODE -ne 0) { throw "Could not check namespace $Namespace." }
if (-not $existingNamespace) {
  Invoke-Checked { kubectl create namespace $Namespace } "Could not create namespace $Namespace."
}

$secretYaml = & doctl registry kubernetes-manifest $Registry --namespace $Namespace --name "registry-$Registry"
if ($LASTEXITCODE -ne 0) { throw 'Could not create the DOCR image-pull manifest.' }
# Piped on stdin: no temp file on disk.
$secretYaml | & kubectl apply --server-side --force-conflicts --field-manager=jobocate-deploy -f -
if ($LASTEXITCODE -ne 0) { throw 'Could not install the DOCR image-pull secret.' }
Remove-LastApplied 'secret' "registry-$Registry" $Namespace

Apply-SecretFromMap 'jobocate-backend-env' (Get-BackendSecretMap)
$liveKit = Get-LiveKitKeys
Apply-SecretFromMap 'livekit-keys' @{
  LIVEKIT_API_KEY = $liveKit.LIVEKIT_API_KEY
  LIVEKIT_API_SECRET = $liveKit.LIVEKIT_API_SECRET
  LIVEKIT_KEYS = "$($liveKit.LIVEKIT_API_KEY): $($liveKit.LIVEKIT_API_SECRET)"
}

function Get-CurrentImage([string]$Deployment, [string]$Container) {
  $value = & kubectl get deployment $Deployment -n $Namespace --ignore-not-found -o "jsonpath={.spec.template.spec.containers[?(@.name=='$Container')].image}"
  if ($LASTEXITCODE -ne 0) { throw "Could not inspect deployment $Deployment." }
  if (-not $value) { return $null }
  return ([string]$value).Trim()
}

$previousFrontend = Get-CurrentImage 'jobocate-frontend' 'frontend'
$previousBackend = Get-CurrentImage 'jobocate-backend' 'backend'
$pinnedImagePattern = '^registry\.digitalocean\.com/[a-z0-9-]+/[a-z0-9-]+@sha256:[a-f0-9]{64}$'
$stateFile = $null
if ($previousFrontend -match $pinnedImagePattern -and $previousBackend -match $pinnedImagePattern) {
  New-Item -ItemType Directory -Path (Join-Path $RepoRoot '.deploy-state') -Force | Out-Null
  $stateFile = Join-Path $RepoRoot ('.deploy-state/rollback-{0}.json' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
  [ordered]@{
    cluster = $Cluster
    namespace = $Namespace
    frontendImage = $previousFrontend
    backendImage = $previousBackend
    deployedFrontendImage = $frontendImage
    deployedBackendImage = $backendImage
    capturedAt = (Get-Date).ToUniversalTime().ToString('o')
  } | ConvertTo-Json | Set-Content -LiteralPath $stateFile -Encoding UTF8
} else {
  Write-Warning 'No complete digest-pinned Jobocate release exists yet; this first deployment has no previous release to restore.'
}

$liveKitNetworkManifest = Render-LiveKitNetwork
Invoke-Checked { kubectl apply -f $liveKitNetworkManifest } 'Could not apply the LiveKit network services.'
$liveKitNodeIp = Wait-LiveKitMediaIp
$liveKitManifest = Render-LiveKit $liveKitNodeIp $liveKit
Invoke-Checked { kubectl apply -f $liveKitManifest } 'Could not apply the LiveKit server.'
Invoke-Checked { kubectl rollout status deployment/livekit -n $Namespace --timeout=5m } 'LiveKit rollout did not become ready.'

$manifest = Render-Manifest $frontendImage $backendImage $liveKit
Invoke-Checked { kubectl apply -f $manifest } 'Kubernetes apply failed.'
Invoke-Checked { kubectl rollout status deployment/jobocate-backend -n $Namespace --timeout=10m } 'Backend rollout did not become ready.'
Invoke-Checked { kubectl rollout status deployment/jobocate-frontend -n $Namespace --timeout=10m } 'Frontend rollout did not become ready.'

foreach ($seed in @('seed.js', 'seed-harness-aliases.js', 'seed-resume-templates.js')) {
  Invoke-Checked { kubectl exec deployment/jobocate-backend -n $Namespace -- node "dist/src/scripts/$seed" } "Required catalogue seed failed: $seed"
}

& (Join-Path $PSScriptRoot 'smoke-production.ps1') -FrontendUrl "https://$Domain" -ApiUrl "https://$Domain"
if ($LASTEXITCODE -ne 0) { throw 'Production smoke checks failed.' }

Write-Host "Deployment completed with digest-pinned images." -ForegroundColor Green
if ($stateFile) { Write-Host "Rollback state: $stateFile" }
