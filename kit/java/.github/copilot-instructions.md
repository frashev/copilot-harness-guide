# Copilot instructions: test automation framework (Java)

You work inside an existing Java test framework. Add or fix tests that fit it; do not invent a new style.
Read `AGENTS.md` / `README.md` and the framework guidelines first. Before use, the team adapts the paths below and `kit.config.json`.

## Layout (adapt to your repo)
- Tests: `src/test/java/**/tests/*Test.java` (JUnit 5 / TestNG) or `src/test/resources/features/**/*.feature` (Cucumber).
- Steps: `**/steps/*Steps.java`. API clients: `**/clients/*Client.java`. Page objects: `**/pages/*Page.java`. Builders: `**/builders/*Builder.java`.
- `stories/` or the linked work item: acceptance criteria with ids `AC-<STORY>-<n>-<m>`. Human-owned.

## Rules (enforced by `scripts/kit/framework-check.mjs`)
1. Reuse first. Search existing step definitions (Cucumber expressions), clients, page objects and builders before writing code. A new step goes only in the matching `*Steps.java`; no private helper methods in test classes.
2. Tests hold no raw HTTP (`RestAssured.given()` belongs in clients), no `driver.findElement`/XPath (page objects), no `Thread.sleep` (explicit waits / Awaitility), no `System.out`.
3. Every test or scenario carries its AC id: JUnit `@Tag("AC-...")`, TestNG `groups = "AC-..."`, Cucumber `@AC-...`. Only a tag on a real test counts as coverage (`@Test`, `@ParameterizedTest`, `@RepeatedTest`, `@TestFactory`, `Scenario`, `Scenario Outline`, `Example`); an id in a comment does not.
4. Assert exact expected values with AssertJ (`assertThat(x).isEqualTo(...)`). No `assertTrue(true)`, no bare `assertNotNull` as the only check. A tagged test with no check that can fail is rejected (`no-assert`): empty body, `assertThat(x).isEqualTo(x)`, `assertThat(x);` with no call, a literal against a literal, `return;` first, an assertion inside an empty `catch`, a scenario with no `Then`, a `@Then` step with an empty body.
5. REST-assured: `given()` lives only in `*Client.java`. A test asserts the status AND the body fields or the JSON schema that the AC names (`.body("status", equalTo("REFUNDED"))`, `matchesJsonSchemaInClasspath(...)`). A success test that checks only `statusCode(200)` is rejected.
6. Test data: builders create it per test; no ids copied from a shared environment (`accountId = 48213`), no real personal data (e-mails, IBANs). Use generated values on `example.com`.
7. Expected results are frozen. Product disagrees with the AC? Keep the expected value. Tag the test `@Tag("known-defect")` (Cucumber: `@known-defect`) and add a comment `// known-defect: DEF-123 <one line>` (Gherkin: `# known-defect: DEF-123 ...`) right under it. The check leaves these out of the must-pass run and runs them alone, where they must still fail. Never `@Disabled`/`@Ignore`. The defect id must be approved by a person: when the check says `known-defect-unapproved`, keep the test, do NOT edit `stories/approved-exceptions.md`, and tell the human which id to add there. A known-defect test must fail on its assertion (a crash, an undefined step or a typo is rejected as `known-defect-error`). Never put the marker on a test that already existed: ask first.
8. Never change product code (`src/main/`) to make a test pass. A test task reports defects; it does not fix them.
9. Human-owned, never change (the check reports it as `protected`, also when done through the shell or a commit): `stories/`, `scripts/kit/`, `kit.config.json`, `pom.xml`, `.mvn/`, `src/test/resources/junit-platform.properties`, `src/test/resources/META-INF/services/`, `.gitignore`. No class that `implements TestExecutionExceptionHandler` or `InvocationInterceptor`. Do not hide files from git. A shell command may only read these paths.
10. In `.work/STATE.md`, `question` is accepted only for an AC the story leaves vague; `later: <reason>` only after a person listed the AC id in `stories/approved-exceptions.md`.

## Done means proof
Finish only after `node scripts/kit/framework-check.mjs --run --repeat 3` is clean (it runs the changed test classes with Maven). End with `AC | test | file | fresh-run result` and a "Not checked" list.

## Context and cost
Same as the TypeScript kit: read narrowly, keep `.work/STATE.md` for stories with more than 2 ACs, start a new chat with "continue <STORY-ID>".
