#!/usr/bin/env node
// Wrapper loop around GitHub Copilot CLI: write -> independent check + review -> fix (only the findings).
// Copilot stays the only model provider. This script makes no network calls itself.
//
// Usage (from the repo root, kit installed):
//   node scripts/kit/copilot-loop.mjs --story stories/QA-123-title.md [--model auto] [--review-model auto]
//        [--max-fix 2] [--max-credits 80] [--effort medium] [--copilot-js <path to @github/copilot/npm-loader.js>]
//
// Frozen rules (approved examples):
//  (a) a fix chat gets ONLY the open findings, never the earlier chat;
//  (b) after --max-fix rounds with findings still open the result is "not done", never "done";
//  (c) a product bug must become a known-defect test with an id; a relaxed check is a finding.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const story = opt("--story");
if (!story || !existsSync(story)) { console.error("kit loop: --story <file> is required and must exist"); process.exit(2); }
const model = opt("--model", "auto"), reviewModel = opt("--review-model", model);
const maxFix = Number(opt("--max-fix", "2")), maxCredits = opt("--max-credits", "80"), effort = opt("--effort");
const copilotJs = opt("--copilot-js", process.env.KIT_COPILOT_JS);
const dir = ".work/loop";
mkdirSync(dir, { recursive: true });
const log = (o) => writeFileSync(`${dir}/loop-log.jsonl`, JSON.stringify({ t: new Date().toISOString(), ...o }) + "\n", { flag: "a" });

// One Copilot session. The prompt is written to a file so no shell quoting is involved.
function copilot(step, promptText, extra = []) {
  const pf = `${dir}/${step}.prompt.md`;
  writeFileSync(pf, promptText);
  const args = ["-p", `Read the file ${pf} and do exactly what it says.`, "--allow-all-tools", "--deny-tool", "shell(git push)",
    "--no-ask-user", "--trust-folder", "--model", step.startsWith("review") ? reviewModel : model,
    "--max-ai-credits", maxCredits, "--usage-output-file", `${dir}/${step}.usage.json`, "--no-auto-update",
    "--disable-client-telemetry", "-s", ...(effort ? ["--reasoning-effort", effort] : []), ...extra];
  // The reviewer must not be pushed by the stop gate to "fix" things: it only reports.
  const env = { ...process.env, KIT_GATE_ROLE: step.startsWith("review") ? "reviewer" : "author" };
  const r = copilotJs
    ? spawnSync(process.execPath, [copilotJs, ...args], { encoding: "utf8", maxBuffer: 64 << 20, env })
    : spawnSync("copilot", process.platform === "win32" ? args.map((a) => (/[\s()]/.test(a) ? `"${a}"` : a)) : args,
      { encoding: "utf8", maxBuffer: 64 << 20, env, shell: process.platform === "win32" });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  writeFileSync(`${dir}/${step}.answer.md`, out);
  let credits = null;
  try { credits = JSON.parse(readFileSync(`${dir}/${step}.usage.json`, "utf8")).totalNanoAiu / 1e9; } catch { /* no usage file */ }
  log({ step, exit: r.status, credits });
  return { out, credits };
}

// The check judges everything since the loop started (a commit by the agent hides nothing), and it runs the check
// script and the config as they were at that commit, from a folder outside the worktree (the agent cannot edit them).
const startSha = (spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { encoding: "utf8" }).stdout ?? "").trim();
const trusted = (() => {
  const out = { script: "scripts/kit/framework-check.mjs", args: [] };
  if (!startSha) return out;
  const show = (p) => { const r = spawnSync("git", ["show", `${startSha}:${p}`], { encoding: "utf8", maxBuffer: 64 << 20 }); return r.status === 0 ? r.stdout : null; };
  const s = show(out.script), c = show("kit.config.json");
  if (!s && !c) return out;
  const tmp = mkdtempSync(path.join(os.tmpdir(), "kit-loop-"));
  if (s) { out.script = path.join(tmp, "framework-check.mjs"); writeFileSync(out.script, s); }
  if (c) { writeFileSync(path.join(tmp, "kit.config.json"), c); out.args = ["--config", path.join(tmp, "kit.config.json")]; }
  return out;
})();
function check() {
  const r = spawnSync(process.execPath, [trusted.script, ...trusted.args, ...(startSha ? ["--base", startSha] : []), "--run", "--repeat", "3", "--json"], { encoding: "utf8", maxBuffer: 64 << 20 });
  try { return JSON.parse(r.stdout).findings.map((f) => `[${f.rule}] ${f.file}: ${f.msg}`); }
  catch { return [`[check-error] framework-check did not return JSON: ${(r.stderr || r.stdout || "").slice(-300)}`]; }
}

const REVIEW = `You are an independent reviewer. Do NOT edit, create or delete any file.
Story: ${story}. Review only what changed since the start of this task: run \`git diff ${startSha || "HEAD"}\` and \`git status\`.
Use the checklist in .github/agents/sdet-reviewer.agent.md. Report only REAL problems that a senior SDET would block a merge for:
- an AC with no test that would fail if the rule broke (name the surviving mutation);
- a weak or wrong assertion (not the exact value from the AC);
- a product bug hidden by a relaxed or removed check, or a skipped test, instead of a known-defect test with an id;
- an expected value invented for an open or vague point in the story;
- a copied helper, or code in the wrong place for this framework.
Output format, nothing else: one line per problem starting with "FINDING: <file>:<line> <problem> -> <fix>". If there are none, output exactly "VERDICT: CLEAN".`;

const total = { credits: 0 };
const add = (r) => { total.credits += r.credits ?? 0; return r; };

// Round 0: write.
add(copilot("write", `Automate the acceptance tests for the story in ${story} inside this test framework. Use the story-to-tests skill.
Work autonomously: you cannot ask me questions. Open or vague points: do not invent expected values, list them as questions.
When you finish, report what you did and what you verified.`));

let open = [];
for (let round = 0; ; round++) {
  const fromCheck = check();
  const review = add(copilot(`review-${round}`, REVIEW, ["--deny-tool", "write"]));
  const fromReview = review.out.split(/\r?\n/).filter((l) => /^\s*FINDING:/.test(l)).map((l) => l.trim());
  const clean = /VERDICT:\s*CLEAN/.test(review.out) && fromReview.length === 0;
  open = [...fromCheck, ...fromReview];
  log({ round, checkFindings: fromCheck.length, reviewFindings: fromReview.length, reviewClean: clean });
  if (open.length === 0 && clean) break;
  if (round >= maxFix) break;
  // (a) a fresh chat with ONLY the findings.
  add(copilot(`fix-${round + 1}`, `Fix ONLY these findings in this repository. Do not change anything else.
Rules: never relax, skip or delete a test to make it pass; a real product bug becomes a known-defect test with an id (see the instructions file);
an open question stays a question. When done, run \`node scripts/kit/framework-check.mjs --run\` and report the result.

${open.map((f, i) => `${i + 1}. ${f}`).join("\n")}`));
}

// (b) "done" only with zero open findings and a clean review.
const status = open.length === 0 ? "done" : "not done";
const result = { status, open, credits: Math.round(total.credits * 100) / 100, story };
writeFileSync(`${dir}/result.json`, JSON.stringify(result, null, 2));
console.log(`kit loop: ${status}. credits=${result.credits}. open findings: ${open.length}`);
for (const f of open) console.log(`- ${f}`);
process.exit(status === "done" ? 0 : 1);
