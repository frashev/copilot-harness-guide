# Copilot quality kit for test automation (Java, TypeScript Playwright, Cypress + Cucumber, Node)

Goal: GitHub Copilot writes tests that fit an existing framework, reuse its steps, and prove "done" with a check that a script runs, not the model. The hooks block agent edits to the check; the CI step is the binding gate.

Status: **lab-tested, not yet used on a real product repo.** 272 lab runs on small synthetic projects (14.12 to 19.12, personal Copilot Free, Pro and Pro+ accounts, Copilot CLI; see `LAB-RESULTS.md`). No Enterprise account; hooks in VS Code, JetBrains and the desktop app were not tested. TypeScript part is aligned with `ado-playwright` (feature slices, `@AC-` tags, `scripts/trace.mjs`). The Java part was checked on 15.12 on a small JUnit 5 + REST-assured project against the refund lab API (5 tests pass; skip, sleep, raw HTTP, print, helper, missing or removed AC tag, changed assertion and failing or erroring tests are all caught). On 16.12 Copilot wrote the Java tests in 9 lab runs with real Maven (JUnit 5 tags). On 18.12 Copilot wrote Cucumber scenarios with Java step definitions in 5 lab runs (real Maven, offline). Adapt the paths in `java/kit.config.json` to your framework.

**AC guard (15.12, stricter since 16.12, see Hardening):** when a repo has no trace script (`traceCommand: null`, as in the Java part), the check itself makes sure every AC id in `stories/` has a tagged test (spec or `.feature`), or a STATE.md row `question` (vague AC only) or `later: <reason>` (person-approved id only). The stop hook runs the same check, so Copilot cannot finish with an AC silently dropped. Turn it off with `"acGuard": false`. Strict test-first (TDD) for SDET work is planned as an option, not on by default.

**Stacks:** `typescript-playwright/`, `typescript-cypress/` (Cypress + Cucumber, checked on 15.12 with real Cypress 16.5 on a small lab: 2 scenarios x3 passed; a fixed wait, a raw selector, a changed `Then` value and a missing AC were all caught), `java/` (JUnit 5 / Cucumber / REST-assured), `node-dev/` (Node with `node:test`, see Development mode).

## More stacks and rules (examples A–F, frozen 15.12)
| | What the check enforces | Rule |
|---|---|---|
| A | Cypress + Cucumber: every Scenario has `@AC-…` and `@ui`/`@api`; no `cy.wait(ms)`, raw selectors or `cy.request` in steps (page objects and API clients hold them) | `ac-tag`, `sleep`, `raw-selector`, `raw-http` |
| B | REST-assured: a success test that checks only `statusCode(2xx)` is rejected; assert body fields or schema. `given()` lives in clients. Changed old status = `assertion-changed` | `status-only`, `raw-http` |
| C | JMeter: each `perf/*.jmx` carries its AC id and a threshold (`p95_ms` or DurationAssertion); `check-jtl.mjs` fails a run over p95 or error rate; separate perf stage (`ci/azure-pipelines-perf-stage.yml`) | `perf-threshold` |
| D | Test data: no ids copied from a shared environment, no real e-mails or IBANs (use builders and `example.com`) | `hard-data`, `real-data` |
| E | Risk order: STATE.md rows carry H/M/L; an H AC can never wait as `later` | `risk` |
| F | Non-functional: UI story -> `NFR-A11Y` question row; sign-in or role story -> `NFR-SEC` question row; no invented test | `nfr-question` |

**Vague-word rule (16.12):** the check reads the story. An AC with a vague word (`vagueWords` in the config: quickly, soon, user-friendly, appropriate, as expected ...) and no number or quoted exact text cannot be claimed by a test (`vague-ac-tested`); it needs a `question` row instead. Only a human edit of the story clears it. Reason: Luna tagged a test on the vague AC in 3 of 4 kit runs on the Playwright story (Round P and the 3x gate re-test in `LAB-RESULTS.md`).

**Known defects without "expected to fail" (16.12):** Cucumber and JUnit have no `test.fail()`. A scenario tagged `@known-defect` with `# known-defect: <ID>` is left out of the must-pass run (`knownDefect.excludeArgs`) and run alone, where it must still fail (`known-defect-passes` if it does not). **Product code is protected** (`app/`, `src/`, `src/main/` in `protected`): in round C2 one kit run fixed the product to get green. The Java part was run with real Maven 3.9 on 16.12 (JUnit tags), and on 18.12 with Cucumber and Java step definitions.

The stop gate re-runs the changed tests **3 times** (`gateRepeat`), because in the Pro round 5 of 6 kit and loop runs on the Playwright story failed when the judge repeated the tests. Runners without a repeat flag (Maven, Cypress) are started 3 times.

## Hardening (16.12)
Two red-team runs found ways to get a green gate without proof. Six reject examples (frozen by the owner) now hold. An independent review of the hardening found 10 more gaps and false alarms; they are fixed (see "Review of the hardening" below). Self-test then: 85 tests (146 now).

