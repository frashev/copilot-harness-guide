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
fs.writeFileSync("copilot-was-here.txt", a[a.indexOf("-p") + 1]);`;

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
