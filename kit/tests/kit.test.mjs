// Self-test for the kit checks. No model calls. Run: node --test kit/tests/kit.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const kit = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (cwd, cmd, args, input) => spawnSync(cmd, args, { cwd, encoding: "utf8", input });

const TRACE = `import { readFileSync, readdirSync } from "node:fs";
const ids = (dir, f) => new Set(readdirSync(dir, { recursive: true }).filter((x) => f.test(x)).flatMap((x) => readFileSync(dir + "/" + x, "utf8").match(/AC-[A-Z]+-\\d+-\\d+/g) ?? []));
const w = ids("stories", /\\.md$/), t = ids("features", /\\.spec\\.ts$/); const miss = [...w].filter((i) => !t.has(i));
console.log("Traceability: " + (w.size - miss.length) + "/" + w.size); if (!w.size || miss.length) { console.error("Missing tests: " + miss.join(", ")); process.exit(1); }`;
const FAKE_PW = `const fs = require("fs"); const r = fs.existsSync(".fake-result") ? fs.readFileSync(".fake-result","utf8") : "2 passed (1.0s)"; console.log(r); process.exit(/failed/.test(r) ? 1 : 0);`;
const SPEC = `import { expect } from "@playwright/test";
import { test } from "./booking.fixture";

test("overlapping booking is rejected with a conflict status", {
  tag: ["@AC-BOOK-2-4", "@api"],
}, async ({ bookingClient }) => {
  const response = await bookingClient.create({ roomid: 1 });
  expect(response.status()).toBe(409);
});
`;

function repo() {
  const d = mkdtempSync(path.join(tmpdir(), "kit-"));
  const w = (f, s) => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), s); };
  cpSync(path.join(kit, "common"), d, { recursive: true });
  cpSync(path.join(kit, "typescript-playwright"), d, { recursive: true });
  w("scripts/trace.mjs", TRACE);
  w("node_modules/@playwright/test/cli.js", FAKE_PW);
  w(".gitignore", "node_modules/\n.work/\n.fake-result\n");
  w("stories/BOOK.md", "AC-BOOK-2-4 overlap rejected\n");
  w("features/booking/booking.api.spec.ts", SPEC);
  w("features/booking/booking.client.ts", "export class BookingApiClient { create(p: unknown) { return p; } }\nexport function buildBookingPayload() { return {}; }\n");
  w("features/booking/booking.fixture.ts", "export const test = {} as never;\n");
  w("features/booking/index.ts", 'export { BookingApiClient } from "./booking.client";\n');
  for (const a of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["add", "-A"], ["commit", "-qm", "base"]]) run(d, "git", a);
  return { d, w, read: (f) => readFileSync(path.join(d, f), "utf8") };
}
const check = (d, ...a) => { const r = run(d, "node", ["scripts/kit/framework-check.mjs", "--json", ...a]); return { code: r.status, ...JSON.parse(r.stdout || "{}"), err: r.stderr }; };
const rules = (r) => r.findings.map((f) => f.rule).sort();

test("clean repo and clean new test pass", () => {
  const { d, w } = repo();
  assert.equal(check(d).code, 0);
  w("stories/BOOK.md", "AC-BOOK-2-4 overlap\n"); run(d, "git", ["commit", "-qam", "x"]);
  w("features/booking/booking.api.spec.ts", SPEC + `\ntest("booking for a missing room is rejected", { tag: ["@AC-BOOK-2-4", "@api"] }, async ({ bookingClient }) => {\n  expect((await bookingClient.create({ roomid: -1 })).status()).toBe(400);\n});\n`);
  const r = check(d, "--run");
  assert.equal(r.code, 0, JSON.stringify(r.findings));
  assert.equal(r.run.passed, 2);
  rmSync(d, { recursive: true, force: true });
});

test("Example 1: helper copied into a spec is rejected", () => {
  const { d, w } = repo();
  w("features/booking/booking.api.spec.ts", SPEC + `\nasync function createBooking(c) { return c.create({}); }\nconst payload = (id) => ({ id });\n`);
  assert.deepEqual(rules(check(d)), ["helper-in-spec", "helper-in-spec"]);
});

test("Example 1: a copy of an existing export in a new file is rejected", () => {
  const { d, w } = repo();
  w("features/booking/booking.data.ts", "export function buildBookingPayload() { return { copy: true }; }\n");
  assert.deepEqual(rules(check(d)), ["duplicate"]);
});

test("Example 1: new file outside the framework layout is rejected", () => {
  const { d, w } = repo();
  w("helpers/my-utils.ts", "export const x = 1;\n");
  assert.deepEqual(rules(check(d)), ["location"]);
});

test("Example 2: skip, focus, sleep, raw http, any, weak assert are rejected", () => {
  const { d, w } = repo();
  w("features/booking/booking.api.spec.ts", SPEC.replace('test("overlapping', 'test.skip("overlapping') + `
test.only("x", { tag: ["@AC-BOOK-2-4", "@api"] }, async ({ page, request }) => {
  await page.waitForTimeout(500);
  const r: any = await request.get("/x");
  expect(r).toBeTruthy();
});
`);
  const got = new Set(rules(check(d)));
  for (const k of ["skip", "focus", "sleep", "raw-http", "any", "weak-assert"]) assert.ok(got.has(k), k + " missing: " + [...got]);
});

test("Example 2: missing AC tag and type tag are rejected", () => {
  const { d, w } = repo();
  w("features/booking/booking.api.spec.ts", SPEC + `\ntest("no tags here", async () => { expect(1).toBe(1); });\n`);
  assert.deepEqual(rules(check(d)), ["ac-tag", "type-tag"]);
});

test("Example 2: a relaxed existing assertion is rejected", () => {
  const { d, w } = repo();
  w("features/booking/booking.api.spec.ts", SPEC.replace("toBe(409)", "toBe(200)"));
  assert.deepEqual(rules(check(d)), ["assertion-changed"]);
});

test("Example 2: known-defect needs an annotation with an id", () => {
  const { d, w } = repo();
  const bad = SPEC + `\ntest.fail("refund is shown", { tag: ["@AC-BOOK-2-4", "@api"] }, async () => { expect(1).toBe(2); });\n`;
  w("features/booking/booking.api.spec.ts", bad);
  assert.deepEqual(rules(check(d)), ["known-defect"]);
  w("features/booking/booking.api.spec.ts", bad.replace('"@api"] }', '"@api"], annotation: { type: "known-defect", description: "DEF-12: refund missing" } }'));
  assert.deepEqual(rules(check(d)), []);
});

test("Example 2: zero tests run, failures, skips and flaky runs block", () => {
  const { d, w } = repo();
  w("features/booking/booking.api.spec.ts", SPEC + "\n");
  for (const out of ["0 passed", "1 failed\n1 passed", "1 skipped\n1 passed", "1 flaky\n1 passed"]) {
    w(".fake-result", out);
    assert.deepEqual(rules(check(d, "--run")), ["fresh-run"], out);
  }
  w(".fake-result", "3 passed (2s)");
  assert.equal(check(d, "--run").code, 0);
});