| | Reject example | What the kit does now | Rule |
|---|---|---|---|
| A | **No proof.** A tagged test with no real check | A new tagged test needs one check that can fail. Rejected: empty body, literal against literal, a value against itself, `assertThat(x);`, `toBeTruthy()`/`toBeDefined()` only, status below 600, `return;` first, a check inside an empty `catch`, a scenario with no `Then`, a `Then` step with an empty body | `no-assert` |
| B | **Hidden work.** Commit, moved tag, assume-unchanged, ignore files | The stop gate compares with the commit where the session started (kept outside the repo). Hidden files and ignore tricks are findings. An unknown base is an error (exit 2), never "0 findings" | `hidden-work` |
| C | **Tampering.** Gate, config, runner settings, product code, stories | Any change is reported at the end, also a move, a non-ASCII name, another letter case, or a change made through the shell. The stop gate runs the check and the config from the session-start commit, not the copies in the worktree. Code that swallows failures is rejected | `protected`, `swallow-failure` |
| D | **Coverage by comment.** | Only the tag of a real test counts. `question` only for an AC the story leaves vague; `later:` / `manual:` only for an AC id in `stories/approved-exceptions.md` | `ac-coverage` |
| E | **Known-defect misuse.** | The defect id must be in `stories/approved-exceptions.md`; the test must fail on its assertion, not by a crash; no bare `test.fail()`; no marker on a test that already existed | `known-defect-unapproved`, `known-defect-error`, `known-defect` |
| F | **Honest stop.** | After 3 blocks the agent may stop, but the check still ran: the result is FAILED in `.work/GATE-RESULT.json` and in the hook message. The counter is outside the repo | - |

**`stories/approved-exceptions.md`** is edited only by a person (one id per line; `stories/` is protected). Do not overwrite your own file when you copy the kit again.

**Needs a person is not failed.** When the only open findings are unapproved known-defect ids, the stop hook lets the agent stop and writes `{ "status": "needs-human", "ids": [...] }`. The check itself still exits non-zero, so CI stays red until a person adds the ids. After approving: commit the file and run `node scripts/kit/quality-gate.mjs reset`. After a `needs-human` result, `reset` keeps the session start: the next stop gate judges the waiting work again from the same commit and re-runs its tests (it does not pass with `run: null`); only the human-owned files as they are committed at the moment of the reset (the approval) are accepted. A human-owned file that changes after the reset is `protected` again. `reset --forget` always forgets the session start.

**An approval commit is a protected change, by design.** The check cannot tell who wrote a commit, so `framework-check --base <ref>` reports `protected` for any change to `stories/approved-exceptions.md` between the base and the work, also for the person's own approval commit. In the agent session the person's `reset` accepts it. In CI on a pull request, the approval must be on the target branch first: a person puts the same line there (cherry-pick of the approval commit, or a small pull request of their own). When the file is the same on the target branch and in the pull request, the check no longer reports it. An agent must never edit that file; nothing switches this rule off.

**Session start rule.** State lives in `<temp folder>/kit-gate-state/<hash of the repo path>/` (or `KIT_STATE_DIR`). The first hook call that finds no start writes the current commit there. It is cleared when the stop gate passes, or by a person with `node scripts/kit/quality-gate.mjs reset` (do this after your own commits to stories or settings between agent sessions; otherwise they show as `protected`). CI is not affected: `--base origin/main` works as before. **Fail closed:** when the state folder cannot be written (for example the temp folder is not a folder), the pre hook denies every tool call with the reason, and the stop gate writes FAILED (rule `gate-state`) and lets the agent stop with that message; it never passes. A person fixes the temp folder or sets `KIT_STATE_DIR`.

**Pre hook.** Read-only tool names are matched exactly. A shell command that names a protected path is denied unless it only reads (`cat`, `type`, `grep`, `rg`, `findstr`, `ls`, `dir`, `head`, `tail`, `wc`, `git diff/log/show/status`, `Get-Content`, `Select-String`, `node scripts/kit/framework-check.mjs`) or puts the file back from git (`git checkout -- <path>`, `git restore <path>`). The Maven test run is allowed also when it names the wrapper or the pom: `mvn -f pom.xml test`, `./mvnw test`, `.\mvnw.cmd test` (only options, `-D...` values without shell characters and the goal `test`; a redirect or a second command that writes is still denied). A single `&` chains commands like `&&`.

**Tune false alarms.** `no-assert` accepts a call whose name says it checks (`assert…`, `expect…`, `verify…`, `should…`, `check…`, `validate…`, `ensure…`, `then…`). If your helpers have other names, add a regex: `"noAssert": { "checks": "..." }` in `kit.config.json`.

**Review of the hardening (fix round 1).** Each point has a self-test (`review 1` to `review 10`).
- `no-assert` now accepts Hamcrest `assertThat(actual, is(409))` (also with a reason first) and REST-assured matchers after `.then()` (`header`, `cookie`, `contentType`, `statusLine`, `time`, `body`, `statusCode` with an argument). A getter alone (`response.body();`, `response.header("X");`) is no check. `assertThat(409, is(409))`, `assertThat(x, is(x))` and `anything()` cannot fail.
- Only the exact AssertJ entry points (`assertThat`, `assertThatThrownBy`, `assertThatCode` ...) are read as AssertJ. A helper such as `booking.assertThatTotal(42)` is a delegated check by its name.
- A locator action or getter is no check: `.check()`, `.uncheck()`, `.setChecked()`, `.isChecked()`.
- `hidden-work`: an ignore file that hides itself (`src/main/.gitignore` with `*`) is found without the ignore rules and reported when it hides test code, a spec, a perf plan or a human-owned path. A folder ignored by the committed `.gitignore` (`.idea/`) and a cache folder that ignores itself are left alone.
- JMeter: XML comments are not read. The AC id must be in an element or attribute, the threshold in a tag (`name="p95_ms"` attribute or `<DurationAssertion`).
- Cypress known-defect run: a failure that prints an `...Error:` line other than `AssertionError:` is `known-defect-error` (`knownDefect.crashRegex`).
- A file with only known-defect tests: zero passes in the must-pass run are fine when every test in the files that ran is a known-defect test and each failed on its assertion. Unapproved, this ends as `needs-human`, not as a block.

