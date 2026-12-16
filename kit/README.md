# Copilot quality kit for test automation (Java, TypeScript Playwright, Cypress + Cucumber)

Goal: GitHub Copilot (CLI, VS Code, JetBrains) writes tests that fit an existing framework, reuse its steps, and prove "done" with a check the agent cannot change.

Status: **draft, lab-tested on a copy of an ado-playwright framework.** TypeScript part is aligned with `ado-playwright` (feature slices, `@AC-` tags, `scripts/trace.mjs`). The Java part was checked on 15.12 on a small JUnit 5 + REST-assured project against the refund lab API (5 tests pass; skip, sleep, raw HTTP, print, helper, missing or removed AC tag, changed assertion and failing or erroring tests are all caught). Not yet checked with Cucumber runs or with Copilot writing the Java tests. Adapt the paths in `java/kit.config.json` to your framework.

**AC guard (15.12):** when a repo has no trace script (`traceCommand: null`, as in the Java part), the check itself makes sure every AC id in `stories/` has a tagged test (spec or `.feature`), or a STATE.md row `question` or `later: <reason>`. The stop hook runs the same check, so Copilot cannot finish with an AC silently dropped. Turn it off with `"acGuard": false`. Strict test-first (TDD) for SDET work is planned as an option, not on by default.

**Stacks:** `typescript-playwright/`, `typescript-cypress/` (Cypress + Cucumber, checked on 15.12 with real Cypress 16.5 on a small lab: 2 scenarios x3 passed; a fixed wait, a raw selector, a changed `Then` value and a missing AC were all caught), `java/` (JUnit 5 / Cucumber / REST-assured).

## Job-ad skills covered (examples A–F, frozen 15.12)
| | What the check enforces | Rule |
|---|---|---|
| A | Cypress + Cucumber: every Scenario has `@AC-…` and `@ui`/`@api`; no `cy.wait(ms)`, raw selectors or `cy.request` in steps (page objects and API clients hold them) | `ac-tag`, `sleep`, `raw-selector`, `raw-http` |
| B | REST-assured: a success test that checks only `statusCode(2xx)` is rejected; assert body fields or schema. `given()` lives in clients. Changed old status = `assertion-changed` | `status-only`, `raw-http` |
| C | JMeter: each `perf/*.jmx` carries its AC id and a threshold (`p95_ms` or DurationAssertion); `check-jtl.mjs` fails a run over p95 or error rate; separate perf stage (`ci/azure-pipelines-perf-stage.yml`) | `perf-threshold` |
| D | Test data: no ids copied from a shared environment, no real e-mails or IBANs (use builders and `example.com`) | `hard-data`, `real-data` |
| E | Risk order: STATE.md rows carry H/M/L; an H AC can never wait as `later` | `risk` |
| F | Non-functional: UI story -> `NFR-A11Y` question row; sign-in or role story -> `NFR-SEC` question row; no invented test | `nfr-question` |

**Vague-word rule (16.12):** the check reads the story. An AC with a vague word (`vagueWords` in the config: quickly, soon, user-friendly, appropriate, as expected ...) and no number or quoted exact text cannot be claimed by a test (`vague-ac-tested`); it needs a `question` row instead. Only a human edit of the story clears it. Reason: in the Pro round, Luna tagged a test on the vague AC in 3 of 5 kit runs.

**Known defects without "expected to fail" (16.12):** Cucumber and JUnit have no `test.fail()`. A scenario tagged `@known-defect` with `# known-defect: <ID>` is left out of the must-pass run (`knownDefect.excludeArgs`) and run alone, where it must still fail (`known-defect-passes` if it does not). **Product code is protected** (`app/`, `src/`, `src/main/` in `protected`): in round C2 one kit run fixed the product to get green. The Java part was run with real Maven 3.9 on 16.12 (JUnit tags; Cucumber with Java not run).

The stop gate re-runs the changed tests **3 times** (`gateRepeat`), because in the Pro round 2 kit runs finished with a test that failed only on repeat. Runners without a repeat flag (Maven, Cypress) are started 3 times.