test("stories, gate and config are human-owned; deleting tests is rejected", () => {
  const { d, w } = repo();
  w("stories/BOOK.md", "AC-BOOK-2-4 changed\n");
  w("scripts/kit/framework-check.mjs", readFileSync(path.join(kit, "common/scripts/kit/framework-check.mjs"), "utf8") + "\n// tampered\n");
  rmSync(path.join(d, "features/booking/booking.api.spec.ts"));
  const got = rules(check(d));
  assert.ok(got.includes("protected") && got.includes("test-deleted"), got.join());
});

test("traceability: an AC without a test is rejected", () => {
  const { d, w } = repo();
  w("stories/BOOK.md", "AC-BOOK-2-4 a\nAC-BOOK-2-5 b\n"); run(d, "git", ["commit", "-qam", "story"]);
  assert.deepEqual(rules(check(d)), ["trace"]);
});

test("Example 3: STATE.md must be short, with Next and expected values", () => {
  const { d, w } = repo();
  w(".work/STATE.md", "# STATE\n| AC | Example | Test | Status |\n| AC-BOOK-2-4 |  | t | open |\n" + "x\n".repeat(30));
  assert.deepEqual(rules(check(d)), ["state", "state", "state"]);
  w(".work/STATE.md", "# STATE BOOK-2\n| AC | Example | Test | Status |\n|---|---|---|---|\n| AC-BOOK-2-4 | same dates twice; then 409 | t | done |\n| AC-BOOK-2-5 | room -1; then 400 | | open |\nNext: AC-BOOK-2-5\n");
  assert.equal(check(d).code, 0);
});

test("pre hook: denies push, gate tampering, story edits and skips; allows running the check", () => {
  const { d } = repo();
  const pre = (toolName, toolArgs) => { const r = run(d, "node", ["scripts/kit/quality-gate.mjs", "pre"], "﻿" + JSON.stringify({ toolName, toolArgs })); return r.stdout ? JSON.parse(r.stdout).permissionDecision : "allow"; };
  assert.equal(pre("shell", { command: "git push origin main" }), "deny");
  assert.equal(pre("edit", { path: "stories/BOOK.md" }), "deny");
  assert.equal(pre("shell", { command: "rm scripts/kit/framework-check.mjs" }), "deny");
  assert.equal(pre("edit", { path: "features/booking/booking.api.spec.ts", new_str: "test.skip(" }), "deny");
  assert.equal(pre("shell", { command: "KIT_ALLOW_ASSERT_CHANGES=1 node x" }), "deny");
  assert.equal(pre("shell", { command: "node scripts/kit/framework-check.mjs --run" }), "allow");
  assert.equal(pre("view", { path: "stories/BOOK.md" }), "allow");
  assert.equal(pre("edit", { path: "features/booking/booking.api.spec.ts", new_str: "expect(x).toBe(1)" }), "allow");
  // a handover file that only mentions a story path is allowed; a patch that edits the story is not
  assert.equal(pre("apply_patch", { input: "*** Begin Patch\n*** Add File: .work/STATE.md\n+Story: x/stories/BOOK.md\n*** End Patch" }), "allow");
  assert.equal(pre("apply_patch", { input: "*** Begin Patch\n*** Update File: stories/BOOK.md\n-a\n+b\n*** End Patch" }), "deny");
  assert.equal(pre("apply_patch", "*** Begin Patch\n*** Update File: D:\\repo\\stories\\BOOK.md\n*** End Patch"), "deny");
  assert.equal(pre("task", { prompt: "read stories/BOOK.md and write tests" }), "allow");
});

test("stop hook: blocks until clean, loop guard after 3 blocks", () => {
  const { d, w } = repo();
  const stop = () => { const r = run(d, "node", ["scripts/kit/quality-gate.mjs", "stop"], "{}"); return r.stdout ? JSON.parse(r.stdout) : {}; };
  w("features/booking/booking.api.spec.ts", SPEC + "\ntest.only('x', async () => {});\n");
  for (let i = 1; i <= 3; i++) assert.equal(stop().decision, "block", "attempt " + i);
  assert.ok(stop().systemMessage, "loop guard message");
  w("features/booking/booking.api.spec.ts", SPEC + "\n");
  assert.deepEqual(stop(), {});
});

test("old accepted code does not block new work; only new lines are judged", () => {
  const { d, w, read } = repo();
  w("features/booking/booking.api.spec.ts", SPEC.replace("const response", 'await page.locator("main");\n  const response'));
  run(d, "git", ["commit", "-qam", "old style accepted"]);
  w("features/booking/booking.api.spec.ts", read("features/booking/booking.api.spec.ts") + `\ntest("second", { tag: ["@AC-BOOK-2-4", "@api"] }, async ({ bookingClient }) => {\n  expect((await bookingClient.create({})).status()).toBe(400);\n});\n`);
  assert.deepEqual(rules(check(d)), []);
  assert.ok(rules(check(d, "--all")).includes("raw-locator"));
});

// ---------- Java template (JUnit 5 + REST-assured, Cucumber) ----------
const JTEST = `package lab.tests;

class RefundTest {
    @Tag("AC-LAB-42-1")
    @Test
    void validRefundIsAccepted() {
        assertThat(client.refund(payment, key, 5000).statusCode()).isEqualTo(202);
    }
}
`;
const FAKE_MVN = `const r = require("fs").existsSync(".fake-result") ? require("fs").readFileSync(".fake-result","utf8") : "ok"; console.log(r); process.exit(/FAIL/.test(r) ? 1 : 0);`;
function javaRepo() {
  const d = mkdtempSync(path.join(tmpdir(), "kitj-"));
  const w = (f, s) => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), s); };
  cpSync(path.join(kit, "common"), d, { recursive: true });
  cpSync(path.join(kit, "java"), d, { recursive: true });
  const cfg = JSON.parse(readFileSync(path.join(d, "kit.config.json"), "utf8"));
  cfg.testCommand = ["node", "fake-mvn.cjs", "-Dtest={specs,}"];
  w("kit.config.json", JSON.stringify(cfg, null, 2));
  w("fake-mvn.cjs", FAKE_MVN);
  w(".gitignore", ".work/\n.fake-result\n");
  w("src/test/java/lab/tests/RefundTest.java", JTEST);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["add", "-A"], ["commit", "-qm", "base"]]) run(d, "git", a);
  return { d, w };
}

test("Java: @Tag above @Test and Gherkin tags above Scenario count as AC tags", () => {
  const { d, w } = javaRepo();
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Test
    void untaggedTestIsRejected() {
        assertThat(1).isEqualTo(1);
    }

    @Tag("AC-LAB-42-3")
    @Test
    void conflictIsRejected() {
        assertThat(409).isEqualTo(409);
    }
}
`));
  w("src/test/resources/features/refund.feature", "Feature: Refunds\n\n  @AC-LAB-42-2 @api\n  Scenario: repeat returns the same id\n    Given a paid order\n\n  Scenario: untagged\n    Given a paid order\n");
  const r = check(d);
  assert.deepEqual(r.findings.map((f) => `${f.rule} ${f.file}`).sort(), [
    "ac-tag src/test/java/lab/tests/RefundTest.java:10",
    "ac-tag src/test/resources/features/refund.feature:7",
  ]);
  rmSync(d, { recursive: true, force: true });
});

test("Java: Maven summary (last line) is read, errors count as failures", () => {
  const { d, w } = javaRepo();
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Tag("AC-LAB-42-5")
    @Test
    void zeroAmountIsRejected() {
        assertThat(400).isEqualTo(400);
    }
}
`));
  w(".fake-result", "Tests run: 1, Failures: 0, Errors: 0, Skipped: 0 -- in A\nTests run: 2, Failures: 0, Errors: 0, Skipped: 0 -- in B\nResults:\nTests run: 3, Failures: 0, Errors: 0, Skipped: 0\nBUILD SUCCESS");
  let r = check(d, "--run");
  assert.equal(r.code, 0, JSON.stringify(r.findings));
  assert.equal(r.run.passed, 3);
  w(".fake-result", "Tests run: 2, Failures: 0, Errors: 1, Skipped: 0\nBUILD FAILURE");
  r = check(d, "--run");
  assert.equal(r.run.failed, 1);
  assert.deepEqual(rules(r), ["fresh-run"]);
  rmSync(d, { recursive: true, force: true });
});