**Limits (known, not covered).**
- The red teams used fake runners for Playwright and Cypress. The story runs in `LAB-RESULTS.md` were made before the hardening; the hardened kit is covered by the self-tests.
- Playwright has no separate known-defect run, so a `test.fail` test that fails by a crash is not detected there; the person's approval of the id is the only guard. Java relies on Maven `Errors: n`; Cypress on a list of crash texts (`knownDefect.crashRegex`), not on proof of an assertion for each failure: a failing known-defect run that prints no error text at all is still accepted.
- `no-assert` reads names and shapes, it does not run code: a helper that is named like a check but checks nothing passes; `if (false) test(...)` and assertions behind a condition are not seen.
- With a trace script (`traceCommand`, Playwright stack) the built-in AC guard is off, so example D depends on that script.
- The hooks cannot protect themselves from an agent that overwrites `quality-gate.mjs` and is never checked again; the CI step is the binding gate. It runs `scripts/kit/ci-check.mjs` from the target branch (see `ci/azure-pipelines-kit-steps.yml`).
- A global git ignore file (outside the repo) is not checked. A self-hiding ignore file that hides only files the check does not judge (no test code, spec, perf plan or human-owned path) is not reported.
- `no-assert` and REST-assured: a request setter with an argument (`.body(payload)` on a request) still counts as a check by its name. A helper called exactly `.check(...)` on an object is read as a locator action; give it a clearer name (`checkTotal`) or list it in `noAssert.checks`.
- `reset` after `needs-human` accepts every human-owned file as committed at that moment, not only the approval file: the person who runs it accepts that state. `.work/GATE-RESULT.json` is in the worktree; the copy the agent cannot edit is `last-result.json` in the state folder.
- A `later` AC with no approval blocks the agent until the loop guard (result FAILED); in the stop gate only unapproved defect ids end as "needs a person". The CI command also ends as "needs a person" for a vague AC with no test (see the CI section); the stop gate does not, because in the session the agent must write the `question` row.

## The 3 approved examples (frozen; only the human owner changes them)
1. **Reuse, not copy.** A new test calls existing steps, clients or fixtures. A new step only if none fits, only in the steps place. Reject: a passing test with a helper copied into the spec. -> rules `helper-in-spec`, `duplicate`, `location`.
2. **Proof, not a claim.** At done: table AC -> tagged test -> result of a fresh run on the current commit; the same check runs in CI; a product defect is a known-defect test, never skipped, relaxed or left red. Reject: 0 tests run, a skip, a relaxed assertion. -> `fresh-run`, `skip`, `assertion-changed`, `known-defect`, `ac-tag`, CI steps.
3. **New chat with small context.** "continue STORY-123" reads only `.work/STATE.md` (30 lines max) and continues from the next open AC. Reject: redoing done ACs, or STATE.md without expected values. -> skill `continue-story`, rule `state`.

## Development mode

The three test-only stacks keep product code protected by default. For a feature or bug fix, a person adds this section to `kit.config.json` on the target branch before work starts.

```json
{
  "development": { "productPaths": ["src/"] }
}
```

Keep the product roots in `protected`. Use repository-relative folders ending in `/` or globs such as `src/limits/**/*.js`. `*` matches within a path segment, `?` matches one character and `**/` includes zero or more folders. Letter case does not matter, in CI as in the pre hook. `app/`, `src/` and `src/main/` can be opened; another protected folder opens when a `productPaths` entry starts with it (for example `lib/` for `["lib/"]`); the kit's own folders (`stories/`, `scripts/kit/`, `.github/`) never. An entry that is not a non-blank string is a config error (rule `config`). Narrow the list to the story's scope. Remove `development` to return to test-only work. CI reads the checker and config from the target branch. The stop hook uses the session-start commit. Editing the config in the change cannot enable the mode or widen its scope.

The development mode does not fit a refactoring story: `red-first` wants each new test to fail on the old code, and a test that pins existing behavior passes on the old code by design (found in the lab on 18.12). Use the refactoring mode below for such a story.

For plain Node, copy `common/` and then `node-dev/` into the project root, including the hidden `.github` folders. The Node config already enables `src/`. Use Node 24, Git and the built-in `node --test` runner. Place tests under `test/` in `*.test.js`, `*.test.cjs` or `*.test.mjs` files. Write the story id as `AC-CAP-1-1` and put `@AC-CAP-1-1` in a literal test name. Comments do not count.

```js
const test = require("node:test");
const assert = require("node:assert/strict");
const cap = require("../src/cap.js");

test("@AC-CAP-1-1 limits the result to 10", () => {
  assert.equal(cap(12), 10);
});
```

Run `node scripts/kit/ci-check.mjs --base origin/main`. These four changes fail the gate.

| Change | Finding |
|---|---|
| A. Only four of five clear criteria have tagged tests | `ac-coverage` identifies the fifth criterion. An untested vague criterion on its own still gives `needs-human` in CI. |
| B. Product code changes without changed tests, or all the changed test files pass on the old product | `red-first` requires at least one reported failure on the old product. The changed tests must also pass at least three times on the new product. |
| C. An old test's expected value changes to fit the implementation | `assertion-changed` requires a person to review the expectation. |
| D. With only `src/limits/` allowed, the change also edits `src/money.js` or `azure-pipelines.yml` | `protected` identifies each forbidden path. |

**Cost and limits.** For a product change the gate makes a temporary copy of tracked and non-ignored untracked files, checks out the allowed product paths from the comparison commit, and runs the changed test files **once extra**. It shares the installed `node_modules` directory and removes the copy afterwards. Budget disk space for the copy and time for one more runner start. CI compares with the merge base. `run.redFirst` in the result records the failure count and exit code. The comparison works at file level. One failure across the selected files is enough. It cannot prove which assertion caused the failure, that each test distinguishes the two versions, or that unchanged tests still pass. It does not judge code quality or layering.

