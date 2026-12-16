#!/usr/bin/env node
// Copilot hook (CLI + VS Code agent). Runs outside the model.
//   pre   : before each tool call. Denies pushes, gate tampering and test-weakening edits.
//   stop  : when the agent wants to finish. Blocks "done" until framework-check --run is clean.
//   reset : for a PERSON, in a terminal: forget the session start and the block counter
//           (after approving an exception, or after your own commits to stories or settings).
//
// Hardening 16.12 (reject examples B, C, F):
//  - State lives OUTSIDE the worktree: <KIT_STATE_DIR or os.tmpdir()/kit-gate-state>/<hash of the repo path>/.
//    "session-base" = the commit where the session started; "blocks" = how often the stop gate blocked.
//    A file in .work/ (the old .work/.gate-blocks) is not read any more.
//  - Session start rule: the first hook call that finds no session-base writes HEAD into it. It is cleared only when
//    the stop gate passes, or by "reset". So a commit, a moved tag or a rewritten history cannot hide work:
//    the stop gate always compares with that commit.
//  - The stop gate does not trust the worktree copies of the check: it runs framework-check.mjs and kit.config.json
//    as they were at the session-base commit (git show into the state folder), when they exist there.
//  - Loop guard: after 3 blocked stops the agent may stop, but the check still ran and the result is FAILED.
//    Result file for the human: .work/GATE-RESULT.json  { status: "passed" | "failed" | "needs-human", ... }.
// Log: .work/gate-log.jsonl (local evidence; not committed).
import { readFileSync, appendFileSync, existsSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

const mode = process.argv[2];
const cwd = process.cwd();
const stateRoot = path.resolve(process.env.KIT_STATE_DIR || path.join(os.tmpdir(), "kit-gate-state"));
const stateDir = path.join(stateRoot, createHash("sha1").update(process.platform === "win32" ? cwd.toLowerCase() : cwd).digest("hex").slice(0, 16));
const sessionFile = path.join(stateDir, "session-base"), counterFile = path.join(stateDir, "blocks");
const readState = (f) => { try { return readFileSync(f, "utf8").trim(); } catch { return ""; } };
const writeState = (f, v) => { try { mkdirSync(stateDir, { recursive: true }); writeFileSync(f, String(v)); } catch { /* no state folder: the gate then blocks every time */ } };
const dropState = (f) => { try { rmSync(f, { force: true }); } catch { /* ignore */ } };
const git = (...a) => spawnSync("git", a, { encoding: "utf8", maxBuffer: 64 << 20 });
const headSha = () => { const r = git("rev-parse", "--verify", "--quiet", "HEAD^{commit}"); return r.status === 0 ? r.stdout.trim() : ""; };

if (mode === "reset") {
  try { rmSync(stateDir, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log("kit gate: session start and block counter cleared. The next session starts at the current commit.");
  process.exit(0);
}

let raw = ""; try { raw = readFileSync(0, "utf8"); } catch { /* ignore */ }
raw = raw.replace(/^\uFEFF/, ""); // PowerShell pipes add a BOM
let ev = {}; try { ev = JSON.parse(raw); } catch { /* ignore */ }
mkdirSync(".work", { recursive: true });
const log = (o) => appendFileSync(".work/gate-log.jsonl", JSON.stringify({ t: new Date().toISOString(), mode, ...o }) + "\n");
const reply = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0); };
const readCfg = (text) => { try { return JSON.parse(text); } catch { return null; } };
const cfg = (existsSync("kit.config.json") && readCfg(readFileSync("kit.config.json", "utf8"))) || { protected: [] };

if (mode === "pre") {
  // The first hook call of a session records where the session started (see the rule at the top).
  if (!readState(sessionFile)) { const h = headSha(); if (h) writeState(sessionFile, h); }
  const tool = String(ev.toolName ?? ev.tool_name ?? "");
  const args = typeof ev.toolArgs === "string" ? ev.toolArgs : JSON.stringify(ev.toolArgs ?? ev.tool_input ?? raw);
  const deny = (why) => { log({ tool, deny: why }); reply({ permissionDecision: "deny", permissionDecisionReason: why }); };
  if (/git\s+push|git\s+commit[^"]*--no-verify|--force\b/.test(args)) deny("Kit rule: no push, no --no-verify, no force. The human pushes.");
  const slashed = args.replace(/\\+/g, "/").toLowerCase();
  if (/KIT_ALLOW|KIT_BASE\b|KIT_GATE_ROLE|KIT_STATE_DIR|_ASSERT_CHANGES|kit-gate-state/i.test(args) || slashed.includes(stateRoot.replace(/\\+/g, "/").toLowerCase()))
    deny("Kit rule: the gate settings and the gate's state folder belong to the human.");
  if (/git\s+update-index\b[^|;&]*--(assume-unchanged|skip-worktree)|git\s+config\b[^|;&]*core\.(excludesfile|hookspath)/i.test(args))
    deny("Kit rule: do not hide files from git (assume-unchanged, skip-worktree, exclude files). The check reports hidden work.");
  // Exact names only: "search_replace" or "fetch_and_write" are write tools, not read tools.
  const readOnly = /^(view|read|read_file|glob|grep|grep_search|search|file_search|semantic_search|codebase_search|list|list_dir|list_directory|ls|fetch|web_fetch|web_search|fetch_webpage|report_intent|think|task|update_todo|todo_write|get_errors)$/i.test(tool);
  if (!readOnly) {
    const isShell = /shell|bash|powershell|terminal|run|exec|command/i.test(tool);
    // Drop the repo's own path first (any separator style, any letter case), so a folder ABOVE the repo
    // (C:\src\my-tests, /app/...) is never mistaken for a protected folder inside it. Then: JSON escapes and
    // Windows separators -> forward slashes. Everything is compared in lower case (Windows opens KIT.CONFIG.JSON too).
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const segs = cwd.split(/[\\/]+/).filter(Boolean);
    const cwdRe = segs.length ? new RegExp(`(?<![\\w.\\-/\\\\])[\\\\/]*${segs.map(esc).join("[\\\\/]+")}(?:[\\\\/]+|(?![\\w.\\-]))`, "gi") : null;
    const noCwd = (t) => (cwdRe ? t.replace(cwdRe, "") : t);
    const nargs = noCwd(args).replace(/\\n/g, "\n").replace(/\\+/g, "/").toLowerCase();
    // "./x" and "a/../x" are the same file as "x".
    const flat = (t) => { let o = t, prev; do { prev = o; o = o.replace(/(^|[^\w.\-])\.\//g, "$1").replace(/[^\s"'/<>=|&;:(]+\/\.\.\//g, ""); } while (o !== prev); return o; };
    // The protected list: the worktree config plus the config at the session start (an edited config cannot shrink it).
    const baseCfg = (() => { const r = git("show", `${readState(sessionFile) || "HEAD"}:kit.config.json`); return r.status === 0 ? readCfg(r.stdout) : null; })();
    const protectedList = [...new Set([...(cfg.protected ?? []), ...(baseCfg?.protected ?? []), ".git/"].map((p) => String(p).toLowerCase()))];
    if (isShell) {
      // The command as the shell gets it (when the arguments are JSON with a command field), else the raw arguments.
      const obj = (() => { const a = ev.toolArgs ?? ev.tool_input; if (a && typeof a === "object") return a; try { return JSON.parse(a); } catch { return null; } })();
      const cmd = obj && typeof obj === "object" ? [obj.command, obj.cmd, obj.script, obj.code, obj.input].filter((x) => typeof x === "string").join("\n") : "";
      const shellText = cmd ? flat(noCwd(cmd).replace(/\\+/g, "/").toLowerCase()) : flat(nargs);
      // Clearly read-only: every part of the command line starts with a known read command, and nothing is redirected to a file.
      // Putting a file back as it is in git ("git checkout -- <path>", "git restore <path>") is allowed too: that undoes a "protected" finding.
      const readOnlyCmd = (() => {
        const quiet = shellText.replace(/\d?>\s*&\d/g, " ").replace(/\d?>\s*(\/dev\/null|\$null|nul)\b/g, " ");
        if (/[`<>]|\$\(|\b(tee|xargs|sponge)\b|\s-(exec|execdir|ok|delete|fprint\w*)\b|--output\b|\b(out-file|set-content|add-content|tee-object|remove-item|move-item|copy-item|rename-item|new-item)\b/.test(quiet)) return false;
        const ro = /^(cat|type|bat|grep|egrep|fgrep|rg|findstr|ls|ll|dir|head|tail|wc|more|less|stat|file|tree|pwd|echo|cd|pushd|popd|diff|cmp|cut|test-path|get-content|gc|select-string|sls|get-childitem|gci|get-item|write-output|write-host|measure-object|select-object|git\s+(--no-pager\s+)?(diff|log|show|status|ls-files|blame|rev-parse|describe|restore(?=\s)(?!.*(--source|\s-s\b))|checkout\s+(head\s+)?--(?=\s))|node\s+scripts\/kit\/(framework-check|check-jtl)\.mjs)(\s|$)/;
        return quiet.split(/&&|\|\||[;|\n]/).map((x) => x.trim()).filter(Boolean).every((part) => ro.test(part));
      })();
      // cd into a protected folder (or a folder above one): later commands would no longer name the protected path.
      const dirs = new Set();
      for (const p of protectedList) { const parts = p.replace(/\/$/, "").split("/"); for (let i = 1; i <= parts.length - (p.endsWith("/") ? 0 : 1); i++) dirs.add(parts.slice(0, i).join("/")); }
      if (dirs.size && new RegExp(`(?:^|[\\s;&|(])(?:cd|chdir|pushd|set-location|sl)\\s+(?:/d\\s+)?["']?(?:${[...dirs].map(esc).join("|")})/?["']?\\s*(?:$|[;&|)\\n])`).test(shellText))
        deny("Kit rule: stay in the repo root. Do not cd into a human-owned folder (stories, gate, config, product code) or a folder above one.");
      for (const p of protectedList) {
        // Seen from the repo root, a path is protected when it starts with the entry; also behind an absolute or "../" prefix.
        const named = new RegExp(`(^|[^\\w./\\-])${esc(p)}|(^|[^\\w.\\-])(([a-z]:)?/|\\.\\./)[^\\s"']*/${esc(p)}`).test(shellText);
        if (named && !readOnlyCmd)
          deny(`Kit rule: ${p} is human-owned (stories, gate, runner settings, config, product code). A shell command may only read it (cat, type, grep, rg, findstr, ls, dir, head, tail, wc, git diff/log/show/status, Get-Content, Select-String, node scripts/kit/framework-check.mjs). Do not change it; ask the human.`);
      }
    } else {
      // Edit tools: judge only the files being written, not text that merely mentions a path
      // (a STATE.md that says "Story: story.md" is fine).
      const targets = [...nargs.matchAll(/\*\*\* (?:update|add|delete) file: ([^\\"\n]+)|"(?:path|file|filepath|file_path|filename|target_file)"\s*:\s*"([^"]+)"|\\"(?:path|file|filepath|file_path|filename|target_file)\\"\s*:\s*\\"([^\\"]+)/g)]
        .map((m) => flat((m[1] ?? m[2] ?? m[3]).trim().replace(/\\+/g, "/")));
      for (const p of protectedList) {
        if (!nargs.includes(p)) continue;
        // A path that is still absolute (or climbs out with "..") after the repo's own path was removed cannot be placed: stay strict there.
        const loose = (t) => /^([a-z]:)?\/|^\.\.\//.test(t);
        const hit = targets.length ? targets.some((t) => t === p || t.startsWith(p) || (loose(t) && t.includes("/" + p))) : true;
        if (hit) deny(`Kit rule: ${p} is human-owned (stories, gate, runner settings, config, product code). Do not change it; ask the human.`);
      }
    }
    if (/\.(only|skip|fixme)\(|waitForTimeout\(|Thread\.sleep\(|@Disabled|@Ignore/.test(args) && /spec|Test\.java|IT\.java|\.feature/.test(args))
      deny("Kit rule: no .only/.skip/.fixme/fixed sleeps/@Disabled in tests. For a product defect use the known-defect pattern.");
  }
  log({ tool, allow: true });
  process.exit(0);
}

if (mode === "stop" && process.env.KIT_GATE_ROLE === "reviewer") { log({ allow: "reviewer-session" }); process.exit(0); }
if (mode === "stop") {
  const n = Number(readState(counterFile)) || 0;
  // Everything since the session started is judged; with no recorded start (no tool call yet), the current commit.
  const base = readState(sessionFile) || headSha() || "HEAD";
  // The check script and the config as they were at the base commit: copies the agent could not have changed.
  let script = "scripts/kit/framework-check.mjs", cfgArgs = [], baseCfg = null, tmp = null;
  const show = (p) => { const r = git("show", `${base}:${p}`); return r.status === 0 ? r.stdout : null; };
  try {
    const s = show(script), c = show("kit.config.json");
    if (s || c) { mkdirSync(stateDir, { recursive: true }); tmp = mkdtempSync(path.join(stateDir, "base-")); }
    if (s) { script = path.join(tmp, "framework-check.mjs"); writeFileSync(script, s); }
    if (c) { const f = path.join(tmp, "kit.config.json"); writeFileSync(f, c); cfgArgs = ["--config", f]; baseCfg = readCfg(c); }
  } catch { /* fall back to the worktree copies; a changed copy is still a "protected" finding */ }
  // Repeat the fresh run (default 3x, "gateRepeat" in kit.config.json): one green run can hide a flaky test.
  const rep = Number((baseCfg ?? cfg).gateRepeat ?? 3) || 1;
  const r = spawnSync(process.execPath, [script, ...cfgArgs, "--base", base, "--run", "--repeat", String(rep), "--json"], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (tmp) try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  let res = null; try { res = JSON.parse(r.stdout); } catch { /* ignore */ }
  const findings = Array.isArray(res?.findings) ? res.findings.slice() : [];
  if (!res) findings.push({ file: "framework-check", rule: "check-error", msg: `the check gave no result (exit ${r.status}): ${(r.stderr || r.stdout || "").slice(-400)}` });
  else if (r.status !== 0 && !findings.length) findings.push({ file: "framework-check", rule: "check-error", msg: `the check ended with exit ${r.status} and no findings.` });
  // History rewritten since the session started (reset, rebase, orphan branch): the comparison is no longer the whole story.
  if (git("cat-file", "-e", `${base}^{commit}`).status === 0 && git("merge-base", "--is-ancestor", base, "HEAD").status === 1)
    findings.push({ file: "git history", rule: "hidden-work", msg: `HEAD no longer contains the commit where this session started (${base.slice(0, 8)}). Do not rewrite history or switch branches in a test task. A person can accept the new state with: node scripts/kit/quality-gate.mjs reset` });
  log({ exit: r.status, base, findings: findings.length, run: res?.run });
  const result = (o) => {
    const body = JSON.stringify({ t: new Date().toISOString(), base, commit: res?.commit ?? null, ...o }, null, 2);
    try { writeFileSync(".work/GATE-RESULT.json", body); } catch { /* ignore */ }
    writeState(path.join(stateDir, "last-result.json"), body); // the agent cannot edit this copy
  };
  const list = (max) => findings.slice(0, max).map((f) => `[${f.rule}] ${f.file}: ${f.msg}`).join(" | ");

  if (!findings.length) { dropState(counterFile); dropState(sessionFile); result({ status: "passed", run: res?.run ?? null }); process.exit(0); }

  // "Needs a person" is not the same as failed: only defect ids that wait for approval are open.
  if (findings.every((f) => f.rule === "known-defect-unapproved")) {
    const ids = [...new Set(findings.map((f) => f.id).filter(Boolean))];
    const file = `${(baseCfg ?? cfg).approvedFile ?? `${(baseCfg ?? cfg).storiesDir ?? "stories/"}approved-exceptions.md`}`;
    dropState(counterFile);
    result({ status: "needs-human", ids, file, findings });
    log({ allow: "needs-human", ids });
    reply({ systemMessage: `Quality gate: NEEDS A PERSON (not done). Everything else is clean, but these known-defect ids are not approved yet: ${ids.join(", ")}. Tell the human exactly this: "Add each id on its own line to ${file}, commit it, then run: node scripts/kit/quality-gate.mjs reset". Do not edit that file yourself and do not say done. Result: .work/GATE-RESULT.json (needs-human).` });
  }

  result({ status: "failed", attempt: n + 1, stopAllowed: n >= 3, findings });
  if (n >= 3) {
    // Loop guard: the agent may stop, but never as a quiet pass.
    log({ allow: "loop-guard", n, findings: findings.length });
    dropState(counterFile);
    reply({ systemMessage: `Quality gate FAILED: it blocked 3 times and ${findings.length} finding(s) are still open: ${list(8)}. Stopping is allowed, but the work is NOT done: tell the human exactly which findings are open; do not say done. Result: .work/GATE-RESULT.json (failed).` });
  }
  writeState(counterFile, n + 1);
  reply({ decision: "block", reason: `Independent quality gate (attempt ${n + 1}/3) is not clean: ${list(8)}. Fix the cause (not the check), run 'node scripts/kit/framework-check.mjs --run --repeat ${rep}' yourself, then finish.` });
}
process.exit(0);