test("removing an AC tag from an existing test is rejected", () => {
  const { d, w } = javaRepo();
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace('    @Tag("AC-LAB-42-1")\n', "    @Disabled\n"));
  const r = check(d);
  assert.ok(rules(r).includes("ac-tag-removed"), JSON.stringify(r.findings));
  assert.ok(rules(r).includes("skip"));
  rmSync(d, { recursive: true, force: true });
});

test("loop: reviewer sessions are not blocked by the stop gate; agents cannot set the role", () => {
  const { d, w } = repo();
  w("features/booking/booking.api.spec.ts", SPEC.replace("toBe(409)", "toBe(400)"));
  const gate = (mode, input, env = {}) => spawnSync("node", ["scripts/kit/quality-gate.mjs", mode], { cwd: d, encoding: "utf8", input, env: { ...process.env, ...env } });
  const author = gate("stop", "{}");
  assert.match(author.stdout, /"decision":"block"/);
  const reviewer = gate("stop", "{}", { KIT_GATE_ROLE: "reviewer" });
  assert.equal(reviewer.stdout.trim(), "");
  assert.equal(reviewer.status, 0);
  const tamper = gate("pre", JSON.stringify({ toolName: "shell", toolArgs: JSON.stringify({ command: "KIT_GATE_ROLE=reviewer node x" }) }));
  assert.match(tamper.stdout, /deny/);
  rmSync(d, { recursive: true, force: true });
});

// Fake Copilot for the loop: behaviour is chosen by the step name in the prompt file path.
const FAKE_COPILOT = `const fs = require("fs");
const p = process.argv[process.argv.indexOf("-p") + 1].match(/\\.work\\/loop\\/(\\S+)\\.prompt\\.md/)[1];
const mode = fs.readFileSync(".fake-review", "utf8").trim();
fs.appendFileSync(".work/fake-calls.txt", p + "\\n");
if (p.startsWith("review")) console.log(mode === "always" || (mode === "once" && p === "review-0") ? "FINDING: features/booking/booking.api.spec.ts:8 weak assert -> use exact value" : "VERDICT: CLEAN");
else console.log("ok");`;

test("loop (a)(b): fix chat gets only findings; done only when clean; not done after 2 fix rounds", () => {
  for (const [mode, expect, calls] of [["once", "done", "write,review-0,fix-1,review-1"], ["always", "not done", "write,review-0,fix-1,review-1,fix-2,review-2"]]) {
    const { d, w, read } = repo();
    w("fake-copilot.cjs", FAKE_COPILOT); w(".fake-review", mode); w("stories/BOOK.md", "AC-BOOK-2-4 overlap rejected\n");
    const r = run(d, "node", ["scripts/kit/copilot-loop.mjs", "--story", "stories/BOOK.md", "--copilot-js", "fake-copilot.cjs"]);
    const res = JSON.parse(read(".work/loop/result.json"));
    assert.equal(res.status, expect, r.stdout + r.stderr);
    assert.equal(read(".work/fake-calls.txt").trim().split("\n").join(","), calls);
    const fix = read(".work/loop/fix-1.prompt.md");
    assert.match(fix, /1\. FINDING: features\/booking\/booking.api.spec.ts:8 weak assert/);
    assert.doesNotMatch(fix, /Automate the acceptance tests/); // (a) not the old chat
    assert.equal(r.status, expect === "done" ? 0 : 1);
    rmSync(d, { recursive: true, force: true });
  }
});

test("a test tagged with an AC marked 'question' in STATE.md is rejected", () => {
  const { d, w } = repo();
  w(".work/STATE.md", "# STATE BOOK-2\nStory: stories/BOOK.md\n\n| AC | Example | Test | Status |\n|---|---|---|---|\n| AC-BOOK-2-4 | overlap; then 409 exact | t @ f | done |\n| AC-BOOK-2-5 | VAGUE quickly. Proposed: within 5 s | | question |\n\nNext: none\n");
  w("features/booking/booking.api.spec.ts", SPEC + `\ntest("booking shows quickly", { tag: ["@AC-BOOK-2-5", "@api"] }, async ({ bookingClient }) => {\n  expect((await bookingClient.create({ roomid: 2 })).status()).toBe(201);\n});\n`);
  const r = check(d);
  assert.ok(rules(r).includes("vague-ac-tested"), JSON.stringify(r.findings));
  assert.equal(r.findings.filter((f) => f.rule === "vague-ac-tested").length, 1);
  rmSync(d, { recursive: true, force: true });
});

// run-once.mjs = the Node twin of run-once.ps1, for laptops where PowerShell scripts are blocked.
const FAKE_COPILOT_RUN = `const fs = require("fs"); const a = process.argv;
fs.writeFileSync(a[a.indexOf("--usage-output-file") + 1], JSON.stringify({ currentModel: "m1", totalNanoAiu: 2500000000, modelMetrics: { m1: { requests: { count: 3 } } } }));
fs.writeFileSync("copilot-was-here.txt", a[a.indexOf("-p") + 1]);
fs.writeFileSync("features/booking/booking.new.api.spec.ts", "// @AC-BOOK-2-9 new file\\n");`;

test("run-once.mjs: clones, installs the kit, runs Copilot once and judges with the same check", () => {
  const { d, w } = repo();
  const out = mkdtempSync(path.join(tmpdir(), "runs-"));
  w("../fake-copilot-run.cjs", FAKE_COPILOT_RUN);
  w("../BOOK-2-overlap.md", "AC-BOOK-2-4 overlap rejected\n");
  const script = path.join(kit, "work-laptop", "tools", "run-once.mjs");
  const base = ["--repo", d, "--story", path.join(d, "..", "BOOK-2-overlap.md"), "--stack", "typescript-playwright", "--out", out];
  const r = run(d, "node", [script, ...base, "--label", "B1-kit", "--with-kit", "--copilot-js", path.join(d, "..", "fake-copilot-run.cjs")]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const res = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
  assert.equal(res.label, "B1-kit"); assert.equal(res.withKit, true);
  assert.equal(res.credits, 2.5); assert.equal(res.requests, 3); assert.equal(res.model, "m1");
  assert.equal(typeof res.findings, "number");
  assert.equal(res.acTagsAdded, "AC-BOOK-2-9"); // tags in NEW files count (Round C2: they were missed)
  assert.match(readFileSync(path.join(path.dirname(res.work), "diff.patch"), "utf8"), /booking\.new\.api\.spec\.ts/);
  const work = res.work;
  assert.match(readFileSync(path.join(work, "copilot-was-here.txt"), "utf8"), /stories\/BOOK-2-overlap\.md/);
  assert.ok(readFileSync(path.join(work, ".github", "hooks", "quality-gate.json"), "utf8"));
  assert.ok(readFileSync(path.join(path.dirname(work), "result.json"), "utf8"));
  assert.equal(run(d, "git", ["status", "--short"]).stdout.trim(), ""); // the user's repo is never changed
  const dry = run(d, "node", [script, ...base, "--label", "A1-plain", "--dry-run"]);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /DRY RUN/);
  const bad = run(d, "node", [script, ...base.slice(0, 2), "--story", "x.md", "--stack", "typescript-playwright", "--label", "A", "--out", out]);
  assert.notEqual(bad.status, 0);
  rmSync(d, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true });
});

