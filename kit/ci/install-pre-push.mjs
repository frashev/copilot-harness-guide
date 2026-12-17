#!/usr/bin/env node
// Installs the kit pre-push hook (the file "pre-push" next to this script) into the git repository of the current folder.
// Usage, in the repository root:  node <kit folder>/ci/install-pre-push.mjs [--force]
// Works on Windows and Linux: git runs hooks through its own sh. The hook is written with LF line ends.
// Another hook that is already there is kept, unless you pass --force.
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), "pre-push");
const hook = readFileSync(source, "utf8").replace(/\r\n/g, "\n");
const r = spawnSync("git", ["rev-parse", "--git-path", "hooks"], { encoding: "utf8" });
if (r.status !== 0) { console.error("kit: this folder is not inside a git repository."); process.exit(2); }
const dir = path.resolve(r.stdout.trim()), target = path.join(dir, "pre-push");
if (existsSync(target) && readFileSync(target, "utf8") !== hook && !process.argv.includes("--force")) {
  console.error(`kit: ${target} exists and is another hook. It was not changed. Add the call to scripts/kit/ci-check.mjs to it by hand, or run again with --force.`);
  process.exit(1);
}
mkdirSync(dir, { recursive: true });
writeFileSync(target, hook);
try { chmodSync(target, 0o755); } catch { /* Windows: not needed */ }
if (!existsSync("scripts/kit/ci-check.mjs")) console.log("kit: note: scripts/kit/ci-check.mjs is not in this folder yet. Copy the kit first (kit/README.md, Install into a repo).");
console.log(`kit: pre-push hook installed: ${target}`);
