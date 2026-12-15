---
applyTo: "src/test/**/*.java,src/test/**/*.feature"
---
# Java test files

- One behaviour per test method / scenario. Name says the behaviour (`overlappingBookingIsRejectedWithConflict`).
- Gherkin: reuse existing step text exactly; search `**/steps/*Steps.java` for the Cucumber expression before adding one. Keep steps declarative (business words, no clicks/selectors).
- API: client method + response model (POJO/record) + schema or field assertions with AssertJ. Assert status and the exact fields that the AC names.
- UI: page object methods only; waits live inside page objects.
- Data: builders with unique values per test; cleanup in `@AfterEach`/hooks, not in the test body.
- Independent and parallel-safe tests: no order (`@Order` only with a written reason), no static mutable state.
- Negative and boundary cases when the AC implies a rule, tagged with the same AC id.
- Vague AC (no measurable expected value): no test and no tag for it; mark it `question` in `.work/STATE.md` with a proposed example and ask the human.