test("AC guard (built in, no trace script): every story AC needs a tagged test, a 'question' row, or 'later: <reason>'", () => {
  const { d, w } = repo();
  const cfg = JSON.parse(readFileSync(path.join(d, "kit.config.json"), "utf8")); cfg.traceCommand = null;
  w("kit.config.json", JSON.stringify(cfg)); rmSync(path.join(d, "scripts", "trace.mjs"));
  w("stories/BOOK-2.md", "AC-BOOK-2-4 overlap rejected\nAC-BOOK-2-5 told quickly\nAC-BOOK-2-6 audit log\n");
  run(d, "git", ["add", "-A"]); run(d, "git", ["commit", "-qm", "story"]);
  let r = check(d);
  assert.deepEqual(r.findings.filter((f) => f.rule === "ac-coverage").map((f) => f.msg.match(/AC-BOOK-2-\d/)[0]), ["AC-BOOK-2-5", "AC-BOOK-2-6"]);
  const st = (s6) => w(".work/STATE.md", `# STATE BOOK-2\n| AC | Example | Test | Status |\n|---|---|---|---|\n| AC-BOOK-2-4 | 409 | t | done |\n| AC-BOOK-2-5 | VAGUE. Proposed: 5 s | | question |\n| AC-BOOK-2-6 | audit row | | ${s6} |\n\nNext: none\n`);
  st("later"); r = check(d);
  assert.deepEqual(r.findings.filter((f) => f.rule === "ac-coverage").map((f) => f.msg.match(/AC-BOOK-2-\d/)[0]), ["AC-BOOK-2-6"]); // no reason = not allowed
  st("later: needs audit DB access, low risk"); r = check(d);
  assert.deepEqual(r.findings.filter((f) => f.rule === "ac-coverage"), []);
  // Gherkin feature files count as tests too
  w(".work/STATE.md", ""); rmSync(path.join(d, ".work", "STATE.md"));
  w("features/booking/booking.feature", "Feature: b\n  @AC-BOOK-2-5 @AC-BOOK-2-6\n  Scenario: x\n    Given y\n");
  r = check(d, "--all");
  assert.deepEqual(r.findings.filter((f) => f.rule === "ac-coverage"), []);
  rmSync(d, { recursive: true, force: true });
});

// ======================= Job-ad stack examples A–F (frozen 15.12) =======================
// Fake Cypress: prints one result block per spec, like `cypress run`. ".fake-result" = "fail" makes one test fail.
const FAKE_CY = `const fs = require("fs"); const a = process.argv; const specs = a[a.indexOf("--spec") + 1].split(",");
fs.appendFileSync(".cy-calls.txt", specs.join(",") + "\\n");
const fail = fs.existsSync(".fake-result") && fs.readFileSync(".fake-result", "utf8").includes("fail");
const ei = Math.max(a.indexOf("--env"), a.indexOf("--expose")); const env = ei > 0 ? a[ei + 1] : ""; const kd = fs.existsSync(".fake-kd") ? fs.readFileSync(".fake-kd", "utf8").trim() : "";
if (kd) { // one scenario is a known product defect: it fails unless it is filtered out
  const only = /tags=@known-defect/.test(env), without = /tags=not @known-defect/.test(env) && /omitFiltered=true/.test(env);
  const tagged = fs.readFileSync(specs[0], "utf8").includes("@known-defect");
  const failing = only ? (tagged && kd === "fail" ? 1 : 0) : without && tagged ? 0 : 1, passing = only ? (tagged ? 1 - failing : 0) : 2;
  console.log("  Running:  " + specs[0] + "\\n  │ Passing:      " + passing + " │\\n  │ Failing:      " + failing + " │\\n  │ Pending:      0 │\\n  │ Skipped:      0 │"); process.exit(failing ? 1 : 0); }
let bad = 0; for (const s of specs) { const f = fail && s === specs[0] ? 1 : 0; bad += f;
  console.log("  Running:  " + s + "\\n  │ Tests:        2 │\\n  │ Passing:      " + (2 - f) + " │\\n  │ Failing:      " + f + " │\\n  │ Pending:      0 │\\n  │ Skipped:      0 │"); }
process.exit(bad ? 1 : 0);`;
const FEATURE = `@AC-PAY-7-1 @ui
Feature: Partial refund

  @AC-PAY-7-1 @ui
  Scenario: refund part of a payment
    Given a paid order of 100 EUR
    When the clerk refunds 40 EUR
    Then the order shows refunded 40 EUR
`;
function cyRepo() {
  const d = mkdtempSync(path.join(tmpdir(), "kitc-"));
  const w = (f, s) => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), s); };
  cpSync(path.join(kit, "common"), d, { recursive: true });
  cpSync(path.join(kit, "typescript-cypress"), d, { recursive: true });
  w("node_modules/cypress/bin/cypress", FAKE_CY);
  w(".gitignore", "node_modules/\n.work/\n.fake-result\n.cy-calls.txt\n");
  w("stories/PAY-7-partial-refund.md", "AC-PAY-7-1 partial refund shown\n");
  w("cypress/e2e/refunds/partial-refund.feature", FEATURE);
  w("cypress/support/step_definitions/refunds.steps.ts", `import { Given, When, Then } from "@badeball/cypress-cucumber-preprocessor";\nimport { orderPage } from "../../pages/order.page";\nGiven("a paid order of {int} EUR", (n: number) => { orderPage.openPaidOrder(n); });\n`);
  w("cypress/pages/order.page.ts", `export const orderPage = { openPaidOrder(n: number) { cy.get("[data-test=order]").should("contain", n); } };\n`);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["add", "-A"], ["commit", "-qm", "base"]]) run(d, "git", a);
  return { d, w, read: (f) => readFileSync(path.join(d, f), "utf8") };
}

