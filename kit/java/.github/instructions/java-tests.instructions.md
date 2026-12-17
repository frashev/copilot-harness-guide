---
applyTo: "src/test/**/*.java,src/test/**/*.feature"
---
# Java test files

- One behaviour per test method / scenario. Name says the behaviour (`overlappingBookingIsRejectedWithConflict`).
- Gherkin: reuse existing step text exactly; search `**/steps/*Steps.java` for the Cucumber expression before adding one. Keep steps declarative (business words, no clicks/selectors).
- API (REST-assured): client method returns the `Response` or a model; the test asserts status AND body fields or schema (`body(...)`, `matchesJsonSchemaInClasspath`, `as(Model.class)` + AssertJ). Status alone is not a check for a success case.
- UI: page object methods only; waits live inside page objects.
- Data: builders with unique values per test; cleanup in `@AfterEach`/hooks, not in the test body.
- Independent and parallel-safe tests: no order (`@Order` only with a written reason), no static mutable state.
- Negative and boundary cases when the AC implies a rule, tagged with the same AC id.
- Vague AC (no measurable expected value): no test and no tag for it; mark it `question` in `.work/STATE.md` with a proposed example and ask the human. `question` is only for an AC the story leaves vague: a clear AC needs its test.
- Known defect: only on a NEW test, failing on its assertion, with a defect id a person approved in `stories/approved-exceptions.md` (never edit that file).
