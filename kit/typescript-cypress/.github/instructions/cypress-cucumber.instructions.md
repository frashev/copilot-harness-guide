---
applyTo: "cypress/**/*.ts,cypress/**/*.feature,perf/**/*.jmx"
---
# Cypress + Cucumber files

- Feature: one business behaviour per Scenario; `Scenario Outline` + `Examples` for boundaries (limits, amounts, roles). Declarative steps ("When the clerk refunds 40 EUR"), never clicks or selectors.
- Background only for setup that every scenario in the file needs.
- Steps: one line per action when possible, calling a page object or API client. Typed parameters (`{int}`, `{string}`), no `any`.
- Page objects: selectors by `data-test` first, then role/label text. Waits live here (`should('be.visible')`, intercept aliases).
- API: `cypress/support/api/<name>.api.ts` returns `cy.request(...)` chains; steps assert `its('status')` AND the body fields or schema that the AC names.
- Data: builders in `cypress/support/data/` with unique values per run (for example a timestamp suffix); clean up in hooks, not in steps.
- Independent scenarios: no order, no shared state between scenarios. The check repeats changed features 3 times in CI.
- Vague AC: no scenario and no tag for it; mark it `question` in `.work/STATE.md` with a proposed example. `question` is only for an AC the story leaves vague: a clear AC needs its scenario.
- Known defect: only on a NEW scenario, failing on its `Then` assertion (not on an undefined step or a script error), with a defect id a person approved in `stories/approved-exceptions.md` (never edit that file).
- JMeter (`perf/*.jmx`): one plan per performance AC; the AC id in the TestPlan comments; the threshold as a `p95_ms` user variable (or a DurationAssertion) with the AC's exact number. Results are checked with `node scripts/kit/check-jtl.mjs --jtl results.jtl --p95 <ms> --max-error-pct <n>` in the performance stage, not on every PR.
