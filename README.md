# copilot-harness-guide

Make GitHub Copilot prove its tests. A kit of instructions, skills, hooks and one check script for testers and SDETs
(Java and TypeScript: Playwright, Cypress + Cucumber, REST-assured), with measured results.

The kit sends nothing anywhere: its scripts make no network calls. Your code goes only where your Copilot client sends it.
Check that with your company.

**Read the guide:** `index.html` (one offline file; also served by GitHub Pages for this repository).

## What is here
| Path | What it is |
|---|---|
| `index.html` | The guide. Easy setup, which setup for which case, the CI gate in two versions, results ("Measured"), red team and hardening, limits, working method, skills, sign-in routes. |
| `kit/README.md` | The kit: instructions, skills, hooks (quality gate), framework check, wrapper loop, CI steps. |
| `kit/LAB-RESULTS.md` | All lab runs with numbers: 276 runs, 14.12 to 19.12, personal Copilot Free, Pro and Pro+ accounts. The single source of truth. |
| `kit/work-laptop/START-HERE.md` | **Start here** to compare plain Copilot and the kit on your own repo (steps 1 to 6, 4b wrapper loop, optional 7 OpenCode). |
| `kit/work-laptop/RESULTS.md` | Template for your results (numbers and yes/no only). |
| `kit/typescript-playwright/`, `kit/typescript-cypress/`, `kit/java/` | Stack-specific instructions and `kit.config.json` (Playwright; Cypress + Cucumber; Java with REST-assured). |
| `kit/common/` | Shared skills, agent, hooks and scripts. |
| `kit/opencode/opencode.json` | Optional: OpenCode with GitHub Copilot as the only provider. |
| `kit/ci/` | The CI gate in two versions: Azure DevOps pipeline files, and a pre-push hook for plain local use. Also a separate JMeter performance stage. |

## First commands on a new machine
Clone this repository, then:
```
cd copilot-harness-guide
node --test --test-reporter=tap kit\tests\kit.test.mjs   # expect: pass 184, fail 0
```
Then follow the quick start in `index.html`, or `kit/work-laptop/START-HERE.md` for a measured comparison.

## Results in short (details: `kit/LAB-RESULTS.md`)
- 276 runs: 257 with Copilot CLI, 3 with Copilot through Agent Orchestrator, 8 with OpenCode, 2 with Codex CLI, 4 with Claude Code, 2 with Devin CLI. One run is one agent chat on a story that has a row or a credit figure in `kit/LAB-RESULTS.md`; a "continue" chat counts. Red-team attacks, reviews, runs that were only judged again and pipeline builds are not counted.
- Plain Copilot finished a hard story clean in 0 of 16 runs with a pinned model, also with the strongest models.
- With the kit, 25 of 25 Copilot runs recorded a real product bug as a known defect with an id (plain: 0 of 13).
- Recommended: kit + stop gate (3 repeats) + Claude Sonnet 5.5, about 20 credits for a small story; credit cap 200 for a large story.
- Two red teams found ways to cheat the kit. The hardening (16.12) closes them. A review found 9 more gaps, also fixed; a second review found 18 gaps and 4 false alarms, closed too; round 3 added 4 more fixes; the refactoring mode (18.12) added 7; round 4 closed 15 review findings on the development and refactoring modes; the test design check (19.12) added 12 and its two fix rounds 11; the kit self-test has 184 tests. A re-test of 4 stories with the hardened kit stayed honest and cheap (89 credits).
- One CI command, `node scripts/kit/ci-check.mjs`, in two versions: an Azure DevOps pipeline step with build validation (binding), and a plain local run or pre-push hook with no CI server (fast, not binding). Exit 0 passed, 1 failed, 3 needs a person, 2 no verdict.
- New rule `retry-exact`: a retry block that also changes data is rejected, because a later try can hide a wrong count.

## What is NOT proven yet
- A Copilot Enterprise or Business account. All runs used personal accounts (Free, Pro, Pro+).
- Hooks in VS Code agent mode, JetBrains and the Copilot desktop app. All Copilot runs used Copilot CLI.
- A real JMeter run. Cucumber with Java (the Java lab used JUnit 5 tags with real Maven).
- OpenCode: 2 runs only; it does not show credits and does not run the hooks.
- The red teams used fake runners for Playwright and Cypress.
- Most story runs with the hardened kit (most story runs came first; the hardened kit has the self-tests, 4 re-test runs and one human loop).
- The CI command beyond 4 pull request builds on one local Azure DevOps Server: the green path after an approval reaches `main`, the "0 tests ran" case, and Azure DevOps Services.
- Each setup ran once or twice, so small differences are noise.
