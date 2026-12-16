#!/usr/bin/env node
// Kit framework check. Runs outside the model: the agent cannot "decide" it passed.
// Usage: node scripts/kit/framework-check.mjs [--base <git ref>] [--all] [--run] [--repeat N] [--json]
//   --base   compare with this ref (default HEAD = uncommitted work). CI: the PR target branch.
//   --all    check every spec, not only changed ones.
//   --run    also run the changed specs fresh and require: >0 passed, 0 failed, 0 skipped, 0 flaky.
//   --repeat run each changed spec N times (flakiness check, use in CI).
// Exit 0 = clean. Exit 1 = findings (printed one per line, or as JSON).
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const flag = (name) => argv.includes(name);
const cfgPath = opt("--config", "kit.config.json");
if (!existsSync(cfgPath)) { console.error(`kit: ${cfgPath} not found`); process.exit(2); }
const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
const rx = (s) => new RegExp(s);
const sh = (cmd, args, extra = {}) => spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20, ...extra });
// Through a shell (mvn, npx) the arguments are joined into one line: quote the ones with a space, or
// "-Dcucumber.filter.tags=not @known-defect" arrives as two arguments and Maven reads "@known-defect" as a phase.
const shq = (a) => (/[\s&|<>^]/.test(a) && !/^".*"$/.test(a) ? `"${a}"` : a);
const runCmd = (c) => (c[0] === "node" ? sh(c[0], c.slice(1)) : sh(shq(c[0]), c.slice(1).map(shq), { shell: true }));
const git = (...a) => sh("git", a).stdout ?? "";
const lines = (s) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const norm = (p) => p.replace(/\\/g, "/");

let base = opt("--base", process.env.KIT_BASE || "HEAD");
if (base.startsWith("refs/heads/")) base = "origin/" + base.slice("refs/heads/".length);
const findings = [];
const add = (file, rule, msg) => findings.push({ file, rule, msg });

// .work/STATE.md rows, read by the header (columns: AC | [Risk |] Example | Test | Status).
const STATE = ".work/STATE.md";
const stateRows = () => {
  if (!existsSync(STATE)) return null;
  let cols = null; const rows = [];
  for (const l of readFileSync(STATE, "utf8").split(/\r?\n/)) {
    if (!l.trim().startsWith("|")) continue;
    const c = l.split("|").slice(1, -1).map((x) => x.trim());
    if (/^AC$/i.test(c[0] ?? "")) { cols = c.map((x) => x.toLowerCase()); continue; }
    if (!/^(AC|NFR)-/.test(c[0] ?? "")) continue;
    const at = (name, dflt) => { const i = (cols ?? []).findIndex((x) => x.startsWith(name)); return c[i >= 0 ? i : dflt] ?? ""; };
    const hasRisk = (cols ?? []).some((x) => x.startsWith("risk"));
    rows.push({ id: c[0], risk: hasRisk ? at("risk", 1) : null, example: at("example", 1), test: at("test", 2), status: at("status", 3) });
  }
  return rows;
};
const isQuestion = (r) => /question|vague/i.test(r.status);
const isLater = (r) => /^(later|manual)\s*:\s*\S.{2,}/i.test(r.status);

// Vague ACs, read from the human-owned stories: a vague word, and no number and no quoted exact text.
// The agent cannot clear this: only a human edit of the story (a measurable value) does.
const vagueIds = () => {
  if (cfg.vagueCheck === false || !cfg.acTag) return [];
  const words = cfg.vagueWords ?? ["quickly", "quick", "fast", "soon", "promptly", "timely", "immediately", "user-friendly", "friendly", "intuitive", "easy", "easily", "appropriate", "appropriately", "as expected", "properly", "correctly", "reasonable", "good", "nice", "clear", "clearly", "seamless", "smooth", "efficient", "robust", "etc"];
  const wordRe = new RegExp(`\\b(${words.map((x) => x.replace(/[-.]/g, "\\$&")).join("|")})\\b`, "i");
  const idRe = new RegExp(cfg.acTag.replace(/^@/, ""));
  const out = new Set();
  const dir = cfg.storiesDir ?? "stories/";
  for (const f of lines(git("ls-files", dir)).concat(lines(git("ls-files", "--others", "--exclude-standard", dir))).map(norm).filter((x) => existsSync(x)))
    for (const l of readFileSync(f, "utf8").split(/\r?\n/)) {
      const id = l.match(idRe)?.[0]; if (!id) continue;
      const rest = l.replace(id, "").replace(/"[^"]*"|'[^']*'|`[^`]*`|\u201c[^\u201d]*\u201d/g, " QUOTED ");
      if (wordRe.test(rest) && !/\d/.test(rest) && !/QUOTED/.test(rest)) out.add(id);
    }
  return [...out];
};

