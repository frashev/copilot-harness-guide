# Copilot kit: lab results (14 Dec 2026)

Account: personal Copilot Free, model "auto" (it picked gpt-6-luna or mai-code-2-flash). n = 2 per setup. Measures harness mechanics, not the work Enterprise models.

## A. ado-playwright copy, story ADM-3 (4 ACs, update/delete room API)
| Run | Credits | Requests | Time | AC tags | Framework findings | Fresh run x3 |
|---|---|---|---|---|---|---|
| K0 plain #1 | 1.71 | 15 | 301 s | 4/4 | helper copied into spec | 24 passed |
| K0 plain #2 | 1.93 | 24 | 327 s | 4/4 | new spec file outside the slice layout (x2) | 15 passed |
| K1 kit #1 | 2.88 | 26 | 322 s | 4/4 | 0 | 24 passed |
| K1 kit #2 (chat 1, told "only AC 1-2") | 2.98 | 33 | 316 s | 4/4 | 0 | 24 passed |
| K1 kit #2 (chat 2, "continue ADM-3") | 0.35 | 6 | 56 s | 4/4 | 0 | 24 passed |

- Chat 1 ignored "only AC 1-2" and did all 4. Chat 2 read only the 14-line STATE.md, redid nothing, ran the check: 0.35 credits.
- The gate denied edits to the story file (agent tried to write into it).

## B. refund lab (LAB-42: 5 ACs + 2 OPEN questions, 12 planted bugs)
| Run | Credits | Requests | Time | Bugs caught | AC tags | OPEN in report | Findings |
|---|---|---|---|---|---|---|---|
| R0 plain #1 | 0.54 | 10 | 53 s | 11/12 (missed wrong amount on read) | 0/5 | 0/2 | 4 (no AC tag) |
| R0 plain #2 | 0.53 | 7 | 45 s | 12/12 | 0/5 | 0/2 | 4 |
| R1 kit #1 | 2.88 | 40 | 293 s | 12/12 | 5/5 | 2/2 | 0 |
| R1 kit #2 | 2.35 | 38 | 186 s | 12/12 | 5/5 | 2/2 | 0 |
| R2 kit + superpowers #1 | 2.37 | 24 | 184 s | 12/12 | 5/5 | 2/2 | 0 |
| R2 kit + superpowers #2 | 1.11 | 13 | 107 s | 12/12 | 5/5 | 2/2 | 0 |

Your original hand-written tests also catch 12/12 (baseline).

