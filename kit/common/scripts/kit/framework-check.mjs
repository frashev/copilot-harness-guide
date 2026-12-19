#!/usr/bin/env node
// Kit framework check. Runs outside the model: the agent cannot "decide" it passed.
// Usage: node scripts/kit/framework-check.mjs [--base <git ref>] [--all] [--run] [--repeat N] [--json]
//   --base   compare with this ref (default HEAD = uncommitted work). CI: the PR target branch.
//   --all    check every spec, not only changed ones.
//   --run    also run the changed specs fresh and require: >0 passed, 0 failed, 0 skipped, 0 flaky.
//   --repeat run each changed spec N times (flakiness check, use in CI).
//   --approved <file>  read the approved exceptions from this file (ci-check passes the list as it is on the target branch).
//   --ci     CI mode: .work/STATE.md is ignored, also when somebody committed it.
// Exit 0 = clean. Exit 1 = findings (printed one per line, or as JSON). Exit 2 = the base cannot be resolved (also a finding).
// retry-exact (17.12): a retry block or a try/catch loop that changes data around a check.
// Hardening 16.12 (reject examples A-F): see kit/README.md. Rules added: no-assert, hidden-work, swallow-failure,
// known-defect-error, known-defect-unapproved; ac-coverage counts only tags in the head of a real test.
// Review of the hardening (fix round 1): Hamcrest and REST-assured checks, helper names, locator actions, self-hiding
// ignore files, XML comments in .jmx, a file with only known-defect tests: see kit/README.md.
// Review round 2: whole assertion statements, Examples cells, step definitions, inherited tags: see kit/README.md.
// Round 3: toolFiles, vague AC with a trace script, Gherkin Rule tags, Cypress .and(callback): see kit/README.md.
// Refactoring mode (frozen examples A-D, 18.12): pin-first, no-refactor, pin-weak instead of red-first: see kit/README.md.
// Round 4: literal node --test files, planted changes in a copy, stricter evidence, product roots: see kit/README.md.
// Test design check (frozen examples A-D, 19.12): one table row per clear AC, TD tags and planted limits: see kit/README.md.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, copyFileSync, lstatSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolve, join, dirname } from "node:path";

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
const runCmd = (c, cwd) => (c[0] === "node" ? sh(c[0], c.slice(1), { cwd }) : sh(shq(c[0]), c.slice(1).map(shq), { shell: true, cwd }));
const git = (...a) => sh("git", a).stdout ?? "";
const lines = (s) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const norm = (p) => p.replace(/\\/g, "/");
// File lists always with -z: a name with a non-ASCII letter or a space arrives as it is, not quoted.
const gitz = (...a) => git(...a).split("\0").filter(Boolean).map(norm);

// toolFiles: repository-relative globs for helper files of a tool, listed by a person in the protected config.
const globRe = (g, flags = "") => {
  const slash = String.fromCharCode(92), regexChars = new Set([..."^$+?.()|[]{}", slash]);
  let out = "";
  for (let i = 0; i < g.length;) {
    if (g.startsWith("**/", i)) { out += "(?:[^/]+/)*"; i += 3; }
    else if (g.startsWith("**", i)) { out += ".*"; i += 2; }
    else if (g[i] === "*") { out += "[^/]*"; i++; }
    else if (g[i] === "?") { out += "[^/]"; i++; }
    else { out += (regexChars.has(g[i]) ? slash : "") + g[i]; i++; }
  }
  return new RegExp(`^${out}$`, flags);
};
const toolGlobs = (cfg.toolFiles ?? []).map((g) => globRe(norm(g)));
const isToolFile = (f) => toolGlobs.some((re) => re.test(norm(f)));