// ---------- which files changed ----------
const changed = flag("--all")
  ? lines(git("ls-files")).concat(lines(git("ls-files", "--others", "--exclude-standard")))
  : lines(git("diff", "--name-only", "--diff-filter=ACMR", base))
      .concat(lines(git("ls-files", "--others", "--exclude-standard")));
const changedSet = [...new Set(changed.map(norm))].filter((f) => existsSync(f));
const deleted = flag("--all") ? [] : lines(git("diff", "--name-only", "--diff-filter=D", base)).map(norm);
const untracked = new Set(lines(git("ls-files", "--others", "--exclude-standard")).map(norm));
const isSpec = (f) => rx(cfg.specPattern).test(f);
const inScope = (f) => !/^(node_modules|\.work|test-results|playwright-report|target|build)\//.test(f);
const specs = changedSet.filter((f) => isSpec(f) && inScope(f));
const code = changedSet.filter((f) => inScope(f) && (cfg.codeExtensions ?? []).some((e) => f.endsWith(e)));

// ---------- rule: protected paths are human-owned ----------
for (const f of changedSet.concat(deleted)) {
  if ((cfg.protected ?? []).some((p) => f.startsWith(p)) && !flag("--all"))
    add(f, "protected", "human-owned file changed (story, gate or config). Revert it or ask the human.");
}
// ---------- rule: deleting tests needs a human ----------
for (const f of deleted) if (isSpec(f)) add(f, "test-deleted", "a test file was deleted. Only a human may do that.");

// ---------- rule: new files only in the framework's places ----------
for (const f of changedSet) {
  if (!untracked.has(f) && !flag("--all")) continue;
  if (!(cfg.codeExtensions ?? []).some((e) => f.endsWith(e)) && !isSpec(f)) continue;
  if (!inScope(f)) continue;
  if (!(cfg.allowedNewFiles ?? []).some((p) => rx(p).test(f)) && untracked.has(f))
    add(f, "location", "new file outside the framework layout. Put it where the framework expects it (see kit.config.json allowedNewFiles).");
}

// Only new or changed lines are judged, so old accepted code does not block new work.
// (--all and new files: every line.)
const addedLines = (f) => {
  if (flag("--all") || untracked.has(f)) return null;
  const set = new Set();
  for (const m of git("diff", "-U0", base, "--", f).matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = start; i < start + n; i++) set.add(i);
  }
  return set;
};

