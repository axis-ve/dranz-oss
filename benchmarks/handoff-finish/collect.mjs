// node collect.mjs <results folder> <name>: keeps the marks and figures of every run in results/<name>.json, without the agents' steps.
import fs from "node:fs"; import path from "node:path";
const [, , dir, name] = process.argv, rows = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
fs.writeFileSync(path.join(import.meta.dirname, "results", `${name}.json`), JSON.stringify(rows.map(({ steps, said, peeked, error, ...r }) => ({ ...r, steps: steps.length, peeked: peeked.length })), null, 1) + "\n"); console.log(name, rows.length, "runs");
