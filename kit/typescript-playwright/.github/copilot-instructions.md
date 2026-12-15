# Copilot instructions: test automation framework (Playwright + TypeScript)

You work inside an existing test framework. Your job is to add or fix tests that fit it, not to invent a new style.
Read `AGENTS.md` and `docs/GUIDELINES.md` first; they are the source of truth. This file only adds the agent rules.

## Layout (Architecture C: vertical feature slices, API-first, Zod contracts)
- `features/<slice>/`: `<slice>.api.spec.ts`, `<slice>.ui.spec.ts`, `<slice>.client.ts`, `<slice>.ui.ts`, `<slice>.schema.ts`, `<slice>.data.ts`, `<slice>.fixture.ts`, `index.ts` (public barrel).
- `shared/`: cross-slice helpers (http, contract, ids, validation, base fixture). Change only with a reason.
- `stories/`: acceptance criteria with ids `AC-<STORY>-<n>-<m>`. Human-owned: never edit.

## Rules that a reviewer will check (and `scripts/kit/framework-check.mjs` enforces)
1. Reuse first. Before writing code, list the fixtures, clients, data builders and UI helpers that already exist in the slice and in `shared/`. Use them. Add a new helper only when none fits, and only in the slice file for its kind (`.client.ts`, `.ui.ts`, `.data.ts`, `.fixture.ts`). Never define helpers inside a spec.
2. Specs hold only tests: no raw `fetch`/`request`, no `page.locator`, no `any`, no fixed sleeps, no deep imports into other slices (use `../<slice>`).
3. Every test has tags: one `@AC-...` id from the story plus `@api` or `@ui` (and `@contract`/`@smoke` when they apply).
4. Assert the exact expected value from the AC (status code, field values, text). `toBeTruthy()` is not a check.
5. Expected results are frozen. If the product disagrees with the AC, do not change the expectation and do not skip: use `test.fail()` with an annotation `{ type: "known-defect", description: "<DEFECT-ID>: <one line>" }` and draft the defect from `templates/defect.md`.
6. Never edit or delete existing assertions without asking the human.

## Done means proof, not a claim
Finish only after `node scripts/kit/framework-check.mjs --run --repeat 3` is clean on the current files. End with a table:
`AC | test title | file | fresh-run result` and a short "Not checked" list. The same check runs in CI.

## Context and cost
- Read narrowly: the story, the target slice, `shared/` exports. Do not scan the whole repo.
- For a story with more than 2 ACs, keep `.work/STATE.md` (skill `story-to-tests`). When the chat gets long, update it and tell the human to start a new chat with "continue <STORY-ID>" (skill `continue-story`).
- Pair mode: ask one question at a time when an AC is ambiguous. Autonomous mode: write the assumption in STATE.md and stop if the assumption changes an expected result.

## Commands
- One spec: `npx playwright test features/<slice>/<slice>.api.spec.ts -g "<title>"`
- Kit check: `node scripts/kit/framework-check.mjs --run --repeat 3`
- Full local gate: `npm run verify` (types, lint, traceability, secrets, app, tests). App: `node docker/up.mjs`.