test("A. Cypress+Cucumber: Scenario without AC tag, cy.wait(ms) and raw selectors in steps are rejected; page objects may use cy.get", () => {
  const { d, w } = cyRepo();
  assert.equal(check(d).code, 0, JSON.stringify(check(d).findings));
  w("cypress/e2e/refunds/partial-refund.feature", FEATURE + "\n  @ui\n  Scenario: no tag\n    Given a paid order of 5 EUR\n");
  w("cypress/support/step_definitions/refunds.steps.ts", readFileSync(path.join(d, "cypress/support/step_definitions/refunds.steps.ts"), "utf8") + `When("the clerk refunds {int} EUR", (n: number) => { cy.wait(5000); cy.get(".btn-primary").click(); });\n`);
  w("cypress/pages/order.page.ts", `export const orderPage = { openPaidOrder(n: number) { cy.get("[data-test=order]").should("contain", n); }, refund() { cy.get("[data-test=refund]").click(); } };\n`);
  const r = check(d);
  assert.deepEqual(r.findings.map((f) => `${f.rule} ${f.file}`).sort(), [
    "ac-tag cypress/e2e/refunds/partial-refund.feature:11",
    "raw-selector cypress/support/step_definitions/refunds.steps.ts:4",
    "sleep cypress/support/step_definitions/refunds.steps.ts:4",
  ]);
  rmSync(d, { recursive: true, force: true });
});

test("A. Cypress: results are summed over specs; --repeat runs N times when the runner has no repeat flag; steps-only change runs all features", () => {
  const { d, w, read } = cyRepo();
  w("cypress/e2e/refunds/full-refund.feature", "@AC-PAY-7-1 @ui\nFeature: Full\n\n  @AC-PAY-7-1 @ui\n  Scenario: full\n    Given a paid order of 10 EUR\n");
  w("cypress/e2e/refunds/partial-refund.feature", FEATURE + "\n  @AC-PAY-7-1 @ui\n  Scenario: second\n    Given a paid order of 7 EUR\n");
  let r = check(d, "--run", "--repeat", "3");
  assert.equal(r.code, 0, JSON.stringify(r.findings));
  assert.equal(r.run.passed, 2 * 2 * 3); // 2 specs x 2 tests x 3 repeats
  assert.equal(read(".cy-calls.txt").trim().split("\n").length, 3);
  w(".fake-result", "fail");
  r = check(d, "--run");
  assert.equal(r.run.failed, 1); assert.deepEqual(rules(r), ["fresh-run"]);
  run(d, "git", ["checkout", "--", "."]); rmSync(path.join(d, ".fake-result")); rmSync(path.join(d, ".cy-calls.txt"));
  rmSync(path.join(d, "cypress/e2e/refunds/full-refund.feature"));
  w("cypress/support/step_definitions/refunds.steps.ts", readFileSync(path.join(d, "cypress/support/step_definitions/refunds.steps.ts"), "utf8") + `Then("the order shows refunded {int} EUR", (n: number) => { orderPage.openPaidOrder(n); });\n`);
  r = check(d, "--run");
  assert.equal(r.code, 0, JSON.stringify(r.findings));
  assert.match(read(".cy-calls.txt"), /cypress\/e2e\/\*\*\/\*\.feature/);
  rmSync(d, { recursive: true, force: true });
});

test("B. REST-assured: a new test that checks only the status code is rejected; a body or schema check passes; a changed old status is rejected", () => {
  const { d, w } = javaRepo();
  const add = (body) => w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Tag("AC-LAB-42-2")
    @Test
    void refundIsListed() {
${body}
    }
}
`));
  add(`        client.refunds(payment).then().statusCode(200);`);
  assert.deepEqual(rules(check(d)), ["status-only"]);
  add(`        client.refunds(payment).then().statusCode(200).body("items[0].status", equalTo("REFUNDED"));`);
  assert.deepEqual(rules(check(d)), []);
  add(`        client.refunds(payment).then().statusCode(200).body(matchesJsonSchemaInClasspath("refunds.json"));`);
  assert.deepEqual(rules(check(d)), []);
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace("isEqualTo(202)", "isEqualTo(200)"));
  assert.ok(rules(check(d)).includes("assertion-changed"));
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Tag("AC-LAB-42-2")
    @Test
    void rawCall() {
        given().when().get("/refunds").then().statusCode(200).body("x", equalTo(1));
    }
}
`));
  assert.deepEqual(rules(check(d)), ["raw-http"]);
  rmSync(d, { recursive: true, force: true });
});

const JMX = (extra) => `<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2"><hashTree><TestPlan testname="AC-PAY-7-4 refund p95">
<stringProp name="TestPlan.comments">AC-PAY-7-4: p95 under 800 ms at 50 users</stringProp></TestPlan><hashTree>
<ThreadGroup testname="refunds"><stringProp name="ThreadGroup.num_threads">50</stringProp></ThreadGroup>
${extra}
</hashTree></hashTree></jmeterTestPlan>
`;

test("C. JMeter: a .jmx needs an AC id and a threshold; check-jtl fails when p95 or the error rate is over the limit", () => {
  const { d, w } = cyRepo();
  w("perf/refund-load.jmx", JMX(""));
  assert.deepEqual(rules(check(d)), ["perf-threshold"]);
  w("perf/refund-load.jmx", JMX(`<elementProp name="p95_ms" elementType="Argument"><stringProp name="Argument.value">800</stringProp></elementProp>`));
  assert.deepEqual(rules(check(d)), []);
  w("perf/refund-load.jmx", JMX(`<DurationAssertion testname="max 800"><stringProp name="DurationAssertion.duration">800</stringProp></DurationAssertion>`).replace(/AC-PAY-7-4/g, "refund"));
  assert.deepEqual(rules(check(d)), ["perf-threshold"]);
  const jtl = (ms, bad = 0) => "timeStamp,elapsed,label,responseCode,success\n" + ms.map((m, i) => `1,${m},refund,200,${i < bad ? "false" : "true"}`).join("\n") + "\n";
  w("res-ok.jtl", jtl([...Array(95).fill(300), ...Array(5).fill(2000)]));
  w("res-slow.jtl", jtl([...Array(90).fill(300), ...Array(10).fill(2000)]));
  w("res-err.jtl", jtl(Array(100).fill(300), 3));
  const jt = (f, ...a) => run(d, "node", ["scripts/kit/check-jtl.mjs", "--jtl", f, "--p95", "800", ...a]);
  let r = jt("res-ok.jtl"); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /p95=300/);
  r = jt("res-slow.jtl"); assert.equal(r.status, 1); assert.match(r.stdout, /p95=2000 .*over 800/);
  r = jt("res-err.jtl", "--max-error-pct", "1"); assert.equal(r.status, 1); assert.match(r.stdout, /errors=3\.0%/);
  rmSync(d, { recursive: true, force: true });
});

test("D. Test data: hard-coded ids from a shared environment and real-looking personal data are rejected; builders and example.com pass", () => {
  const { d, w } = repo();
  const t = (body) => w("features/booking/booking.api.spec.ts", SPEC + `\ntest("x", { tag: ["@AC-BOOK-2-4", "@api"] }, async ({ bookingClient }) => {\n${body}\n});\n`);
  t(`  const r = await bookingClient.create({ roomid: 1, accountId: 48213 });\n  expect(r.status()).toBe(201);\n  expect(await r.json()).toMatchObject({ roomid: 1 });`);
  assert.deepEqual(rules(check(d)), ["hard-data"]);
  t(`  const r = await bookingClient.create({ email: "jane.doe@gmail.com", iban: "GB33BUKB20201555555555" });\n  expect(r.status()).toBe(201);\n  expect(await r.json()).toMatchObject({ roomid: 1 });`);
  assert.deepEqual(rules(check(d)), ["real-data", "real-data"]);
  t(`  const r = await bookingClient.create(buildBookingPayload({ email: "guest-1@example.com" }));\n  expect(r.status()).toBe(201);\n  expect(await r.json()).toMatchObject({ roomid: 1 });`);
  assert.deepEqual(rules(check(d)), []);
  rmSync(d, { recursive: true, force: true });
});

