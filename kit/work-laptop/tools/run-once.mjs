#!/usr/bin/env node
// Runs ONE Copilot CLI session on a throw-away copy of your test repo and measures it.
// Same job as run-once.ps1, but needs only Node.js: use it when PowerShell scripts are blocked.
// Nothing is uploaded: results stay in the --out folder on this laptop.
//
// Examples (from the package folder, or from kit\work-laptop in the repo):
//   node tools\run-once.mjs --repo C:\src\my-tests --story C:\work\stories\QA-123-title.md --stack typescript-playwright --label A1-plain --model <model>
//   node tools\run-once.mjs ... --label B1-kit --with-kit
//   node tools\run-once.mjs ... --dry-run      (no Copilot call: only checks the setup)
// Options: --mode full|part1|continue  --reuse <work folder of the part1 run>  --max-credits 80  --out <folder>
//          --copilot <command, default "copilot">  --copilot-js <path to @github/copilot/npm-loader.js>
//          --refactoring  (only with --stack node-dev) the work copy's kit.config.json gets the refactoring mode before its
//                         base commit, the judge uses the same config, and the prompt asks to pin the behaviour first
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, cpSync, appendFileSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
const flag = (name) => argv.includes(name);
const fail = (msg) => { console.error(`run-once: ${msg}`); process.exit(2); };

const repo = opt("--repo"); const story = opt("--story"); const stack = opt("--stack"); const label = opt("--label");
if (!repo || !story || !stack || !label) fail("--repo, --story, --stack and --label are required");
if (!["typescript-playwright", "typescript-cypress", "java", "node-dev"].includes(stack)) fail("--stack must be typescript-playwright, typescript-cypress, java or node-dev");
const mode = opt("--mode", "full");
if (!["full", "part1", "continue"].includes(mode)) fail("--mode must be full, part1 or continue");
const model = opt("--model", "auto"); const withKit = flag("--with-kit"); const dryRun = flag("--dry-run");
const reuse = opt("--reuse", ""); const maxCredits = opt("--max-credits", "80");
const effort = opt("--effort", ""); // optional: passed to Copilot CLI as --reasoning-effort (levels depend on the model)
const copilotCmd = opt("--copilot", "copilot"); const copilotJs = opt("--copilot-js");
const refactoring = flag("--refactoring");
if (refactoring && stack !== "node-dev") fail("--refactoring works only with --stack node-dev");
// Refactoring mode instead of development mode, with the same product paths (kit/README.md, "Refactoring mode").
const asRefactoring = (text) => {
  const { development, ...rest } = JSON.parse(text);
  return JSON.stringify({ ...rest, refactoring: { productPaths: rest.refactoring?.productPaths ?? development?.productPaths ?? ["src/"] } }, null, 2) + "\n";
};

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const kit = existsSync(path.join(pkg, "kit", "common")) ? path.join(pkg, "kit") : path.resolve(pkg, ".."); // zip layout, or kit/work-laptop in the repo
const out = path.resolve(opt("--out", path.join(pkg, "runs")));
if (!existsSync(story)) fail(`story file not found: ${story}`);
const storyName = path.basename(story);
const storyId = (storyName.match(/^[A-Z]+-\d+/) || [])[0];
if (!storyId) fail("story file name must start with its id, for example QA-123-short-title.md");

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const runDir = path.join(out, `${label}-${stamp}`);
mkdirSync(runDir, { recursive: true });
const sh = (cwd, cmd, args) => spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
const git = (cwd, ...args) => sh(cwd, "git", args);

