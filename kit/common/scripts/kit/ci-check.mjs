#!/usr/bin/env node
// Kit CI check: ONE command that gives the binding verdict for a change.
// The same command runs in an Azure DevOps pipeline step and on a plain machine with no CI server (by hand, or from
// the git pre-push hook in kit/ci/pre-push). Both ways run this code, so they give the same verdict on the same commit.
//
// Usage: node scripts/kit/ci-check.mjs [--base <git ref>] [--repeat N]
//   --base    the branch the change will be merged into. Default: the pull request target branch that Azure DevOps
//             gives (System.PullRequest.targetBranchName, or System.PullRequest.TargetBranch) as origin/<name>;
//             else origin/main when it exists; else exit 2. An unknown base is never "0 findings".
//   --repeat  how often the changed tests run (default 3). There is no option to skip the test run.
//
// What it does:
//   1. Takes scripts/kit/framework-check.mjs and kit.config.json AS THEY ARE AT THE BASE (git show into a temp folder),
//      so a change that weakens the check or the config cannot judge itself. When this file itself differs from the
//      copy at the base, the base copy runs instead. (A pipeline should start the base copy directly: see
//      kit/ci/azure-pipelines-kit-steps.yml. A copy that was replaced cannot protect itself.)
//   2. Runs that check with --run --repeat N on everything since the commit where the work left the base
//      (git merge-base). Files in the worktree that are not committed are judged too.
//   3. Prints a short summary and writes .work/CI-RESULT.json:
//      { status: "passed" | "failed" | "needs-human", base, head, findings, run, ... }
//      needs-human adds: ids, file, waiting: [{ id, kind: "known-defect" | "vague-ac" | "test-design", todo }]
//
// Exit codes: 0 passed. 1 failed. 2 no verdict: wrong usage or unknown base. 3 needs-human: every open finding waits
// on a person: a known-defect id that no person approved yet, an AC that the story leaves vague and that has no
// test, or a test-design "not needed" cell that no person approved yet (the person's change must be on the base first).
// A pipeline is red on 1, 2, 3.
// .work/ is git-ignored, so a pipeline checkout has no .work/STATE.md, and one that somebody committed is ignored
// (a local file that is not committed counts as in the session): an AC id that a person listed in
// stories/approved-exceptions.md may wait here without a STATE.md row.
// In Azure DevOps (TF_BUILD=True) the result also goes to the pipeline UI with ##vso logging commands.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";

const CHECK = "scripts/kit/framework-check.mjs", SELF = "scripts/kit/ci-check.mjs", CONFIG = "kit.config.json";
const RESULT = ".work/CI-RESULT.json";
const MAX_ISSUES = 10; // error lines in the Azure DevOps UI; the log and the result file hold every finding
const env = process.env;
const azure = /^true$/i.test(env.TF_BUILD ?? "");
const git = (...a) => spawnSync("git", a, { encoding: "utf8", maxBuffer: 64 << 20 });
// Text from a finding (a file name, runner output) comes from the change. It must not start a logging command.
const safe = (s) => String(s).replace(/##(?=vso\[|\[)/gi, "# #");
const say = (s) => console.log(safe(s));
// Azure DevOps logging commands: one line each; "%", CR and LF are escaped.
const vso = (command, text) => { if (azure) console.log(`##vso[${command}]${safe(text).replace(/%/g, "%AZP25").replace(/\r/g, "%0D").replace(/\n/g, "%0A").slice(0, 600)}`); };
const dropResult = () => { try { rmSync(RESULT, { force: true }); } catch { /* ignore */ } };
// Exit 2: there is no verdict. Still red in a pipeline, and no result file is left behind.
const noVerdict = (msg) => {
  dropResult();
  say(`kit ci-check: NO VERDICT (exit 2). ${msg}`);
  vso("task.logissue type=error", `kit ci-check: no verdict. ${msg}`);
  vso("task.complete result=Failed;", "kit ci-check: no verdict (exit 2)");
  process.exit(2);
};

// ---------- the repository root: the check reads paths from there ----------
const top = git("rev-parse", "--show-toplevel");
if (top.status !== 0) noVerdict("This folder is not inside a git repository.");
process.chdir(top.stdout.trim());
dropResult(); // an old result never stands in for this run

// ---------- options ----------
const argv = process.argv.slice(2);
let baseArg = null, repeat = 3;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i], v = argv[i + 1];
  if (a === "--base") { if (!v || v.startsWith("-")) noVerdict("--base needs a git ref, for example --base origin/main."); baseArg = v; i++; }
  else if (a === "--repeat") { if (!/^[1-9]\d?$/.test(v ?? "")) noVerdict("--repeat needs a number from 1 to 99, for example --repeat 3."); repeat = Number(v); i++; }
  else if (/^--(no-run|allow-no-run|skip-run)$/.test(a)) noVerdict(`${a} does not exist: there is no verdict without a test run. To read the rules only, run: node ${CHECK} --base <ref>`);
  else noVerdict(`Unknown option "${a}". Usage: node ${SELF} [--base <git ref>] [--repeat N]`);
}

