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
const git = (...a) => sh("git", a).stdout ?? "";
const lines = (s) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const norm = (p) => p.replace(/\\/g, "/");

let base = opt("--base", process.env.KIT_BASE || "HEAD");
if (base.startsWith("refs/heads/")) base = "origin/" + base.slice("refs/heads/".length);
const findings = [];
const add = (file, rule, msg) => findings.push({ file, rule, msg });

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
    if (cfg.knownDefectStart && rx(cfg.knownDefectStart).test(head.slice(0, 40))) {
      const block = text.slice(s, starts[i + 1] ?? text.length);
      if (!rx(cfg.knownDefectAnnotation).test(block))
        add(`${f}:${ln(s)}`, "known-defect", "expected-failure test needs a known-defect annotation with a defect id.");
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
  const tested = ids(all.filter((f) => inScope(f) && !f.startsWith(storiesDir) && (isSpec(f) || f.endsWith(".feature"))));
  const waiting = new Set();
  if (existsSync(".work/STATE.md"))
    for (const l of readFileSync(".work/STATE.md", "utf8").split(/\r?\n/)) {
      const c = l.split("|").map((x) => x.trim());
      if (!/^AC-/.test(c[1] ?? "")) continue;
      if (/question|vague/i.test(c[4] ?? "") || /^(later|manual)\s*:\s*\S.{2,}/i.test(c[4] ?? "")) waiting.add(c[1]);
    }
  for (const id of [...wanted].sort())
    if (!tested.has(id) && !waiting.has(id))
      add("traceability", "ac-coverage", `${id} has no test tagged with it. Add one, or mark it in .work/STATE.md as "question" (vague) or "later: <reason>".`);
}

// ---------- rule: the handover file is small and has expected values ----------
const state = ".work/STATE.md";
if (existsSync(state)) {
  const s = readFileSync(state, "utf8").split(/\r?\n/);
  if (s.length > 31) add(state, "state", `STATE.md has ${s.length} lines; keep it at 30 or fewer.`);
  if (!s.some((l) => /^Next:/i.test(l.trim()))) add(state, "state", "STATE.md has no 'Next:' line.");
  const rows = s.filter((l) => /^\|\s*AC-/.test(l.trim()));
  if (!rows.length) add(state, "state", "STATE.md has no AC rows.");
  for (const r of rows) {
    const cells = r.split("|").map((c) => c.trim());
    if (!cells[2] || cells[2].length < 8) add(state, "state", `row ${cells[1]}: no example with an expected value.`);
  }
  // A vague AC waits for the human: no test may claim it yet.
  const questions = rows.map((r) => r.split("|").map((c) => c.trim())).filter((c) => /question|vague/i.test(c[4] ?? "")).map((c) => c[1]);
  for (const f of specs) {
    const text = readFileSync(f, "utf8");
    for (const q of questions) if (q && new RegExp(`(^|[^\\w-])@?${q.replace(/[-]/g, "\\-")}(?![\\w-])`).test(text))
      add(f, "vague-ac-tested", `${q} is marked "question" in STATE.md, but a test is tagged with it. Ask the human for the expected value first.`);
  }
}

// ---------- fresh run of the changed specs ----------
let run = null;
if ((flag("--run") || flag("--repeat")) && specs.length) {
  const repeat = Number(opt("--repeat", "1"));
  const files = specs.map((f) => (cfg.testTarget ? f.replace(rx(cfg.testTarget.from), cfg.testTarget.to) : f));
  const cmd = cfg.testCommand.flatMap((a) => (a === "{specs}" ? files : a === "{repeat}" ? [String(repeat)] : [a.replace("{specs,}", files.join(","))]))
    .filter((a, i, arr) => !(repeat === 1 && cfg.repeatFlag && (a === cfg.repeatFlag || arr[i - 1] === cfg.repeatFlag)));
  const r = sh(cmd[0], cmd.slice(1), { shell: cmd[0] !== "node" });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  // The LAST match is the summary (Maven prints one line per class, then the total).
  const num = (re) => Number([...out.matchAll(new RegExp(re.source, "g"))].pop()?.[1] ?? 0);
  run = { passed: num(rx(cfg.resultRegex.passed)), failed: num(rx(cfg.resultRegex.failed)) + num(rx(cfg.resultRegex.errors ?? "$^")), skipped: num(rx(cfg.resultRegex.skipped)), flaky: num(rx(cfg.resultRegex.flaky ?? "$^")), exit: r.status, specs: files };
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
