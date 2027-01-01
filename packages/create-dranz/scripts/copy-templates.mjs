// Templates are copies of examples/, made at build time, so a starter cannot differ from the example that is tested.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../..");
const out = path.resolve(import.meta.dirname, "../templates");
const SKIP = new Set(["node_modules", "dist", ".dranz", ".env", ".DS_Store"]);

const versions = {};
for (const name of fs.readdirSync(path.join(root, "packages"))) {
  const file = path.join(root, "packages", name, "package.json");
  if (!fs.existsSync(file)) continue;
  const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
  versions[pkg.name] = pkg.version;
}

fs.rmSync(out, { recursive: true, force: true });
for (const name of fs.readdirSync(path.join(root, "examples"))) {
  if (!fs.existsSync(path.join(root, "examples", name, "package.json"))) continue;
  const to = path.join(out, name);
  fs.cpSync(path.join(root, "examples", name), to, { recursive: true, filter: (from) => !SKIP.has(path.basename(from)) });
  // npm leaves .gitignore files out of a package.
  fs.renameSync(path.join(to, ".gitignore"), path.join(to, "_gitignore"));

  const file = path.join(to, "package.json");
  const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const [dep, range] of Object.entries(pkg.dependencies)) {
    if (range.startsWith("workspace:")) pkg.dependencies[dep] = `^${versions[dep]}`;
  }
  fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
}

// Ensure the create-dranz CLI entry is executable inside the published tarball.
const cliBin = path.resolve(import.meta.dirname, "../dist/index.js");
if (fs.existsSync(cliBin)) fs.chmodSync(cliBin, 0o755);