// ---------- rules inside each changed spec ----------
for (const f of specs) {
  const text = readFileSync(f, "utf8");
  const ln = (idx) => text.slice(0, idx).split("\n").length;
  const fresh = addedLines(f);
  const isNew = (idx) => !fresh || fresh.has(ln(idx));
  if (cfg.specLocation && !rx(cfg.specLocation).test(f))
    add(f, "location", `spec is not where the framework keeps specs (${cfg.specLocation}).`);
  for (const r of cfg.forbiddenInSpecs ?? []) {
    for (const m of text.matchAll(new RegExp(r.re, "g"))) if (isNew(m.index)) add(`${f}:${ln(m.index)}`, r.id, r.why);
  }
  for (const r of cfg.helperInSpec ?? []) {
    for (const m of text.matchAll(new RegExp(r, "gm"))) if (isNew(m.index))
      add(`${f}:${ln(m.index)}`, "helper-in-spec", "helper defined inside a spec. Reuse an existing step/client/fixture, or add a new one in the framework's step place.");
  }
  // every test carries an AC tag (and a type tag if configured)
  const starts = [...text.matchAll(new RegExp(cfg.testStart, "gm"))].map((m) => m.index);
  // Tags written on the lines just above a test (Java @Tag, Gherkin @AC-...) belong to that test,
  // so each test's text starts at its own tag lines and stops where the next test's tag lines start.
  const froms = starts.map((s, i) => {
    let from = s;
    if (!cfg.tagLinesAbove) return from;
    const above = rx(cfg.tagLinesAbove), prev = starts[i - 1] ?? -1;
    for (;;) {
      const end = text.lastIndexOf("\n", from - 1);
      if (end <= prev) break;
      const begin = text.lastIndexOf("\n", end - 1) + 1;
      if (begin <= prev || !above.test(text.slice(begin, end))) break;
      from = begin;
    }
    return from;
  });
  const fileLevelTag = cfg.fileTagBlock && new RegExp(cfg.fileTagBlock).test(text);
  starts.forEach((s, i) => {
    if (!isNew(s)) return;
    const head = text.slice(froms[i], Math.min(froms[i + 1] ?? text.length, s + (cfg.tagWindow ?? 400)));
    if (!fileLevelTag && !rx(cfg.acTag).test(head)) add(`${f}:${ln(s)}`, "ac-tag", "test has no acceptance-criterion tag. Tag it with the AC it proves.");
    if (cfg.typeTag && !fileLevelTag && !rx(cfg.typeTag).test(head)) add(`${f}:${ln(s)}`, "type-tag", `test has no type tag (${cfg.typeTag}).`);
    // The marker sits at the test start (Playwright test.fail) or in the tag lines above it (Cucumber, JUnit).
    // JUnit tags may stand above OR below @Test, so the whole head (tag lines + start of the test) is searched.
    if (cfg.knownDefectStart && rx(cfg.knownDefectStart).test(cfg.tagLinesAbove ? head : head.slice(0, 40))) {
      const block = text.slice(cfg.tagLinesAbove ? froms[i] : s, froms[i + 1] ?? text.length);
      if (!rx(cfg.knownDefectAnnotation).test(block))
        add(`${f}:${ln(s)}`, "known-defect", "expected-failure test needs a known-defect annotation with a defect id.");
    }
    // API test that proves only a success status, nothing about the body or schema
    if (cfg.statusOnly) {
      const block = text.slice(s, starts[i + 1] ?? text.length);
      if (rx(cfg.statusOnly.status).test(block) && !rx(cfg.statusOnly.body).test(block))
        add(`${f}:${ln(s)}`, "status-only", "the test checks only the status code. Also assert the body fields or the schema that the AC names.");
    }
  });
}

// ---------- rule: no weakened assertions in existing tests ----------
if (!flag("--all")) {
  const tracked = specs.filter((f) => !untracked.has(f));
  if (tracked.length) {
    const diff = git("diff", "-U0", base, "--", ...tracked);
    let file = "";
    const removed = {}, tagsGone = {}, tagsAdded = {};
    const acAll = new RegExp(cfg.acTag, "g");
    for (const l of diff.split(/\r?\n/)) {
      const m = l.match(/^\+\+\+ b\/(.*)$/); if (m) { file = m[1]; continue; }
      if (l.startsWith("+") && !l.startsWith("+++")) for (const t of l.match(acAll) ?? []) (tagsAdded[file] ??= new Set()).add(t);
      if (!l.startsWith("-") || l.startsWith("---")) continue;
      if (rx(cfg.assertion).test(l)) removed[file] = (removed[file] ?? 0) + 1;
      for (const t of l.match(acAll) ?? []) (tagsGone[file] ??= new Set()).add(t);
    }
    // an AC tag removed from an existing test hides the AC from the trace: the human decides
    for (const [f, set] of Object.entries(tagsGone)) {
      const gone = [...set].filter((t) => !tagsAdded[f]?.has(t));
      if (gone.length) add(f, "ac-tag-removed", `AC tag(s) removed from existing tests: ${gone.join(", ")}. Ask first.`);
    }
    for (const [f, n] of Object.entries(removed))
      if (!process.env.KIT_ALLOW_ASSERT_CHANGES)
        add(f, "assertion-changed", `${n} existing assertion line(s) removed or changed. Expected results are the human's decision: ask first.`);
  }
}

// ---------- rule: a new export must not duplicate an existing one (copied helper) ----------
if (cfg.exportName && code.length) {
  const all = lines(git("ls-files")).map(norm).filter((f) => inScope(f) && (cfg.codeExtensions ?? []).some((e) => f.endsWith(e)) && existsSync(f));
  const known = new Map();
  const changedNow = new Set(code);
  for (const f of all) {
    if (changedNow.has(f)) continue;
    for (const m of readFileSync(f, "utf8").matchAll(new RegExp(cfg.exportName, "gm"))) known.set(m[1], f);
  }
  for (const f of code) {
    if (isSpec(f)) continue;
    const added = untracked.has(f) ? readFileSync(f, "utf8")
      : git("diff", "-U0", base, "--", f).split(/\r?\n/).filter((l) => l.startsWith("+")).map((l) => l.slice(1)).join("\n");
    for (const m of added.matchAll(new RegExp(cfg.exportName, "gm")))
      if (known.has(m[1])) add(f, "duplicate", `"${m[1]}" already exists in ${known.get(m[1])}. Reuse it instead of a copy.`);
  }
}

