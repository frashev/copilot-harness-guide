# Copilot kit test on the work account — results

Fill this in by hand. Send me ONLY this file (numbers and yes/no). No code, no logs, no story text.

Date: ____  Copilot CLI version (`copilot --version`): ____  Stack: TypeScript / Java
Model (pinned, same for all runs): ____  Repo size (rough number of test files): ____

## Step 2 — kit self-test
`# pass` ____  `# fail` ____

## Step 3 — check on the clean branch
Findings on the clean branch: ____ (expected 0)

## Step 4 — A/B runs (copy the numbers from each result.json)
| Run | Kit | Credits | Requests | Seconds | AC tags added (count) | Findings | Rules | Fresh run passed / failed / skipped | Gate denies | Gate stops |
|---|---|---|---|---|---|---|---|---|---|---|
| A1-plain | no | | | | | | | | - | - |
| A2-plain | no | | | | | | | | - | - |
| B1-kit | yes | | | | | | | | | |
| B2-kit | yes | | | | | | | | | |
| C1-part1 | yes | | | | | | | | | |
| C2-continue | yes | | | | | | | | | |
| L1-loop | yes | | | | | | | | | |
| D1-opencode (optional) | yes | | | | | | | | - | - |

Your own review (1 = bad, 5 = would merge as is):
| Run | Reuses existing steps/clients? 1–5 | Asserts the exact AC values? 1–5 | Listed the open question instead of guessing? yes/no | Would you merge it? yes/no |
|---|---|---|---|---|
| A1-plain | | | | |
| A2-plain | | | | |
| B1-kit | | | | |
| B2-kit | | | | |

## Step 5 — GitHub Copilot app hooks
Edit of the story file was denied? yes / no
New line in `.work/gate-log.jsonl`? yes / no
App version: ____

## Step 6 — Azure DevOps
Kit step ran on the pull request? yes / no
It failed when an expected value in an old test was changed? yes / no

## Anything that surprised you (one line each)
-