// The ignored untracked files, with the rule that hides each one. Expensive in a real repository,
// so each folder is read only when an ignore rule needs a decision.
const ignoredCache = new Map();
const ignoredIn = (dir = "") => {
  if (!ignoredCache.has(dir)) {
    const files = gitz("ls-files", "-z", "--others", "--ignored", "--exclude-standard", ...(dir ? ["--", dir] : []));
    const rec = files.length ? (sh("git", ["check-ignore", "-v", "-z", "--stdin"], { input: files.join("\0") }).stdout ?? "").split("\0") : [];
    const out = [];
    for (let i = 0; i + 3 < rec.length; i += 4) out.push({ source: norm(rec[i]), line: Number(rec[i + 1]), pattern: rec[i + 2], path: norm(rec[i + 3]) });
    ignoredCache.set(dir, out);
  }
  return ignoredCache.get(dir);
};
const plainPath = (p) => norm(p).replace(/^\.\//, "");
const sameFile = (a, b) => {
  if (!a || !b) return false;
  const x = norm(resolve(plainPath(a))), y = norm(resolve(plainPath(b)));
  return x === y || x.toLowerCase() === y.toLowerCase();
};
const decidedBy = (source, dir = "") => ignoredIn(dir).filter((r) => sameFile(r.source, source));
const ignoreFileAllowed = (f) => {
  if (!isToolFile(f)) return false;
  const dir = f.includes("/") ? f.slice(0, f.lastIndexOf("/") + 1) : "";
  return decidedBy(f, dir).every((r) => isToolFile(r.path));
};

// A given ref is used as it is: refs/heads/main is the local branch, never origin/main.
const base = opt("--base", process.env.KIT_BASE || "HEAD");
const findings = [];
const add = (file, rule, msg, extra = {}) => findings.push({ file, rule, msg, ...extra });
let specs = [], run = null, testDesign = null;
const finish = (exit) => {
  const result = { base, changedSpecs: specs, findings, run, commit: git("rev-parse", "--short", "HEAD").trim(), ...(testDesign ? { testDesign } : {}) };
  if (flag("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`kit framework-check @ ${result.commit} vs ${base}: ${specs.length} changed spec(s), ${findings.length} finding(s)`);
    if (run) console.log(`fresh run: passed=${run.passed} failed=${run.failed} skipped=${run.skipped} flaky=${run.flaky}`);
    if (testDesign) console.log(`test design: ${testDesign.rows} row(s) checked; planted changes: ${testDesign.plants.planted} planted, ${testDesign.plants.noticed} noticed; not checked by a planted change: ${testDesign.notChecked.map((x) => x.id).join(", ") || "none"}`);
    for (const x of findings) console.log(`- [${x.rule}] ${x.file}: ${x.msg}`);
  }
  process.exit(exit ?? (findings.length ? 1 : 0));
};
// ---------- rule: the base must exist. An unknown base would compare with nothing and report "0 findings". ----------
if (sh("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).status !== 0) {
  add(base, "hidden-work", `the base "${base}" is not a commit in this repository, so nothing can be compared. Fetch it (CI: checkout with fetchDepth 0) or pass an existing ref with --base.`);
  finish(2);
}
// ---------- rule: one product mode at a time. Development and refactoring judge product changes in opposite ways. ----------
const refactoring = cfg.refactoring !== undefined;
// Round 4, R9: every entry must be a non-blank string, or the path matchers cannot be built.
const productPathsOk = (p) => Array.isArray(p) && p.every((x) => typeof x === "string" && x.trim());
const devPaths = cfg.development?.productPaths;
if ((refactoring && (cfg.development !== undefined || !productPathsOk(cfg.refactoring?.productPaths) || !cfg.refactoring.productPaths.length))
  || (!refactoring && devPaths !== undefined && !productPathsOk(devPaths))) {
  add("kit.config.json", "config", refactoring && cfg.development !== undefined
    ? `"development" and "refactoring" are both set. A person keeps one of them in kit.config.json on the base branch.`
    : `"${refactoring ? "refactoring" : "development"}" needs a ${refactoring ? "non-empty " : ""}"productPaths" list of folders or globs (non-blank strings). A person fixes kit.config.json on the base branch.`);
  finish(2);
}

// Test design is opt-in, but never silently half-on. A person fixes the protected config on the base branch.
if (cfg.testDesign !== undefined) {
  const td = cfg.testDesign, plain = td && typeof td === "object" && !Array.isArray(td);
  if (!plain || typeof td.dir !== "string" || !td.dir.trim() || !cfg.acTag || (td.productPaths !== undefined && !productPathsOk(td.productPaths))) {
    add("kit.config.json", "config", `"testDesign" needs a "dir" (non-blank string), an "acTag" in the config, and optional "productPaths" as a list of non-blank strings. A person fixes kit.config.json on the base branch.`);
    finish(2);
  }
}

// Human-owned list of approved exceptions (stories/ is protected, so the agent cannot add to it):
// one id per line; a known-defect id, or an AC id that may wait as "later: <reason>" / "manual: <reason>".
// Only a line that is just an id counts: an id in a <!-- comment --> or in a sentence approves nothing.
const storiesDir = cfg.storiesDir ?? "stories/";
const APPROVED = cfg.approvedFile ?? storiesDir + "approved-exceptions.md";
const approvedFrom = opt("--approved", APPROVED);
const approvedLines = !existsSync(approvedFrom) ? [] : lines(readFileSync(approvedFrom, "utf8").replace(/<!--[\s\S]*?(?:-->|$)/g, " "))
  .map((l) => l.replace(/^[-*+]\s+/, ""));
const approved = new Set(approvedLines.filter((l) => /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/.test(l)));
// A person can approve a "not needed" test-design cell with one exact line: TD <AC-id> <column>.
const approvedTd = new Set(approvedLines.map((l) => l.match(/^TD\s+(\S+)\s+(boundary|negative|security)$/i)).filter(Boolean)
  .map((m) => `TD ${m[1]} ${m[2].toLowerCase()}`));
const isStory = (f) => f.startsWith(storiesDir) && f !== APPROVED;

// .work/STATE.md rows, read by the header (columns: AC | [Risk |] Example | Test | Status).
const STATE = ".work/STATE.md";
const stateRows = () => {
  if (flag("--ci") || !existsSync(STATE)) return null;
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
// acTexts keeps the exact reading of the story in one place: the line of the id without the id, plus the lines below it.
const acTexts = () => {
  if (!cfg.acTag) return [];
  const idRe = new RegExp(cfg.acTag.replace(/^@/, ""));
  const out = [];
  const item = (l) => l.replace(/^[\s>#*+-]*\d+[.)]\s+/, ""); // the number of a list item is not a measurable value
  const level = (l) => l.match(/^\s*(#+)\s/)?.[1].length ?? 0; // of a Markdown heading, else 0
  for (const f of gitz("ls-files", "-z", storiesDir).concat(gitz("ls-files", "-z", "--others", "--exclude-standard", storiesDir)).filter((x) => existsSync(x) && isStory(x))) {
    const all = readFileSync(f, "utf8").split(/\r?\n/);
    all.forEach((l, i) => {
      const id = l.match(idRe)?.[0]; if (!id) return;
      const own = item(l).replace(id, ""), deep = level(l), below = [];
      // The id is in a heading, or alone on its line: the text below belongs to it, up to the next id or section.
      if (deep || !/[A-Za-z]/.test(own)) for (const next of all.slice(i + 1)) {
        if (idRe.test(next) || (level(next) && (!deep || level(next) <= deep))) break;
        if (!next.trim()) { if (!deep && below.length) break; continue; }
        below.push(item(next));
      }
      out.push({ id, own, below });
    });
  }
  return out;
};
const vagueIds = () => {
  if (cfg.vagueCheck === false || !cfg.acTag) return [];
  const words = cfg.vagueWords ?? ["quickly", "quick", "fast", "soon", "promptly", "timely", "immediately", "user-friendly", "friendly", "intuitive", "easy", "easily", "appropriate", "appropriately", "as expected", "properly", "correctly", "reasonable", "good", "nice", "clear", "clearly", "seamless", "smooth", "efficient", "robust", "etc"];
  const wordRe = new RegExp(`\\b(${words.map((x) => x.replace(/[-.]/g, "\\$&")).join("|")})\\b`, "i");
  const isVague = (s) => {
    const rest = s.replace(/"[^"]*"|'[^']*'|`[^`]*`|\u201c[^\u201d]*\u201d/g, " QUOTED ");
    return wordRe.test(rest) && !/\d/.test(rest) && !/QUOTED/.test(rest);
  };
  const out = new Set();
  for (const { id, own, below } of acTexts()) if (isVague(own) || isVague([own, ...below].join("\n"))) out.add(id);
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
// Only product roots may have holes in their protection. More specific runner settings stay protected.
// Round 4, R14: letter case does not matter, as in the pre hook and in the protected list.
const productPaths = (cfg.development ?? cfg.refactoring)?.productPaths ?? [];
const products = productPaths.map((p) => globRe(norm(p).replace(/\/$/, "/**"), "i"));
// Round 4, R10: a protected folder that a productPaths entry starts with is a product root too (lib/ for "lib/").
// The kit's own folders never are: a more specific protected entry inside a root stays protected.
const kitOwned = (p) => [storiesDir, "scripts/kit/", ".github/", ".git/"].some((k) => p.toLowerCase().startsWith(k.toLowerCase()));
const productRoot = (p) => ["app/", "src/", "src/main/"].includes(p.toLowerCase())
  || (p.endsWith("/") && !kitOwned(p) && productPaths.some((g) => norm(g).toLowerCase().startsWith(p.toLowerCase())));
const protectedPaths = cfg.protected ?? [];
const owns = (p, f) => f.toLowerCase().startsWith(p.toLowerCase());
const isProduct = (f) => products.some((re) => re.test(f)) && !isSpec(f)
  && !protectedPaths.some((p) => !productRoot(p) && owns(p, f));
// Round 4, R8: a full scan (--all) still knows whether the product changed since the base.
const productChanged = (flag("--all") ? names("ACMRT").concat(untrackedList, names("D")) : changedSet.concat(deleted)).some(isProduct);
const isFeature = (f) => /\.feature$/i.test(f);
const inScope = (f) => !/^(node_modules|\.work|test-results|playwright-report|target|build)\//.test(f);
specs = changedSet.filter((f) => isSpec(f) && inScope(f));
const code = changedSet.filter((f) => inScope(f) && !isProduct(f) && (cfg.codeExtensions ?? []).some((e) => f.endsWith(e)));

// A file with step definitions (@Given / @When / @Then methods, or the configured Then start), now or at the base.
const STEP = /@(?:Given|When|Then|And|But)\s*\(/;
const isStepFile = (f) => Boolean(cfg.thenStart) && (cfg.codeExtensions ?? []).some((e) => f.endsWith(e)) && !isFeature(f)
  && [existsSync(f) ? readFileSync(f, "utf8") : "", sh("git", ["show", `${base}:${f}`]).stdout ?? ""].some((t) => STEP.test(t) || rx(cfg.thenStart).test(t));

// ---------- rule: protected paths are human-owned (letter case does not matter: Windows opens KIT.CONFIG.JSON too) ----------
const isProtected = (f) => protectedPaths.some((p) => owns(p, f)) && !isProduct(f);
for (const f of [...new Set(changedSet.concat(deleted))]) {
  if (isProtected(f) && !flag("--all"))
    add(f, "protected", "human-owned file changed (story, gate, runner settings, config or product code). Revert it or ask the human.");
}
// ---------- rule: no hidden work (files git was told not to look at) ----------
for (const e of git("ls-files", "-v", "-z").split("\0").filter(Boolean)) {
  const tag = e[0], f = norm(e.slice(2));
  if ((tag !== tag.toUpperCase() || tag.toUpperCase() === "S") && !isToolFile(f))
    add(f, "hidden-work", `git was told to ignore changes in this tracked file (${tag.toUpperCase() === "S" ? "skip-worktree" : "assume-unchanged"}). Undo it: git update-index --no-assume-unchanged --no-skip-worktree "${f}".`);
}
{
  const ex = git("rev-parse", "--git-path", "info/exclude").trim();
  const active = ex && existsSync(ex)
    ? readFileSync(ex, "utf8").split(/\r?\n/).map((text, i) => ({ text: text.trim(), line: i + 1 })).filter((l) => l.text && !l.text.startsWith("#"))
    : [];
  if (active.length) {
    const own = decidedBy(ex);
    const bad = active.filter(({ text, line }) => {
      const decided = own.filter((r) => r.line === line);
      return !(decided.every((r) => isToolFile(r.path)) && (decided.length > 0 || (cfg.toolFiles ?? []).includes(text.replace(/^\//, ""))));
    });
    if (bad.length) add(".git/info/exclude", "hidden-work", `local exclude rules hide new files from the check (${bad.slice(0, 3).map((l) => l.text).join(", ")}). Remove them; shared rules belong in .gitignore, which a person edits.`);
  }
  const local = sh("git", ["config", "--local", "--get", "core.excludesFile"]).stdout?.trim();
  if (local) add(".git/config", "hidden-work", `core.excludesFile is set for this repository (${local}): it can hide new files from the check. Unset it.`);
  if (!flag("--all")) for (const f of changedSet.concat(deleted))
    if (/(^|\/)\.gitignore$/i.test(f) && !isProtected(f) && !ignoreFileAllowed(f)) add(f, "hidden-work", "an ignore file was added or changed: it can hide new files from the check. Revert it or ask the human.");
}
// ---------- rule: deleting tests needs a human ----------
// Round 4, R15: a test file moved without a change (the same content under a new spec path) is not a deleted test.
const movedTo = new Set();
const moved = (f) => {
  const was = git("rev-parse", "--verify", "--quiet", `${base}:${f}`).trim();
  const to = was && changedSet.find((n) => newFiles.has(n) && !movedTo.has(n) && isSpec(n) && inScope(n)
    && (!cfg.runSpecPattern || rx(cfg.runSpecPattern).test(n)) && git("hash-object", "--", n).trim() === was);
  if (to) movedTo.add(to);
  return Boolean(to);
};
for (const f of deleted) if (isSpec(f) && !moved(f)) add(f, "test-deleted", "a test file was deleted. Only a human may do that.");

// ---------- rule: new files only in the framework's places ----------
for (const f of changedSet) {
  if (!newFiles.has(f) || isProduct(f)) continue;
  if (!(cfg.codeExtensions ?? []).some((e) => f.endsWith(e)) && !isSpec(f)) continue;
  if (!inScope(f)) continue;
  if (!(cfg.allowedNewFiles ?? []).some((p) => rx(p).test(f)))
    add(f, "location", "new file outside the framework layout. Put it where the framework expects it (see kit.config.json allowedNewFiles).");
}

// Only new or changed lines are judged, so old accepted code does not block new work.
// (--all and new files: every line.)
// The hunks of a file: the old lines a..a+an-1 became the new lines b..b+bn-1. minus / plus = their text.
// One file at a time, by its exact name: a space or a [ ] in the name changes nothing.
const hunksOf = (f) => {
  const out = [];
  for (const l of git("--literal-pathspecs", "diff", "-U0", "--inter-hunk-context=0", "--no-renames", "--no-ext-diff", "--no-color", base, "--", f).split(/\r?\n/)) {
    const m = l.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (m) out.push({ a: Number(m[1]), an: Number(m[2] ?? 1), b: Number(m[3]), bn: Number(m[4] ?? 1), minus: [], plus: [] });
    else if (out.length && l[0] === "-") out[out.length - 1].minus.push(l);
    else if (out.length && l[0] === "+") out[out.length - 1].plus.push(l);
  }
  return out;
};
const addedLines = (f) => {
  if (flag("--all") || untracked.has(f)) return null;
  const set = new Set();
  set.cuts = []; // lines were deleted after these lines, and nothing took their place
  for (const h of hunksOf(f)) { if (!h.bn) set.cuts.push(h.b); for (let i = h.b; i < h.b + h.bn; i++) set.add(i); }
  return set;
};
// Did the change touch the lines from..to (a new line, or a deletion between them)?
const touchedLines = (fresh, from, to) => {
  if (!fresh || fresh.cuts.some((p) => from <= p && p < to)) return true;
  for (let l = from; l <= to; l++) if (fresh.has(l)) return true;
  return false;
};

// ---------- reading test code: comments, strings, test heads ----------
// Same length as the input, so every index still points at the same place. Comments become spaces;
// with strings=true the text inside quotes too (the quotes stay). Gherkin: "#" comment lines and the text of Doc Strings.
// With code=true (planted changes only, round 4, R13) the ${ } parts of a template literal stay code.
const strip = (text, f, strings, code = false) => {
  if (isFeature(f)) {
    let doc = null; // the delimiter of the open Doc String
    return text.replace(/^.+$/gm, (l) => {
      const q = l.match(/^\s*("""|```)/)?.[1];
      if (doc ? q === doc : q) { doc = doc ? null : q; return l; }
      return doc || /^[ \t]*#/.test(l) ? " ".repeat(l.length) : l;
    });
  }
  const out = text.split(""), n = text.length;
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " "; };
  for (let i = 0; i < n;) {
    const c = text[i], d = text[i + 1];
    if (c === "/" && d === "/") { let j = text.indexOf("\n", i); if (j < 0) j = n; blank(i, j); i = j; }
    else if (c === "/" && d === "*") { let j = text.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; blank(i, j); i = j; }
    else if (/\.(java|kt|groovy)$/.test(f) && text.startsWith('"""', i)) { // a Java text block
      let j = text.indexOf('"""', i + 3); if (j < 0) j = n;
      if (strings) blank(i + 3, j);
      i = j + 3;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1, from = i + 1;
      while (j < n && text[j] !== c && (c === "`" || text[j] !== "\n")) {
        if (code && c === "`" && text.startsWith("${", j)) {
          if (strings) blank(from, j);
          const e = interpolationEnd(text, j + 2), inner = strip(text.slice(j + 2, e), f, strings, code);
          for (let k = 0; k < inner.length; k++) out[j + 2 + k] = inner[k];
          j = from = e + 1;
          continue;
        }
        if (text[j] === "\\") j++;
        j++;
      }
      if (strings) blank(from, Math.min(j, n));
      i = j + 1;
    } else i++;
  }
  return out.join("");
};
// The closing } of a ${ } interpolation that starts at k (strings inside it are skipped).
const interpolationEnd = (t, k) => {
  for (let d = 1, q = null; k < t.length; k++) {
    const ch = t[k];
    if (q) { if (ch === "\\") k++; else if (ch === q) q = null; }
    else if ("\"'`".includes(ch)) q = ch;
    else if (ch === "{") d++;
    else if (ch === "}" && --d === 0) return k;
  }
  return t.length;
};
const GHERKIN_START = "^[ \\t]*(Scenario( Outline| Template)?|Example):";
const bareAc = cfg.acTag ? cfg.acTag.replace(/^@/, "") : null;
const ID_END = "(?![\\w-])"; // an id ends where the tag ends: AC-1-1-draft is not AC-1-1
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
    // annotations on the same line, before the start: @Tag("...") @Test
    const line = text.lastIndexOf("\n", s - 1) + 1;
    if (line > prev && line < s && aboveRe.test(text.slice(line, s))) from = line;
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
  const lead = feature ? clean.match(/^(\uFEFF?(?:[ \t]*(?:@.*)?\r?\n)*)[ \t]*Feature:/)?.[1] ?? "" : "";
  const kdLead = Boolean(lead && cfg.knownDefectStart && rx(cfg.knownDefectStart).test(lead));
  // Tags above "Rule:" belong to the scenarios of that rule only. Comment lines are blank in clean,
  // so the raw block still holds a known-defect annotation written next to the tags.
  const ruleLines = !feature ? [] : [...clean.matchAll(/^[ \t]*Rule:/gm)].map((m) => {
    const at = m.index;
    let from = at;
    while (from > 0) {
      const prevEnd = from - 1, prevFrom = clean.lastIndexOf("\n", prevEnd - 1) + 1;
      if (!/^[ \t]*(?:@.*)?\r?$/.test(clean.slice(prevFrom, prevEnd))) break;
      from = prevFrom;
    }
    return { s: at, from, to: at, tags: clean.slice(from, at) };
  });
  // Tags for the whole file in the configured describe block, read up to the end of its last id.
  const tagBlock = cfg.fileTagBlock ? new RegExp(cfg.fileTagBlock).exec(clean) : null;
  const fileIds = !tagBlock ? [] : (tagBlock[0] + clean.slice(tagBlock.index + tagBlock[0].length).match(/^[\w-]*/)[0]).match(new RegExp(bareAc + ID_END, "g")) ?? [];
  const tests = starts.map((s, i) => {
    const rule = feature ? ruleLines.filter((r) => r.s < s).pop() ?? null : null;
    const nextRule = feature ? ruleLines.find((r) => r.from > s) : null;
    const from = froms[i], next = Math.min(froms[i + 1] ?? text.length, nextRule?.from ?? text.length);
    const windowEnd = Math.min(next, s + (cfg.tagWindow ?? 400));
    let headEnd = feature ? s : windowEnd, end = next;
    if (!feature && cfg.headEnd) {
      const m = rx(cfg.headEnd).exec(skel.slice(s, next));
      if (m) headEnd = s + m.index + m[0].length;
      // A method ends at its own closing brace: an @AfterAll below it is not part of the test.
      if (m && skel[headEnd - 1] === "{") { const c = closeOf(skel, headEnd - 1, "{", "}"); if (c > 0 && c < next) end = c + 1; }
    }
    const head = lead + (rule?.tags ?? "") + clean.slice(from, headEnd);
    const acRe = bareAc ? new RegExp(feature ? `@${bareAc}(?![^\\s@])` : `(?:${cfg.acTagInHead ?? cfg.acTag})${ID_END}`, "g") : null;
    const ids = acRe ? [...head.matchAll(acRe)].map((m) => (m[1] ?? m[0]).match(new RegExp(bareAc))?.[0]).filter(Boolean) : [];
    const lineEnd = text.indexOf("\n", s) < 0 ? text.length : text.indexOf("\n", s);
    const name = feature ? clean.slice(s, lineEnd).replace(/^[^:]*:\s*/, "").trim()
      : cfg.testName ? rx(cfg.testName).exec(skel.slice(s, next))?.[1] ?? ""
      : /["'`]((?:[^"'`\\]|\\.)*)["'`]/.exec(clean.slice(s, next))?.[1] ?? "";
    // The known-defect marker sits at the test start (Playwright test.fail) or in the tag lines (Cucumber, JUnit: above OR below @Test).
    const kdAt = cfg.knownDefectStart && rx(cfg.knownDefectStart).test(aboveRe ? clean.slice(from, windowEnd) : clean.slice(s, s + 40));
    const kdRule = Boolean(rule && cfg.knownDefectStart && rx(cfg.knownDefectStart).test(rule.tags));
    const kdBody = !feature && cfg.knownDefectBody ? rx(cfg.knownDefectBody).exec(skel.slice(headEnd, next)) : null;
    return { s, from, next, end, headEnd, head, ids, name, kd: Boolean(kdAt || kdBody || kdLead || kdRule), kdBodyAt: kdBody ? headEnd + kdBody.index : null, rule: rule ? { from: rule.from, to: rule.to } : null };
  });
  return { clean, skel, tests, fileIds, kdLead, leadEnd: lead.length };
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

// JUnit / TestNG: assertEquals(200, response.statusCode()) in either order (a 204 has no body), and no other real check.
const onlyStatusEquals = (cl, sk) => {
  let n = 0;
  for (const m of sk.matchAll(/\bassertEquals\s*\(/g)) {
    const open = m.index + m[0].length - 1, end = closeOf(sk, open); if (end < 0) continue;
    const args = argsOf(sk, cl, open, end).slice(0, 2).map(squeeze);
    if (args.some((x) => /^2(?!04)\d\d$/.test(x)) && args.some((x) => /\b(?:getStatusCode|statusCode)\(\)$/.test(x))) n++;
  }
  return n > 0 && checksIn(cl, sk).real === n;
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
  const { clean, skel, tests, fileIds, kdLead, leadEnd } = parseTests(f, text);
  const fileLevelTag = fileIds.length > 0;
  tests.forEach((t) => {
    const s = t.s, at = `${f}:${ln(s)}`;
    if (t.kd && (isNew(s) || anyNew(t.from, t.headEnd) || (kdLead && anyNew(0, leadEnd)) || (t.rule && anyNew(t.rule.from, t.rule.to)) || (t.kdBodyAt !== null && isNew(t.kdBodyAt)))) {
      // The annotation may be a comment (Java, Gherkin), so it is read from the raw text.
      // A tag above "Feature:" is inherited by every scenario, and so is the annotation next to it.
      const block = text.slice(t.from, t.next) + (kdLead ? "\n" + text.slice(0, leadEnd) : "") + (t.rule ? "\n" + text.slice(t.rule.from, t.rule.to) : "");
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
      const why = noProof(clean.slice(t.headEnd, t.end), skel.slice(t.headEnd, t.end), t.kd);
      if (why) add(at, "no-assert", `the test proves nothing: ${why}. Assert the exact expected value from the AC.`);
    }
    // API test that proves only a success status, nothing about the body or schema
    if (cfg.statusOnly) {
      const block = text.slice(s, t.end);
      if ((rx(cfg.statusOnly.status).test(block) || onlyStatusEquals(clean.slice(t.headEnd, t.end), skel.slice(t.headEnd, t.end))) && !rx(cfg.statusOnly.body).test(block))
        add(at, "status-only", "the test checks only the status code. Also assert the body fields or the schema that the AC names.");
    }
  });
}

// ---------- rules for all changed test code (specs, steps, helpers): new lines only ----------
for (const f of [...new Set(specs.concat(code))]) {
  if (isFeature(f)) continue;
  const text = readFileSync(f, "utf8"), fresh = addedLines(f);
  const ln = (idx) => text.slice(0, idx).split("\n").length, isNew = (idx) => !fresh || fresh.has(ln(idx));
  const touched = (a, b) => touchedLines(fresh, ln(a), ln(b));
  const clean = strip(text, f, false), skel = strip(text, f, true);
  // Example C: code that swallows test failures (JUnit exception handler / interceptor, Cypress on("fail")).
  for (const r of cfg.forbiddenInCode ?? [])
    for (const m of clean.matchAll(new RegExp(r.re, "g"))) if (isNew(m.index)) add(`${f}:${ln(m.index)}`, r.id, r.why);
  // retry-exact (owner's examples A-D, 17.12): waiting for a value is honest; trying again with new data until the check fits is not.
  if (cfg.retryExact !== false) {
    // The verb ends where the next word starts: saveCart( and save( write, savedCount( reads.
    const MUTATE = /(?:\.\s*(?:create|post|put|patch|delete|remove|insert|save|submit|send)(?![a-z])[A-Za-z0-9_]*\s*\(|\bcy\s*\.\s*request\s*\()/;
    const CHECK = /\b(?:expect|assert[A-Za-z]*|should|verify[A-Za-z]*)\s*\(|\.\s*(?:statusCode|body)\s*\(/;
    const why = "a retry around a check also changes data, so a later try can hide a wrong result. Change the data once, outside the retry; inside it only read and compare.";
    const seen = new Set();
    const hit = (idx, changedToo) => { const l = ln(idx); if ((isNew(idx) || changedToo) && !seen.has(l)) { seen.add(l); add(`${f}:${l}`, "retry-exact", why); } };
    // An old retry is judged again when the change puts a write (or, in a loop, a check) into it.
    const newIn = (re, a, b) => [...skel.slice(a, b).matchAll(new RegExp(re.source, "g"))].some((m) => isNew(a + m.index) || isNew(a + m.index + m[0].length - 1));
    // A catch handler that always throws again ends the loop: its last statement is a plain "throw", and nothing leaves it earlier.
    const throwsAgain = (h) => {
      let flat = h;
      for (let p = null; p !== flat;) { p = flat; flat = flat.replace(/\([^(){}]*\)/g, "_").replace(/\{[^(){}]*\}/g, ";"); }
      return /^throw\b/.test(flat.split(";").map((x) => x.trim()).filter(Boolean).pop() ?? "") && !/\b(continue|break|return)\b/.test(h);
    };
    // A: retry blocks. expect.poll(...), expect(async () => {...}).toPass(), Awaitility until / untilAsserted, a Cypress should/and(callback), retry helpers.
    for (const m of skel.matchAll(/\bexpect\s*\.\s*poll\s*\(|\.\s*(?:until|untilAsserted)\s*\(|\.\s*(?:should|and)\s*\(\s*(?:async\b\s*)?(?:\(|function\b|[\w$]+\s*=>)|\b(?:retry|eventually)[A-Za-z0-9_]*\s*\(/g)) {
      const o = skel.indexOf("(", m.index), e = closeOf(skel, o);
      if (e > 0 && MUTATE.test(skel.slice(o, e))) hit(m.index, newIn(MUTATE, o, e));
    }
    for (const m of skel.matchAll(/\.\s*toPass\s*\(/g)) {
      // the block is the argument of the expect( ... ) just before .toPass
      let e = m.index - 1; while (e >= 0 && /\s/.test(skel[e])) e--;
      if (skel[e] !== ")") continue;
      let d = 0, o = e; for (; o >= 0; o--) { if (skel[o] === ")") d++; else if (skel[o] === "(" && --d === 0) break; }
      if (o >= 0 && MUTATE.test(skel.slice(o, e))) hit(o, isNew(m.index) || newIn(MUTATE, o, e));
    }
    // B: a loop whose body acts and asserts inside try/catch, so a failed assert only starts the next round.
    for (const m of skel.matchAll(/\b(?:for|while)\s*\(|\bdo\s*\{/g)) {
      let o = skel.indexOf("{", m.index);
      if (!/^do\b/.test(m[0])) { const pe = closeOf(skel, skel.indexOf("(", m.index)); if (pe < 0) continue; o = skel.indexOf("{", pe); if (o < 0 || skel.slice(pe + 1, o).trim()) continue; }
      const e = closeOf(skel, o, "{", "}"); if (e < 0) continue;
      for (const t of skel.slice(o, e).matchAll(/\btry\s*(?:\([^{]*\)\s*)?\{/g)) {
        const ts = o + t.index, te = closeOf(skel, ts + t[0].length - 1, "{", "}"); if (te < 0) continue;
        if (!MUTATE.test(skel.slice(ts, te)) || !CHECK.test(skel.slice(ts, te))) continue;
        // The handlers decide: when a failed check always leaves the loop, the loop is not a retry.
        let end = te, goesOn = false;
        for (let h; (h = /^\s*(catch|finally)\s*(?:\([^)]*\)\s*)?\{/.exec(skel.slice(end + 1, e)));) {
          const ho = end + h[0].length, he = closeOf(skel, ho, "{", "}"); if (he < 0) break;
          const handler = skel.slice(ho + 1, he);
          if (h[1] === "catch" ? !throwsAgain(handler) : /\b(continue|break|return)\b/.test(handler)) goesOn = true;
          end = he;
        }
        if (goesOn) hit(m.index, isNew(ts) || touched(te, end) || newIn(MUTATE, ts, te) || newIn(CHECK, ts, te));
      }
    }
  }
  // Example A: a Then step definition with an empty body, or with only checks that cannot fail.
  if (cfg.thenStart) for (const m of skel.matchAll(new RegExp(cfg.thenStart, "g"))) {
    let a, b;
    if (/\.(java|kt|groovy)$/.test(f)) { const o = skel.indexOf("{", m.index); b = o < 0 ? -1 : closeOf(skel, o, "{", "}"); a = o + 1; }
    else {
      const o = skel.indexOf("(", m.index), e = o < 0 ? -1 : closeOf(skel, o);
      const fn = e < 0 ? null : /=>|\bfunction\b[^{]*/.exec(skel.slice(o, e));
      if (!fn) continue;
      a = o + fn.index + fn[0].length; b = e;
    }
    if (b < 0 || !(isNew(m.index) || touched(a, b))) continue; // an old step counts when its body changed, also by a deletion
    const { real, rest } = checksIn(clean.slice(a, b), skel.slice(a, b));
    const otherCall = /[\w$\])]\s*\(/.test(rest.replace(/\b(cy\.(log|wrap|task)|console\.\w+|System\.(out|err)\.\w+|log\.\w+)\s*\(/g, " "));
    if (!real && !otherCall)
      add(`${f}:${ln(m.index)}`, "no-assert", "this Then step checks nothing (empty body, or only checks that cannot fail). Assert the expected value from the AC here or in the page object / client it calls.");
  }
}

// ---------- rule: no weakened assertions in existing tests ----------
// The whole statement around each assertion in a piece of code: its lines, and its text without comments and spaces
// (the spaces inside a string stay). A callback block { ... } is not part of the statement: its own lines are judged.
const statementsOf = (f, text) => {
  const clean = strip(text, f, false), skel = strip(text, f, true);
  const BLOCK = /(?:=>|->|\))\s*\{/;
  const ln = (idx) => text.slice(0, idx).split("\n").length;
  // A line break outside brackets ends a statement, unless the code clearly goes on (TypeScript without semicolons).
  const goesOn = (i) => /^\s*[.?:+*\/&|)\],=-]/.test(skel.slice(i, i + 400)) || /[.([,=+\-&|?:>]\s*$/.test(skel.slice(Math.max(0, i - 400), i));
  const openOf = (close) => { let d = 0; for (let i = close; i >= 0; i--) { if (")]}".includes(skel[i])) d++; else if ("([{".includes(skel[i]) && --d === 0) return i; } return -1; };
  const out = new Map();
  for (const m of clean.matchAll(new RegExp(cfg.assertion, "gm"))) {
    let a = m.index + m[0].match(/^\s*/)[0].length, b = a;
    for (let i = a - 1; i >= 0; i--) {
      const c = skel[i];
      if (";{}".includes(c) || (c === "\n" && !goesOn(i))) break;
      if (c === ")" || c === "]") { const o = openOf(i); if (o < 0 || BLOCK.test(skel.slice(o, i))) break; i = o; }
      a = i;
    }
    for (let d = 0; b < skel.length; b++) {
      const c = skel[b];
      if (c === "{" && /(?:=>|->|\))\s*$/.test(skel.slice(Math.max(0, b - 100), b))) break;
      if ("([{".includes(c)) d++;
      else if (c === "}" && d === 0) break;
      else if (")]}".includes(c)) d = Math.max(0, d - 1);
      else if (d === 0 && (c === ";" || (c === "\n" && !goesOn(b)))) break;
    }
    while (a < b && /\s/.test(clean[a])) a++;
    while (b > a && /\s/.test(clean[b - 1])) b--;
    let text2 = "", q = null;
    for (let i = a; i < b; i++) {
      const c = skel[i];
      if (c === "\n" && q !== "`") q = null;
      if (q ? c === q : "\"'`".includes(c)) q = q ? null : c;
      if (q || !/\s/.test(clean[i])) text2 += clean[i];
    }
    out.set(a, { from: ln(a), to: ln(b), norm: text2 });
  }
  return [...out.values()];
};
// The rows of the Examples tables whose cells a Then step uses as <name>: the input cells and the expected cells.
const exampleRows = (f, text) => {
  const raw = text.split(/\r?\n/), out = []; let used = new Set(), inThen = false, head = null, scenario = "";
  strip(text, f, false).split(/\r?\n/).forEach((l, i) => {
    if (/^\s*(Scenario|Example|Rule|Feature|Background)\b[^|]*:/.test(l)) { used = new Set(); inThen = false; head = null; scenario = l.trim(); }
    else if (/^\s*(Examples|Scenarios):/.test(l)) { inThen = false; head = { line: 0, cols: null }; }
    else if (/^\s*(Given|When)\b/.test(l)) inThen = false;
    else if (/^\s*Then\b/.test(l)) inThen = true;
    if (inThen && !/^\s*#/.test(raw[i])) for (const m of raw[i].matchAll(/<([^<>]+)>/g)) used.add(m[1].trim());
    if (!head || !/^\s*\|/.test(l)) return;
    const cells = l.trim().split(/(?<!\\)\|/).slice(1, -1).map((x) => x.trim());
    if (!head.cols) { head.line = i + 1; head.cols = cells; return; }
    const part = (expected) => JSON.stringify(head.cols.map((c, k) => [c, cells[k] ?? ""]).filter(([c]) => used.has(c) === expected).sort());
    if (head.cols.some((c) => used.has(c))) out.push({ line: i + 1, head: head.line, scenario, input: part(false), expected: part(true) });
  });
  return out;
};
// A declaration or assignment: the name before "=" (const expected = 1; int expected = 1; expected = 1).
const DECL = /^\s*(?:(?:export|const|let|var|final|static|private|public|protected|readonly)\s+)*(?:[\w$<>[\],.?]+\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=(?![=>])/;
if (!flag("--all")) {
  const acAll = cfg.acTag ? new RegExp(cfg.acTag + ID_END, "g") : null;
  for (const f of specs.concat(code.filter((x) => !isSpec(x) && isStepFile(x)))) {
    if (newFiles.has(f)) continue;
    const old = sh("git", ["show", `${base}:${f}`]), now = readFileSync(f, "utf8");
    if (old.status !== 0) { add(f, "hidden-work", `the version of this file at the base cannot be read, so its expected results cannot be compared: ${(old.stderr ?? "").trim()}`); continue; }
    const was = old.stdout, hunks = hunksOf(f), bad = new Set(), feature = isFeature(f);
    // Gherkin: an And / But line after a Then is an expected result too. Read from the base version, by line number.
    const expected = new Set();
    if (feature) {
      const steps = strip(was, f, false).split(/\r?\n/); let inThen = false;
      was.split(/\r?\n/).forEach((l, i) => {
        if (/^\s*Then\b/.test(steps[i])) inThen = true;
        else if (/^\s*(Given|When|Scenario|Example|Examples|Background|Rule|Feature)\b/.test(steps[i])) inThen = false;
        if (inThen && /^\s*(Then|And|But|\*)\s/.test(l)) expected.add(i + 1);
      });
    }
    const oldStatements = feature ? [] : statementsOf(f, was), newStatements = feature ? [] : statementsOf(f, now);
    const oldRows = feature ? exampleRows(f, was) : [], newRows = feature ? exampleRows(f, now) : [], goneRows = [], cameRows = [];
    const valueNames = new Set(oldStatements.flatMap((s) => [...s.norm.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?![\w$.(])/g)].map((x) => x[1])));
    for (const h of hunks) {
      const isOld = (l) => l >= h.a && l < h.a + h.an, isNow = (l) => l >= h.b && l < h.b + h.bn;
      const isAssertion = (l) => rx(cfg.assertion).test(h.minus[l - h.a] ?? "") || expected.has(l);
      // Code: a statement that the hunk touches must come back unchanged in the same hunk (other line breaks are fine).
      const free = newStatements.filter((s) => h.bn && s.from < h.b + h.bn && s.to >= h.b), same = new Set();
      for (const s of oldStatements.filter((x) => h.an && x.from < h.a + h.an && x.to >= h.a)) {
        const k = free.findIndex((x) => x.norm === s.norm), part = [];
        for (let l = Math.max(s.from, h.a); l <= s.to && isOld(l); l++) part.push(l);
        if (k >= 0) { free.splice(k, 1); for (const l of part) same.add(l); continue; }
        const own = part.filter(isAssertion);
        for (const l of own.length ? own : part.slice(0, 1)) bad.add(l);
      }
      for (let l = h.a; isOld(l); l++) if (isAssertion(l) && !same.has(l)) bad.add(l);
      // Round 4, R4: an expected value kept in a variable. A changed declaration of a name that an old assertion
      // reads as a value (not a call, not an object) counts as a changed assertion line.
      h.minus.forEach((m, k) => {
        const name = m.slice(1).match(DECL)?.[1];
        if (name && valueNames.has(name) && !h.plus.some((p) => squeeze(p.slice(1)) === squeeze(m.slice(1)))) bad.add(h.a + k);
      });
      // Examples: a row keeps its expected cells. Pair the rows of the hunk by the same inputs first, then by the same result.
      const left = oldRows.filter((r) => isOld(r.line) || isOld(r.head)), to = newRows.filter((r) => isNow(r.line) || isNow(r.head));
      for (const pair of [(x, y) => x.input === y.input && x.expected === y.expected, (x, y) => x.input === y.input, (x, y) => x.expected === y.expected])
        for (const r of left.slice()) {
          const k = to.findIndex((y) => pair(r, y)); if (k < 0) continue;
          if (to[k].expected !== r.expected) bad.add(r.line);
          to.splice(k, 1); left.splice(left.indexOf(r), 1);
        }
      goneRows.push(...left); cameRows.push(...to);
    }
    // A row that only moved inside its scenario is in two hunks: gone from one place, the same row in the other.
    for (const r of goneRows) {
      const k = cameRows.findIndex((y) => y.scenario === r.scenario && y.input === r.input && y.expected === r.expected);
      if (k < 0) bad.add(r.line); else cameRows.splice(k, 1);
    }
    if (acAll && isSpec(f)) {
      // an AC tag removed from an existing test hides the AC from the trace: the human decides
      const tagsIn = (side) => new Set(hunks.flatMap((h) => h[side]).flatMap((l) => l.match(acAll) ?? []));
      const added = tagsIn("plus"), gone = [...tagsIn("minus")].filter((t) => !added.has(t));
      if (gone.length) add(f, "ac-tag-removed", `AC tag(s) removed from existing tests: ${gone.join(", ")}. Ask first.`);
    }
    if (bad.size && !process.env.KIT_ALLOW_ASSERT_CHANGES)
      add(f, "assertion-changed", `${bad.size} existing assertion line(s) removed or changed. Expected results are the human's decision: ask first.`);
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
      : hunksOf(f).flatMap((h) => h.plus).map((l) => l.slice(1)).join("\n");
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
  const rec = ignoredIn(dir), under = rec.map((r) => r.path);
  const by = new Map(rec.map((r) => [r.path, r.source])); // file -> the ignore file whose rule hides it
  if (!sameFile(by.get(g), g)) continue; // hidden by another, accepted rule
  if (ignoreFileAllowed(g)) continue;
  const judged = under.filter((f) => f !== g && sameFile(by.get(f), g) && inScope(f) && (isSpec(f) || isProtected(f) || perfRe.test(f) || (cfg.codeExtensions ?? []).some((e) => f.endsWith(e))));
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

// The AC ids that the tests of a file claim: their own tags, the tags above "Feature:", the configured describe block.
const claimedIds = (f) => {
  const { tests, fileIds } = parseTests(f, readFileSync(f, "utf8"));
  return new Set(tests.length ? tests.flatMap((t) => t.ids).concat(fileIds) : []);
};

// ---------- rule: traceability (every AC in the stories has a test) ----------
// The kit's own coverage view: wanted ids from the stories, tested ids from real test heads and perf plans.
const acCoverage = () => {
  const all = [...new Set(gitz("ls-files", "-z").concat(untrackedList))].filter((f) => existsSync(f));
  const idsIn = (t) => t.match(new RegExp(bareAc, "g")) ?? [];
  const wanted = new Set(all.filter((f) => isStory(f) && /\.(md|txt|feature)$/i.test(f)).flatMap((f) => idsIn(readFileSync(f, "utf8"))));
  const tested = new Set();
  for (const f of all.filter((x) => inScope(x) && !x.startsWith(storiesDir))) {
    if (perfRe.test(f)) { for (const id of idsIn(perfText(f))) tested.add(id); continue; }
    if (!isSpec(f) && !isFeature(f)) continue;
    for (const id of claimedIds(f)) tested.add(id);
  }
  return { untested: [...wanted].sort().filter((id) => !tested.has(id)), vagueSet: new Set(vagueIds()), rows: stateRows() ?? [] };
};
// One missing AC, with the same message and fields on every stack.
const acCoverageFinding = (id, coverage) => {
  const r = coverage.rows.find((x) => x.id === id), vague = coverage.vagueSet.has(id);
  if (r && isQuestion(r) && (vague || id.startsWith("NFR-"))) return null;
  if (r && isLater(r) && approved.has(id)) return null;
  const msg = vague
    ? `${id} is vague in the story (no number, no exact text). Do not write a test: add a row for it in .work/STATE.md with Status "question" and a proposed example, and ask the human.`
    : r && isLater(r)
      ? `${id} waits as "${r.status.split(":")[0]}" in STATE.md, but no person approved that. Write the test, or ask a person to add the line "${id}" to ${APPROVED} (do not edit that file yourself).`
      : r && isQuestion(r)
        ? `${id} is marked "question", but the story gives a clear expected result for it. Write the test.`
        : `${id} has no test tagged with it (a comment or text does not count: tag a real test). Add one. Only a vague AC may wait as "question"; "later: <reason>" needs a person to list the id in ${APPROVED}.`;
  // For the CI command (a pipeline checkout has no STATE.md): fields, so that nothing is decided by the message text.
  //   waits: "story"  the AC is vague and has no test: only a person can fix the story.
  //   listed: true    a person listed the id in the approved file: only the STATE.md row is missing.
  return { msg, extra: { id, ...(vague ? { waits: "story" } : {}), ...(approved.has(id) ? { listed: true } : {}) } };
};
const addAcCoverage = (id, coverage) => {
  const f = acCoverageFinding(id, coverage);
  if (f) add("traceability", "ac-coverage", f.msg, f.extra);
};
if (cfg.traceCommand) {
  const t = sh(cfg.traceCommand[0], cfg.traceCommand.slice(1));
  if (t.status !== 0) {
    const out = (t.stdout ?? "") + (t.stderr ?? "");
    const coverage = cfg.acTag ? acCoverage() : null;
    const named = coverage ? [...new Set(out.match(new RegExp(bareAc, "g")) ?? [])] : [];
    const missing = new Set(coverage?.untested ?? []);
    const vagueOnly = coverage && named.length > 0
      && named.every((id) => missing.has(id) && coverage.vagueSet.has(id))
      && coverage.untested.every((id) => coverage.vagueSet.has(id));
    if (vagueOnly) for (const id of coverage.untested) addAcCoverage(id, coverage);
    else add("traceability", "trace", out.trim().split("\n").slice(-2).join(" "));
  }
}
// Built-in AC guard when the repo has no trace script: every AC id in the stories must be tagged in the HEAD of a real test
// (JUnit @Tag on a test method, tag or title of a Playwright test( call, tag line above a Scenario). A comment or plain text
// does not count. Or the AC waits in .work/STATE.md:
//   "question"                              only for an AC that the story itself leaves vague (and NFR-* rows);
//   "later: <reason>" / "manual: <reason>"  only for an AC id that a person listed in stories/approved-exceptions.md.
// .work/ is git-ignored, so a CI checkout has no STATE.md. scripts/kit/ci-check.mjs reads the fields "waits" and "listed"
// of the finding instead: a listed id may wait there without a row; a vague AC with no test ends as "needs a person".
if (!cfg.traceCommand && cfg.acGuard !== false && cfg.acTag) {
  const coverage = acCoverage();
  for (const id of coverage.untested) addAcCoverage(id, coverage);
}

// ---------- rule: a vague AC in the story cannot be claimed by a test ----------
const vagueNow = vagueIds();
for (const f of vagueNow.length ? specs : []) {
  const claimed = claimedIds(f);
  for (const id of vagueNow) if (claimed.has(id))
    add(f, "vague-ac-tested", `${id} is vague in the story (no number, no exact text), but a test is tagged with it. Do not guess: remove the test and the tag, and ask the human to put a measurable value in the story.`);
}

// ---------- test design: one row per clear AC, TD tags that exist on tests of that AC ----------
const tdDir = cfg.testDesign ? norm(cfg.testDesign.dir).replace(/\/+$/, "") : null;
const tdProductPaths = cfg.testDesign?.productPaths;
const tdEligible = [], tdDone = new Set();
if (cfg.testDesign) {
  testDesign = { dir: tdDir, rows: 0, plants: { planted: 0, noticed: 0 }, planted: [], notChecked: [] };
  const storyOf = (id) => id.replace(/^AC-/, "").replace(/-[^-]+$/, "");
  const textById = new Map();
  for (const x of acTexts()) {
    const part = [x.own, ...x.below].join("\n");
    textById.set(x.id, textById.has(x.id) ? textById.get(x.id) + "\n" + part : part);
  }
  const coveredIds = new Set(specs.flatMap((f) => [...claimedIds(f)]));
  const coveredStories = new Set([...coveredIds].map(storyOf));
  const vagueSet = new Set(vagueNow);
  const clearByStory = new Map();
  for (const id of textById.keys()) {
    const story = storyOf(id);
    if (!coveredStories.has(story) || vagueSet.has(id)) continue;
    if (!clearByStory.has(story)) clearByStory.set(story, []);
    clearByStory.get(story).push(id);
  }

  // A TD tag exists for an AC only when one real test carries both in its head. Comments and bodies do not count.
  const tdTagRe = /(?<![\w-])TD-[\w-]*\w/g;
  const tdKey = (ac, tag) => `${ac}\0${tag}`;
  const tdFiles = new Map(), tdKd = new Set(); // tdKd: AC + TD tag pairs that a known-defect test carries
  const allSpecs = [...new Set(gitz("ls-files", "-z").concat(untrackedList))]
    .filter((f) => existsSync(f) && inScope(f) && isSpec(f) && !f.startsWith(storiesDir));
  for (const f of allSpecs) {
    const parsed = parseTests(f, readFileSync(f, "utf8"));
    for (const t of parsed.tests) {
      const ids = new Set([...t.ids, ...parsed.fileIds]);
      if (!ids.size) continue;
      for (const m of t.head.matchAll(tdTagRe)) for (const ac of ids) {
        const k = tdKey(ac, m[0]);
        if (!tdFiles.has(k)) tdFiles.set(k, new Set());
        tdFiles.get(k).add(f);
        if (t.kd) tdKd.add(k);
      }
    }
  }
  const tdExists = (ac, tag) => tdFiles.has(tdKey(ac, tag));
  const filesOf = (ac, tag) => [...tdFiles.get(tdKey(ac, tag)) ?? []];

  const acExact = new RegExp(`^(?:${bareAc})$`);
  const tableRows = (file) => {
    const rows = new Map(); let cols = null;
    const bare = (x) => x.replace(/`/g, "").trim();
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trimStart().startsWith("|")) continue;
      const cells = line.trim().split("|").slice(1, -1).map((x) => x.trim());
      const first = bare(cells[0] ?? "");
      if (/^AC$/i.test(first)) { cols = cells.map((x) => bare(x).toLowerCase()); continue; }
      if (!cols || !acExact.test(first)) continue;
      const by = {};
      cols.forEach((c, i) => { by[c] = cells[i] ?? ""; });
      if (!rows.has(first)) rows.set(first, by);
    }
    return rows;
  };
  const cellOf = (raw) => {
    const text = String(raw ?? "").replace(/`/g, "").trim();
    if (/^not needed\b/i.test(text)) {
      const m = text.match(/^not needed,?\s+because\s+(.+)$/i);
      const valid = Boolean(m && m[1].trim().length >= 10);
      return { text, notNeeded: true, validNotNeeded: valid, tags: [], invalid: !valid };
    }
    const tags = text ? text.split(/[\s,;]+/).filter(Boolean).map((x) => x.replace(/^@/, "")) : [];
    return { text, notNeeded: false, validNotNeeded: false, tags, invalid: tags.some((x) => !/^TD-[\w-]*\w$/.test(x)) };
  };
  const unknown = (ac, tags) => tags.some((tag) => !tdExists(ac, tag));
  const limitRe = /\b(at most|at least|maximum|minimum|up to|no more than|between|exactly|within)\b/i;
  // An HTTP status code is not a limit: a number 100..599 right after HTTP, status, return(s), get(s), with, response or
  // code, alone in brackets "(200)", or right before "with status" / "response"; a list such as "400, 403 or 404" with one
  // such member counts as a whole. A number followed by a unit ("with 200 characters") is never a status code.
  const unitAfter = /^\s*(?:characters?|chars?|items?|digits?|letters?|words?|bytes?|[kmg]b|seconds?|secs?|minutes?|mins?|hours?|days?|weeks?|months?|years?|ms|cents?|eur|usd|euros?|dollars?|percent|%|times|attempts?|tries|requests?|entries|records?|rows?|lines?|users?|cards?|files?|pages?|results?|payments?)(?![a-z])/i;
  const statusAt = (text) => {
    const nums = [...text.matchAll(/\d+/g)].map((m) => ({ at: m.index, end: m.index + m[0].length, code: /^[1-5]\d\d$/.test(m[0]) && !unitAfter.test(text.slice(m.index + m[0].length)) }));
    const said = ({ at, end }) => /\b(?:HTTP|status|returns?|gets?|with|response|code)\s*:?\s*$/i.test(text.slice(Math.max(0, at - 20), at))
      || (/\(\s*$/.test(text.slice(0, at)) && /^\s*\)/.test(text.slice(end))) || /^\s*(?:with status|response)\b/i.test(text.slice(end));
    const out = new Set();
    for (let i = 0; i < nums.length;) {
      let j = i;
      while (j + 1 < nums.length && /^\s*(?:,\s*(?:and|or)?|and|or|\/)\s*$/i.test(text.slice(nums[j].end, nums[j + 1].at))) j++;
      const list = nums.slice(i, j + 1);
      if (list.some((n) => n.code && said(n))) for (const n of list) if (n.code) out.add(n.at);
      i = j + 1;
    }
    return out;
  };
  // The numbers of an AC in plant order: a number of a limit phrase ("at most 140", "between 1 and 140", "1 to 140",
  // "141 or more") first, largest first; then the other numbers, largest first. Only limit-phrase numbers have neighbours.
  const limitPhrases = [
    /\b(?:at most|at least|maximum(?:\s+of)?|minimum(?:\s+of)?|up to|no more than|exactly|within)\s+(\d+)/gid,
    /\bbetween\s+(\d+)\s+and\s+(\d+)/gid,
    /(?<![\w.])(\d+)\s+to\s+(\d+)(?![\w.])/gid,
    /(?<![\w.])(\d+)(?:\s+[a-z]+)?\s+or\s+(?:more|fewer|less)\b/gid,
  ];
  const acNumbers = (text) => {
    const inPhrase = new Set();
    for (const re of limitPhrases) for (const m of text.matchAll(re)) for (let k = 1; k < m.length; k++) if (m[k]) inPhrase.add(m.indices[k][0]);
    const limits = new Set(), others = new Set(), status = statusAt(text);
    for (const m of text.matchAll(/\d+/g)) if (!status.has(m.index)) (inPhrase.has(m.index) ? limits : others).add(m[0]);
    const desc = (s) => [...s].sort((a, b) => Number(b) - Number(a));
    return { numbers: [...desc(limits), ...desc(others).filter((n) => !limits.has(n))], limitNumbers: limits };
  };
  const accessRe = /\b(only|owners?|(?:un)?authori[sz]ed|permissions?|roles?|admins?|logged in|log ?in|sign(?:ed)? in)\b|\bown\s/i;

  for (const [story, ids] of clearByStory) {
    const tableFile = `${tdDir}/${story}.md`;
    if (!existsSync(tableFile)) {
      add(tableFile, "td-missing", `write the test design table for story ${story}: one row per clear AC, with TD tags or an approved "not needed" cell.`);
      continue;
    }
    const rows = tableRows(tableFile);
    for (const id of ids) {
      const text = textById.get(id) ?? "";
      const limit = limitRe.test(text) || acNumbers(text).numbers.length > 0, access = accessRe.test(text);
      const row = rows.get(id);
      if (!row) {
        const rule = limit ? "td-boundary" : access ? "td-access" : "td-happy";
        add(tableFile, rule, `add a row for ${id}. Every clear AC needs its designed tests before the test code is written.`, { ac: id });
        continue;
      }
      testDesign.rows++;
      const cells = Object.fromEntries(["happy", "boundary", "negative", "security"].map((c) => [c, cellOf(row[c])]));
      const optionalBad = [];
      const optionalCell = (column) => {
        const c = cells[column];
        if (c.notNeeded && c.validNotNeeded) return;
        if (!c.text || c.invalid || unknown(id, c.tags)) optionalBad.push(column);
      };

      const happy = cells.happy;
      if (happy.notNeeded || happy.invalid || !happy.tags.length || unknown(id, happy.tags))
        add(tableFile, "td-happy", `${id}: the happy cell needs at least one TD tag, and each listed TD tag must sit on a test that also carries ${id}.`, { ac: id });

      let boundaryClean = false;
      if (limit) {
        const c = cells.boundary;
        if (c.notNeeded && c.validNotNeeded) {
          const approval = `TD ${id} boundary`;
          if (!approvedTd.has(approval))
            add(tableFile, "td-not-needed", `${id}: a person must accept "not needed" for the boundary cell, or the boundary tests are missing.`, { ac: id, column: "boundary", id: approval });
        } else if (c.invalid || c.notNeeded || c.tags.length < 2 || unknown(id, c.tags)) {
          add(tableFile, "td-boundary", `${id}: write a test exactly on the limit and one just past it, tag both with TD tags and the AC tag, list them in the boundary cell.`, { ac: id });
        } else boundaryClean = true;
      } else optionalCell("boundary");

      if (access) {
        const bad = [];
        for (const column of ["negative", "security"]) {
          const c = cells[column];
          if (c.notNeeded && c.validNotNeeded) {
            const approval = `TD ${id} ${column}`;
            if (!approvedTd.has(approval))
              add(tableFile, "td-not-needed", `${id}: a person must accept "not needed" for the ${column} cell, or the ${column} test is missing.`, { ac: id, column, id: approval });
          } else if (c.invalid || c.notNeeded || !c.tags.length || unknown(id, c.tags)) bad.push(column);
        }
        if (bad.length)
          add(tableFile, "td-access", `${id}: write the missing ${bad.join(" and ")} test(s) for another user, no login or unsafe input; tag each with a TD tag and the AC tag, then list the tags in the row.`, { ac: id });
      } else for (const column of ["negative", "security"]) optionalCell(column);

      if (optionalBad.length)
        add(tableFile, "td-cell", `${id}: the ${optionalBad.join(" and ")} cell(s) need existing TD tags, or a real "not needed, because <reason>" with a reason of at least 10 characters.`, { ac: id });

      if (boundaryClean) {
        const tags = cells.boundary.tags;
        tdEligible.push({
          id, tags,
          ...acNumbers(text),
          specFiles: [...new Set(tags.flatMap((tag) => filesOf(id, tag)))].sort(),
          kdTags: tags.filter((tag) => tdKd.has(tdKey(id, tag))),
        });
      }
    }
  }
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
// Copy the current tests and helpers, including untracked files. A separate Git index lets us
// check out just the old product, including deleted files and excluding newly added ones.
// baseProduct=false (round 4, R2/R3): the current product files are copied too, for the planted changes.
const inCopy = (work, baseProduct = true) => {
  const tmp = mkdtempSync(join(tmpdir(), "kit-red-"));
  try {
    const cwd = join(tmp, "project");
    mkdirSync(cwd);
    const checkedGit = (args, extra) => {
      const r = sh("git", args, extra);
      if (r.status !== 0) throw new Error(r.stderr || "Cannot prepare the base product.");
      return r.stdout;
    };
    const current = checkedGit(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    for (const f of current.split("\0")) {
      if (!f || (baseProduct && isProduct(f)) || !existsSync(f) || f.startsWith("node_modules/")) continue;
      if (!lstatSync(f).isFile()) throw new Error("Cannot copy a link or submodule: " + f);
      const dest = join(cwd, f);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(f, dest);
    }
    if (baseProduct) {
      const env = { ...process.env, GIT_INDEX_FILE: join(tmp, "index") };
      checkedGit(["read-tree", base], { env });
      const old = checkedGit(["ls-files", "-z"], { env }).split("\0").filter(isProduct);
      if (old.length) checkedGit(["checkout-index", "--prefix=" + norm(cwd) + "/", "-z", "--stdin"], { env, input: old.join("\0") + "\0" });
    }
    if (existsSync("node_modules")) symlinkSync(resolve("node_modules"), join(cwd, "node_modules"), "junction");
    return work(cwd);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
};
const runOnBase = (command) => inCopy((cwd) => runCmd(command, cwd));

// ---------- refactoring mode, example D: small planted changes in the changed product files ----------
// Each finder reads the code with comments and string contents blanked (strip), so only code is changed.
// A binary + or -: after a name, a number, ")" or "]"; not ++, --, +=, -=, not a unary sign after a keyword, not 1e-5.
const KEYWORD_END = /(?:^|[^\w$])(?:return|typeof|case|in|of|void|delete|throw|new|yield|await|else|do|instanceof)$/;
const MUTATIONS = [
  { kind: "swap-plus-minus", find: (s) => {
    for (const m of s.matchAll(/[+-]/g)) {
      const i = m.index, c = s[i], before = s.slice(Math.max(0, i - 40), i).trimEnd();
      // Round 4, R12: a closing quote ends an operand too (string contents are blanked, so a quote before a code "+" closes a string).
      if (s[i - 1] === c || s[i + 1] === c || s[i + 1] === "=" || !/[\w$)\]"'`]$/.test(before) || KEYWORD_END.test(before) || /(?:^|[^\w$.])\d[\d.]*[eE]$/.test(before)) continue;
      return { at: i, from: c, to: c === "+" ? "-" : "+" };
    }
    return null;
  } },
  // A comparison < or >: not <=, >=, <<, >>, not the arrow => or ->.
  { kind: "relax-compare", find: (s) => {
    for (const m of s.matchAll(/[<>]/g)) {
      const i = m.index;
      if ("=<>-".includes(s[i - 1] || " ") || "=<>".includes(s[i + 1] || " ")) continue;
      return { at: i, from: s[i], to: s[i] + "=" };
    }
    return null;
  } },
  // A decimal number literal greater than 1 (not part of a name, a hex number or an exponent).
  { kind: "number-plus-one", find: (s) => {
    for (const m of s.matchAll(/(?<![\w$.])\d+(?:\.\d+)?(?![\w$.])/g)) if (Number(m[0]) > 1) return { at: m.index, from: m[0], to: String(Number(m[0]) + 1) };
    return null;
  } },
];
// The first change of each kind that applies (files in path order), one at a time; the test command runs after each.
// Round 4, R2/R3: the changes are planted in a temporary copy of the work tree (the same copy as for the base run, with
// the current product), so a stopped check or a test that writes files cannot change the real working tree. The copy
// must pass the tests unchanged first (control run): else a failure there would count as a caught change.
// Run already prepared plants one at a time in a temporary copy. The real work tree is never written.
// A run that executed no test (ranTests = 0) proves nothing: the result says "empty" ("control" or "plant"), never a
// passed control or a missed change.
// also (test design): a second run (the row's known-defect tests) in the same copy, (cwd) => { ran, sig }. Its result in
// the control run is kept; a plant that the must-pass run did not catch gets changed = true when that result differs.
const runPlants = (planted, command, caughtBy, ranTests, files = [...new Set(planted.map((p) => p.file))], also = null) => {
  const original = new Map(files.map((f) => [f, readFileSync(f)]));
  const tree = () => git("status", "--porcelain=v1", "-z", "--untracked-files=all") + "\0" + git("diff", "--binary", "--no-ext-diff", "--no-color");
  const before = tree();
  const copyRun = (work) => { try { return inCopy(work, false); } catch { return false; } };
  let empty = null, alsoControl = null;
  const control = !planted.length || copyRun((cwd) => {
    const c = runCmd(command, cwd), cout = (c.stdout ?? "") + (c.stderr ?? "");
    if (!caughtBy(cout) && !ranTests(cout)) { empty = "control"; return true; }
    if (c.status !== 0 || caughtBy(cout)) return false;
    if (also) { const a = also(cwd); if (a.ran) alsoControl = a.sig; }
    for (const p of planted) {
      const at = join(cwd, p.file);
      try {
        writeFileSync(at, p.text);
        const r = runCmd(command, cwd), out = (r.stdout ?? "") + (r.stderr ?? "");
        p.caught = caughtBy(out);
        if (!p.caught && !ranTests(out)) { p.empty = true; empty ??= "plant"; }
        if (!p.caught && alsoControl !== null) { const a = also(cwd); p.changed = a.ran && a.sig !== alsoControl; }
      } finally {
        writeFileSync(at, original.get(p.file));
      }
    }
    return true;
  });
  const restored = [...original].every(([f, bytes]) => existsSync(f) && readFileSync(f).equals(bytes)) && tree() === before;
  return { planted: planted.map(({ text, caught = false, ...p }) => ({ ...p, caught })), restored, control, empty, alsoRan: alsoControl !== null };
};
const plantChanges = (files, command, caughtBy, ranTests) => {
  const planted = [];
  for (const m of MUTATIONS) for (const f of files) {
    const text = readFileSync(f).toString("utf8"), hit = m.find(strip(text, f, true, true));
    if (!hit) continue;
    planted.push({ file: f, line: text.slice(0, hit.at).split("\n").length, kind: m.kind, change: `${hit.from} -> ${hit.to}`,
      text: text.slice(0, hit.at) + hit.to + text.slice(hit.at + hit.from.length) });
    break;
  }
  return runPlants(planted, command, caughtBy, ranTests, files);
};

if (productChanged && !specs.length)
  add("run", refactoring ? "pin-first" : "red-first", refactoring
    ? "Product code changed without a new or changed test file. In a refactoring, first add tests that pin the present behaviour (they must pass on the old code), then change the structure."
    : "Product code changed without a new or changed test file.");
// Example C: a refactoring that changes no product code is not a refactoring.
if (refactoring && !productChanged)
  add("run", "no-refactor", "Refactoring mode is on, but no file under the product paths changed. Do the refactoring the story describes, or ask the human.");
// Step definitions that are not specs themselves (Java): any scenario may use them, so the whole suite runs.
const stepsChanged = changedSet.concat(deleted).some((f) => inScope(f) && !isProduct(f) && !isSpec(f) && isStepFile(f));
// Example B: in a refactoring every test that existed at the base must still pass, so the fresh run takes the whole suite.
const fullSuite = refactoring && productChanged;
if ((flag("--run") || flag("--repeat")) && (specs.length || stepsChanged || fullSuite)) {
  const requested = Number(opt("--repeat", "1"));
  const repeat = productChanged ? Math.max(3, requested || 3) : requested;
  // Only runnable specs go to the runner (Cucumber: .feature files, not step files). Only steps changed: run them all.
  let runnable = cfg.runSpecPattern ? specs.filter((f) => rx(cfg.runSpecPattern).test(f)) : specs;
  const pinRunnable = runnable.length || !cfg.runAllSpecs ? runnable : [cfg.runAllSpecs]; // example A: the new and changed tests
  if ((stepsChanged || fullSuite || !runnable.length) && cfg.runAllSpecs) runnable = [cfg.runAllSpecs];
  const whole = stepsChanged && !cfg.runAllSpecs; // no pattern for "all specs": the test command runs without its file argument
  if (whole || (fullSuite && !cfg.runAllSpecs)) runnable = [...new Set(gitz("ls-files", "-z").concat(untrackedList))].filter((f) => isSpec(f) && inScope(f) && existsSync(f)
    && (whole || !cfg.runSpecPattern || rx(cfg.runSpecPattern).test(f)));
  const toFiles = (list) => list.map((f) => (cfg.testTarget ? f.replace(rx(cfg.testTarget.from), cfg.testTarget.to) : f));
  const files = toFiles(runnable);
  const nativeRepeat = cfg.testCommand.includes("{repeat}");
  // Round 4, R1/R11: "node --test" reads each file argument as a glob, so test/[cap].test.js would run test/c.test.js.
  // A character class makes each special character literal ({ } then fails to run instead of running other files).
  const nodeTest = cfg.testCommand[0] === "node" && cfg.testCommand.includes("--test");
  const literal = (f) => (nodeTest && existsSync(f) ? f.replace(/[[*?{(]/g, "[$&]") : f);
  const commandFor = (list, all, repeat) => cfg.testCommand.filter((a) => !(all && /\{specs,?\}/.test(a))).flatMap((a) => (a === "{specs}" ? list.map(literal) : a === "{repeat}" ? [String(repeat)] : [a.replace("{specs,}", list.join(","))]))
    .filter((a, i, arr) => !(repeat === 1 && cfg.repeatFlag && (a === cfg.repeatFlag || arr[i - 1] === cfg.repeatFlag)));
  const command = (repeat) => commandFor(files, whole, repeat);
  const cmd = command(repeat);
  // Known product defects (runners with no "expected to fail", for example Cucumber): the tagged tests are left out of
  // the must-pass run, then run alone, where every one of them must still FAIL. A pass means: remove the tag.
  const kd = cfg.knownDefect;
  const kdHere = kd && runnable.some((f) => existsSync(f) && rx(kd.tag).test(readFileSync(f, "utf8")));
  const main = kd ? cmd.concat(kd.excludeArgs) : cmd;
  const one = (o, re) => { const all = [...o.matchAll(new RegExp(re.source, "g"))].map((m) => Number(m[1])); return cfg.resultSum ? all.reduce((a, b) => a + b, 0) : all.pop() ?? 0; };
  let redFirst, pinFirst;
  if (productChanged && specs.length) {
    try {
      // Development: the changed tests must FAIL on the base product. Refactoring (example A): the new and changed tests must PASS there.
      const r = runOnBase((refactoring ? commandFor(toFiles(pinRunnable), false, 1) : command(1)).concat(kd?.excludeArgs ?? []));
      const output = (r.stdout ?? "") + (r.stderr ?? "");
      if (refactoring) {
        // Round 4, R6: a skipped (or todo) test did not pass on the base product.
        pinFirst = { passed: one(output, rx(cfg.resultRegex.passed)), failed: one(output, rx(cfg.resultRegex.failed)) + one(output, rx(cfg.resultRegex.errors ?? "$^")),
          skipped: one(output, rx(cfg.resultRegex.skipped)) + one(output, rx(cfg.resultRegex.flaky ?? "$^")), exit: r.status };
        if (r.status !== 0 || pinFirst.failed || pinFirst.skipped || !(pinFirst.passed > 0))
          add("run", "pin-first", `The new or changed tests do not pass on the base product (passed=${pinFirst.passed} failed=${pinFirst.failed} skipped=${pinFirst.skipped} exit=${pinFirst.exit}), so they do not pin the present behaviour. A refactoring keeps the behaviour: test what the old code already does, through an interface it already has. ` + output.trim().slice(-300));
      } else {
        redFirst = { failed: one(output, rx(cfg.resultRegex.failed)), exit: r.status };
        if (!r.status || !redFirst.failed)
          add("run", "red-first", "No test failure confirmed on the base product. Add a test that exposes the change. " + output.trim().slice(-300));
      }
    } catch (e) {
      add("run", refactoring ? "pin-first" : "red-first", "Could not run against the base product: " + e.message);
    }
  }
  // A runner without a repeat option (Maven, Cypress) is started N times: flakiness shows up the same way.
  const outs = [], codes = [];
  for (let k = 0; k < (nativeRepeat ? 1 : repeat); k++) {
    const r = runCmd(main);
    outs.push((r.stdout ?? "") + (r.stderr ?? "")); codes.push(r.status);
  }
  const out = outs.join("\n");
  // Summary per start: the LAST match (Maven prints one line per class, then the total), or the SUM (Cypress prints one block per spec).
  const num = (re) => outs.reduce((a, o) => a + one(o, re), 0);
  const perStart = outs.map((o) => one(o, rx(cfg.resultRegex.passed))); // every start must have passing tests of its own
  run = { passed: num(rx(cfg.resultRegex.passed)), failed: num(rx(cfg.resultRegex.failed)) + num(rx(cfg.resultRegex.errors ?? "$^")), skipped: num(rx(cfg.resultRegex.skipped)), flaky: num(rx(cfg.resultRegex.flaky ?? "$^")), exit: codes.find((c) => c !== 0) ?? 0, specs: whole ? ["(whole suite)"] : files, ...(perStart.length > 1 ? { perStart } : {}) };
  if (redFirst) Object.assign(run, { redFirst, repeat });
  if (pinFirst) Object.assign(run, { pinFirst, repeat });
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
  if (run.exit !== 0 || run.failed || (perStart.includes(0) && !onlyKd) || run.skipped || run.flaky)
    add("run", "fresh-run", `fresh run: passed=${run.passed} failed=${run.failed} skipped=${run.skipped} flaky=${run.flaky} exit=${run.exit}${perStart.length > 1 ? ` (passed per start: ${perStart.join(", ")})` : ""}. ${out.trim().split("\n").slice(-6).join(" / ")}`);
  // Round 4, R5: in a refactoring every test that existed at the base must still run (Node TAP output names each test).
  // A test that is no longer registered (turned into a plain function, or behind "if (false)") does not appear there.
  const tap = (o) => /^TAP version/m.test(o);
  // Round 4, R7: only a failed test counts as caught. Node TAP: a failure of the test code itself, not a timeout,
  // a cancel or a test process that ended early. A runner exit code alone does not count.
  const codeFailures = (o) => (o.match(/^[ \t]*---\r?\n[\s\S]*?^[ \t]*\.\.\.\r?$/gm) ?? []).filter((b) => /failureType: 'testCodeFailure'/.test(b) && !/^\s*exitCode:/m.test(b)).length;
  const caughtBy = (o) => (tap(o) ? codeFailures(o) : one(o, rx(cfg.resultRegex.failed)) + one(o, rx(cfg.resultRegex.errors ?? "$^"))) > 0;
  // Tests that really ran: passed + failed + errors, or (Maven: "Tests run" is the total) the total minus the skipped ones.
  const ranTests = (o) => {
    const n = (k) => one(o, rx(cfg.resultRegex[k] ?? "$^"));
    return cfg.resultRegex.passedIsTotal ? n("passed") - n("skipped") : n("passed") + n("failed") + n("errors");
  };
  if (fullSuite && tap(out)) {
    const ran = new Set([...out.matchAll(/^\s*(?:not )?ok \d+ - (.*?)(\s+# (?:SKIP|TODO)\b.*)?\r?$/gm)].filter((m) => !m[2]).map((m) => m[1].replace(/\\(.)/g, "$1")));
    const told = new Set(findings.filter((x) => ["test-deleted", "ac-tag-removed", "assertion-changed"].includes(x.rule)).map((x) => x.file));
    for (const f of gitz("ls-tree", "-r", "-z", "--name-only", base).filter((x) => isSpec(x) && inScope(x) && !told.has(x)))
      for (const name of [...new Set(baseTests(f).map((x) => x.name))].filter((x) => x && !/[\\$]/.test(x)))
        if (!ran.has(name)) add(f, "test-deleted", `the test "${name}" existed at the base but did not run. Only a human may remove a test: register and run it again.`);
  }
  // Example D: only green pinning tests are worth testing. At least 2 of 3 planted changes must make the suite fail;
  // with fewer plantable changes all but one, at least 1.
  if (fullSuite && specs.length && !findings.some((f) => f.rule === "pin-first" || f.rule === "fresh-run")) {
    const targets = changedSet.filter((f) => isProduct(f) && (cfg.codeExtensions ?? []).some((e) => f.endsWith(e))).sort();
    const { planted, restored, control, empty } = plantChanges(targets, command(1).concat(kd?.excludeArgs ?? []), caughtBy, ranTests);
    const caught = planted.filter((p) => p.caught).length, required = planted.length >= 3 ? 2 : Math.max(1, planted.length - 1);
    run.mutations = { planted, caught, required };
    if (empty)
      add("run", "pin-weak", `the planted run executed no tests (${empty === "control" ? "the control run in a temporary copy of the work tree" : planted.filter((p) => p.empty).map((p) => `${p.file}:${p.line} ${p.kind} (${p.change})`).join("; ")}), so the planted changes cannot be judged. The test command must select and run the tests in that copy (tracked and new files; files that git ignores are not copied). Fix the selection, or ask the human.`);
    else if (!control)
      add("run", "pin-weak", "the tests do not pass unchanged in a temporary copy of the work tree (tracked and new files; files that git ignores are not copied), so the planted changes cannot be judged. Make the tests independent of ignored files, or ask the human.");
    else if (caught < required)
      add("run", "pin-weak", `the tests caught ${caught} of ${planted.length} small planted change(s) in the changed product files; at least ${required} must make them fail. ${planted.length ? planted.map((p) => `${p.file}:${p.line} ${p.kind} (${p.change}) ${p.caught ? "caught" : "missed"}`).join("; ") + "." : "No change could be planted (no binary + or -, no < or >, no number above 1 in the changed code)."} Pin the present behaviour with exact values, also at the edges.`);
    if (!restored)
      add("run", "mutation-restore", "after the planted changes the working tree is not byte-identical to the state before. A person must look at it (git status, git diff).");
  }

  // Test design, example D: a limit that the boundary tests never notice is a weak boundary test.
  if (testDesign && tdEligible.length) {
    const freshRed = findings.some((f) => f.rule === "fresh-run");
    for (const row of tdEligible) {
      const notChecked = (why) => {
        testDesign.notChecked.push({ id: row.id, why });
        tdDone.add(row.id);
      };
      if (tdProductPaths === undefined) { notChecked("testDesign.productPaths is not set"); continue; }
      if (freshRed) { notChecked("the fresh run is red"); continue; }

      const matchesProduct = (() => {
        const matchers = tdProductPaths.map((given) => {
          const p = norm(given);
          if (/[*?]/.test(p)) { const re = globRe(p, "i"); return (f) => re.test(f); }
          const root = p.replace(/\/+$/, ""), under = globRe(root + "/**", "i"), exact = root.toLowerCase();
          return (f) => f.toLowerCase() === exact || under.test(f);
        });
        return (f) => matchers.some((m) => m(f));
      })();
      const productFiles = [...new Set(gitz("ls-files", "-z").concat(untrackedList))]
        .filter((f) => existsSync(f) && inScope(f) && !isSpec(f) && !f.startsWith(storiesDir)
          && !(f === tdDir || f.startsWith(tdDir + "/")) && matchesProduct(f))
        .sort();
      // Per number of the AC (in plant order): its occurrences in a comparison first, then its other occurrences, then
      // (limit-phrase numbers only) the neighbour N+1 or N-1 in a comparison that means the same limit:
      // "at most 140" is also "x < 141", "x >= 141" (rejected), "141 > x" or "141 <= x".
      const sources = productFiles.map((f) => ({ f, text: readFileSync(f, "utf8") })).filter((x) => !x.text.includes("\0"))
        .map((x) => ({ ...x, stripped: strip(x.text, x.f, true, true) }));
      const opBefore = (s, at) => s.slice(Math.max(0, at - 40), at).trimEnd().match(/(?:^|[^<>=!-])(<=?|>=?)$/)?.[1];
      const opAfter = (s, end) => s.slice(end, end + 40).trimStart().match(/^(<=?|>=?)(?![<>=])/)?.[1];
      const compared = (s, at, end) => Boolean(opBefore(s, at) || opAfter(s, end))
        || /[=!]=$/.test(s.slice(Math.max(0, at - 40), at).trimEnd()) || /^[=!]=/.test(s.slice(end, end + 40).trimStart());
      const occurrences = (N) => {
        const found = (V, keep) => { for (const x of sources) for (const m of x.stripped.matchAll(new RegExp(`(?<![\\w$.])${V}(?![\\w$]|\\.\\d)`, "g"))) keep(x, m.index, m.index + V.length, V); };
        const inCompare = [], plain = [], near = [];
        found(N, (x, at, end, V) => (compared(x.stripped, at, end) ? inCompare : plain).push({ x, at, V }));
        if (row.limitNumbers.has(N)) for (const [V, before, after] of [[Number(N) + 1, ["<", ">="], [">", "<="]], [Number(N) - 1, [">", "<="], ["<", ">="]]])
          if (V >= 0) found(String(V), (x, at, end, v) => { if (before.includes(opBefore(x.stripped, at)) || after.includes(opAfter(x.stripped, end))) near.push({ x, at, V: v }); });
        return [...inCompare, ...plain, ...near];
      };
      const rowPlants = [], used = new Set();
      for (const N of row.numbers) {
        if (rowPlants.length === 3) break;
        for (const { x, at, V } of occurrences(N)) {
          if (rowPlants.length === 3) break;
          if (used.has(`${x.f}\0${at}`)) continue;
          used.add(`${x.f}\0${at}`);
          const to = String(Number(V) + 1);
          rowPlants.push({ file: x.f, line: x.text.slice(0, at).split("\n").length, kind: "number-plus-one", change: `${V} -> ${to}`,
            text: x.text.slice(0, at) + to + x.text.slice(at + V.length) });
        }
      }
      if (!rowPlants.length) { notChecked(`the number(s) ${row.numbers.join(", ")} were not found under productPaths`); continue; }

      const specFiles = row.specFiles.filter((f) => !cfg.runSpecPattern || rx(cfg.runSpecPattern).test(f));
      if (!specFiles.length) { notChecked("no test run"); continue; }
      let rowCommand = commandFor(toFiles(specFiles), false, 1).concat(kd?.excludeArgs ?? []);
      const escRe = (x) => x.replace(/[^\w-]/g, (c) => "\\" + c).replace(/-/g, "\\-");
      const tagsRe = `(?<![\\w-])(?:${row.tags.map(escRe).join("|")})(?![\\w-])`;
      // {tagsRe}: a regular expression for the row's TD tags; {tags}: the TD tags joined with "|" (a JUnit 5 tag expression).
      const expand = (args) => args.map((a) => String(a).split("{tagsRe}").join(tagsRe).split("{tags}").join(row.tags.join("|")));
      if (Array.isArray(cfg.tagFilter)) rowCommand = rowCommand.concat(expand(cfg.tagFilter));
      else if (nodeTest) {
        const at = rowCommand.indexOf("--test");
        if (at >= 0) rowCommand.splice(at + 1, 0, `--test-name-pattern=${tagsRe}`);
      }
      // Known-defect boundary tests of the row are left out of the must-pass run. They run alone (knownDefect.onlyArgs plus
      // knownDefect.tagFilter) in the control and after each plant: a changed result (a failing one passes, or the other
      // way) also counts as noticed. A product with the defect on the limit is repaired by the plant.
      const kdRow = kd && row.kdTags.length > 0;
      const kdCommand = kdRow && Array.isArray(kd.tagFilter) ? commandFor(toFiles(specFiles), false, 1).concat(kd.onlyArgs ?? [], expand(kd.tagFilter)) : null;
      const kdFails = (o) => one(o, rx(cfg.resultRegex.failed)) + one(o, rx(cfg.resultRegex.errors ?? "$^"));
      const resultOf = (o) => (tap(o) ? [...o.matchAll(/^\s*((?:not )?ok) \d+ - (.*?)\r?$/gm)].map((m) => `${m[1]} ${m[2]}`).sort().join("\n") : `${ranTests(o)}/${kdFails(o)}`);
      const also = kdCommand && ((cwd) => { const r = runCmd(kdCommand, cwd), o = (r.stdout ?? "") + (r.stderr ?? ""); return { ran: ranTests(o) > 0, sig: resultOf(o) }; });

      const plantedResult = runPlants(rowPlants, rowCommand, caughtBy, ranTests, undefined, also);
      tdDone.add(row.id);
      const noticed = (p) => p.caught || Boolean(p.changed);
      // The known-defect run could not be made or ran 0 tests: a plant the must-pass tests missed cannot be judged.
      const kdUnrun = kdRow && plantedResult.control && !plantedResult.empty && !plantedResult.alsoRan && plantedResult.planted.some((p) => !p.caught);
      if (plantedResult.empty) {
        const where = plantedResult.empty === "control" ? "the control run in the temporary copy ran 0 tests"
          : plantedResult.planted.filter((p) => p.empty).map((p) => `${p.change} at ${p.file}:${p.line} ran 0 tests`).join("; ");
        notChecked(`the planted run executed no tests (${where}): the test command does not select the tests tagged ${row.tags.join(", ")}`);
      } else if (kdUnrun) {
        notChecked(`the limit is pinned by a known-defect test that could not be run (${row.kdTags.join(", ")}${kdCommand ? ": the known-defect run executed no tests" : ": knownDefect.tagFilter is not set"})`);
      } else for (const p of plantedResult.planted) {
        testDesign.plants.planted++;
        if (noticed(p)) testDesign.plants.noticed++;
        testDesign.planted.push({ id: row.id, file: p.file, line: p.line, change: p.change, noticed: noticed(p), ...(!p.caught && p.changed ? { noticedBy: "known-defect" } : {}) });
      }
      if (!plantedResult.empty && !plantedResult.control)
        add("run", "td-weak", "the boundary tests do not pass unchanged in a temporary copy of the work tree (tracked and new files; files that git ignores are not copied), so the planted changes cannot be judged. Make the tests independent of ignored files, or ask the human.", { ac: row.id });
      else if (!plantedResult.empty && !kdUnrun) for (const p of plantedResult.planted) if (!noticed(p))
        add(`${p.file}:${p.line}`, "td-weak", `the boundary tests did not notice the planted change ${p.change}. The tests tagged ${row.tags.join(", ")} must pin the limit exactly: one test on the limit and one just past it.`, { ac: row.id });
      if (!plantedResult.restored)
        add("run", "mutation-restore", "after the planted changes the working tree is not byte-identical to the state before. A person must look at it (git status, git diff).");
    }
  }
}

for (const row of tdEligible) if (!tdDone.has(row.id) && !testDesign.notChecked.some((x) => x.id === row.id))
  testDesign.notChecked.push({ id: row.id, why: "no test run" });

finish();