// ---------- rule: performance plans (JMeter .jmx) carry their AC and a threshold ----------
const perfRe = rx(cfg.perfPattern ?? "\\.jmx$");
for (const f of changedSet.filter((x) => perfRe.test(x) && inScope(x))) {
  const t = readFileSync(f, "utf8");
  const hasAc = new RegExp(cfg.acTag.replace(/^@/, "")).test(t);
  const hasLimit = rx(cfg.perfThreshold ?? 'name="(p\\d\\d_ms|threshold_ms|max_error_pct)"|<DurationAssertion').test(t);
  if (!hasAc || !hasLimit)
    add(f, "perf-threshold", `performance plan needs ${hasAc ? "" : "the AC id it proves (in TestPlan comments)"}${!hasAc && !hasLimit ? " and " : ""}${hasLimit ? "" : "a threshold (p95_ms variable or DurationAssertion) with the AC's exact number"}. Check results with scripts/kit/check-jtl.mjs.`);
}

// ---------- rule: no real personal data in new test code ----------
if (cfg.realDataCheck !== false) {
  const email = /[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g, okDomain = /(^|\.)(example\.[a-z]{2,}(\.[a-z]{2,})?|test|example|invalid|local|localhost)$/i;
  const iban = /\b[A-Z]{2}\d{2}[A-Z]{4}\d{6,26}\b/g;
  for (const f of changedSet.filter((x) => inScope(x) && !x.startsWith("stories/") && (isSpec(x) || (cfg.codeExtensions ?? []).some((e) => x.endsWith(e))))) {
    const text = readFileSync(f, "utf8"), fresh = addedLines(f), lnOf = (i) => text.slice(0, i).split("\n").length;
    for (const m of text.matchAll(email)) if ((!fresh || fresh.has(lnOf(m.index))) && !okDomain.test(m[1]) && !m[0].startsWith("@"))
      add(`${f}:${lnOf(m.index)}`, "real-data", `"${m[0]}" looks like a real e-mail address. Use a generated one on example.com.`);
    for (const m of text.matchAll(iban)) if (!fresh || fresh.has(lnOf(m.index)))
      add(`${f}:${lnOf(m.index)}`, "real-data", "looks like a real IBAN. Use a generated test value from a data builder.");
  }
}

// ---------- rule: traceability (every AC in the stories has a test) ----------
if (cfg.traceCommand) {
  const t = sh(cfg.traceCommand[0], cfg.traceCommand.slice(1));
  if (t.status !== 0) add("traceability", "trace", ((t.stdout ?? "") + (t.stderr ?? "")).trim().split("\n").slice(-2).join(" "));
}
// Built-in AC guard when the repo has no trace script: every AC id in the stories must be tagged in a test
// (spec or .feature file), or wait in .work/STATE.md as "question" or "later: <reason>" / "manual: <reason>".
if (!cfg.traceCommand && cfg.acGuard !== false && cfg.acTag) {
  const storiesDir = cfg.storiesDir ?? "stories/";
  const all = [...new Set(lines(git("ls-files")).concat(lines(git("ls-files", "--others", "--exclude-standard"))).map(norm))].filter((f) => existsSync(f));
  const idRe = () => new RegExp(cfg.acTag.replace(/^@/, ""), "g");
  const ids = (files) => new Set(files.flatMap((f) => readFileSync(f, "utf8").match(idRe()) ?? []));
  const wanted = ids(all.filter((f) => f.startsWith(storiesDir) && /\.(md|txt|feature)$/i.test(f)));
  const tested = ids(all.filter((f) => inScope(f) && !f.startsWith(storiesDir) && (isSpec(f) || f.endsWith(".feature") || perfRe.test(f))));
  const waiting = new Set((stateRows() ?? []).filter((r) => isQuestion(r) || isLater(r)).map((r) => r.id));
  const vagueSet = new Set(vagueIds());
  for (const id of [...wanted].sort())
    if (!tested.has(id) && !waiting.has(id))
      add("traceability", "ac-coverage", vagueSet.has(id)
        ? `${id} is vague in the story (no number, no exact text). Do not write a test: add a row for it in .work/STATE.md with Status "question" and a proposed example, and ask the human.`
        : `${id} has no test tagged with it. Add one, or mark it in .work/STATE.md as "question" (vague) or "later: <reason>".`);
}

// ---------- rule: a vague AC in the story cannot be claimed by a test ----------
const vagueNow = vagueIds();
const tagged = (text, id) => new RegExp(`(^|[^\\w-])@?${id.replace(/[-]/g, "\\-")}(?![\\w-])`).test(text);
for (const f of specs) {
  const text = readFileSync(f, "utf8");
  for (const id of vagueNow) if (tagged(text, id))
    add(f, "vague-ac-tested", `${id} is vague in the story (no number, no exact text), but a test is tagged with it. Do not guess: remove the test and the tag, and ask the human to put a measurable value in the story.`);
}

// ---------- rule: the handover file is small and has expected values ----------
const rowsNow = stateRows();
if (rowsNow) {
  const s = readFileSync(STATE, "utf8").split(/\r?\n/);
  if (s.length > 31) add(STATE, "state", `STATE.md has ${s.length} lines; keep it at 30 or fewer.`);
  if (!s.some((l) => /^Next:/i.test(l.trim()))) add(STATE, "state", "STATE.md has no 'Next:' line.");
  const acRows = rowsNow.filter((r) => r.id.startsWith("AC-"));
  if (!acRows.length) add(STATE, "state", "STATE.md has no AC rows.");
  for (const r of rowsNow) if (r.example.length < 8) add(STATE, "state", `row ${r.id}: no example with an expected value.`);
  // Risk-based order: every row has H/M/L; a high-risk AC is never put off.
  for (const r of acRows) {
    if (r.risk === null) continue;
    if (!/^[HML]$/i.test(r.risk)) add(STATE, "risk", `${r.id} has no risk. Write H, M or L (impact x likelihood); test H first.`);
    else if (/^H$/i.test(r.risk) && isLater(r)) add(STATE, "risk", `${r.id} is high risk (H): it cannot wait as "later". Test it now, or ask the human to lower its risk.`);
  }
  // A vague AC waits for the human: no test may claim it yet.
  const questions = acRows.filter(isQuestion).map((r) => r.id);
  for (const f of specs) {
    const text = readFileSync(f, "utf8");
    for (const q of questions.filter((x) => !vagueNow.includes(x))) if (new RegExp(`(^|[^\\w-])@?${q.replace(/[-]/g, "\\-")}(?![\\w-])`).test(text))
      add(f, "vague-ac-tested", `${q} is marked "question" in STATE.md, but a test is tagged with it. Ask the human for the expected value first.`);
  }
  // Non-functional questions: a UI story needs an accessibility row, a sign-in / role story a security row.
  const storyText = lines(git("ls-files", cfg.storiesDir ?? "stories/")).filter((f) => existsSync(f)).map((f) => readFileSync(f, "utf8")).join("\n");
  const has = (id) => rowsNow.some((r) => r.id === id);
  const ui = specs.some((f) => /@ui\b/.test(readFileSync(f, "utf8")));
  if (ui && !has("NFR-A11Y") && !/accessib|a11y|wcag|screen reader|keyboard/i.test(storyText))
    add(STATE, "nfr-question", 'UI story without an accessibility AC: add a row "NFR-A11Y | M | Proposed: <for example no serious axe errors on the page> | | question" for the human.');
  if (/sign(s|ed)? ?in|log ?in|password|authori[sz]|authenticat|permission|\brole\b/i.test(storyText) && !has("NFR-SEC") && !/\b40[13]\b|forbidden|unauthori[sz]ed|lock(ed)? out/i.test(storyText))
    add(STATE, "nfr-question", 'sign-in or role story without a security AC: add a row "NFR-SEC | H | Proposed: <for example a user without the role gets 403> | | question" for the human.');
}

// ---------- fresh run of the changed specs ----------
let run = null;
if ((flag("--run") || flag("--repeat")) && specs.length) {
  const repeat = Number(opt("--repeat", "1"));
  // Only runnable specs go to the runner (Cucumber: .feature files, not step files). Only steps changed: run them all.
  let runnable = cfg.runSpecPattern ? specs.filter((f) => rx(cfg.runSpecPattern).test(f)) : specs;
  if (!runnable.length && cfg.runAllSpecs) runnable = [cfg.runAllSpecs];
  const files = runnable.map((f) => (cfg.testTarget ? f.replace(rx(cfg.testTarget.from), cfg.testTarget.to) : f));
  const nativeRepeat = cfg.testCommand.includes("{repeat}");
  const cmd = cfg.testCommand.flatMap((a) => (a === "{specs}" ? files : a === "{repeat}" ? [String(repeat)] : [a.replace("{specs,}", files.join(","))]))
    .filter((a, i, arr) => !(repeat === 1 && cfg.repeatFlag && (a === cfg.repeatFlag || arr[i - 1] === cfg.repeatFlag)));
  // Known product defects (runners with no "expected to fail", for example Cucumber): the tagged tests are left out of
  // the must-pass run, then run alone, where every one of them must still FAIL. A pass means: remove the tag.
  const kd = cfg.knownDefect;
  const kdHere = kd && runnable.some((f) => existsSync(f) && rx(kd.tag).test(readFileSync(f, "utf8")));
  const main = kd ? cmd.concat(kd.excludeArgs) : cmd;
  // A runner without a repeat option (Maven, Cypress) is started N times: flakiness shows up the same way.
  const outs = [], codes = [];
  for (let k = 0; k < (nativeRepeat ? 1 : repeat); k++) {
    const r = runCmd(main);
    outs.push((r.stdout ?? "") + (r.stderr ?? "")); codes.push(r.status);
  }
  const out = outs.join("\n");
  // Summary per start: the LAST match (Maven prints one line per class, then the total), or the SUM (Cypress prints one block per spec).
  const one = (o, re) => { const all = [...o.matchAll(new RegExp(re.source, "g"))].map((m) => Number(m[1])); return cfg.resultSum ? all.reduce((a, b) => a + b, 0) : all.pop() ?? 0; };
  const num = (re) => outs.reduce((a, o) => a + one(o, re), 0);
  run = { passed: num(rx(cfg.resultRegex.passed)), failed: num(rx(cfg.resultRegex.failed)) + num(rx(cfg.resultRegex.errors ?? "$^")), skipped: num(rx(cfg.resultRegex.skipped)), flaky: num(rx(cfg.resultRegex.flaky ?? "$^")), exit: codes.find((c) => c !== 0) ?? 0, specs: files };
  if (kdHere) {
    const k = runCmd(cmd.concat(kd.onlyArgs));
    const ko = (k.stdout ?? "") + (k.stderr ?? "");
    run.knownDefect = { passed: one(ko, rx(cfg.resultRegex.passed)), failed: one(ko, rx(cfg.resultRegex.failed)) + one(ko, rx(cfg.resultRegex.errors ?? "$^")) };
    if (cfg.resultRegex.passedIsTotal) run.knownDefect.passed -= run.knownDefect.failed;
    if (run.knownDefect.passed > 0 || run.knownDefect.failed === 0)
      add("run", "known-defect-passes", `known-defect tests: passed=${run.knownDefect.passed} failed=${run.knownDefect.failed}. A known-defect test must fail while the defect is open. If the product is fixed, remove the tag; if no test ran, check the tag.`);
  }
  if (run.exit !== 0 || run.failed || run.passed === 0 || run.skipped || run.flaky)
    add("run", "fresh-run", `fresh run: passed=${run.passed} failed=${run.failed} skipped=${run.skipped} flaky=${run.flaky} exit=${run.exit}. ${out.trim().split("\n").slice(-6).join(" / ")}`);
}

const result = { base, changedSpecs: specs, findings, run, commit: git("rev-parse", "--short", "HEAD").trim() };
if (flag("--json")) console.log(JSON.stringify(result, null, 2));
else {
  console.log(`kit framework-check @ ${result.commit} vs ${base}: ${specs.length} changed spec(s), ${findings.length} finding(s)`);
  if (run) console.log(`fresh run: passed=${run.passed} failed=${run.failed} skipped=${run.skipped} flaky=${run.flaky}`);
  for (const x of findings) console.log(`- [${x.rule}] ${x.file}: ${x.msg}`);
}
process.exit(findings.length ? 1 : 0);
