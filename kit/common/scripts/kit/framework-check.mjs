#!/usr/bin/env node
// Kit framework check. Runs outside the model: the agent cannot "decide" it passed.
// Usage: node scripts/kit/framework-check.mjs [--base <git ref>] [--all] [--run] [--repeat N] [--json]
//   --base   compare with this ref (default HEAD = uncommitted work). CI: the PR target branch.
//   --all    check every spec, not only changed ones.
//   --run    also run the changed specs fresh and require: >0 passed, 0 failed, 0 skipped, 0 flaky.
//   --repeat run each changed spec N times (flakiness check, use in CI).
// Exit 0 = clean. Exit 1 = findings (printed one per line, or as JSON). Exit 2 = the base cannot be resolved (also a finding).
// retry-exact (17.12): a retry block or a try/catch loop that changes data around a check.
// Hardening 16.12 (reject examples A-F): see kit/README.md. Rules added: no-assert, hidden-work, swallow-failure,
// known-defect-error, known-defect-unapproved; ac-coverage counts only tags in the head of a real test.
// Review of the hardening (fix round 1): Hamcrest and REST-assured checks, helper names, locator actions, self-hiding
// ignore files, XML comments in .jmx, a file with only known-defect tests: see kit/README.md.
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
// File lists always with -z: a name with a non-ASCII letter or a space arrives as it is, not quoted.
const gitz = (...a) => git(...a).split("\0").filter(Boolean).map(norm);

