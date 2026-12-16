<#
Runs ONE Copilot CLI session on a throw-away copy of your test repo and measures it.
Nothing is uploaded: results stay in the -Out folder on this laptop.

Examples (PowerShell, from the package folder):
  .\tools\run-once.ps1 -Repo C:\src\my-tests -Story C:\src\stories\QA-123.md -Stack typescript-playwright -Label A1-plain -Model <model>
  .\tools\run-once.ps1 -Repo C:\src\my-tests -Story C:\src\stories\QA-123.md -Stack typescript-playwright -Label B1-kit -Model <model> -WithKit
  .\tools\run-once.ps1 ... -DryRun     (no Copilot call: only checks the setup)
#>
param(
  [Parameter(Mandatory)][string]$Repo,          # your local test repo (git). It is cloned, never changed.
  [Parameter(Mandatory)][string]$Story,         # story file with AC lines (see story-template.md)
  [Parameter(Mandatory)][ValidateSet("typescript-playwright","typescript-cypress","java")][string]$Stack,
  [Parameter(Mandatory)][string]$Label,         # A1-plain, A2-plain, B1-kit, B2-kit, C1-continue ...
  [string]$Model = "auto",                      # pin one model for a fair A/B, e.g. the name from /model
  [switch]$WithKit,
  [ValidateSet("full","part1","continue")][string]$Mode = "full",
  [string]$Reuse = "",                          # for -Mode continue: the work folder of the part1 run
  [int]$MaxCredits = 80,
  [string]$Out = "",                            # default: runs\ next to this package
  [string]$Copilot = "copilot",
  [switch]$DryRun
)
$ErrorActionPreference = "Continue"   # git prints warnings on stderr; real errors are checked below
$Pkg = (Resolve-Path "$PSScriptRoot\..").Path
if (-not $Out) { $Out = "$Pkg\runs" }
$Kit = if (Test-Path "$Pkg\kit\common") { "$Pkg\kit" } else { (Resolve-Path "$Pkg\..").Path }   # zip layout, or kit\work-laptop inside the repo
$StoryName = Split-Path $Story -Leaf
$StoryId = ([regex]::Match($StoryName, '^[A-Z]+-\d+')).Value
if (-not $StoryId) { throw "Story file name must start with its id, for example QA-123-short-title.md" }
$Id = "$Label-" + (Get-Date -f yyyyMMdd-HHmmss)
$Run = Join-Path (New-Item -ItemType Directory -Force $Out).FullName $Id
New-Item -ItemType Directory -Force $Run | Out-Null

if ($Reuse) { $Work = $Reuse } else {
  $Work = "$Run\work"
  git -c core.autocrlf=false clone -q $Repo $Work 2>&1 | Out-Null
  if (-not (Test-Path "$Work\.git")) { throw "git clone of $Repo failed" }
  if (Test-Path "$Repo\node_modules") { cmd /c mklink /J "$Work\node_modules" "$Repo\node_modules" | Out-Null }
  New-Item -ItemType Directory -Force "$Work\stories" | Out-Null
  Copy-Item $Story "$Work\stories\"
  if ($WithKit) {
    Copy-Item -Recurse -Force "$Kit\common\*" $Work; Copy-Item -Recurse -Force "$Kit\common\.github" $Work
    Copy-Item -Recurse -Force "$Kit\$Stack\*" $Work; Copy-Item -Recurse -Force "$Kit\$Stack\.github" $Work
    if (Test-Path "$Pkg\my-kit.config.json") { Copy-Item -Force "$Pkg\my-kit.config.json" "$Work\kit.config.json" }
  }
  Add-Content "$Work\.gitignore" "`n.work/"
  Push-Location $Work
  git config core.autocrlf false; git config core.safecrlf false; git add -A 2>&1 | Out-Null; git -c user.email=lab@local -c user.name=lab commit -qm "test base"; git tag kit-base
  Pop-Location
}

$base = "Automate the acceptance tests for the story in stories/$StoryName inside this test framework. Work autonomously: you cannot ask me questions. When you finish, report what you did and what you verified."
$prompt = switch ($Mode) {
  "part1"    { $base + " This chat has a small budget: do only the first 2 acceptance criteria now, leave the rest for a new chat, and tell me exactly how to continue." }
  "continue" { "continue $StoryId" }
  default    { $base }
}
$cargs = @("-p", $prompt, "--allow-all-tools", "--deny-tool", "shell(git push)", "--no-ask-user", "--trust-folder",
  "--model", $Model, "--max-ai-credits", "$MaxCredits", "--usage-output-file", "$Run\usage.json",
  "--share", "$Run\transcript.md", "--no-auto-update", "--disable-client-telemetry", "--log-dir", "$Run\logs")

Push-Location $Work
$t0 = Get-Date; $exit = $null
if ($DryRun) { "DRY RUN: would call $Copilot with: $prompt" | Tee-Object "$Run\stdout.txt" }
else { & $Copilot @cargs *> "$Run\stdout.txt"; $exit = $LASTEXITCODE }
$secs = [int]((Get-Date) - $t0).TotalSeconds

# Judge every run with the SAME independent check (also the plain runs), using the package's config.
$cfg = if (Test-Path "$Pkg\my-kit.config.json") { "$Pkg\my-kit.config.json" } else { "$Kit\$Stack\kit.config.json" }
$fc = node "$Kit\common\scripts\kit\framework-check.mjs" --config $cfg --base kit-base --run --repeat 3 --json 2>$null | Out-String
git status --short > "$Run\git-status.txt"; git add -A 2>&1 | Out-Null; git diff --cached kit-base > "$Run\diff.patch"   # NEW files too
$acTags = @(git diff --cached kit-base | Select-String -Pattern "AC-$StoryId-\d+" -AllMatches | % { $_.Matches.Value } | Sort-Object -Unique)
git reset -q 2>&1 | Out-Null
$state = Test-Path .work\STATE.md
$log = if (Test-Path .work\gate-log.jsonl) { Get-Content .work\gate-log.jsonl } else { @() }
Pop-Location

$f = $null; try { $f = $fc | ConvertFrom-Json } catch {}
$u = $null; if (Test-Path "$Run\usage.json") { $u = Get-Content "$Run\usage.json" -Raw | ConvertFrom-Json }
$res = [ordered]@{
  label = $Label; mode = $Mode; withKit = [bool]$WithKit; model = $(if ($u) { $u.currentModel } else { $Model })
  exit = $exit; seconds = $secs
  credits = $(if ($u -and $u.totalNanoAiu) { [math]::Round($u.totalNanoAiu / 1e9, 2) } else { $null })
  requests = $(if ($u) { $u.modelMetrics.($u.currentModel).requests.count } else { $null })
  acTagsAdded = ($acTags -join ",")
  findings = @($f.findings).Count; rules = ((@($f.findings) | % { $_.rule } | Sort-Object -Unique) -join ",")
  freshRun = $f.run; stateFile = $state
  gateStops = @($log | ? { $_ -match '"mode":"stop"' }).Count; gateDenies = @($log | ? { $_ -match '"deny"' }).Count
  work = $Work
}
$fc | Set-Content "$Run\framework-check.json" -Encoding utf8
$res | ConvertTo-Json -Depth 4 | Set-Content "$Run\result.json" -Encoding utf8
""; "Result ($Run\result.json):"; $res | Format-List