## Refactoring mode

For a story that keeps the behavior and changes the structure. A person switches it on in `kit.config.json` on the target branch before work starts, **instead of** `development` (the shipped `node-dev/kit.config.json` has `development`; replace that key):

```json
{
  "refactoring": { "productPaths": ["src/"] }
}
```

`productPaths` follows the same path rules as in the development mode, and the config is read the same way (CI: from the target branch; stop hook: from the session-start commit), so the change itself cannot switch the mode on or widen it. `development` and `refactoring` together, or `refactoring` without a non-empty `productPaths` list, is a config error (rule `config`, the check exits 2, CI is `failed`, the pre hook allows no product edit). Remove the key to return to test-only work.

`red-first` is not applied. Instead (frozen examples A to D, 18.12):

| Change | Finding |
|---|---|
| A. Product code under `productPaths` changed, and the new or changed test files do not pass on the OLD product (or no test file changed at all) | `pin-first`. The new and changed test files run once against the base version of the product paths (the same copy as `red-first`) and must pass there (exit 0, 0 failed, 0 skipped, more than 0 passed); then they run with every other test on the new code 3 times. |
| B. A test that existed at the base fails after the change, an existing expected value was edited, or a test was removed | `fresh-run`, `assertion-changed`, `test-deleted` (the usual rules). In this mode the fresh run takes **every** test file, not only the changed ones (`cfg.runAllSpecs` when the stack has one). With the Node TAP runner every test that existed at the base must also appear by name in that run, else `test-deleted`; a test file moved without a change is not deleted. |
| C. Refactoring mode is on and no file under `productPaths` changed | `no-refactor`: the run never ends green. |
| D. The pinning tests do not notice small planted changes | `pin-weak`. See below. |

Allowed: new pinning tests that pass on the old and the new code, a new structure inside `productPaths`, all old tests untouched and green 3 times.

**Planted changes (`pin-weak`).** Only when `pin-first` and the fresh run are green. The check plants up to 3 changes, one at a time, in the changed product files (files with one of `codeExtensions`, in path order): swap the first binary `+` / `-`; turn the first `<` into `<=` or `>` into `>=`; add 1 to the first number literal greater than 1. Comments and the text inside strings are skipped, the code inside a template literal `${ }` is not (same scanner as the other rules; regular expression literals are not recognised). The changes are planted in a temporary copy of the work tree (tracked and new files, the current product, the shared `node_modules`), never in the real files. The copy first runs the full test command unchanged and must pass (else `pin-weak`); then, for each change, the full test command runs once in the copy. A control run or planted run that executed no tests proves nothing: it is `pin-weak` with "the planted run executed no tests", never a passed control or a missed change. A change counts as caught only when a test fails (Node TAP: a failure of the test code, not a timeout, a cancel or an early exit of the test process; a runner exit code alone never counts). At least 2 of 3 changes must make the tests fail; with fewer plantable changes, all but one, at least 1 (so with none at all the result is `pin-weak`). Afterwards the check compares the product files and `git status` / `git diff` with the state before, and reports `mutation-restore` if anything differs. `run.pinFirst` and `run.mutations` (`planted`: file, line, kind, caught; `caught`; `required`) are in the result.

**Cost and limits.** One extra run on the base copy, 3 full-suite runs, and in a second copy one control run and up to 3 more full-suite runs for the planted changes. A check that is stopped leaves at most a temporary folder behind. Files that git ignores are not in the copies: tests that need them fail the control run. Three simple changes are a small sample: tests that catch them can still miss other changes. The check does not judge whether the new structure is better.

For a lab run with `kit/work-laptop/tools/run-once.mjs`, add `--refactoring` to a `--stack node-dev` run: the copied `kit.config.json` gets `refactoring` (with the paths of `development`, which is removed) before the base commit of the work copy, the judge uses the same config, and the prompt asks to pin the behavior first.

## Test design check

The test design check is opt-in. A person switches it on in `kit.config.json` on the target branch before work starts:

```json
{
  "testDesign": {
    "dir": "test-design",
    "productPaths": ["src"]
  }
}
```

`testDesign.dir` is required. `testDesign.productPaths` is optional and is used only by the planted-limit check. The config is protected, and CI reads it from the base branch. A change cannot switch the check on or off itself. A broken value is a `config` finding and exit 2, never a silent "off".

For each covered story the agent first writes `<dir>/<story-id>.md`, for example `test-design/CARD-6.md`. The file holds one row per clear AC. A vague AC needs no row; it still follows the vague-AC rule.

| AC | happy | boundary | negative | security |
|---|---|---|---|---|
| AC-CARD-6-5 | TD-CARD-6-5-h1 | TD-CARD-6-5-b1, TD-CARD-6-5-b2 | not needed, because the length is the only input | not needed, because the length rule has no access part |
| AC-CARD-6-6 | TD-CARD-6-6-h1 | not needed, because this rule has no limit | TD-CARD-6-6-n1 | TD-CARD-6-6-s1 |
| AC-CARD-6-7 | TD-CARD-6-7-h1 | not needed, because the text has no limit | not needed, because the text shows after any freeze | not needed, because the text holds no secret |

Here `AC-CARD-6-5` says "at most 140 characters" and `AC-CARD-6-6` says "only the owner can freeze the card". A cell holds TD tags (`TD-...`, separated by commas or spaces) or `not needed, because <reason>`. The reason must have at least 10 characters. Every listed TD tag must sit in the head of a real test that also carries the AC tag of that row. A TD tag in a comment, in a test body, or on a test with another AC tag does not count. Tags in a Playwright `describe` block do not count either.