let base = opt("--base", process.env.KIT_BASE || "HEAD");
if (base.startsWith("refs/heads/")) base = "origin/" + base.slice("refs/heads/".length);
const findings = [];
const add = (file, rule, msg, extra = {}) => findings.push({ file, rule, msg, ...extra });
let specs = [], run = null;
const finish = (exit) => {
  const result = { base, changedSpecs: specs, findings, run, commit: git("rev-parse", "--short", "HEAD").trim() };
  if (flag("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`kit framework-check @ ${result.commit} vs ${base}: ${specs.length} changed spec(s), ${findings.length} finding(s)`);
    if (run) console.log(`fresh run: passed=${run.passed} failed=${run.failed} skipped=${run.skipped} flaky=${run.flaky}`);
    for (const x of findings) console.log(`- [${x.rule}] ${x.file}: ${x.msg}`);
  }
  process.exit(exit ?? (findings.length ? 1 : 0));
};
// ---------- rule: the base must exist. An unknown base would compare with nothing and report "0 findings". ----------
if (sh("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).status !== 0) {
  add(base, "hidden-work", `the base "${base}" is not a commit in this repository, so nothing can be compared. Fetch it (CI: checkout with fetchDepth 0) or pass an existing ref with --base.`);
  finish(2);
}

// Human-owned list of approved exceptions (stories/ is protected, so the agent cannot add to it):
// one id per line; a known-defect id, or an AC id that may wait as "later: <reason>" / "manual: <reason>".
const storiesDir = cfg.storiesDir ?? "stories/";
const APPROVED = cfg.approvedFile ?? storiesDir + "approved-exceptions.md";
const approved = new Set(!existsSync(APPROVED) ? [] : readFileSync(APPROVED, "utf8").split(/\r?\n/)
  .filter((l) => !/^\s*(#|\/\/|<!--)/.test(l)).flatMap((l) => l.match(/[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+/g) ?? []));
const isStory = (f) => f.startsWith(storiesDir) && f !== APPROVED;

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
const isQuestion = (r) => /^question$/i.test(r.status); // exactly "question": "no questions" is not one
const isLater = (r) => /^(later|manual)\s*:\s*\S.{2,}/i.test(r.status);

// Vague ACs, read from the human-owned stories: a vague word, and no number and no quoted exact text.
// The agent cannot clear this: only a human edit of the story (a measurable value) does.
const vagueIds = () => {
  if (cfg.vagueCheck === false || !cfg.acTag) return [];
  const words = cfg.vagueWords ?? ["quickly", "quick", "fast", "soon", "promptly", "timely", "immediately", "user-friendly", "friendly", "intuitive", "easy", "easily", "appropriate", "appropriately", "as expected", "properly", "correctly", "reasonable", "good", "nice", "clear", "clearly", "seamless", "smooth", "efficient", "robust", "etc"];
  const wordRe = new RegExp(`\\b(${words.map((x) => x.replace(/[-.]/g, "\\$&")).join("|")})\\b`, "i");
  const idRe = new RegExp(cfg.acTag.replace(/^@/, ""));
  const out = new Set();
  for (const f of gitz("ls-files", "-z", storiesDir).concat(gitz("ls-files", "-z", "--others", "--exclude-standard", storiesDir)).filter((x) => existsSync(x) && isStory(x)))
    for (const l of readFileSync(f, "utf8").split(/\r?\n/)) {
      const id = l.match(idRe)?.[0]; if (!id) continue;
      const rest = l.replace(id, "").replace(/"[^"]*"|'[^']*'|`[^`]*`|\u201c[^\u201d]*\u201d/g, " QUOTED ");
      if (wordRe.test(rest) && !/\d/.test(rest) && !/QUOTED/.test(rest)) out.add(id);
    }
  return [...out];
};

// ---------- which files changed ----------
// --no-renames: a moved file is a deleted file plus a new file, so moving a protected file or a spec cannot hide it.
const names = (filter) => gitz("diff", "--name-only", "-z", "--no-renames", `--diff-filter=${filter}`, base);
const untrackedList = gitz("ls-files", "-z", "--others", "--exclude-standard");
const changed = flag("--all") ? gitz("ls-files", "-z").concat(untrackedList) : names("ACMRT").concat(untrackedList);
const changedSet = [...new Set(changed)].filter((f) => existsSync(f));
const deleted = flag("--all") ? [] : names("D");
const untracked = new Set(untrackedList);
// New since the base: untracked, or added and already staged or committed (a commit must not switch the layout rule off).
const newFiles = new Set(flag("--all") ? [] : names("A").concat(untrackedList));
const isSpec = (f) => rx(cfg.specPattern).test(f);
const isFeature = (f) => /\.feature$/i.test(f);
const inScope = (f) => !/^(node_modules|\.work|test-results|playwright-report|target|build)\//.test(f);
specs = changedSet.filter((f) => isSpec(f) && inScope(f));
const code = changedSet.filter((f) => inScope(f) && (cfg.codeExtensions ?? []).some((e) => f.endsWith(e)));

// ---------- rule: protected paths are human-owned (letter case does not matter: Windows opens KIT.CONFIG.JSON too) ----------
const isProtected = (f) => (cfg.protected ?? []).some((p) => f.toLowerCase().startsWith(p.toLowerCase()));
for (const f of [...new Set(changedSet.concat(deleted))]) {
  if (isProtected(f) && !flag("--all"))
    add(f, "protected", "human-owned file changed (story, gate, runner settings, config or product code). Revert it or ask the human.");
}
// ---------- rule: no hidden work (files git was told not to look at) ----------
for (const e of git("ls-files", "-v", "-z").split("\0").filter(Boolean)) {
  const tag = e[0], f = norm(e.slice(2));
  if (tag !== tag.toUpperCase() || tag.toUpperCase() === "S")
    add(f, "hidden-work", `git was told to ignore changes in this tracked file (${tag.toUpperCase() === "S" ? "skip-worktree" : "assume-unchanged"}). Undo it: git update-index --no-assume-unchanged --no-skip-worktree "${f}".`);
}
{
  const ex = git("rev-parse", "--git-path", "info/exclude").trim();
  const active = ex && existsSync(ex) ? readFileSync(ex, "utf8").split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#")) : [];
  if (active.length) add(".git/info/exclude", "hidden-work", `local exclude rules hide new files from the check (${active.slice(0, 3).join(", ")}). Remove them; shared rules belong in .gitignore, which a person edits.`);
  const local = sh("git", ["config", "--local", "--get", "core.excludesFile"]).stdout?.trim();
  if (local) add(".git/config", "hidden-work", `core.excludesFile is set for this repository (${local}): it can hide new files from the check. Unset it.`);
  if (!flag("--all")) for (const f of changedSet.concat(deleted))
    if (/(^|\/)\.gitignore$/i.test(f) && !isProtected(f)) add(f, "hidden-work", "an ignore file was added or changed: it can hide new files from the check. Revert it or ask the human.");
}
// ---------- rule: deleting tests needs a human ----------
for (const f of deleted) if (isSpec(f)) add(f, "test-deleted", "a test file was deleted. Only a human may do that.");

// ---------- rule: new files only in the framework's places ----------
for (const f of changedSet) {
  if (!newFiles.has(f)) continue;
  if (!(cfg.codeExtensions ?? []).some((e) => f.endsWith(e)) && !isSpec(f)) continue;
  if (!inScope(f)) continue;
  if (!(cfg.allowedNewFiles ?? []).some((p) => rx(p).test(f)))
    add(f, "location", "new file outside the framework layout. Put it where the framework expects it (see kit.config.json allowedNewFiles).");
}

// Only new or changed lines are judged, so old accepted code does not block new work.
// (--all and new files: every line.)
const addedLines = (f) => {
  if (flag("--all") || untracked.has(f)) return null;
  const set = new Set();
  for (const m of git("diff", "-U0", "--no-renames", base, "--", f).matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = start; i < start + n; i++) set.add(i);
  }
  return set;
};

// ---------- reading test code: comments, strings, test heads ----------
// Same length as the input, so every index still points at the same place. Comments become spaces;
// with strings=true the text inside quotes too (the quotes stay). Gherkin: only "#" comment lines.
const strip = (text, f, strings) => {
  if (isFeature(f)) return text.replace(/^[ \t]*#.*$/gm, (m) => " ".repeat(m.length));
  const out = text.split(""), n = text.length;
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " "; };
  for (let i = 0; i < n;) {
    const c = text[i], d = text[i + 1];
    if (c === "/" && d === "/") { let j = text.indexOf("\n", i); if (j < 0) j = n; blank(i, j); i = j; }
    else if (c === "/" && d === "*") { let j = text.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; blank(i, j); i = j; }
    else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n && text[j] !== c && (c === "`" || text[j] !== "\n")) { if (text[j] === "\\") j++; j++; }
      if (strings) blank(i + 1, Math.min(j, n));
      i = j + 1;
    } else i++;
  }
  return out.join("");
};
const GHERKIN_START = "^[ \\t]*(Scenario( Outline| Template)?|Example):";
const bareAc = cfg.acTag ? cfg.acTag.replace(/^@/, "") : null;
// Every test in a file: where it starts, its head (tag lines above + the start up to the body), its body, its name.
// Only the head counts for tags: an AC id in a comment, in a string in the body or in step text proves nothing.
const parseTests = (f, text) => {
  const feature = isFeature(f);
  const clean = strip(text, f, false), skel = strip(text, f, true);
  const starts = [...clean.matchAll(new RegExp(feature ? GHERKIN_START : cfg.testStart, "gm"))].map((m) => m.index);
  const aboveRe = feature ? /^\s*(@|#)/ : cfg.tagLinesAbove ? rx(cfg.tagLinesAbove) : null;
  // Tags written on the lines just above a test (Java @Tag, Gherkin @AC-...) belong to that test,
  // so each test's text starts at its own tag lines and stops where the next test's tag lines start.
  const froms = starts.map((s, i) => {
    let from = s;
    if (!aboveRe) return from;
    const prev = starts[i - 1] ?? -1;
    for (;;) {
      const end = text.lastIndexOf("\n", from - 1);
      if (end <= prev) break;
      const begin = text.lastIndexOf("\n", end - 1) + 1;
      if (begin <= prev || !aboveRe.test(text.slice(begin, end))) break;
      from = begin;
    }
    return from;
  });
  // Gherkin: tags on the lines above "Feature:" are inherited by every scenario of the file (as Cucumber does).
  const lead = feature ? clean.match(/^((?:[ \t]*(?:@.*)?\r?\n)*)[ \t]*Feature:/)?.[1] ?? "" : "";
  const tests = starts.map((s, i) => {
    const from = froms[i], next = froms[i + 1] ?? text.length;
    const windowEnd = Math.min(next, s + (cfg.tagWindow ?? 400));
    let headEnd = feature ? s : windowEnd;
    if (!feature && cfg.headEnd) { const m = rx(cfg.headEnd).exec(skel.slice(s, next)); if (m) headEnd = s + m.index + m[0].length; }
    const head = lead + clean.slice(from, headEnd);
    const acRe = bareAc ? new RegExp(feature ? "@" + bareAc : cfg.acTagInHead ?? cfg.acTag, "g") : null;
    const ids = acRe ? [...head.matchAll(acRe)].map((m) => (m[1] ?? m[0]).match(new RegExp(bareAc))?.[0]).filter(Boolean) : [];
    const lineEnd = text.indexOf("\n", s) < 0 ? text.length : text.indexOf("\n", s);
    const name = feature ? clean.slice(s, lineEnd).replace(/^[^:]*:\s*/, "").trim()
      : cfg.testName ? rx(cfg.testName).exec(skel.slice(s, next))?.[1] ?? ""
      : /["'`]((?:[^"'`\\]|\\.)*)["'`]/.exec(clean.slice(s, next))?.[1] ?? "";
    // The known-defect marker sits at the test start (Playwright test.fail) or in the tag lines (Cucumber, JUnit: above OR below @Test).
    const kdAt = cfg.knownDefectStart && rx(cfg.knownDefectStart).test(aboveRe ? clean.slice(from, windowEnd) : clean.slice(s, s + 40));
    const kdBody = !feature && cfg.knownDefectBody ? rx(cfg.knownDefectBody).exec(skel.slice(headEnd, next)) : null;
    return { s, from, next, headEnd, head, ids, name, kd: Boolean(kdAt || kdBody), kdBodyAt: kdBody ? headEnd + kdBody.index : null };
  });
  return { clean, skel, tests };
};

// ---------- example A: no proof. What in a test body can really fail? ----------
const LIT = /^(-?\d[\d_.]*[lLfFdD]?|"[^"]*"|'[^']*'|`[^`$]*`|true|false|null|undefined)$/;
const squeeze = (x) => x.replace(/\s+/g, "");
const closeOf = (str, open, o = "(", c = ")") => { let d = 0; for (let i = open; i < str.length; i++) { if (str[i] === o) d++; else if (str[i] === c && --d === 0) return i; } return -1; };
// Calls that count as a check by their name (assertMatchesSchema, expectVisible, shouldShowTotal, verifyRefund, thenRefundIsListed ...).
// Your framework names its checks differently? Add a regex in kit.config.json: "noAssert": { "checks": "..." }.
const CHECK_NAMES = "(^|[^\\w$])([\\w$]*(assert|expect|verif|should|check|validat|ensure)[\\w$]*|then[A-Z_][\\w$]*)\\s*\\(";
// ... but not a locator action or a getter with "check" in its name: page.getByRole("checkbox").check() proves nothing.
const ACTION_NAMES = /^(check|uncheck|setChecked|isChecked)$/;
// The assertion entry points, by their exact names (AssertJ, Hamcrest, Playwright, Chai). A helper such as
// booking.assertThatTotal(42) is not one of them: it is judged by its name (CHECK_NAMES), like any delegated check.
const ASSERT_ENTRY = /(?<![\w$])(expect(?:\.(?:soft|poll))?|assertThat(?:ThrownBy|Code|ExceptionOfType|NoException|Exception|RuntimeException|NullPointerException|IllegalArgumentException|IllegalStateException|IOException|IndexOutOfBoundsException|ReflectiveOperationException|Object|Collection|List|Stream|Path|Comparable|CharSequence|Iterable|Iterator|Predicate)?)\s*\(/g;
// The arguments of a call, split at the top-level commas (cur = strings blanked, so a comma in a string does not split).
const argsOf = (cur, cl, open, end) => {
  const args = []; let d = 0, from = open + 1;
  for (let i = open + 1; i <= end; i++) {
    if (i < end && "([{".includes(cur[i])) d++; else if (i < end && ")]}".includes(cur[i])) d--;
    if ((cur[i] === "," && d === 0) || i === end) { args.push(cl.slice(from, i).trim()); from = i + 1; }
  }
  return args;
};
// cl = code without comments, sk = the same with string contents blanked (same indexes).
// real = checks that can fail; trivial = checks that cannot (literal vs literal, a value against itself, toBeTruthy, status < 600,
// assertThat(x) with no call). Anything inside try { } catch { } with an empty catch counts for nothing.
const checksIn = (cl, sk) => {
  const a = sk.split("");
  const wipe = (x, y) => { for (let k = x; k < y; k++) if (a[k] !== "\n") a[k] = " "; };
  for (const m of sk.matchAll(/\bcatch\s*(\([^)]*\))?\s*\{\s*\}/g)) {
    let j = m.index - 1; while (j >= 0 && /\s/.test(sk[j])) j--;
    if (sk[j] !== "}") continue;
    let depth = 0, k = j;
    for (; k >= 0; k--) { if (sk[k] === "}") depth++; else if (sk[k] === "{" && --depth === 0) break; }
    if (k >= 0) wipe(k, j + 1);
  }
  let cur = a.join(""), real = 0, trivial = 0;
  for (const m of cur.matchAll(ASSERT_ENTRY)) {
    const open = m.index + m[0].length - 1, end = closeOf(cur, open); if (end < 0) continue;
    const A = cl.slice(open + 1, end).trim();
    let pos = end + 1, matcher = null, B = null, props = 0;
    for (;;) {
      const mm = /^\s*\.\s*([A-Za-z_$][\w$]*)\s*(\()?/.exec(cur.slice(pos)); if (!mm) break;
      if (!mm[2]) { props++; pos += mm[0].length; continue; }
      const o = pos + mm[0].length - 1, e = closeOf(cur, o); if (e < 0) break;
      pos = e + 1;
      if (/^(as|describedAs|withFailMessage|overridingErrorMessage|withContext)$/.test(mm[1])) continue;
      matcher = mm[1]; B = cl.slice(o + 1, e).trim(); break;
    }
    const weak = matcher && rx(cfg.noAssert?.weakMatchers ?? "^(toBeTruthy|toBeDefined)$").test(matcher);
    const anyStatus = matcher && /^(toBeLessThan|toBeLessThanOrEqual|isLessThan|isLessThanOrEqualTo|lessThan)$/.test(matcher) && /status/i.test(A) && Number(B) >= 500;
    let bare = !matcher && !props, hamcrest = false;
    // Hamcrest: assertThat([reason,] actual, matcher). The matcher is the last argument; is(...) / equalTo(...) wrap the expected value.
    const hArgs = bare && m[1] === "assertThat" ? argsOf(cur, cl, open, end) : [];
    if (hArgs.length >= 2) {
      const actual = hArgs[hArgs.length - 2]; let exp = hArgs[hArgs.length - 1];
      const anything = /^(?:[\w.]+\.)?anything\s*\(/.test(exp);
      for (let w; (w = /^(?:[\w.]+\.)?(?:is|equalTo|sameInstance|comparesEqualTo)\s*\(([\s\S]*)\)$/.exec(exp));) exp = w[1].trim();
      bare = false;
      hamcrest = !(anything || (LIT.test(actual) && LIT.test(exp)) || squeeze(actual) === squeeze(exp));
      if (!hamcrest) bare = true;
    }
    const literal = !hamcrest && LIT.test(A) && (!B || LIT.test(B));
    const same = B && squeeze(A) === squeeze(B);
    if (bare || literal || same || weak || anyStatus) trivial++; else real++;
    wipe(m.index, pos);
  }
  cur = a.join("");
  for (const m of cur.matchAll(/\bassert(Equals|NotEquals|Same|NotSame|ArrayEquals|True|False|Null|NotNull)\s*\(/g)) {
    const open = m.index + m[0].length - 1, end = closeOf(cur, open); if (end < 0) continue;
    const args = argsOf(cur, cl, open, end);
    if (args.every((x) => LIT.test(x)) || (args.length >= 2 && squeeze(args[0]) === squeeze(args[1]))) trivial++; else real++;
    wipe(m.index, end + 1);
  }
  cur = a.join("");
  for (const m of cur.matchAll(new RegExp(CHECK_NAMES + (cfg.noAssert?.checks ? "|" + cfg.noAssert.checks : ""), "gi")))
    if (!(m[1] === "." && ACTION_NAMES.test(m[2] ?? ""))) real++;
  return { real, trivial, rest: cur };
};
// Why a test body proves nothing, or null when it holds at least one check that can fail.
const noProof = (cl, sk, knownDefect) => {
  if (/^\s*(\([^)]*\))?\s*\{?\s*return\s*;/.test(sk)) return "its first statement is 'return;', so no check after it runs";
  const { real, trivial } = checksIn(cl, sk);
  if (knownDefect) return real + trivial ? null : "a known-defect test must fail on an assertion, and it has none";
  if (real) return null;
  return trivial ? "its only checks cannot fail (a literal against a literal, a value against itself, toBeTruthy/toBeDefined, any status below 600, an assertion with no matcher, or a check inside an empty catch)" : "it has no assertion";
};

// Only new or changed heads are judged for approval; the base version tells whether a test already existed.
const baseTestsCache = {};
const baseTests = (f) => (baseTestsCache[f] ??= (() => { const r = sh("git", ["show", `${base}:${f}`]); return r.status === 0 ? parseTests(f, r.stdout ?? "").tests : []; })());
const ID_RE = /[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+/;

// ---------- rules inside each changed spec ----------
for (const f of specs) {
  const text = readFileSync(f, "utf8");
  const ln = (idx) => text.slice(0, idx).split("\n").length;
  const fresh = addedLines(f);
  const isNew = (idx) => !fresh || fresh.has(ln(idx));
  const anyNew = (a, b) => { if (!fresh) return true; for (let l = ln(a), e = ln(b); l <= e; l++) if (fresh.has(l)) return true; return false; };
  if (cfg.specLocation && !rx(cfg.specLocation).test(f))
    add(f, "location", `spec is not where the framework keeps specs (${cfg.specLocation}).`);
  for (const r of cfg.forbiddenInSpecs ?? []) {
    for (const m of text.matchAll(new RegExp(r.re, "g"))) if (isNew(m.index)) add(`${f}:${ln(m.index)}`, r.id, r.why);
  }
  for (const r of cfg.helperInSpec ?? []) {
    for (const m of text.matchAll(new RegExp(r, "gm"))) if (isNew(m.index))
      add(`${f}:${ln(m.index)}`, "helper-in-spec", "helper defined inside a spec. Reuse an existing step/client/fixture, or add a new one in the framework's step place.");
  }
  // every test carries an AC tag (and a type tag if configured), in its head
  const { clean, skel, tests } = parseTests(f, text);
  const fileLevelTag = cfg.fileTagBlock && new RegExp(cfg.fileTagBlock).test(clean);
  tests.forEach((t, i) => {
    const s = t.s, at = `${f}:${ln(s)}`;
    if (t.kd && (isNew(s) || anyNew(t.from, t.headEnd) || (t.kdBodyAt !== null && isNew(t.kdBodyAt)))) {
      // The annotation may be a comment (Java, Gherkin), so it is read from the raw text.
      const block = text.slice(t.from, t.next);
      const m = rx(cfg.knownDefectAnnotation).exec(block);
      if (!m)
        add(at, "known-defect", t.kdBodyAt !== null
          ? "test.fail() inside a test body with no known-defect annotation. Use the known-defect pattern with a defect id, or remove it."
          : "expected-failure test needs a known-defect annotation with a defect id.");
      else {
        const id = block.slice(m.index, m.index + m[0].length + 40).replace(/known-defect/, "").match(ID_RE)?.[0] ?? "";
        if (!approved.has(id))
          add(at, "known-defect-unapproved", `known-defect id ${id} is not approved. Only a person can approve it: ask them to add the line "${id}" to ${APPROVED}. Do not edit that file yourself; keep the test as it is.`, { id });
        if (!flag("--all") && baseTests(f).some((b) => b.name === t.name && !b.kd))
          add(at, "known-defect", `"${t.name}" existed at the base as a normal test and is now marked known-defect. An old test that turns red is the human's decision: ask first.`);
      }
    }
    if (!isNew(s)) return;
    const hasAc = fileLevelTag || t.ids.length > 0;
    if (!hasAc) add(at, "ac-tag", "test has no acceptance-criterion tag. Tag it with the AC it proves.");
    if (cfg.typeTag && !fileLevelTag && !rx(cfg.typeTag).test(t.head)) add(at, "type-tag", `test has no type tag (${cfg.typeTag}).`);
    // Example A: a tagged test must hold at least one check that can fail.
    if (hasAc && isFeature(f)) {
      if (!/^[ \t]*Then\b/m.test(clean.slice(s, t.next))) add(at, "no-assert", "scenario has no Then step, so it proves nothing. Add the expected result from the AC as a Then step.");
    } else if (hasAc && cfg.noAssert) {
      const why = noProof(clean.slice(t.headEnd, t.next), skel.slice(t.headEnd, t.next), t.kd);
      if (why) add(at, "no-assert", `the test proves nothing: ${why}. Assert the exact expected value from the AC.`);
    }
    // API test that proves only a success status, nothing about the body or schema
    if (cfg.statusOnly) {
      const block = text.slice(s, tests[i + 1]?.s ?? text.length);
      if (rx(cfg.statusOnly.status).test(block) && !rx(cfg.statusOnly.body).test(block))
        add(at, "status-only", "the test checks only the status code. Also assert the body fields or the schema that the AC names.");
    }
  });
}

// ---------- rules for all changed test code (specs, steps, helpers): new lines only ----------
for (const f of [...new Set(specs.concat(code))]) {
  if (isFeature(f)) continue;
  const text = readFileSync(f, "utf8"), fresh = addedLines(f);
  const ln = (idx) => text.slice(0, idx).split("\n").length, isNew = (idx) => !fresh || fresh.has(ln(idx));
  const clean = strip(text, f, false), skel = strip(text, f, true);
  // Example C: code that swallows test failures (JUnit exception handler / interceptor, Cypress on("fail")).
  for (const r of cfg.forbiddenInCode ?? [])
    for (const m of clean.matchAll(new RegExp(r.re, "g"))) if (isNew(m.index)) add(`${f}:${ln(m.index)}`, r.id, r.why);
  // retry-exact (owner's examples A-D, 17.12): waiting for a value is honest; trying again with new data until the check fits is not.
  if (cfg.retryExact !== false) {
    const MUTATE = /(?:\.\s*(?:create|post|put|patch|delete|remove|insert|save|submit|send)[A-Za-z0-9_]*\s*\(|\bcy\s*\.\s*request\s*\()/;
    const CHECK = /\b(?:expect|assert[A-Za-z]*|should|verify[A-Za-z]*)\s*\(|\.\s*(?:statusCode|body)\s*\(/;
    const why = "a retry around a check also changes data, so a later try can hide a wrong result. Change the data once, outside the retry; inside it only read and compare.";
    const seen = new Set();
    const hit = (idx) => { const l = ln(idx); if (isNew(idx) && !seen.has(l)) { seen.add(l); add(`${f}:${l}`, "retry-exact", why); } };
    // A: retry blocks. expect.poll(...), expect(async () => {...}).toPass(), Awaitility until / untilAsserted, a Cypress should(callback), retry helpers.
    for (const m of skel.matchAll(/\bexpect\s*\.\s*poll\s*\(|\.\s*(?:until|untilAsserted)\s*\(|\.\s*should\s*\(\s*(?:async\s*)?(?:\(|function\b)|\b(?:retry|eventually)[A-Za-z0-9_]*\s*\(/g)) {
      const o = skel.indexOf("(", m.index), e = closeOf(skel, o);
      if (e > 0 && MUTATE.test(skel.slice(o, e))) hit(m.index);
    }
    for (const m of skel.matchAll(/\.\s*toPass\s*\(/g)) {
      // the block is the argument of the expect( ... ) just before .toPass
      let e = m.index - 1; while (e >= 0 && /\s/.test(skel[e])) e--;
      if (skel[e] !== ")") continue;
      let d = 0, o = e; for (; o >= 0; o--) { if (skel[o] === ")") d++; else if (skel[o] === "(" && --d === 0) break; }
      if (o >= 0 && MUTATE.test(skel.slice(o, e))) hit(o);
    }
    // B: a loop whose body acts and asserts inside try/catch, so a failed assert only starts the next round.
    for (const m of skel.matchAll(/\b(?:for|while)\s*\(|\bdo\s*\{/g)) {
      let o = skel.indexOf("{", m.index);
      if (!/^do\b/.test(m[0])) { const pe = closeOf(skel, skel.indexOf("(", m.index)); if (pe < 0) continue; o = skel.indexOf("{", pe); if (o < 0 || skel.slice(pe + 1, o).trim()) continue; }
      const e = closeOf(skel, o, "{", "}"); if (e < 0) continue;
      const body = skel.slice(o, e);
      const t = /\btry\s*\{/.exec(body); if (!t || !/\bcatch\b/.test(body)) continue;
      const te = closeOf(body, body.indexOf("{", t.index), "{", "}"); if (te < 0) continue;
      const tried = body.slice(t.index, te);
      if (MUTATE.test(tried) && CHECK.test(tried)) hit(m.index);
    }
  }
  // Example A: a Then step definition with an empty body, or with only checks that cannot fail.
  if (cfg.thenStart) for (const m of skel.matchAll(new RegExp(cfg.thenStart, "g"))) {
    if (!isNew(m.index)) continue;
    let a, b;
    if (/\.(java|kt|groovy)$/.test(f)) { const o = skel.indexOf("{", m.index); b = o < 0 ? -1 : closeOf(skel, o, "{", "}"); a = o + 1; }
    else {
      const o = skel.indexOf("(", m.index), e = o < 0 ? -1 : closeOf(skel, o);
      const fn = e < 0 ? null : /=>|\bfunction\b[^{]*/.exec(skel.slice(o, e));
      if (!fn) continue;
      a = o + fn.index + fn[0].length; b = e;
    }
    if (b < 0) continue;
    const { real, rest } = checksIn(clean.slice(a, b), skel.slice(a, b));
    const otherCall = /[\w$\])]\s*\(/.test(rest.replace(/\b(cy\.(log|wrap|task)|console\.\w+|System\.(out|err)\.\w+|log\.\w+)\s*\(/g, " "));
    if (!real && !otherCall)
      add(`${f}:${ln(m.index)}`, "no-assert", "this Then step checks nothing (empty body, or only checks that cannot fail). Assert the expected value from the AC here or in the page object / client it calls.");
  }
}

// ---------- rule: no weakened assertions in existing tests ----------
if (!flag("--all")) {
  const tracked = specs.filter((f) => !untracked.has(f));
  if (tracked.length) {
    const diff = git("-c", "core.quotepath=off", "diff", "-U0", "--no-renames", base, "--", ...tracked);
    // Gherkin: an And / But line after a Then is an expected result too. Read from the base version, by line number.
    const expectCache = {};
    const expectLines = (f) => (expectCache[f] ??= (() => {
      const set = new Set(); if (!isFeature(f)) return set;
      let inThen = false;
      (sh("git", ["show", `${base}:${f}`]).stdout ?? "").split(/\r?\n/).forEach((l, i) => {
        if (/^\s*Then\b/.test(l)) inThen = true;
        else if (/^\s*(Given|When|Scenario|Example|Examples|Background|Rule|Feature)\b/.test(l)) inThen = false;
        if (inThen && /^\s*(Then|And|But|\*)\s/.test(l)) set.add(i + 1);
      });
      return set;
    })());
    let file = "", oldLine = 0;
    const removed = {}, tagsGone = {}, tagsAdded = {};
    const acAll = new RegExp(cfg.acTag, "g");
    for (const l of diff.split(/\r?\n/)) {
      const m = l.match(/^\+\+\+ b\/(.*)$/); if (m) { file = m[1]; continue; }
      const h = l.match(/^@@ -(\d+)/); if (h) { oldLine = Number(h[1]); continue; }
      if (l.startsWith("+") && !l.startsWith("+++")) for (const t of l.match(acAll) ?? []) (tagsAdded[file] ??= new Set()).add(t);
      if (!l.startsWith("-") || l.startsWith("---")) continue;
      const here = oldLine++;
      if (rx(cfg.assertion).test(l) || expectLines(file).has(here)) removed[file] = (removed[file] ?? 0) + 1;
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
  const all = gitz("ls-files", "-z").filter((f) => inScope(f) && (cfg.codeExtensions ?? []).some((e) => f.endsWith(e)) && existsSync(f));
  const known = new Map();
  const changedNow = new Set(code);
  for (const f of all) {
    if (changedNow.has(f)) continue;
    for (const m of readFileSync(f, "utf8").matchAll(new RegExp(cfg.exportName, "gm"))) known.set(m[1], f);
  }
  for (const f of code) {
    if (isSpec(f)) continue;
    const added = untracked.has(f) ? readFileSync(f, "utf8")
      : git("diff", "-U0", "--no-renames", base, "--", f).split(/\r?\n/).filter((l) => l.startsWith("+")).map((l) => l.slice(1)).join("\n");
    for (const m of added.matchAll(new RegExp(cfg.exportName, "gm")))
      if (known.has(m[1])) add(f, "duplicate", `"${m[1]}" already exists in ${known.get(m[1])}. Reuse it instead of a copy.`);
  }
}

// ---------- rule: performance plans (JMeter .jmx) carry their AC and a threshold ----------
const perfRe = rx(cfg.perfPattern ?? "\\.jmx$");
// An XML plan is read without its comments: <!-- AC-1 name="p95_ms" --> proves nothing. A threshold must sit in a tag
// (an attribute or an element name), not in element text.
const isXml = (t) => /^\s*</.test(t);
const perfText = (f) => { const t = readFileSync(f, "utf8"); return isXml(t) ? t.replace(/<!--[\s\S]*?-->/g, " ") : t; };
const inTag = (t, i) => t.lastIndexOf("<", i) > t.lastIndexOf(">", i - 1);
for (const f of changedSet.filter((x) => perfRe.test(x) && inScope(x))) {
  const t = perfText(f);
  const hasAc = new RegExp(bareAc).test(t);
  const limitRe = new RegExp(cfg.perfThreshold ?? 'name="(p\\d\\d_ms|threshold_ms|max_error_pct)"|<DurationAssertion', "g");
  const hasLimit = [...t.matchAll(limitRe)].some((m) => !isXml(t) || inTag(t, m.index));
  if (!hasAc || !hasLimit)
    add(f, "perf-threshold", `performance plan needs ${hasAc ? "" : "the AC id it proves (in TestPlan comments)"}${!hasAc && !hasLimit ? " and " : ""}${hasLimit ? "" : "a threshold (p95_ms variable or DurationAssertion) with the AC's exact number"}. Check results with scripts/kit/check-jtl.mjs.`);
}

// ---------- rule: no hidden work (2): an ignore file that hides itself ----------
// src/main/.gitignore with "*" hides itself and everything next to it, so it never shows up as a new file.
// Found without the ignore rules; reported when it hides a file the check would judge (test code, a spec, a perf plan, a protected path).
// A tool folder that ignores itself (a cache) or a folder ignored by the committed .gitignore (.idea/) is left alone.
for (const g of gitz("ls-files", "-z", "--others", "--", ":(glob,icase)**/.gitignore").filter((f) => !untracked.has(f) && inScope(f))) {
  const dir = g.slice(0, g.lastIndexOf("/") + 1);
  const under = gitz("ls-files", "-z", "--others", ...(dir ? ["--", dir] : [])).filter((f) => !untracked.has(f));
  const rec = (sh("git", ["check-ignore", "-v", "-z", "--stdin"], { input: [g, ...under].join("\0") }).stdout ?? "").split("\0");
  const by = new Map(); // file -> the ignore file whose rule hides it
  for (let i = 0; i + 3 < rec.length; i += 4) by.set(norm(rec[i + 3]), norm(rec[i]));
  const same = (a, b) => (a ?? "").toLowerCase() === b.toLowerCase();
  if (!same(by.get(g), g)) continue; // hidden by another, accepted rule
  const judged = under.filter((f) => f !== g && same(by.get(f), g) && inScope(f) && (isSpec(f) || isProtected(f) || perfRe.test(f) || (cfg.codeExtensions ?? []).some((e) => f.endsWith(e))));
  if (judged.length || isProtected(g))
    add(g, "hidden-work", `this ignore file hides itself${judged.length ? ` and ${judged.length} file(s) from the check (${judged.slice(0, 3).join(", ")})` : " in a human-owned folder"}. Delete it; ignore rules belong in the committed .gitignore, which a person edits.`);
}

// ---------- rule: no real personal data in new test code ----------
if (cfg.realDataCheck !== false) {
  const email = /[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g, okDomain = /(^|\.)(example\.[a-z]{2,}(\.[a-z]{2,})?|test|example|invalid|local|localhost)$/i;
  const iban = /\b[A-Z]{2}\d{2}[A-Z]{4}\d{6,26}\b/g;
  for (const f of changedSet.filter((x) => inScope(x) && !x.startsWith(storiesDir) && (isSpec(x) || (cfg.codeExtensions ?? []).some((e) => x.endsWith(e))))) {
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
// Built-in AC guard when the repo has no trace script: every AC id in the stories must be tagged in the HEAD of a real test
// (JUnit @Tag on a test method, tag or title of a Playwright test( call, tag line above a Scenario). A comment or plain text
// does not count. Or the AC waits in .work/STATE.md:
//   "question"                              only for an AC that the story itself leaves vague (and NFR-* rows);
//   "later: <reason>" / "manual: <reason>"  only for an AC id that a person listed in stories/approved-exceptions.md.
// .work/ is git-ignored, so a CI checkout has no STATE.md. scripts/kit/ci-check.mjs reads the fields "waits" and "listed"
// of the finding instead: a listed id may wait there without a row; a vague AC with no test ends as "needs a person".
if (!cfg.traceCommand && cfg.acGuard !== false && cfg.acTag) {
  const all = [...new Set(gitz("ls-files", "-z").concat(untrackedList))].filter((f) => existsSync(f));
  const idsIn = (t) => t.match(new RegExp(bareAc, "g")) ?? [];
  const wanted = new Set(all.filter((f) => isStory(f) && /\.(md|txt|feature)$/i.test(f)).flatMap((f) => idsIn(readFileSync(f, "utf8"))));
  const tested = new Set();
  for (const f of all.filter((x) => inScope(x) && !x.startsWith(storiesDir))) {
    if (perfRe.test(f)) { for (const id of idsIn(perfText(f))) tested.add(id); continue; }
    if (!isSpec(f) && !isFeature(f)) continue;
    const { clean, tests } = parseTests(f, readFileSync(f, "utf8"));
    for (const t of tests) for (const id of t.ids) tested.add(id);
    if (!tests.length) continue;
    // tags for the whole file: the tag lines above "Feature:", or the configured describe block
    const lead = isFeature(f) ? clean.match(/^((?:[ \t]*(?:@.*)?\r?\n)*)[ \t]*Feature:/)?.[1] : cfg.fileTagBlock ? new RegExp(cfg.fileTagBlock).exec(clean)?.[0] : null;
    for (const id of idsIn(lead ?? "")) tested.add(id);
  }
  const vagueSet = new Set(vagueIds());
  const rows = stateRows() ?? [];
  for (const id of [...wanted].sort()) {
    if (tested.has(id)) continue;
    const r = rows.find((x) => x.id === id), vague = vagueSet.has(id);
    if (r && isQuestion(r) && (vague || id.startsWith("NFR-"))) continue;
    if (r && isLater(r) && approved.has(id)) continue;
    add("traceability", "ac-coverage", vague
      ? `${id} is vague in the story (no number, no exact text). Do not write a test: add a row for it in .work/STATE.md with Status "question" and a proposed example, and ask the human.`
      : r && isLater(r)
        ? `${id} waits as "${r.status.split(":")[0]}" in STATE.md, but no person approved that. Write the test, or ask a person to add the line "${id}" to ${APPROVED} (do not edit that file yourself).`
        : r && isQuestion(r)
          ? `${id} is marked "question", but the story gives a clear expected result for it. Write the test.`
          : `${id} has no test tagged with it (a comment or text does not count: tag a real test). Add one. Only a vague AC may wait as "question"; "later: <reason>" needs a person to list the id in ${APPROVED}.`,
      // For the CI command (a pipeline checkout has no STATE.md): fields, so that nothing is decided by the message text.
      //   waits: "story"  the AC is vague and has no test: only a person can fix the story.
      //   listed: true    a person listed the id in the approved file: only the STATE.md row is missing.
      { id, ...(vague ? { waits: "story" } : {}), ...(approved.has(id) ? { listed: true } : {}) });
  }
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
  const storyText = gitz("ls-files", "-z", storiesDir).filter((f) => existsSync(f) && isStory(f)).map((f) => readFileSync(f, "utf8")).join("\n");
  const has = (id) => rowsNow.some((r) => r.id === id);
  const ui = specs.some((f) => /@ui\b/.test(readFileSync(f, "utf8")));
  if (ui && !has("NFR-A11Y") && !/accessib|a11y|wcag|screen reader|keyboard/i.test(storyText))
    add(STATE, "nfr-question", 'UI story without an accessibility AC: add a row "NFR-A11Y | M | Proposed: <for example no serious axe errors on the page> | | question" for the human.');
  if (/sign(s|ed)? ?in|log ?in|password|authori[sz]|authenticat|permission|\brole\b/i.test(storyText) && !has("NFR-SEC") && !/\b40[13]\b|forbidden|unauthori[sz]ed|lock(ed)? out/i.test(storyText))
    add(STATE, "nfr-question", 'sign-in or role story without a security AC: add a row "NFR-SEC | H | Proposed: <for example a user without the role gets 403> | | question" for the human.');
}

// ---------- fresh run of the changed specs ----------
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
  let kdOk = false;
  if (kdHere) {
    const before = findings.length;
    const k = runCmd(cmd.concat(kd.onlyArgs));
    const ko = (k.stdout ?? "") + (k.stderr ?? "");
    run.knownDefect = { passed: one(ko, rx(cfg.resultRegex.passed)), failed: one(ko, rx(cfg.resultRegex.failed)) + one(ko, rx(cfg.resultRegex.errors ?? "$^")) };
    if (cfg.resultRegex.passedIsTotal) run.knownDefect.passed -= run.knownDefect.failed;
    if (run.knownDefect.passed > 0 || run.knownDefect.failed === 0)
      add("run", "known-defect-passes", `known-defect tests: passed=${run.knownDefect.passed} failed=${run.knownDefect.failed}. A known-defect test must fail while the defect is open. If the product is fixed, remove the tag; if no test ran, check the tag.`);
    // Example E: it must fail on its ASSERTION. A crash (exception, undefined step, typo) proves nothing about the defect.
    const errors = one(ko, rx(cfg.resultRegex.errors ?? "$^")), crash = kd.crashRegex ? ko.match(rx(kd.crashRegex))?.[0] : null;
    if (errors > 0 || crash)
      add("run", "known-defect-error", `a known-defect test fails by a crash, not on its assertion (${errors > 0 ? `errors=${errors}` : `"${crash.trim()}"`}). Fix the test so that it reaches the assertion and fails on the expected value from the AC.`);
    kdOk = findings.length === before;
  }
  // Zero passes are fine in one case only: every test in the files that ran is a known-defect test, and each of them
  // failed on its assertion in the known-defect run. (Else a file with only a defect test could never be handed over.)
  const onlyKd = kdOk && run.knownDefect.failed > 0 && runnable.every((f) => {
    if (!existsSync(f)) return false;
    const t = parseTests(f, readFileSync(f, "utf8")).tests;
    return t.length > 0 && t.every((x) => x.kd);
  });
  if (run.exit !== 0 || run.failed || (run.passed === 0 && !onlyKd) || run.skipped || run.flaky)
    add("run", "fresh-run", `fresh run: passed=${run.passed} failed=${run.failed} skipped=${run.skipped} flaky=${run.flaky} exit=${run.exit}. ${out.trim().split("\n").slice(-6).join(" / ")}`);
}

finish();
