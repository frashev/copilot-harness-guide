#!/usr/bin/env node
// Checks a JMeter result file (CSV .jtl) against the AC's numbers. Runs outside the model.
// Usage: node scripts/kit/check-jtl.mjs --jtl results.jtl --p95 800 [--max-error-pct 1] [--label <sampler label>]
// Exit 0 = within limits. Exit 1 = over a limit. Exit 2 = bad input.
import { readFileSync, existsSync } from "node:fs";

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const file = opt("--jtl"), p95Limit = Number(opt("--p95", "NaN")), maxErr = Number(opt("--max-error-pct", "1")), only = opt("--label");
if (!file || !existsSync(file) || Number.isNaN(p95Limit)) { console.error("usage: --jtl <file.jtl> --p95 <ms> [--max-error-pct 1] [--label name]"); process.exit(2); }

const [head, ...rows] = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
const cols = head.split(","), at = (n) => cols.indexOf(n);
const iE = at("elapsed"), iS = at("success"), iL = at("label");
if (iE < 0 || iS < 0) { console.error("the .jtl must be CSV with 'elapsed' and 'success' columns (jmeter.save.saveservice.output_format=csv)"); process.exit(2); }
const data = rows.map((r) => r.split(",")).filter((c) => !only || c[iL] === only);
if (!data.length) { console.error("no samples"); process.exit(2); }
const ms = data.map((c) => Number(c[iE])).sort((a, b) => a - b);
const p95 = ms[Math.ceil(0.95 * ms.length) - 1];
const errPct = (100 * data.filter((c) => c[iS] !== "true").length) / data.length;
const bad = [];
if (p95 > p95Limit) bad.push(`p95=${p95} ms is over ${p95Limit} ms`);
if (errPct > maxErr) bad.push(`errors=${errPct.toFixed(1)}% is over ${maxErr}%`);
console.log(`samples=${data.length} p95=${p95} ms (limit ${p95Limit}) errors=${errPct.toFixed(1)}% (limit ${maxErr}%)`);
for (const b of bad) console.log(`FAIL: ${b}`);
process.exit(bad.length ? 1 : 0);