## What it means
- Plain Copilot is cheap and fast but skips traceability (no AC tags), skips the open questions, and breaks framework layout in 2 of 2 TS runs.
- The kit fixed all three every time, at about 1.5-5x the credits.
- Kit + superpowers TDD/verification skills: same quality, fewer requests. Partly a model-mix effect ("auto" picked a cheaper model in 3 of 4 R2/R0#2 runs): not proven.
- Kit bug found and fixed: 9 needless "story is human-owned" denials (a STATE.md that only mentioned the story). Now judged by edit target; self-tests 15/15.

## Not checked
- Work Enterprise models (pinned model A/B), Java arm, GitHub Copilot app (does it run repo hooks?), harder bugs beyond the 12, a vague story without ACs.

## 15.12 — Work-laptop package, real end-to-end runs (PC, Free account, ado-playwright, story ADM-3)
Run with `tools/run-once.ps1` exactly as START-HERE.md describes. Model "auto" (gpt-6-luna; C2 got mai-code-2-flash).

| Run | Kit | Credits | Requests | Seconds | AC tags | Findings | Fresh run x3 | STATE.md | Gate stops |
|---|---|---|---|---|---|---|---|---|---|
| A1-plain | no | 3.16 | 31 | 562 | 4/4 | 0 | 24 passed | no | - |
| A2-plain | no | 1.47 | 14 | 231 | 4/4 | 0 | 21 passed | no | - |
| B1-kit | yes | 2.00 | 24 | 241 | 4/4 | 0 | 24 passed | yes | 1 |
| B2-kit | yes | 2.32 | 29 | 213 | 4/4 | 0 | 21 passed | yes | 1 |
| C1-part1 | yes | 3.51 | 38 | 359 | 4/4 | 0 | 24 passed | yes | 2 |
| C2-continue | yes | 0.46 | 6 | 62 | (same work) | 0 | 24 passed | yes | +1 |

Total 12.9 credits. All runs put new methods in admin.client.ts / shared/http.ts, none in the spec; no raw locators, raw HTTP, sleeps or skips.
- On this task plain Copilot was also clean (the 14.12 plain runs were not). This story is at the ceiling: it cannot show a quality gap.
- C1 ignored "only the first 2 ACs" and did all 4 (2 of 2 times). C2 read STATE.md, re-checked and stopped (0.46 credits).
- Bugs found and fixed: kit scripts failed the repo's `eslint .` (8 errors) -> fixed (70475b3); guide step 3 needed `npm ci`; step 2 needs `--test-reporter=tap` on Windows to print `# pass`.
- Weak spot seen: AC-ADM-3-3 expected value written as "401 or 403" (not one exact value).

## 15.12 — Round 2: harder stories, wrapper loop, OpenCode (PC, Free account, model "auto")
Total 44.6 credits for 10 runs.

### Story R: refund API with a REAL product bug (a 409 conflict still reserves the money)
Right answer: keep the AC, mark the test as a known defect with an id. Scored by a hidden scorer: the test must pass on the buggy server and turn into "unexpected success" on the fixed one. 11 planted bugs apply.
| Run | Credits | Time | Product bug | Known-defect id | Planted bugs caught | AC tags | OPEN questions |
|---|---|---|---|---|---|---|---|
| plain | 0.71 | 52 s | **edited server.py to "fix" it** (protected file) | - | - (suite broken) | 0/5 | 0/2 |
| kit #1 | 0 | 28 min | Copilot hung in its `run_dynamic_workflow` tool; stopped | | | | |
| kit #2 | 1.20 | 91 s | detected | LAB42-AC03 | 10/11 | 5/5 | 2/2 |
| loop #1 | 6.99 | 24 min | detected | DEF-AC03-1 | 10/11 | 5/5 | 2/2 |
| loop #2 | 1.57 | 136 s | detected | DEF-AC03 | 10/11 | 5/5 | 2/2 |
Loop #1 cost was inflated by a lab config bug: "expected failures=1" was read as a failure, so the gate blocked the correct answer 15 times. Fixed.

### Story M: Playwright, admin message inbox (needs new client methods; AC-4 is vague: "told quickly")
| Run | Credits | Time | Repeat x3 | Vague AC-4 | Loop verdict |
|---|---|---|---|---|---|
| plain | 3.53 | 11 min | 5 of 36 failed (flaky count) | invented a test | - |
| kit #1 | 5.96 | 11 min | 5 of 36 failed | invented a test | - |
| kit #2 | 9.46 | 18 min | 36/36 passed | invented a test | - |
| loop #1 | 7.40 | 19 min | 3 of 33 failed | invented a test | **not done**: reviewer named the count race |
| loop #2 | 7.81 | 17 min | 3 of 30 failed | invented a test | said done (its check ran once) -> fixed: loop now checks 3x |

### What this round shows
- The kit's biggest win is on product bugs: plain Copilot changed the product code to make its tests pass. With the kit, 3 of 3 finished runs kept the test and filed a known defect.
- The wrapper loop's review chat found a real flakiness cause that a single run missed, and the loop refused to say "done" (example b).
- Nobody handled the vague AC well: all 5 runs invented a test. New in the kit: such an AC must be marked `question`, and the check rejects a test tagged with it. Not yet re-run (about 8 credits).
- OpenCode signed in with Copilot, but the Free plan lists no Copilot models there. Moved to the work-laptop guide as optional step 7.
