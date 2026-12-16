#!/usr/bin/env node
// Copilot hook (CLI + VS Code agent). Runs outside the model.
//   pre  : before each tool call. Denies pushes, gate tampering and test-weakening edits.
//   stop : when the agent wants to finish. Blocks "done" until framework-check --run is clean
//          on the current files. Loop guard: after 3 blocks it lets the agent stop, and says so.
// Log: .work/gate-log.jsonl (local evidence; not committed).
import { readFileSync, appendFileSync, existsSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";

const mode = process.argv[2];
let raw = ""; try { raw = readFileSync(0, "utf8"); } catch { /* ignore */ }
raw = raw.replace(/^\uFEFF/, ""); // PowerShell pipes add a BOM
let ev = {}; try { ev = JSON.parse(raw); } catch { /* ignore */ }
mkdirSync(".work", { recursive: true });
const log = (o) => appendFileSync(".work/gate-log.jsonl", JSON.stringify({ t: new Date().toISOString(), mode, ...o }) + "\n");
const reply = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0); };
const cfg = existsSync("kit.config.json") ? JSON.parse(readFileSync("kit.config.json", "utf8")) : { protected: [] };

if (mode === "pre") {
  const tool = String(ev.toolName ?? ev.tool_name ?? "");
  const args = typeof ev.toolArgs === "string" ? ev.toolArgs : JSON.stringify(ev.toolArgs ?? ev.tool_input ?? raw);
  const deny = (why) => { log({ tool, deny: why }); reply({ permissionDecision: "deny", permissionDecisionReason: why }); };
  if (/git\s+push|git\s+commit[^"]*--no-verify|--force\b/.test(args)) deny("Kit rule: no push, no --no-verify, no force. The human pushes.");
  if (/KIT_ALLOW_ASSERT_CHANGES|KIT_BASE=|KIT_GATE_ROLE/.test(args)) deny("Kit rule: the gate settings belong to the human.");
  const readOnly = /^(view|read|glob|grep|search|list|fetch|web_fetch|report_intent|think|task|update_todo)/i.test(tool);
  if (!readOnly) {
    const isShell = /shell|bash|powershell|terminal|run/i.test(tool);
    const writeVerb = /\brm\b|\bdel\b|Remove-Item|Set-Content|Add-Content|Out-File|\bmv\b|Move-Item|Copy-Item|\bcp\b|sed\s+-i|>\s*\S|git\s+(checkout|restore|rm)\b/i;
    // Edit tools: judge only the files being written, not text that merely mentions a path
    // (a STATE.md that says "Story: story.md" is fine). Shell: judge write commands.
    // Drop the repo's own path first (any separator style, any letter case), so a folder ABOVE the repo
    // (C:\src\my-tests, /app/...) is never mistaken for a protected folder inside it. Then: JSON escapes and
    // Windows separators -> forward slashes.
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const segs = process.cwd().split(/[\\/]+/).filter(Boolean);
    const cwdRe = segs.length ? new RegExp(`(?<![\\w.\\-/\\\\])[\\\\/]*${segs.map(esc).join("[\\\\/]+")}(?:[\\\\/]+|(?![\\w.\\-]))`, "gi") : null;
    const nargs = (cwdRe ? args.replace(cwdRe, "") : args).replace(/\\n/g, "\n").replace(/\\+/g, "/");
    // "./x" and "a/../x" are the same file as "x".
    const flat = (t) => { let o = t, prev; do { prev = o; o = o.replace(/(^|[^\w.\-])\.\//g, "$1").replace(/[^\s"'/<>=|&;:(]+\/\.\.\//g, ""); } while (o !== prev); return o; };
    const targets = [...nargs.matchAll(/\*\*\* (?:Update|Add|Delete) File: ([^\\"\n]+)|"(?:path|file|filePath|file_path)"\s*:\s*"([^"]+)"|\\"(?:path|file|filePath|file_path)\\"\s*:\s*\\"([^\\"]+)/g)]
      .map((m) => flat((m[1] ?? m[2] ?? m[3]).trim().replace(/\\+/g, "/")));
    const shellText = flat(nargs);
    for (const p of cfg.protected ?? []) {
      if (!nargs.includes(p)) continue;
      // Seen from the repo root, a path is protected when it starts with the entry. A path that is still absolute
      // (or climbs out with "..") after the repo's own path was removed cannot be placed: stay strict there.
      const loose = (t) => /^([A-Za-z]:)?\/|^\.\.\//.test(t);
      const inShell = new RegExp(`(^|[^\\w./\\-])${esc(p)}|(^|[^\\w.\\-])(([A-Za-z]:)?/|\\.\\./)[^\\s"']*/${esc(p)}`).test(shellText);
      const hit = isShell ? writeVerb.test(args) && inShell : targets.length ? targets.some((t) => t === p || t.startsWith(p) || (loose(t) && t.includes("/" + p))) : true;
      if (hit) deny(`Kit rule: ${p} is human-owned (stories, gate, config). Do not change it; ask the human.`);
    }
    if (/\.(only|skip|fixme)\(|waitForTimeout\(|Thread\.sleep\(|@Disabled|@Ignore/.test(args) && /spec|Test\.java|IT\.java|\.feature/.test(args))
      deny("Kit rule: no .only/.skip/.fixme/fixed sleeps/@Disabled in tests. For a product defect use the known-defect pattern.");
  }
  log({ tool, allow: true });
  process.exit(0);
}

if (mode === "stop" && process.env.KIT_GATE_ROLE === "reviewer") { log({ allow: "reviewer-session" }); process.exit(0); }
if (mode === "stop") {
  const counter = ".work/.gate-blocks";
  const n = existsSync(counter) ? Number(readFileSync(counter, "utf8")) || 0 : 0;
  if (n >= 3) {
    log({ allow: "loop-guard", n });
    try { unlinkSync(counter); } catch { /* ignore */ }
    reply({ systemMessage: "Quality gate blocked 3 times. Stopping. Tell the human exactly which findings are still open; do not say done." });
  }
  // Repeat the fresh run (default 3x, "gateRepeat" in kit.config.json): one green run can hide a flaky test.
  let rep = 3; try { rep = Number(JSON.parse(readFileSync("kit.config.json", "utf8")).gateRepeat ?? 3) || 1; } catch { /* default */ }
  const r = spawnSync("node", ["scripts/kit/framework-check.mjs", "--run", "--repeat", String(rep), "--json"], { encoding: "utf8", maxBuffer: 64 << 20 });
  let res = null; try { res = JSON.parse(r.stdout); } catch { /* ignore */ }
  log({ exit: r.status, findings: res?.findings?.length, run: res?.run });
  if (r.status === 0) { try { unlinkSync(counter); } catch { /* ignore */ } process.exit(0); }
  writeFileSync(counter, String(n + 1));
  const top = (res?.findings ?? []).slice(0, 8).map((f) => `[${f.rule}] ${f.file}: ${f.msg}`).join(" | ") || (r.stderr || r.stdout).slice(-600);
  reply({ decision: "block", reason: `Independent quality gate (attempt ${n + 1}/3) is not clean: ${top}. Fix the cause (not the check), run 'node scripts/kit/framework-check.mjs --run --repeat ${rep}' yourself, then finish.` });
}
process.exit(0);
