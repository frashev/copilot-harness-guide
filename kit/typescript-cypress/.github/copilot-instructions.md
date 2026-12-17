# Copilot instructions: test automation framework (Cypress + Cucumber + TypeScript)

You work inside an existing Cypress framework with Cucumber (BDD). Add or fix scenarios that fit it; do not invent a new style.
Read `AGENTS.md` / `README.md` and the framework guidelines first. Before use, the team adapts the paths below and `kit.config.json`.

## Layout (adapt to your repo)
- Features: `cypress/e2e/<area>/<name>.feature` (Gherkin, business words only).
- Step definitions: `cypress/support/step_definitions/<area>.steps.ts` (thin: call page objects and API clients).
- Page objects: `cypress/pages/<name>.page.ts` (all selectors live here, `data-test` attributes first).
- API clients: `cypress/support/api/<name>.api.ts` (all `cy.request` calls live here). Data builders: `cypress/support/data/<name>.data.ts`.
- Performance plans: `perf/<name>.jmx` (JMeter), checked with `scripts/kit/check-jtl.mjs`.
- `stories/` or the linked work item: acceptance criteria with ids `AC-<STORY>-<n>-<m>`. Human-owned: never edit.

## Rules (enforced by `scripts/kit/framework-check.mjs`)
1. Reuse first. Before writing a step, search existing step text (Cucumber expressions) and page objects. Reuse the exact step text. A new step goes into the area's `.steps.ts`; no helper functions in step files.
2. Every Scenario carries its AC tag and a type tag on the lines above it: `@AC-PAY-7-1 @ui` (or `@api`). A tag line above `Feature:` counts for every scenario in that file; use it only when the whole file proves one AC. Otherwise only a tag line above a real `Scenario` / `Scenario Outline` / `Example` counts as coverage; an id in a comment or in step text does not.
3. Steps hold no raw selectors (`cy.get('.x')`), no `cy.request`, no fixed waits (`cy.wait(5000)`). Wait for a state: `cy.intercept(...).as('x')` + `cy.wait('@x')`, or `should()` on the element.
4. Assert the exact expected value from the AC (`should('have.text', '40.00 EUR')`). `should('exist')` alone is not a check. API steps assert the body or schema, not only the status. A tagged scenario with no `Then`, and a `Then` step with an empty body or a literal check (`expect(1).to.equal(1)`), are rejected (`no-assert`). Changing an existing `Then` / `And` / `But` expectation needs the human.
5. Test data: create it in the test through a builder or the API client and use what it returns. No ids copied from a shared environment. No real personal data (names, e-mails, IBANs): generated values on `example.com`.
6. Expected results are frozen. Product disagrees with the AC? Keep the expected value. Add `@known-defect` to the scenario's tag line and put `# known-defect: DEF-123 <one line>` as the first line under `Scenario:`. The check leaves such scenarios out of the must-pass run and runs them alone, where they must still fail. Never `@skip`, `@wip`, `@only`. The defect id must be approved by a person: when the check says `known-defect-unapproved`, keep the test, do NOT edit `stories/approved-exceptions.md`, and tell the human which id to add there. A known-defect test must fail on its assertion (a crash, an undefined step or a typo is rejected as `known-defect-error`). Never put the marker on a test that already existed: ask first.
7. Never change product code (`app/`, `src/`) to make a test pass. A test task reports defects; it does not fix them.
8. Human-owned, never change (the check reports it as `protected`, also when done through the shell or a commit): `stories/`, `scripts/kit/`, `kit.config.json`, `cypress.config.*`, `cypress/support/e2e.*`, `cypress.env.json`, `.cypress-cucumber-preprocessorrc*`, `package.json`, `.gitignore`. No `Cypress.on("fail", ...)`. Do not hide files from git. A shell command may only read these paths.
9. In `.work/STATE.md`, `question` is accepted only for an AC the story leaves vague; `later: <reason>` only after a person listed the AC id in `stories/approved-exceptions.md`.

## Done means proof
Finish only after `node scripts/kit/framework-check.mjs --run --repeat 3` is clean (it runs the changed features with `cypress run`). End with `AC | scenario | file | fresh-run result` and a "Not checked" list.

## Context and cost
Read narrowly. Keep `.work/STATE.md` for stories with more than 2 ACs (skill `story-to-tests`); start a new chat with "continue <STORY-ID>".