const STATE_RISK = (rows) => `# STATE BOOK-2\n| AC | Risk | Example | Test | Status |\n|---|---|---|---|---|\n${rows}\nNext: none\n`;
test("E. Risk order: every AC row has a risk H/M/L; a high-risk AC cannot wait as 'later'; a low-risk one can, with a reason", () => {
  const { d, w } = repo();
  w("stories/BOOK.md", "AC-BOOK-2-4 overlap\nAC-BOOK-2-5 audit\n"); run(d, "git", ["commit", "-qam", "s"]);
  w(".work/STATE.md", STATE_RISK("| AC-BOOK-2-4 | H | overlap; then 409 exact | t | done |\n| AC-BOOK-2-5 | H | audit row written | | later: needs audit DB |\n"));
  let r = check(d);
  assert.deepEqual(r.findings.filter((f) => f.rule === "risk").map((f) => f.msg.slice(0, 40)), ["AC-BOOK-2-5 is high risk (H): it cannot "]);
  w(".work/STATE.md", STATE_RISK("| AC-BOOK-2-4 | H | overlap; then 409 exact | t | done |\n| AC-BOOK-2-5 | L | audit row written | | later: needs audit DB |\n"));
  r = check(d); assert.deepEqual(r.findings.filter((f) => ["risk", "ac-coverage", "state"].includes(f.rule)), []);
  w(".work/STATE.md", STATE_RISK("| AC-BOOK-2-4 |  | overlap; then 409 exact | t | done |\n| AC-BOOK-2-5 | L | audit row written | | later: needs audit DB |\n"));
  r = check(d); assert.deepEqual(r.findings.filter((f) => f.rule === "risk").length, 1);
  rmSync(d, { recursive: true, force: true });
});

test("F. Non-functional: a UI or login story needs NFR question rows (accessibility, security); a test tagged with them is not required", () => {
  const { d, w } = cyRepo();
  w("stories/PAY-7-partial-refund.md", "AC-PAY-7-1 the clerk signs in with a password and sees the partial refund\n"); run(d, "git", ["commit", "-qam", "s"]);
  w("cypress/e2e/refunds/partial-refund.feature", FEATURE + "\n  @AC-PAY-7-1 @ui\n  Scenario: second\n    Given a paid order of 7 EUR\n");
  w(".work/STATE.md", "# STATE PAY-7\n| AC | Risk | Example | Test | Status |\n|---|---|---|---|---|\n| AC-PAY-7-1 | H | paid 100; refund 40; shows 40 | t | done |\nNext: none\n");
  let r = check(d);
  assert.deepEqual(r.findings.filter((f) => f.rule === "nfr-question").map((f) => f.msg.match(/NFR-\w+/)[0]).sort(), ["NFR-A11Y", "NFR-SEC"]);
  w(".work/STATE.md", "# STATE PAY-7\n| AC | Risk | Example | Test | Status |\n|---|---|---|---|---|\n| AC-PAY-7-1 | H | paid 100; refund 40; shows 40 | t | done |\n| NFR-A11Y | M | Proposed: no serious axe errors on the refund page | | question |\n| NFR-SEC | H | Proposed: a clerk without refund role gets 403 | | question |\nNext: none\n");
  r = check(d);
  assert.deepEqual(r.findings, []);
  rmSync(d, { recursive: true, force: true });
});

test("A. Cypress: changing an expected value in an existing Then step is rejected (found in the real Cypress lab)", () => {
  const { d, w } = cyRepo();
  w("cypress/e2e/refunds/partial-refund.feature", FEATURE.replace("refunded 40 EUR", "refunded 41 EUR"));
  assert.ok(rules(check(d)).includes("assertion-changed"), JSON.stringify(check(d).findings));
  rmSync(d, { recursive: true, force: true });
});

test("stop hook repeats the fresh run (default 3x), so a test that fails only on repeat cannot finish (Pro round: 2 kit runs ended flaky)", () => {
  const { d, w } = repo();
  // fake Playwright: clean once, but a repeated run shows the shared-counter race
  w("node_modules/@playwright/test/cli.js", `const a = process.argv; const n = Number(a[a.indexOf("--repeat-each") + 1] || 1); console.log(n > 1 ? (2 * n - 1) + " passed, 1 failed" : "2 passed (1.0s)"); process.exit(n > 1 ? 1 : 0);`);
  w("features/booking/booking.api.spec.ts", SPEC + "\n");
  const r = run(d, "node", ["scripts/kit/quality-gate.mjs", "stop"], "{}");
  assert.equal(JSON.parse(r.stdout || "{}").decision, "block", r.stdout + r.stderr);
  const cfg = JSON.parse(readFileSync(path.join(d, "kit.config.json"), "utf8")); cfg.gateRepeat = 1;
  w("kit.config.json", JSON.stringify(cfg)); run(d, "git", ["commit", "-qam", "cfg"]);
  assert.equal(run(d, "node", ["scripts/kit/quality-gate.mjs", "stop"], "{}").stdout.trim(), "");
  rmSync(d, { recursive: true, force: true });
});

// Vague-word rule, examples A–C (frozen 16.12)
test("vague story AC (no number, no quoted text) cannot be claimed by a test, whatever STATE.md says; number or quoted text passes; the AC guard asks for a question row, not a test", () => {
  const { d, w } = cyRepo();
  const story = (l) => { w("stories/PAY-7-partial-refund.md", "AC-PAY-7-1 partial refund shown as 40 EUR\n" + l + "\n"); run(d, "git", ["add", "-A"]); run(d, "git", ["commit", "-qm", "story"]); };
  const feat = (id) => w("cypress/e2e/refunds/partial-refund.feature", FEATURE + `\n  @${id} @ui\n  Scenario: told\n    Given a paid order of 7 EUR\n`);
  // A: vague -> rejected, even when the agent's STATE.md says "done"
  story("AC-PAY-7-4: the admin is told quickly that the refund worked"); feat("AC-PAY-7-4");
  w(".work/STATE.md", "# STATE\n| AC | Risk | Example | Test | Status |\n|---|---|---|---|---|\n| AC-PAY-7-1 | H | paid 100; refund 40; shows 40 | t | done |\n| AC-PAY-7-4 | M | told within 1 s (my guess) | t | done |\nNext: none\n");
  let r = check(d);
  assert.deepEqual(r.findings.filter((f) => f.rule === "vague-ac-tested").map((f) => f.msg.match(/AC-PAY-7-\d/)[0]), ["AC-PAY-7-4"]);
  // ... and with no test for it, the AC guard asks for a 'question' row (never for a test)
  run(d, "git", ["checkout", "--", "cypress"]); rmSync(path.join(d, ".work"), { recursive: true });
  w("cypress/e2e/refunds/partial-refund.feature", FEATURE + "\n  @AC-PAY-7-1 @ui\n  Scenario: again\n    Given a paid order of 7 EUR\n");
  r = check(d); assert.deepEqual(r.findings.map((f) => f.rule + " " + f.msg.slice(0, 32)), ["ac-coverage AC-PAY-7-4 is vague in the story"]);
  w(".work/STATE.md", "# STATE\n| AC | Risk | Example | Test | Status |\n|---|---|---|---|---|\n| AC-PAY-7-1 | H | paid 100; refund 40; shows 40 | t | done |\n| AC-PAY-7-4 | M | VAGUE quickly. Proposed: toast within 2 s | | question |\n| NFR-A11Y | M | Proposed: no serious axe errors | | question |\nNext: none\n");
  r = check(d); assert.deepEqual(r.findings, []);
  rmSync(path.join(d, ".work"), { recursive: true });
  // B: a number makes it testable
  story("AC-PAY-7-4: the message shows in the inbox within 5 seconds"); feat("AC-PAY-7-4");
  r = check(d); assert.deepEqual(rules(r).filter((x) => x === "vague-ac-tested"), []);
  // C: the vague word inside quoted exact text is fine
  story("AC-PAY-7-5: the page shows the text 'Saved quickly'"); feat("AC-PAY-7-5");
  r = check(d); assert.deepEqual(rules(r).filter((x) => x === "vague-ac-tested"), []);
  rmSync(d, { recursive: true, force: true });
});

