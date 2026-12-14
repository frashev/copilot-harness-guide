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
- Negative and boundary cases: add them when the AC implies a rule (limits, conflicts, missing fields), tagged with the same AC id.
- Expected-to-fail for a known product defect: `test.fail(...)` plus annotation `{ type: "known-defect", description: "<ID>: ..." }`. Never `.skip`, `.fixme`, `.only`.