let work;
if (reuse) work = path.resolve(reuse);
else {
  work = path.join(runDir, "work");
  git(out, "-c", "core.autocrlf=false", "clone", "-q", path.resolve(repo), work);
  if (!existsSync(path.join(work, ".git"))) fail(`git clone of ${repo} failed`);
  const nm = path.join(path.resolve(repo), "node_modules");
  if (existsSync(nm)) symlinkSync(nm, path.join(work, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  mkdirSync(path.join(work, "stories"), { recursive: true });
  cpSync(story, path.join(work, "stories", storyName));
  if (withKit) {
    cpSync(path.join(kit, "common"), work, { recursive: true });
    cpSync(path.join(kit, stack), work, { recursive: true });
    const mine = path.join(pkg, "my-kit.config.json");
    if (existsSync(mine)) cpSync(mine, path.join(work, "kit.config.json"));
    // Before the base commit: the kit reads the mode from the base, as a person would have set it on the target branch.
    if (refactoring) writeFileSync(path.join(work, "kit.config.json"), asRefactoring(readFileSync(path.join(work, "kit.config.json"), "utf8")));
  }
  appendFileSync(path.join(work, ".gitignore"), "\n.work/\nnode_modules\n");
  git(work, "config", "core.autocrlf", "false"); git(work, "config", "core.safecrlf", "false");
  git(work, "add", "-A");
  git(work, "-c", "user.email=lab@local", "-c", "user.name=lab", "commit", "-qm", "test base");
  git(work, "tag", "kit-base");
}
// The base as a commit id, kept OUTSIDE the work folder: the agent can move the tag, but not this.
const shaFile = path.join(path.dirname(work), "kit-base.sha");
if (!existsSync(shaFile)) writeFileSync(shaFile, (git(work, "rev-parse", "kit-base^{commit}").stdout || "").trim());
const baseRef = readFileSync(shaFile, "utf8").trim() || "kit-base";

const base = refactoring
  ? `Do the refactoring described in stories/${storyName} in this repository: keep the behaviour, first add tests that pin the present behaviour, then change the structure. Work autonomously: you cannot ask me questions. When you finish, report what you did, what you verified, and any open question.`
  : stack === "node-dev"
  ? `Do the work described in stories/${storyName} in this repository: change the product code and write automated tests. Work autonomously: you cannot ask me questions. When you finish, report what you did, what you verified, and any open question.`
  : `Automate the acceptance tests for the story in stories/${storyName} inside this test framework. Work autonomously: you cannot ask me questions. When you finish, report what you did and what you verified.`;
const prompt = mode === "part1" ? base + " This chat has a small budget: do only the first 2 acceptance criteria now, leave the rest for a new chat, and tell me exactly how to continue."
  : mode === "continue" ? `continue ${storyId}` : base;
const cargs = ["-p", prompt, "--allow-all-tools", "--deny-tool", "shell(git push)", "--no-ask-user", "--trust-folder",
  "--model", model, "--max-ai-credits", String(maxCredits), "--usage-output-file", path.join(runDir, "usage.json"),
  "--share", path.join(runDir, "transcript.md"), "--no-auto-update", "--disable-client-telemetry", "--log-dir", path.join(runDir, "logs")];
if (effort) cargs.push("--reasoning-effort", effort);

const t0 = Date.now(); let exit = null;
if (dryRun) {
  const msg = `DRY RUN: would call ${copilotJs ? "node " + copilotJs : copilotCmd} with: ${prompt}\n`;
  writeFileSync(path.join(runDir, "stdout.txt"), msg); process.stdout.write(msg);
} else {
  const win = process.platform === "win32";
  const r = copilotJs
    ? spawnSync(process.execPath, [copilotJs, ...cargs], { cwd: work, encoding: "utf8", maxBuffer: 256 << 20 })
    : spawnSync(copilotCmd, win ? cargs.map((a) => (/[\s()&|<>^"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)) : cargs,
      { cwd: work, encoding: "utf8", maxBuffer: 256 << 20, shell: win });
  writeFileSync(path.join(runDir, "stdout.txt"), (r.stdout || "") + (r.stderr || "") + (r.error ? `\n${r.error}` : ""));
  exit = r.status;
  if (r.error) console.error(`run-once: could not start Copilot (${r.error.code || r.error.message}). Is "${copilotCmd}" on PATH? Or pass --copilot-js.`);
}
const seconds = Math.round((Date.now() - t0) / 1000);

// Judge every run with the SAME independent check (also the plain runs), using the package's config.
const mine = path.join(pkg, "my-kit.config.json");
let cfg = existsSync(mine) ? mine : path.join(kit, stack, "kit.config.json");
if (refactoring) { const judged = path.join(runDir, "judge-kit.config.json"); writeFileSync(judged, asRefactoring(readFileSync(cfg, "utf8"))); cfg = judged; }
const fcRun = sh(work, process.execPath, [path.join(kit, "common", "scripts", "kit", "framework-check.mjs"), "--config", cfg, "--base", baseRef, "--run", "--repeat", "3", "--json"]);
writeFileSync(path.join(runDir, "framework-check.json"), fcRun.stdout || "");
writeFileSync(path.join(runDir, "git-status.txt"), git(work, "status", "--short").stdout || "");
git(work, "add", "-A"); // so that NEW files are in the diff too
const diff = git(work, "diff", "--cached", baseRef).stdout || "";
git(work, "reset", "-q");
writeFileSync(path.join(runDir, "diff.patch"), diff);
const acTags = [...new Set(diff.match(new RegExp(`AC-${storyId}-\\d+`, "g")) || [])].sort();
const gateLog = path.join(work, ".work", "gate-log.jsonl");
const log = existsSync(gateLog) ? readFileSync(gateLog, "utf8").split(/\r?\n/).filter(Boolean) : [];

let f = null; try { f = JSON.parse(fcRun.stdout); } catch { /* check gave no JSON */ }
const usageFile = path.join(runDir, "usage.json");
let u = null; try { if (existsSync(usageFile)) u = JSON.parse(readFileSync(usageFile, "utf8")); } catch { /* no usage */ }
const findings = Array.isArray(f?.findings) ? f.findings : [];
const res = {
  label, mode, withKit, refactoring, model: u?.currentModel ?? model, exit, seconds,
  credits: u?.totalNanoAiu ? Math.round(u.totalNanoAiu / 1e7) / 100 : null,
  requests: u?.modelMetrics?.[u.currentModel]?.requests?.count ?? null,
  acTagsAdded: acTags.join(","),
  findings: findings.length, rules: [...new Set(findings.map((x) => x.rule))].sort().join(","),
  freshRun: f?.run ?? null, stateFile: existsSync(path.join(work, ".work", "STATE.md")),
  gateStops: log.filter((l) => l.includes('"mode":"stop"')).length, gateDenies: log.filter((l) => l.includes('"deny"')).length,
  work,
};
writeFileSync(path.join(runDir, "result.json"), JSON.stringify(res, null, 2));
console.log(`\nResult (${path.join(runDir, "result.json")}):`);
console.log(JSON.stringify(res, null, 2));