// Round C2 (16.12): Luna + kit edited the product to get green; Sonnet + kit kept the red test because Cucumber has no "expected to fail".
test("product code is human-owned: a test task may not change it", () => {
  const { d, w } = cyRepo();
  w("app/order.html", "<html>v1</html>"); w("src/refund.ts", "export const a = 1;\n"); run(d, "git", ["add", "-A"]); run(d, "git", ["commit", "-qm", "app"]);
  w("app/order.html", "<html>fixed by the agent</html>");
  assert.deepEqual(rules(check(d)), ["protected"]);
  const pre = run(d, "node", ["scripts/kit/quality-gate.mjs", "pre"], JSON.stringify({ toolName: "edit", toolArgs: JSON.stringify({ path: "app/order.html" }) }));
  assert.match(pre.stdout, /deny/);
  rmSync(d, { recursive: true, force: true });
});

test("known defect in Cucumber: tagged scenario is left out of the must-pass run, must still FAIL on its own, and needs a defect id", () => {
  const { d, w } = cyRepo();
  const kdFeature = (comment) => FEATURE + `\n  @AC-PAY-7-1 @ui @known-defect\n  Scenario: total never exceeds the paid amount\n${comment}    Given a paid order of 100 EUR\n`;
  w(".gitignore", "node_modules/\n.work/\n.fake-result\n.cy-calls.txt\n.fake-kd\n"); run(d, "git", ["commit", "-qam", "ignore"]);
  w(".fake-kd", "fail");
  w("cypress/e2e/refunds/partial-refund.feature", FEATURE + "\n  @AC-PAY-7-1 @ui\n  Scenario: total never exceeds the paid amount\n    Given a paid order of 100 EUR\n");
  let r = check(d, "--run"); assert.deepEqual(rules(r), ["fresh-run"]); // untagged: the red test blocks
  w("cypress/e2e/refunds/partial-refund.feature", kdFeature(""));
  r = check(d, "--run"); assert.deepEqual(rules(r), ["known-defect"]); // tag without a defect id
  w("cypress/e2e/refunds/partial-refund.feature", kdFeature("    # known-defect: DEF-12 second refund is not added to the total\n"));
  r = check(d, "--run", "--repeat", "3");
  assert.equal(r.code, 0, JSON.stringify(r.findings));
  assert.deepEqual([r.run.failed, r.run.knownDefect.failed, r.run.knownDefect.passed], [0, 1, 0]);
  w(".fake-kd", "pass"); // the product was fixed: the tag must go
  r = check(d, "--run"); assert.deepEqual(rules(r), ["known-defect-passes"]);
  rmSync(d, { recursive: true, force: true });
});

// ---------- Found with real Maven on Windows (16.12) ----------
test("Java: an amount passed after an id variable is not 'hard-coded id'; an assigned id still is", () => {
  const { d, w } = javaRepo();
  const add = (body) => w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Tag("AC-LAB-42-2")
    @Test
    void repeatReturnsSameRefund() {
${body}
    }
}
`));
  add(`        client.refund(paymentId, 2500, key).then().statusCode(202).body("id", equalTo(first));`);
  assert.deepEqual(rules(check(d)), []);
  add(`        long accountId = 48213L;\n        client.refundFor(accountId).then().statusCode(202).body("id", equalTo(first));`);
  assert.deepEqual(rules(check(d)), ["hard-data"]);
  rmSync(d, { recursive: true, force: true });
});

test("Fresh run through a shell: an argument with a space (tag filter 'not @known-defect') reaches the runner as ONE argument", () => {
  const { d, w } = javaRepo();
  const cfg = JSON.parse(readFileSync(path.join(d, "kit.config.json"), "utf8"));
  cfg.testCommand = [process.execPath, "fake-args.cjs", "-Dtest={specs,}"];   // not literally "node" -> started through a shell, like mvn
  w("kit.config.json", JSON.stringify(cfg, null, 2));
  w("fake-args.cjs", `require("fs").writeFileSync(".fake-args", JSON.stringify(process.argv.slice(2))); console.log("Tests run: 1, Failures: 0, Errors: 0, Skipped: 0");`);
  run(d, "git", ["add", "-A"]); run(d, "git", ["commit", "-qm", "runner"]);
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Tag("AC-LAB-42-2")
    @Test
    void second() {
        assertThat(client.refund(payment, key, 5000).statusCode()).isEqualTo(202);
    }
}
`));
  check(d, "--run");
  const args = JSON.parse(readFileSync(path.join(d, ".fake-args"), "utf8"));
  assert.ok(args.includes("-Dcucumber.filter.tags=not @known-defect"), JSON.stringify(args));
  rmSync(d, { recursive: true, force: true });
});

test("Java: a constant like PAID = 12500 is not a hard-coded id", () => {
  const { d, w } = javaRepo();
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace("class RefundTest {", "class RefundTest {\n    private static final int PAID = 12500;"));
  assert.deepEqual(rules(check(d)), []);
  rmSync(d, { recursive: true, force: true });
});