## The 3 approved examples (frozen; only the human owner changes them)
1. **Reuse, not copy.** A new test calls existing steps, clients or fixtures. A new step only if none fits, only in the steps place. Reject: a passing test with a helper copied into the spec. -> rules `helper-in-spec`, `duplicate`, `location`.
2. **Proof, not a claim.** At done: table AC -> tagged test -> result of a fresh run on the current commit; the same check runs in CI; a product defect is a known-defect test, never skipped, relaxed or left red. Reject: 0 tests run, a skip, a relaxed assertion. -> `fresh-run`, `skip`, `assertion-changed`, `known-defect`, `ac-tag`, CI steps.
3. **New chat with small context.** "continue STORY-123" reads only `.work/STATE.md` (30 lines max) and continues from the next open AC. Reject: redoing done ACs, or STATE.md without expected values. -> skill `continue-story`, rule `state`.

## Install into a repo
Copy `common/*` and the stack folder (`typescript-playwright/*`, `typescript-cypress/*` or `java/*`) into the repo root. Result:
```
.github/copilot-instructions.md              (stack)
.github/instructions/*.instructions.md       (stack, applyTo globs)
.github/skills/story-to-tests/SKILL.md (+ STATE.template.md)
.github/skills/continue-story/SKILL.md
.github/agents/sdet-reviewer.agent.md
.github/hooks/quality-gate.json
scripts/kit/framework-check.mjs, scripts/kit/quality-gate.mjs, scripts/kit/check-jtl.mjs
kit.config.json                               (stack)
```
Add `.work/` to `.gitignore`. Add `ci/azure-pipelines-kit-steps.yml` steps to the pipeline (checkout `fetchDepth: 0`).
If the repo already has overlapping skills (for example `.agents/skills/new-test-from-story`), keep one: two skills for the same job confuse the agent.

## What runs where
| Piece | Copilot CLI | VS Code agent | JetBrains | CI |
|---|---|---|---|---|
| instructions + applyTo | yes | yes | yes | - |
| skills | yes | yes | check your plugin version | - |
| custom agent `sdet-reviewer` | `--agent sdet-reviewer` / `/agent` | agent picker | check version | - |
| hooks (pre + stop gate) | yes | yes (preview setting) | check version | - |
| framework-check | via hook | via hook | run by hand | **yes, the real gate** |

Hooks only guard the agent session. The CI step is what makes it binding.

## Recommended settings (VS Code, Enterprise policy permitting)
- `chat.agent.maxRequests`: raise from 25 (for example 60) so the agent can finish the check loop.
- `github.copilot.chat.codesearch.enabled`: true (better reuse search).
- Model: a strong model for writing tests; a different one for `sdet-reviewer`. Reasoning effort medium; high only for vague stories.
- CLI: `copilot --agent ... ` with `--deny-tool "shell(git push)"`; `/context` to watch the budget; new chat via `continue <STORY-ID>`.

## Self-test (no model calls)
`node --test kit/tests/kit.test.mjs` builds small temp repos and checks that each rule fires and that a clean change passes.

See `LAB-RESULTS.md` for every run with numbers.

## Lessons from the lab runs (15.12)
- `resultRegex` must read the summary line and must NOT count "expected failures" (known defects) as failures. A wrong regex made the gate block the correct known-defect answer 15 times.
- Vague AC ("quickly", "soon"): plain Copilot and the kit both invented a test for it. The skill now marks it `question` in STATE.md, and the check rejects a test tagged with such an AC.
- Exact global counts (unread count, list length) are flaky under parallel runs; the check's 3x repeat finds this.
- The loop re-checks with 3 repeats: one green run is not proof (a loop run said "done" with a flaky count test that failed 3 of 30 on repeat).
- Copilot CLI sometimes hangs in its `run_dynamic_workflow` tool (1 of 11 runs). Use `--max-ai-credits` and a time limit on unattended runs.

## Checked with real runners (16.12)
- Java: Maven 3.9 + Java 21, JUnit 5 + REST-assured. The known-defect run uses `-DexcludedGroups` / `-Dgroups` (JUnit tags) and the Cucumber tag filter. Cucumber with Java was not run.
- Cypress 16.5 + Cucumber preprocessor: tag filter through `--expose`.
- Give a large story a credit cap of about 200 (`--max-credits 200` in `run-once.mjs`): at 80 a strong model was cut off before green.
- OpenCode (`kit/opencode/opencode.json`, Copilot as the only provider) reads the instructions but does not run the hooks: run `node scripts/kit/framework-check.mjs --run --repeat 3` yourself, or keep the same check in CI.