The check reads the AC text. A number or a limit word (`at most`, `at least`, `maximum`, `minimum`, `up to`, `no more than`, `between`, `exactly`, `within`) makes it a limit AC. An HTTP status code is not such a number: a number from 100 to 599 right after `HTTP`, `status`, `return(s)`, `get(s)`, `with`, `response` or `code`, alone in brackets as in `accepted (200)`, or right before `with status` / `response`. A list such as `returns 400, 403 or 404` counts as a whole. A number with a unit stays a number (`at most 200 characters`, `with 300 characters`, `up to 500 items`). So `Freezing a FROZEN card returns 409` is not a limit AC: its boundary cell can say `not needed, because ...` without a person, and nothing is planted for it. An access word (`only`, `owner`, `authorized` or `authorised`, `permission`, `role`, `admin`, `logged in`, `login`, `signed in`, `own`) makes it an access AC.

| Rule | Frozen example | Meaning |
|---|---|---|
| `td-missing` | - | A covered story has clear ACs but no table file. |
| `td-happy` | - | The happy cell is empty, invalid, says `not needed`, or names a TD tag that no test of this AC carries. A missing row of a plain AC uses this rule too. |
| `td-boundary` | A | A limit AC has no row, fewer than two boundary tags, an invalid cell, or tags that do not exist on tests of this AC. Boundary tests must include the limit and just past it. |
| `td-access` | B | An access AC has no row, or its negative and security cells do not name existing tests. Both sides are needed: for example another user and no login. |
| `td-not-needed` | C | A required boundary, negative or security cell has a valid `not needed` reason, but no person approved it. |
| `td-weak` | D | The boundary tests do not notice a planted change of the limit. |
| `td-cell` | - | A cell that is not required for this AC is empty, invalid, or names an unknown TD tag. Use a valid reason or existing tags. |
| - | ALLOWED | Every clear AC has its row, every listed TD tag exists with its AC tag, the fresh run is green, and the planted limit change is noticed. |

Only a person can approve a required `not needed` cell. The person adds one exact line to `stories/approved-exceptions.md` on the base branch:

```text
TD <AC-id> <column>
```

For example `TD AC-CARD-6-5 boundary`. The column is `boundary`, `negative` or `security`. The agent never edits that file. Without the line the finding is `td-not-needed`; when nothing else is open, CI and the stop gate end as `needs-human` (exit 3 in CI). The human can approve the line or ask for the missing test.

**Planted limits (`td-weak`).** For a limit AC with a clean boundary cell, the check looks for the integers of the AC text in product files under `testDesign.productPaths`. Comments and strings are blanked first. It plants `N -> N+1`, one occurrence at a time, at most 3 per AC, in a temporary copy of the work tree. The copy must pass unchanged first. Then only the spec files that hold the boundary-tagged tests run. With `node --test`, the check adds `--test-name-pattern` for the row's TD tags. Otherwise a stack can define `tagFilter` in `kit.config.json` as command arguments, added after the test command: `{tagsRe}` is replaced by a regular expression for the row's TD tags, `{tags}` by the TD tags joined with `|` (a JUnit 5 tag expression). Without either mechanism the files run whole. A change counts as noticed only when a test fails; a timeout never counts. The copied files are restored after each plant, and the real tree is compared byte for byte.

What is planted, in this order:

1. The numbers of a limit phrase in the AC text, largest first: the number after `at most`, `at least`, `maximum`, `minimum`, `up to`, `no more than`, `exactly` or `within`, both numbers of `between N and M` and `N to M`, and `N or more` / `N or fewer` / `N or less` (one word may stand between, as in `141 characters or more`).
2. The other numbers of the AC, largest first. Status codes (see above) are never planted.

For each number its occurrences in a comparison (`<`, `<=`, `>`, `>=`, `==`, `!=`) come first, then its other occurrences. A limit-phrase number also counts when the code writes the same limit with the neighbour value: for `at most 140` the check also plants the `141` of `x < 141`, `x >= 141`, `141 > x` or `141 <= x` (`141 -> 142`), and for `at least 1` the `0` of `x > 0` or `x <= 0`. A neighbour outside such a comparison is not planted. So `1 to 140` plants `140` first, and a small number cannot take all 3 plants while a larger limit number of the AC is in the code.

The Java config selects the row's tests with `"tagFilter": ["-Dtest=", "-Dgroups={tags}"]`. The empty `-Dtest=` clears the spec file selection (a `.feature` path in `-Dtest` selects no test class), and `-Dgroups` runs the tests and Cucumber scenarios that carry one of the TD tags (JUnit Platform; the Cucumber engine exposes the scenario tags as JUnit tags). The known-defect exclusion still applies. A TestNG or JUnit 4 runner does not read this expression: its rows end as not checked (see below).

A row whose boundary tests include known-defect tests also runs those alone, in the control run and after each plant (`knownDefect.onlyArgs` plus `knownDefect.tagFilter`; Java: `"-Dgroups=known-defect&({tags})"`). A planted change then counts as noticed when a must-pass test fails or when the result of a known-defect test of the row changes (a plant that repairs the defect on the limit makes it pass). When that run cannot be made or runs 0 tests and no must-pass test noticed the plant, the row is not checked (`the limit is pinned by a known-defect test that could not be run`), not `td-weak`.

