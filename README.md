# copilot-harness-guide

How to make GitHub Copilot (CLI, VS Code, JetBrains, Copilot app) write better code and tests, with measured results.
The only AI service that sees your code is GitHub Copilot itself. The kit makes no network calls.

**Read the guide:** `index.html` (also on GitHub Pages: https://frashev.github.io/copilot-harness-guide/).

## What is here
| Path | What it is |
|---|---|
| `index.html` | The guide. Section "Measured" has the lab results. |
| `kit/README.md` | The kit: instructions, skills, hooks (quality gate), framework check, wrapper loop, CI steps. |
| `kit/LAB-RESULTS.md` | All lab runs with numbers (rounds 14.12 and 15.12, ~27 runs, personal Copilot Free account). |
| `kit/work-laptop/START-HERE.md` | **Start here** to test the kit with your Enterprise account (steps 1–6, 4b wrapper loop, optional 7 OpenCode). |
| `kit/work-laptop/RESULTS.md` | Template for your results (numbers and yes/no only). |
| `kit/typescript-playwright/`, `kit/typescript-cypress/`, `kit/java/` | Stack-specific instructions and `kit.config.json` (Playwright; Cypress + Cucumber; Java with REST-assured). |
| `kit/common/` | Shared skills, agent, hooks and scripts. |
| `kit/opencode/opencode.json` | Optional: OpenCode with GitHub Copilot as the only provider. |
| `kit/ci/` | Azure DevOps pipeline steps that run the same check in CI, and a separate JMeter performance stage. |

## First commands on a new machine
```
git clone https://github.com/frashev/copilot-harness-guide.git
cd copilot-harness-guide
node --test --test-reporter=tap kit\tests\kit.test.mjs   # expect: pass 37, fail 0
```
Then follow `kit/work-laptop/START-HERE.md`.

## What is NOT proven yet
- Results with Enterprise models (the lab used the Free plan, model "auto").
- The Java part on a real Java project (checked only in a small Maven lab).
- Hooks inside the Copilot desktop app and the JetBrains plugin.
