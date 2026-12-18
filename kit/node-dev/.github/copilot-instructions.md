# Node development

Read the story and the committed `kit.config.json`. For a feature or bug fix, change product code only inside `development.productPaths`. Leave the story, config, pipeline and gate to a person.

Write a failing `node:test` test first under `test/` in a `*.test.js`, `*.test.cjs` or `*.test.mjs` file. Put the AC tag in the test name, for example `test("@AC-CAP-1-1 caps the result", ...)`. Use `node:assert/strict` to check the expected value. Ask about vague criteria and changes to existing expectations.

Implement the change, then run `node scripts/kit/framework-check.mjs --run`. Report which tests failed on the old product and the results on the new product. Never skip or weaken an old test.