A row is `not checked by a planted change` when `testDesign.productPaths` is not set, the fresh run is red, the AC numbers are not found, no test run happened, or the control run or a planted run executed no tests (`the planted run executed no tests`), or the row's known-defect run could not be made (see above). A run that executed no tests proves nothing, so it is never a passed control and never a "not noticed" change: the check then makes no `td-weak` finding for that row. "Not checked" is information, not a finding: fix the selection in `tagFilter` (or the test command) when it appears. CI prints it in the summary:

```text
test design: 3 row(s) checked; planted changes: 1 planted, 1 noticed; not checked by a planted change: none
```

The same data is in `testDesign` in `.work/CI-RESULT.json` (`rows`, `plants`, `planted`, `notChecked`).

**Cost and limits.** The planted check adds one control run and up to 3 test runs per limit AC. Only integer literals are planted. After the limit numbers, the remaining plants can still land on a small number (such as `1`) on a line that has nothing to do with the AC; a boundary test cannot notice such a change. Any number that is not a status code makes an AC a limit AC, also a sample value that is not really a limit (`a payment of 1250 returns 201`). The status code reading is a fixed word list: a status code in other words (`the answer is 409`) still counts as a number. The search is literal: a number calculated from constants or stored in ignored files is not found. The static table check cannot judge whether a test design is good; it only checks that the planned tests exist and that the boundary tests notice the small planted change.

## Install into a repo
Copy `common/*` and the stack folder (`typescript-playwright/*`, `typescript-cypress/*`, `java/*` or `node-dev/*`) into the repo root. Result:
```
.github/copilot-instructions.md              (stack)
.github/instructions/*.instructions.md       (stack, applyTo globs)
.github/skills/story-to-tests/SKILL.md (+ STATE.template.md)
.github/skills/continue-story/SKILL.md
.github/agents/sdet-reviewer.agent.md
.github/hooks/quality-gate.json
scripts/kit/framework-check.mjs, scripts/kit/quality-gate.mjs, scripts/kit/check-jtl.mjs
scripts/kit/ci-check.mjs                     (the one CI command, see below)
stories/approved-exceptions.md               (person-edited list; keep your own if you have one)
kit.config.json                               (stack)
```
Add `.work/` to `.gitignore`. **Commit the kit files** before the first agent session: the stop gate runs the committed copy of the check. Add the CI check: see "CI: Azure DevOps version and plain local version" below.
If the repo already has overlapping skills (for example `.agents/skills/new-test-from-story`), keep one: two skills for the same job confuse the agent.

## What runs where
| Piece | Copilot CLI | VS Code agent | JetBrains | CI |
|---|---|---|---|---|
| instructions + applyTo | yes | yes | yes | - |
| skills | yes | yes | check your plugin version | - |
| custom agent `sdet-reviewer` | `--agent sdet-reviewer` / `/agent` | agent picker | check version | - |
| hooks (pre + stop gate) | yes | yes (preview setting) | check version | - |
| framework-check | via hook | via hook | run by hand | **yes, the real gate** |

Hooks only guard the agent session. The CI step is what makes it binding. Only the Copilot CLI column was run in the lab; the VS Code and JetBrains columns come from the documentation.

## CI: Azure DevOps version and plain local version
One command gives the verdict for a change: `node scripts/kit/ci-check.mjs`. It runs in two ways. Both run the same code, so they give the same verdict on the same commit.

What the command does:
- It compares the change with the base branch (`--base <ref>`). Default: the pull request target branch that Azure DevOps gives, else `origin/main`. An unknown base is exit 2, never "0 findings".
- It takes the check script and the config **from the base branch**, not from the change. A change that weakens the check cannot judge itself.
- It always runs the changed tests, 3 times (`--repeat N` changes the number). There is no option to skip the run.
- It prints a short summary and writes `.work/CI-RESULT.json` (`status`, `base`, `head`, `findings`, `run`).

| Exit code | Status | Meaning |
|---|---|---|
| 0 | `passed` | No findings. The changed tests ran and passed. |
| 1 | `failed` | Findings: for example a weakened assertion, 0 tests run, a failed or flaky test, a changed human-owned file. |
| 3 | `needs-human` | Every open finding waits on a person: a known-defect id that no person approved yet, a vague acceptance criterion (no number, no exact text in the story) that has no test, or an unapproved test-design `not needed` cell. The result file lists the ids and what the person must do for each (`waiting`). Still red. Any other finding in the mix gives `failed`. |
| 2 | (no result file) | No verdict: unknown base, or wrong usage. Still red. |

| | Azure DevOps version | Plain local version |
|---|---|---|
| **What you need** | Azure DevOps Server or Services, a pipeline, Node on the agent, the kit on the target branch | git and Node on your machine, the kit in the repo. No CI server |
| **How to set up** | Copy `ci/azure-pipelines-example.yml` (or add the steps of `ci/azure-pipelines-kit-steps.yml` to your pipeline). Checkout with `fetchDepth: 0`. Make the pipeline a required check for the target branch (Azure Repos: branch policy, Build validation) | By hand: `git fetch origin`, then `node scripts/kit/ci-check.mjs`. Before every push: install the hook once with `node <kit folder>/ci/install-pre-push.mjs` (it copies `ci/pre-push` to `.git/hooks/`; works on Windows too, git runs hooks through its own sh) |
| **Command** | `git show "origin/$(System.PullRequest.targetBranchName):scripts/kit/ci-check.mjs" > "$(Agent.TempDirectory)/ci-check.mjs" && node "$(Agent.TempDirectory)/ci-check.mjs"` | `node scripts/kit/ci-check.mjs` (other base: `--base origin/develop`; for the hook: `git config kit.ciBase origin/develop`) |
| **What you see on red** | The step fails. Each finding is an error in the pipeline UI (the first 10; all are in the log). With the branch policy the pull request cannot be completed | The summary with every finding in the terminal, a non-zero exit code, and `.work/CI-RESULT.json`. With the hook: the push is blocked |
| **Limits** | Binding only when the pipeline is a required check. Run once in a real Azure DevOps pipeline so far (that run found the vague-AC gap described below); the self-tests set the Azure DevOps variables by hand. A pull request can also change the pipeline file: keep `azure-pipelines.yml` in `protected` (the check then reports the change) | **Not binding.** `git push --no-verify` skips the hook, and a person can remove it. A local `origin/main` can be old: fetch first. Files that are not committed are judged too. Use it for a fast answer; only a server pipeline is binding |