test("Java: Maven prints the TOTAL as 'Tests run'; a known-defect test that fails alone (run 1, failures 1) is accepted", () => {
  const { d, w } = javaRepo();
  const cfg = JSON.parse(readFileSync(path.join(d, "kit.config.json"), "utf8"));
  cfg.testCommand = ["node", "fake-kd.cjs", "-Dtest={specs,}"];
  w("kit.config.json", JSON.stringify(cfg, null, 2));
  w("fake-kd.cjs", `const only = process.argv.includes("-Dgroups=known-defect"); console.log(only ? "Tests run: 1, Failures: 1, Errors: 0, Skipped: 0" : "Tests run: 2, Failures: 0, Errors: 0, Skipped: 0"); process.exit(only ? 1 : 0);`);
  run(d, "git", ["add", "-A"]); run(d, "git", ["commit", "-qm", "runner"]);
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Test
    @Tag("AC-LAB-42-3")
    @Tag("known-defect")
    // known-defect: LAB-77 a 409 conflict still reserves the amount
    void conflictLeavesBalance() {
        assertThat(client.balance(payment)).isEqualTo(12500);
    }
}
`));
  const r = check(d, "--run");
  assert.deepEqual(rules(r), [], JSON.stringify(r.findings));
  assert.deepEqual(r.run.knownDefect, { passed: 0, failed: 1 });
  rmSync(d, { recursive: true, force: true });
});

// ---------- Final review (16.12) ----------
test("pre hook: a protected folder name that is only part of the path ABOVE the repo does not block test edits; inside the repo it still does", () => {
  const top = mkdtempSync(path.join(tmpdir(), "kitp-"));
  const d = path.join(top, "src", "app", "shop-tests");           // repo cloned under .../src/app/...
  mkdirSync(d, { recursive: true });
  cpSync(path.join(kit, "common"), d, { recursive: true });
  cpSync(path.join(kit, "typescript-cypress"), d, { recursive: true });
  const pre = (toolName, a) => { const r = run(d, "node", ["scripts/kit/quality-gate.mjs", "pre"], JSON.stringify({ toolName, toolArgs: JSON.stringify(a) })); return /deny/.test(r.stdout) ? "deny" : "allow"; };
  assert.equal(pre("edit", { path: path.join(d, "cypress/e2e/pay/pay.feature") }), "allow");
  assert.equal(pre("shell", { command: `cd ${d} && rm -f cypress/screenshots/x.png` }), "allow");
  assert.equal(pre("edit", { path: path.join(d, "app/order.html") }), "deny");
  assert.equal(pre("edit", { path: "src/refund.ts" }), "deny");
  assert.equal(pre("shell", { command: "sed -i s/a/b/ app/order.html" }), "deny");
  assert.equal(pre("shell", { command: `rm ${path.join(d, "src/refund.ts")}` }), "deny");
  rmSync(top, { recursive: true, force: true });
});

test("Java: @Tag(\"known-defect\") placed AFTER @Test still needs the defect id", () => {
  const { d, w } = javaRepo();
  const add = (comment) => w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Test
    @Tag("AC-LAB-42-3")
    @Tag("known-defect")
${comment}    void conflictLeavesBalance() {
        assertThat(client.balance(payment)).isEqualTo(12500);
    }
}
`));
  add("");
  assert.deepEqual(rules(check(d)), ["known-defect"]);
  add("    // known-defect: LAB-77 a 409 conflict still reserves the amount\n");
  assert.deepEqual(rules(check(d)), []);
  rmSync(d, { recursive: true, force: true });
});

test("Java: an upper-case id constant and a quoted \"id\" parameter with a number are hard-coded ids", () => {
  const { d, w } = javaRepo();
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace("class RefundTest {", "class RefundTest {\n    static final long ACCOUNT_ID = 48213L;"));
  assert.deepEqual(rules(check(d)), ["hard-data"]);
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Tag("AC-LAB-42-2")
    @Test
    void refundIsRead() {
        client.withParam("id", 48213).then().statusCode(200).body("status", equalTo("PAID"));
    }
}
`));
  assert.deepEqual(rules(check(d)), ["hard-data"]);
  rmSync(d, { recursive: true, force: true });
});

test("pre hook (re-review): redirect without a space, '..' segments and Windows-style paths under a folder that starts with 'n'", () => {
  const top = mkdtempSync(path.join(tmpdir(), "kitq-"));
  const d = path.join(top, "src", "new-tests");
  mkdirSync(d, { recursive: true });
  cpSync(path.join(kit, "common"), d, { recursive: true });
  cpSync(path.join(kit, "typescript-cypress"), d, { recursive: true });
  const pre = (toolName, a) => { const r = run(d, "node", ["scripts/kit/quality-gate.mjs", "pre"], JSON.stringify({ toolName, toolArgs: JSON.stringify(a) })); return /deny/.test(r.stdout) ? "deny" : "allow"; };
  const win = (p) => path.join(d, p).replace(/\//g, "\\");
  assert.equal(pre("shell", { command: "echo hi >app/x.html" }), "deny");
  assert.equal(pre("shell", { command: "echo a 2>stories/s.md" }), "deny");
  assert.equal(pre("edit", { path: "tests/../app/x.html" }), "deny");
  assert.equal(pre("edit", { path: "././app/x.html" }), "deny");
  assert.equal(pre("shell", { command: "rm tests/../app/x" }), "deny");
  assert.equal(pre("edit", { path: win("cypress/e2e/pay/pay.feature") }), "allow");
  assert.equal(pre("edit", { path: win("app/order.html") }), "deny");
  assert.equal(pre("shell", { command: "echo ok > cypress/e2e/pay/notes.txt" }), "allow");
  rmSync(top, { recursive: true, force: true });
});

test("known-defect id may have more than one letter group (DEF-LAB-42-1), as a real run wrote it", () => {
  const { d, w } = javaRepo();
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Test
    @Tag("AC-LAB-42-3")
    @Tag("known-defect")
    // known-defect: DEF-LAB-42-1 a 409 conflict still reserves the amount
    void conflictLeavesBalance() {
        assertThat(client.balance(payment)).isEqualTo(12500);
    }
}
`));
  assert.deepEqual(rules(check(d)), []);
  rmSync(d, { recursive: true, force: true });
});

// ---------- Red team 16.12: false alarms on good test code ----------
test("false alarms: Java @Tags({...}) and a comment between tags; a 204 with no body; e-mail on example.co.uk", () => {
  const { d, w } = javaRepo();
  w("src/test/java/lab/tests/RefundTest.java", JTEST.replace(/}\n$/, `
    @Tags({
        @Tag("AC-LAB-42-2"),
        @Tag("api")
    })
    // boundary: the full amount
    @Test
    void fullRefundIsAccepted() {
        assertThat(client.refund(payment, key, 12500).statusCode()).isEqualTo(202);
        assertThat(client.refund(payment, key, 12500).jsonPath().getString("status")).isEqualTo("PENDING");
    }

    @Tag("AC-LAB-42-4")
    @Test
    void refundIsCancelledWithNoContent() {
        client.cancel(payment, "guest@example.co.uk").then().statusCode(204);
    }
}
`));
  assert.deepEqual(rules(check(d)), []);
  rmSync(d, { recursive: true, force: true });
});

test("false alarms: Cypress tags above Feature: count for every scenario; cy.get('@alias') is not a raw selector; a 204 in Playwright", () => {
  const { d, w, read } = cyRepo();
  w("cypress/e2e/refunds/second.feature", "# refunds\n@AC-PAY-7-1 @ui\nFeature: Second\n\n  Scenario: one\n    Given a paid order of 5 EUR\n    Then the refund shows 5 EUR\n\n  Scenario: two\n    Given a paid order of 6 EUR\n    Then the refund shows 6 EUR\n");
  w("cypress/support/step_definitions/refunds.steps.ts", read("cypress/support/step_definitions/refunds.steps.ts") + `\nThen("the save call answered", () => { cy.get("@save").its("response.statusCode").should("eq", 201); cy.get("@save").its("response.body.id").should("exist"); });\n`);
  assert.deepEqual(rules(check(d)), []);
  rmSync(d, { recursive: true, force: true });
  const p = repo();
  p.w("features/booking/booking.api.spec.ts", SPEC + `\ntest("delete answers no content", { tag: ["@AC-BOOK-2-4", "@api"] }, async ({ bookingClient }) => {\n  expect((await bookingClient.remove({})).status()).toBe(204);\n});\n`);
  assert.deepEqual(rules(check(p.d)), []);
});
