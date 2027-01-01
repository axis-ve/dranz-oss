// node rescore.mjs <results folder>: runs the checks again on every saved app, after a check was corrected.
import { execFileSync } from "node:child_process"; import fs from "node:fs"; import path from "node:path";
const dir = path.resolve(process.argv[2]), folder = path.basename(dir).split("-")[0];
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) { const p = path.join(dir, f), r = JSON.parse(fs.readFileSync(p, "utf8")); const was = r.checks.filter((c) => c.pass).length;
  try { r.checks = JSON.parse(execFileSync(process.execPath, [path.join(import.meta.dirname, folder, r.name, "check.mjs"), path.join(dir, "apps", f.slice(0, -5))], { encoding: "utf8", timeout: 30000 })); } catch (e) { console.log(f, String(e).slice(0, 100)); continue; }
  fs.writeFileSync(p, JSON.stringify(r, null, 1)); console.log(f.padEnd(36), `${was} -> ${r.checks.filter((c) => c.pass).length}`, r.checks.filter((c) => !c.pass).map((c) => c.name).join(" | ")); }