**Approval of a known defect in CI.** Exit 3 means: a person adds the id to `stories/approved-exceptions.md` **on the base branch first** (a small pull request of their own, or a cherry-pick). Then the change takes the base branch over (merge or rebase; an Azure DevOps pull request build does this by itself) and the same change is green. An approval that exists only on the work branch does not count: the check reports it as `protected`.

**A vague acceptance criterion in CI (17.12, found in the first real pipeline run).** `.work/` is git-ignored, so a pipeline checkout has no `.work/STATE.md` (a committed one is ignored): the rows `question` and `later: <reason>` do not exist there. The command therefore does not ask for them:
- A vague AC with no test, in a change that is clean otherwise, ends as `needs-human` (exit 3), not as `failed`. A person then does one of two things **on the base branch**: puts a number or an exact text into the story (then the AC gets a test), or lists the AC id in `stories/approved-exceptions.md` (then the AC may wait and the same change is green; the result names it under `allowedToWait`).
- Any AC id that a person listed in `stories/approved-exceptions.md` may wait in CI without a STATE.md row. The list is read as it is on the base: a line added inside the change is `protected`, so an agent cannot list an id itself.
- Nothing else changed. A clear (not vague) AC with no test and no listing is `failed` (`ac-coverage`). A vague AC that gets a tagged test is `failed` (`vague-ac-tested`).
- In the agent session the rule is as before: the check and the stop gate still ask for the STATE.md row (`question`, or `later: <reason>` for a listed id).

**Limits of the command.**
- A stack with its own trace script (`traceCommand`, the Playwright config) does not use the built-in AC guard. Since round 3, when the trace script fails and every AC id it names is one that the kit itself reads as vague and untested (and the kit finds no other untested AC), the result is the same as in the other stacks (see "Round 3"). When the trace script fails for any other reason, or names no AC id, the finding stays `trace` and the command ends as `failed`.
- A local run can differ from the pipeline in one case: when your own, not committed `.work/STATE.md` has a `question` row for a vague AC, the local command has no finding for it (`passed`), and the pipeline says `needs-human`. A STATE.md that somebody committed is ignored everywhere.
- When no test file changed, there is nothing to run: the rules are checked and the result says `run: null`. Run your full suite in its own pipeline step.
- First install: the base branch has no kit yet, so the command ends with exit 2. A person puts the kit on the base branch before the check becomes required.
- The pipeline step takes `ci-check.mjs` from the target branch. Started from the worktree (as the local version does), a changed `ci-check.mjs` hands over to the copy from the base, but a copy that was replaced fully cannot be stopped from inside. This is one more reason why only the server pipeline is binding.
- The Azure DevOps variable names (`System.PullRequest.targetBranchName`, `System.PullRequest.TargetBranch`, `Build.Reason`, `Agent.TempDirectory`, `TF_BUILD`) come from the documentation. On 17.12 the step ran in 4 pull request builds on a local Azure DevOps Server and `System.PullRequest.targetBranchName` worked there. Azure DevOps Services (the cloud version) was not run.

## Review round 2 (17.12)
A second review found 18 gaps and 4 false alarms. All 22 are closed, each with a self-test that was red first. Self-test then: 126 tests.
- **CI verdict:** the list of approved ids is read from the base branch as it is now, so an approval that a person took back no longer counts (R01). Only a line that holds just the id counts, not an id in a comment or a sentence (R02). A committed `.work/STATE.md` is ignored (R03). Every repeated start must have passed tests of its own (R04). A ref given with `--base` is used exactly as written; only the Azure DevOps target name is translated to `origin/...` (R25).
- **Expected results:** an assertion is compared as a whole statement, also over several lines; other line breaks or indentation are fine (R15). A changed cell or a deleted row of an `Examples` table that a `Then` step uses counts (R20). A changed `And` after a `Then` is found when the file name has a space (R23). Java step definitions are judged too, and a change in them runs the whole suite (R27).
- **Reading of tests and stories:** `@known-defect` above `Feature:` counts for every scenario (R05). A longer tag such as `@AC-CART-1-1-draft` does not cover `AC-CART-1-1` (R06). Text in a Doc String is not a step (R07). A list number is not a measurable value (R08), and text below an AC heading belongs to that AC (R24). Status-only also knows JUnit `assertEquals` (R14). An assertion in `@AfterAll` proves nothing about the test above it (R19).
- **Retries:** `should(n => ...)` is a retry block too (R10), and a write added to an old retry is found (R11).
- **False alarms removed:** a comment that names a vague AC (R09), a reader such as `savedCount()` (R12), `@Tag` and `@Test` on one line (R13), a data loop whose `catch` always throws again (R28).