// ---------- the base: given, or the pull request target of Azure DevOps, or origin/main ----------
const commitOf = (ref) => { const r = git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`); return r.status === 0 ? r.stdout.trim() : ""; };
let base = baseArg, why = "--base";
if (!base) {
  const target = (env.SYSTEM_PULLREQUEST_TARGETBRANCHNAME || env.SYSTEM_PULLREQUEST_TARGETBRANCH || "").trim();
  if (target) { base = target; why = "the pull request target branch"; }
  else if (commitOf("origin/main")) { base = "origin/main"; why = "the default"; }
  else noVerdict("No base to compare with: no --base, no pull request target branch, and origin/main does not exist here. Pass the branch you merge into, for example --base origin/main (fetch it first).");
  if (target && !/^(refs\/|origin\/)/.test(base)) base = "origin/" + base;
  // Only the name from Azure DevOps is translated. A ref given with --base is used as it is: refs/heads/main is the local branch.
  if (base.startsWith("refs/heads/")) base = "origin/" + base.slice("refs/heads/".length);
}
const baseCommit = commitOf(base);
if (!baseCommit) noVerdict(`The base "${base}" (${why}) is not a commit in this repository, so nothing can be compared. Fetch it (pipeline: checkout with fetchDepth 0) or pass an existing ref with --base.`);
const head = commitOf("HEAD");
if (!head) noVerdict("This repository has no commit yet.");
// Everything since the work left the base is judged. In a pull request build (a merge commit) this is the base itself.
const mb = git("merge-base", baseCommit, head);
const start = mb.status === 0 ? mb.stdout.trim() : "";
if (!start) noVerdict(`The base "${base}" and the current commit share no history here (a shallow clone?). Fetch the full history (pipeline: checkout with fetchDepth 0).`);

// ---------- the trusted copies: this file, the check and the config as they are at the base ----------
const show = (file) => { const r = git("show", `${baseCommit}:${file}`); return r.status === 0 ? r.stdout : null; };
const lf = (s) => s.replace(/\r\n/g, "\n");
const tmp = mkdtempSync(path.join(os.tmpdir(), "kit-ci-"));
const cleanTmp = () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } };
const baseSelf = show(SELF);
if (baseSelf !== null && env.KIT_CI_FROM_BASE !== "1" && lf(baseSelf) !== lf(readFileSync(fileURLToPath(import.meta.url), "utf8"))) {
  say(`kit ci-check: this copy is not the one at ${base}. The copy from ${base} runs instead.`);
  const copy = path.join(tmp, "ci-check.mjs");
  writeFileSync(copy, baseSelf);
  const r = spawnSync(process.execPath, [copy, ...argv], { stdio: "inherit", env: { ...env, KIT_CI_FROM_BASE: "1" } });
  cleanTmp();
  process.exit(r.status ?? 1);
}
const checkText = show(CHECK), cfgText = show(CONFIG);
if (checkText === null || cfgText === null) {
  cleanTmp();
  noVerdict(`The base "${base}" has no ${checkText === null ? CHECK : CONFIG}. The check always comes from the base, so a person must put the kit on that branch first.`);
}
let baseCfg = {}; try { baseCfg = JSON.parse(cfgText); } catch { /* the check reports a broken config */ }
const checkFile = path.join(tmp, "framework-check.mjs"), cfgFile = path.join(tmp, "kit.config.json");
writeFileSync(checkFile, checkText); writeFileSync(cfgFile, cfgText);
// The approvals too: the list as it is on the base NOW. An id that a person took off the list no longer counts,
// also when the work branch still has the old list.
const approvedFile = baseCfg.approvedFile ?? `${baseCfg.storiesDir ?? "stories/"}approved-exceptions.md`;
const approvedCopy = path.join(tmp, "approved-exceptions.md");
writeFileSync(approvedCopy, show(approvedFile) ?? "");

// ---------- run the check from the base, always with a fresh test run ----------
// .work/STATE.md is a local session file. In a pipeline, or when it was committed, it must not change the verdict.
const noState = azure || Boolean((git("ls-files", "--", ":(icase).work/STATE.md").stdout ?? "").trim());
const r = spawnSync(process.execPath, [checkFile, "--config", cfgFile, "--base", start, "--run", "--repeat", String(repeat), "--json", ...(noState ? ["--ci"] : []), "--approved", approvedCopy], { encoding: "utf8", maxBuffer: 64 << 20 });
cleanTmp();
let res = null; try { res = JSON.parse(r.stdout); } catch { /* finding below */ }
const findings = Array.isArray(res?.findings) ? res.findings.slice() : [];
const run = res?.run ?? null, specs = Array.isArray(res?.changedSpecs) ? res.changedSpecs : [];
if (run?.repeat) repeat = run.repeat;
const addFinding = (rule, msg) => findings.push({ file: "ci-check", rule, msg });
if (!res) addFinding("check-error", `the check gave no result (exit ${r.status}): ${(r.stderr || r.stdout || "").trim().slice(-400)}`);
else if (r.status !== 0 && !findings.length) addFinding("check-error", `the check ended with exit ${r.status} and no findings.`);
// Never green without proof: changed tests must have run, and a run with 0 passed tests is not a pass.
// (One exception, decided by the check: a file with only known-defect tests, each failing on its assertion.)
if (res && specs.length && !run) addFinding("fresh-run", `${specs.length} test file(s) changed, but the check did not run them.`);
if (run && !(run.passed > 0) && !(run.knownDefect?.failed > 0) && !findings.some((f) => f.rule === "fresh-run"))
  addFinding("fresh-run", `fresh run: passed=${run.passed}. A run where 0 tests ran is not a pass.`);

// ---------- the verdict ----------
// Without a .work/STATE.md (a pipeline never uses one) no AC can have a "later: <reason>" row.
// An AC id that a person listed in the approved file may wait without that row: the committed list is the authority.
// (The list is read from the base: a change to that file inside the work is a "protected" finding.)
const isListed = (f) => f.rule === "ac-coverage" && f.listed === true && Boolean(f.id);
const allowedToWait = [...new Set(findings.filter(isListed).map((f) => f.id))];
for (let i = findings.length - 1; i >= 0; i--) if (isListed(findings[i])) findings.splice(i, 1);
// "Needs a person": every open finding waits on a person, and no finding of another kind is open.
//   known-defect   a known-defect id that no person approved yet;
//   vague-ac       an AC that the story leaves vague (no number, no exact text) and that has no test;
//   test-design    a required "not needed" cell that no person approved yet.
// The kind is read from fields of the finding (rule, waits, id), never from the message text.
const waitKind = (f) => !f.id ? null : f.rule === "known-defect-unapproved" ? "known-defect" : f.rule === "ac-coverage" && f.waits === "story" ? "vague-ac" : f.rule === "td-not-needed" ? "test-design" : null;
const needsHuman = findings.length > 0 && findings.every((f) => waitKind(f));
const status = !findings.length ? "passed" : needsHuman ? "needs-human" : "failed";
const exit = { passed: 0, failed: 1, "needs-human": 3 }[status];
const todo = {
  "known-defect": (id) => `Approve the defect: add the line "${id}" to ${approvedFile} on ${base}.`,
  "vague-ac": (id) => `Put a number or an exact text for ${id} into the story on ${base} (then it gets a test). Or let it wait: add the line "${id}" to ${approvedFile} on ${base}.`,
  "test-design": (id) => `Accept the "not needed" cell: add the line "${id}" to ${approvedFile} on ${base}. Or ask for the missing test.`,
};
const waiting = !needsHuman ? undefined
  : [...new Map(findings.map((f) => [f.id, { id: f.id, kind: waitKind(f), todo: todo[waitKind(f)](f.id) }])).values()];
const ids = waiting?.map((x) => x.id);
const dirty = git("status", "--porcelain").stdout.trim() !== "";
const result = { status, exit, base, baseCommit, start, head, dirty, repeat, ...(ids ? { ids, file: approvedFile, waiting } : {}), ...(allowedToWait.length ? { allowedToWait } : {}), changedSpecs: specs, findings, run, ...(res?.testDesign ? { testDesign: res.testDesign } : {}), t: new Date().toISOString() };
try { mkdirSync(".work", { recursive: true }); writeFileSync(RESULT, JSON.stringify(result, null, 2) + "\n"); }
catch (e) { say(`kit ci-check: could not write ${RESULT}: ${e.message}`); }

const title = { passed: "PASSED", failed: "FAILED", "needs-human": "NEEDS A PERSON (red)" }[status];
say(`kit ci-check: ${title} (exit ${exit})`);
say(`  change: ${head.slice(0, 8)} against ${base} (${baseCommit.slice(0, 8)}); the check and the config come from ${base}`);
if (start !== baseCommit) say(`  ${base} has newer commits: judged from the commit where this work left it (${start.slice(0, 8)})`);
if (dirty) say("  note: files that are not committed are judged too");
say(run
  ? `  test run (x${repeat}): passed=${run.passed} failed=${run.failed} skipped=${run.skipped} flaky=${run.flaky}`
  : "  test run: none, because no test file changed");
if (res?.testDesign) {
  const td = res.testDesign;
  say(`  test design: ${td.rows} row(s) checked; planted changes: ${td.plants.planted} planted, ${td.plants.noticed} noticed; not checked by a planted change: ${td.notChecked.map((x) => x.id).join(", ") || "none"}`);
}
say(`  findings: ${findings.length}`);
for (const f of findings) say(`  - [${f.rule}] ${f.file}: ${f.msg}`);
if (allowedToWait.length) say(`  allowed to wait (a person listed the id in ${approvedFile}): ${allowedToWait.join(", ")}`);
if (needsHuman) {
  say("  A person must act (an agent cannot do this; the change itself is clean):");
  for (const x of waiting) say(`  - ${x.id}: ${x.todo}`);
  say(`  Do it ON ${base} first (a person's own commit or small pull request), then take that branch into this change and run again.`);
  if (start !== baseCommit) say(`  If that is already done on ${base}: merge ${base} into this branch (or rebase), then run again.`);
}
say(`  result file: ${RESULT}`);

if (status !== "passed") {
  for (const f of findings.slice(0, MAX_ISSUES)) vso("task.logissue type=error", `kit [${f.rule}] ${f.file}: ${f.msg}`);
  if (findings.length > MAX_ISSUES) vso("task.logissue type=error", `kit: ${findings.length - MAX_ISSUES} more finding(s), see the log of this step.`);
  vso("task.complete result=Failed;", `kit ci-check: ${title}, ${findings.length} finding(s)`);
}
process.exitCode = exit;
