# Deploys all Kibo Edge Functions to the linked Supabase project (Windows/PowerShell).
#
# The bash snippets in docs/STRIPE_SETUP.md use backslash line-continuations that
# do NOT work in PowerShell; this script is the Windows-safe equivalent for the
# DEPLOY step. Set secrets first with `supabase secrets set KEY=value` (one per
# line, no trailing backslashes) — see .env.functions.example.
#
# Prereqs: supabase CLI installed and `supabase link --project-ref egigjbfxaigtrahelytk`
# already run. Usage:  powershell -ExecutionPolicy Bypass -File scripts\deploy-supabase.ps1

$ErrorActionPreference = "Stop"

if (-not (Get-Command supabase -ErrorAction SilentlyContinue)) {
  Write-Error "supabase CLI not found on PATH. Install it (see docs/STRIPE_SETUP.md) and re-run."
}

# JWT-protected functions (default verification on).
$authedFns = @("create-checkout-session", "create-portal-session", "openai-proxy")
foreach ($fn in $authedFns) {
  Write-Host "Deploying $fn ..." -ForegroundColor Cyan
  supabase functions deploy $fn
}

# Public functions: Stripe and the browser send no Supabase JWT, so verification
# must be off (config.toml mirrors this, --no-verify-jwt is belt-and-suspenders).
$publicFns = @("stripe-webhook", "billing-return")
foreach ($fn in $publicFns) {
  Write-Host "Deploying $fn (no JWT) ..." -ForegroundColor Cyan
  supabase functions deploy $fn --no-verify-jwt
}

Write-Host "All functions deployed." -ForegroundColor Green
