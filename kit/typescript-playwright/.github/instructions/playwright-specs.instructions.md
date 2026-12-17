---
applyTo: "features/**/*.ts"
---
# Playwright slice files

- Spec (`*.spec.ts`): import `test` from the slice fixture (`./<slice>.fixture`), `expect` from `@playwright/test`. One behaviour per test; title says the behaviour in plain words ("overlapping booking is rejected with a conflict status").
- Tags: `{ tag: ["@AC-<STORY>-<n>-<m>", "@api"|"@ui", ...] }`. One AC id per test is normal; a test may carry two ids only if it truly proves both.
- API tests: call the slice client, validate responses with the Zod schema (`assertMatchesSchema`), assert status and the exact fields that the AC names.
- UI tests: use functions from `<slice>.ui.ts` (role/label/test-id locators live there). Web-first assertions (`await expect(locator).toBeVisible()`), never `waitForTimeout`.
- Test data: builders from `<slice>.data.ts` and `shared/ids.ts` (unique per test). Clean up through fixtures, not in the test body.
- Each test must be independent and parallel-safe: no order, no shared mutable state.
- Global counters and lists (for example an unread count) change when other tests run in parallel. Assert on your own data (find your item by its unique subject or id), or put the few tests that need an exact global count in a `test.describe.configure({ mode: "serial" })` block. The check repeats every new test 3 times.
- Negative and boundary cases: add them when the AC implies a rule (limits, conflicts, missing fields), tagged with the same AC id.
- Expected-to-fail for a known product defect: `test.fail("title", { ..., annotation: { type: "known-defect", description: "<ID>: ..." } }, ...)`, only for a NEW test, with an id a person approved in `stories/approved-exceptions.md`. No bare `test.fail()` in a body. Never `.skip`, `.fixme`, `.only`.
- Every test holds at least one check that can fail on the AC's value. The AC id counts only in the `tag` (or title) of a real `test(` call, not in a comment.
