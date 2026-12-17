---
name: story-to-tests
description: Use when asked to automate tests for a user story or its acceptance criteria (from stories/, Jira or Azure DevOps) inside this framework. Reuses existing steps, keeps a small handover file, and proves the result with a fresh independent check.
---
# Story to tests

If `.work/STATE.md` already exists for this story, use the `continue-story` skill instead.

1. **Read narrowly.** The story (file in `stories/`, or the work item through the Azure DevOps / Jira MCP tool), `AGENTS.md`, the framework guidelines, the target area's public entry (`features/<slice>/index.ts` or the steps package) and ONE existing test in that area. Do not scan the whole repo.
2. **Reuse inventory.** List what already exists for this story: fixtures, clients, data builders, UI helpers / page objects, step definitions (grep exported names). Write it down before any code.
3. **Write `.work/STATE.md`** from `STATE.template.md` (max 30 lines). One row per AC with a concrete example: "given <data>, when <action>, then <exact expected value>".
   **Vague AC** (no measurable expected value, for example "quickly", "soon", "user-friendly", "appropriate", "as expected"): do NOT write a test for it and do NOT tag any test with its id. Set its Status to `question`, write a proposed concrete example for the human to approve (for example "a new message shows in the inbox within 5 s"), and list it under "Questions" in the final answer. The check rejects a test tagged with an AC whose status is `question`. The check also reads the story itself: an AC with a vague word and no number or quoted exact text can never be claimed by a test, whatever STATE.md says. Only the human can clear that, by editing the story.
   **Every AC is covered (AC guard).** Each AC id in the story must end with a real test tagged with it (the tag of the test itself; an id in a comment or in text does not count). Two exceptions, both decided by the story or a person, not by you: Status exactly `question` for an AC that the story itself leaves vague; `later: <reason>` or `manual: <reason>` only when a person has listed the AC id in `stories/approved-exceptions.md`. You never edit that file: if an AC cannot be automated now, say so and name the id the human would have to add. Never drop an AC silently.
   **Risk order.** Give each AC a risk `H`, `M` or `L` (impact on money, data or users × how likely it breaks). Write the H tests first. Only an `L` (or `M`) AC may wait, as `later: <reason>`, and only with the person's approval above; an `H` AC never waits.
   **Non-functional questions.** For a UI story with no accessibility AC, add a row `NFR-A11Y | M | Proposed: <for example no serious axe errors on the page> | | question`. For a sign-in, role or permission story with no security AC, add `NFR-SEC | H | Proposed: <for example a user without the role gets 403> | | question`. Do not write tests for them until the human confirms.
   **Performance AC** (a number like "p95 under 800 ms at 50 users"): one JMeter plan `perf/<name>.jmx` with the AC id in the TestPlan comments and the exact number as a `p95_ms` variable; it runs in the performance stage, not on every PR.
   **Test data.** Create data in the test (builder or API) and use what it returns. Never copy ids from a shared environment and never use real personal data.
   Other unclear points:
   - pair mode: ask the human ONE question, then continue;
   - autonomous mode: write the assumption under `Assumptions:` and STOP if it would decide an expected result.
4. **One AC at a time.** Write the test first, run it alone and look at the failure or pass message. Each test needs at least one check that can fail on the AC's exact value (the check rejects empty tests, `expect(1).toBe(1)`, a value compared with itself, a scenario with no `Then`). Add a new helper only if the inventory has none, and only in the framework's place for it. Tag the test with its AC id.
5. **Product disagrees with the AC?** Keep the expected value. Mark the NEW test as a known defect (see the instructions file), draft the defect in `.work/defects/<ID>.md` from `templates/defect.md`, and tell the human. Never skip or relax. The test must fail on its assertion, not by a crash. The defect id needs a person: the check reports `known-defect-unapproved` until a person adds the id to `stories/approved-exceptions.md`. That is the expected end state: the gate then lets you stop with the result "needs a person"; report the ids, do not edit the file, do not say done.
6. **After each AC:** update its row in STATE.md (test title, file, result), and set `Next:`.
7. **Context budget.** After 3 ACs, or when the chat feels long (use `/context` in the CLI), save STATE.md and tell the human: "Start a new chat with: continue <STORY-ID>".
8. **Proof before done.** Run `node scripts/kit/framework-check.mjs --run --repeat 3`. Fix the cause of every finding (never the check). Do not commit, move tags, change `.gitignore` or hide files to get a clean result: the stop gate compares with the commit where the session started and reports hidden work. If the gate still has findings after 3 blocks, the result is FAILED (`.work/GATE-RESULT.json`): say so. Final answer:
   - table `AC | test title | file | fresh-run result`;
   - the check's first line (commit, counts);
   - "Not checked:" (for example: other browsers, data volume, flakiness beyond one run).