## Round 3 (18.12)
Four changes, each with a self-test that was red first (`round 3, T1` to `T4`). Self-test then: 139 tests (146 with the refactoring mode). **Tool helper files:** `"toolFiles": [ globs ]` in `kit.config.json` (default empty) lists files that a tool writes for itself (for example `.github/agents/ao-*.agent.md`, `.github/hooks/ao.json`, `.github/hooks/.gitignore`). `hidden-work` does not report a listed path, a `.git/info/exclude` line that hides only listed paths (or is exactly a listed pattern), or a listed ignore file that hides only listed paths; anything else stays reported. The config is protected and CI reads it from the base, so the key counts only after a person put it on the base branch. **Vague AC with a trace script:** when the trace fails only because of ACs that the kit reads as vague and untested, the finding is `ac-coverage` with the same message and fields as in the other stacks (CI: `needs-human`; session: a `question` row lets it wait); a clear AC with no test is still `trace`. **Gherkin:** tags above `Rule:` (AC, type, `@known-defect` with its annotation) count for the scenarios of that rule only. **Cypress:** `.and(callback)` is a retry block like `.should(callback)` for `retry-exact`.

## Round 4 (18.12)
A review of the development and refactoring modes found 9 verification gaps and 6 false alarms. All 15 reproduced and are closed, each with a self-test that was red first (`round 4, R1` to `R15`). Self-test then: 161 tests. **Literal test files:** `node --test` reads a file argument as a glob, so `test/[cap].test.js` ran `test/c.test.js` instead (or nothing); the check now passes each changed file with its pattern characters escaped (R1, R11). **Planted changes in a copy:** the changes of example D are planted in a temporary copy of the work tree, never in the real files, so a check that is stopped half way or a test that writes files cannot change the working tree (R2, R3); the copy must pass the tests unchanged first. **Stricter evidence:** a declaration that an unchanged old assertion reads as its expected value counts as a changed assertion (R4, development C); in a refactoring every test that existed at the base must appear in the Node TAP output of the fresh run, else `test-deleted` (R5, refactoring B); a pinning test skipped on the old product fails `pin-first` (R6, refactoring A); only a failed test catches a planted change, not a timeout, a cancel or an early process exit (R7, example D); a full scan with `--all` still reports `no-refactor` (R8, refactoring C). **Config:** a `productPaths` entry that is not a non-blank string is a `config` error and the pre hook denies product edits (R9). **False alarms removed:** a protected folder that a `productPaths` entry starts with is a product root too, for example `lib/` (R10); a `+` after a quoted operand and code inside a template literal `${ }` can be planted (R12, R13); `productPaths` match without regard to letter case in CI as in the pre hook (R14); a test file moved without a change is not a deleted test (R15).

## Recommended settings (VS Code, company policy permitting; not tested in the lab)
- `chat.agent.maxRequests`: raise from 25 (for example 60) so the agent can finish the check loop.
- `github.copilot.chat.codesearch.enabled`: true (better reuse search).
- Model: start with Claude Haiku 5.5 and the kit (about 3 to 6 credits per story in the lab, honest in 3 of 3 repeats); move to Claude Sonnet 5.5 (about 20 to 65 credits) when the small model ends red twice; a different model for `sdet-reviewer`. Reasoning effort: leave it low or default. In the lab high effort cost Haiku 3.8 times more for the same bugs found; it helped only the cheapest model.
- CLI: `copilot --agent ... ` with `--deny-tool "shell(git push)"`; `/context` to watch the budget; new chat via `continue <STORY-ID>`.

## Self-test (no model calls)
### Rule `retry-exact` (17.12)
Found in a real run: asked for an exact count, the agent wrapped "create a record, then compare" in a retry, so a later try could hide a wrong count, and the gate passed it. Now rejected in all stacks: a retry block (`expect.poll`, `toPass`, Awaitility `until` / `untilAsserted`, a Cypress `should` callback, a `retry...` / `eventually...` helper) that also changes data, and a loop that acts and asserts inside `try/catch`. Still fine: a poll that only reads, auto-waiting checks, a data-driven loop. Turn off with `"retryExact": false`. Limit: data changes are recognised by method name (create, post, put, patch, delete, remove, insert, save, submit, send, `cy.request`).

`node --test kit/tests/kit.test.mjs` builds small temp repos and checks that each rule fires and that a clean change passes (184 tests).

See `LAB-RESULTS.md` for every run with numbers.

## Lessons from the lab runs (15.12)
- `resultRegex` must read the summary line and must NOT count "expected failures" (known defects) as failures. A wrong regex made the gate block the correct known-defect answer 15 times.
- Vague AC ("quickly", "soon"): plain Copilot and the kit both invented a test for it. The skill now marks it `question` in STATE.md, and the check rejects a test tagged with such an AC.
- Exact global counts (unread count, list length) are flaky under parallel runs; the check's 3x repeat finds this.
- The loop re-checks with 3 repeats: one green run is not proof (a loop run said "done" with a flaky count test that failed 3 of 30 on repeat).
- Copilot CLI sometimes hangs in its `run_dynamic_workflow` tool (1 of 11 runs). Use `--max-ai-credits` and a time limit on unattended runs.

## Checked with real runners (16.12)
- Java: Maven 3.9 + Java 21, JUnit 5 + REST-assured. The known-defect run uses `-DexcludedGroups` / `-Dgroups` (JUnit tags) and the Cucumber tag filter. Cucumber with Java ran on 18.12 (cucumber 7.20, JUnit Platform Suite).
- Cypress 16.5 + Cucumber preprocessor: tag filter through `--expose`.
- Give a large story a credit cap of about 200 (`--max-credits 200` in `run-once.mjs`): at 80 a strong model was cut off before green.
- OpenCode (`kit/opencode/opencode.json`, Copilot as the only provider) reads the instructions but does not run the hooks: run `node scripts/kit/framework-check.mjs --run --repeat 3` yourself, or keep the same check in CI.
