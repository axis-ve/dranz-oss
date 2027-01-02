#!/usr/bin/env node
// Assembles the single publishable `dranz` package in packages/dranz/dist/ from the
// built modular packages under packages/{protocol,handoff,providers,agent,mcp,ui}.
// Keeps the modular source folders intact as the single source of truth.
//
// Usage:
//   node scripts/build.mjs           build dist/ and verify every export & dependency
//   node scripts/build.mjs --verify  verify dist/ and package.json without rebuilding
import fs from "node:fs";
import path from "node:path";

const PKG_DIR = path.resolve(import.meta.dirname, "..");
const PACKAGES_DIR = path.resolve(PKG_DIR, "..");
const OUT_DIR = path.join(PKG_DIR, "dist");
const VERIFY_ONLY = process.argv.includes("--verify");

const SOURCE_PACKAGES = ["protocol", "handoff", "providers", "agent", "mcp", "ui"];
const PREFIX_MAP = {
  protocol: "types",
  handoff: "handoff",
  providers: "providers",
  agent: "agent",
  mcp: "mcp",
  ui: "ui",
};
const OPTIONAL_PEERS = new Set(["react", "react-dom", "tailwindcss", "@xterm/xterm", "@xterm/addon-fit"]);

function publicSubpath(pkgName, sub) {
  const s = sub === "." ? "" : sub.slice(1);
  if (pkgName === "agent") return `.${s}`;
  if (pkgName === "handoff" && s === "/permissions") return "./permissions";
  if (pkgName === "providers" && /^\/(claude-code|codex|antigravity|grok|acp|ollama|lmstudio|venice|openai-compatible|speech)$/.test(s)) {
    return `./${s.slice(1).replace("claude-code", "claude")}`;
  }
  return `./${PREFIX_MAP[pkgName]}${s}`;
}

function normalizeTarget(pkgName, target) {
  if (typeof target === "string") {
    if (target.startsWith("./dist/")) return `./dist/${pkgName}/${target.slice("./dist/".length)}`;
    if (target.startsWith("./")) return `./dist/${pkgName}/${target.slice(2)}`;
    return target;
  }
  const out = {};
  if (target.types) out.types = normalizeTarget(pkgName, target.types);
  const entry = target.default ?? target.import;
  if (entry) out.default = normalizeTarget(pkgName, entry);
  return out;
}

function computeExpected() {
  const expectedExports = {
    ".": {
      types: "./dist/index.d.ts",
      default: "./dist/index.js",
    },
  };
  const importMap = {};
  const expectedDeps = {};
  const expectedPeers = {};

  for (const name of SOURCE_PACKAGES) {
    const srcPkg = JSON.parse(fs.readFileSync(path.join(PACKAGES_DIR, name, "package.json"), "utf8"));
    for (const [sub, target] of Object.entries(srcPkg.exports ?? {})) {
      if (sub === "./package.json") continue;
      const pub = publicSubpath(name, sub);
      expectedExports[pub] = normalizeTarget(name, target);
      const oldSpec = srcPkg.name + (sub === "." ? "" : sub.slice(1));
      importMap[oldSpec] = `dranz${pub.slice(1)}`;
    }
    for (const [dep, range] of Object.entries(srcPkg.dependencies ?? {})) {
      if (dep.startsWith("@dranz-oss/")) continue;
      if (OPTIONAL_PEERS.has(dep)) expectedPeers[dep] = range;
      else expectedDeps[dep] = range;
    }
    for (const [peer, range] of Object.entries(srcPkg.peerDependencies ?? {})) {
      expectedPeers[peer] = range;
    }
  }
  expectedPeers.react = ">=19.0.0";
  expectedPeers["react-dom"] = ">=19.0.0";
  expectedExports["./package.json"] = "./package.json";
  return { expectedExports, importMap, expectedDeps, expectedPeers };
}

function walkFiles(dir, visit) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, visit);
    else visit(full, entry.name);
  }
}

function build({ importMap }) {
  for (const name of SOURCE_PACKAGES) {
    const dist = path.join(PACKAGES_DIR, name, "dist");
    if (!fs.existsSync(dist)) {
      throw new Error(`Missing ${path.relative(PACKAGES_DIR, dist)}. Run pnpm build from the repo root first.`);
    }
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (const name of SOURCE_PACKAGES) {
    const src = path.join(PACKAGES_DIR, name);
    const dst = path.join(OUT_DIR, name);
    // The sources are not in the package, so their maps would lead nowhere.
    fs.cpSync(path.join(src, "dist"), dst, { recursive: true, filter: (from) => !from.endsWith(".map") });
    if (name === "ui") {
      if (fs.existsSync(path.join(src, "registry"))) {
        fs.cpSync(path.join(src, "registry"), path.join(dst, "registry"), { recursive: true });
      }
      if (fs.existsSync(path.join(src, "components.json"))) {
        fs.copyFileSync(path.join(src, "components.json"), path.join(dst, "components.json"));
      }
    }
  }

  // Root `dranz` entry point re-exports the server and protocol contracts.
  fs.writeFileSync(
    path.join(OUT_DIR, "index.js"),
    'export * from "./agent/server/index.js";\nexport * from "./protocol/index.js";\n',
  );
  fs.writeFileSync(
    path.join(OUT_DIR, "index.d.ts"),
    'export * from "./agent/server/index.js";\nexport * from "./protocol/index.js";\n',
  );

  // Rewrite internal @dranz-oss/* specifiers to dranz/* subpaths (skip registry JSONs).
  let rewritten = 0;
  walkFiles(OUT_DIR, (file, name) => {
    if (file.includes(`${path.sep}ui${path.sep}registry${path.sep}`)) return;
    if (!/\.(js|mjs|d\.ts|css)$/.test(name)) return;
    const before = fs.readFileSync(file, "utf8");
    const after = before.replace(/(["'])(@dranz-oss\/[a-z0-9./-]+)\1/g, (match, quote, spec) =>
      importMap[spec] ? `${quote}${importMap[spec]}${quote}` : match,
    );
    if (after !== before) rewritten++;
    const whole = after.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "\n");
    if (whole !== before) fs.writeFileSync(file, whole);
  });

  // Ensure the dranz-mcp binary entry is executable and ship current third-party notices.
  const binPath = path.join(OUT_DIR, "mcp", "stdio.js");
  if (fs.existsSync(binPath)) fs.chmodSync(binPath, 0o755);
  const rootNotices = path.resolve(PACKAGES_DIR, "..", "THIRD_PARTY_NOTICES.md");
  if (fs.existsSync(rootNotices)) fs.copyFileSync(rootNotices, path.join(PKG_DIR, "THIRD_PARTY_NOTICES.md"));

  console.log(`Built dranz (${SOURCE_PACKAGES.length} modules, ${rewritten} files with rewritten imports)`);
}

function verify({ expectedExports, expectedDeps, expectedPeers }) {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
  const problems = [];

  for (const [sub, expected] of Object.entries(expectedExports)) {
    const actual = pkg.exports?.[sub];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      problems.push(`export "${sub}" mismatch: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
  for (const sub of Object.keys(pkg.exports ?? {})) {
    if (!(sub in expectedExports)) problems.push(`unexpected export "${sub}" in packages/dranz/package.json`);
  }

  for (const [dep, range] of Object.entries(expectedDeps)) {
    if (pkg.dependencies?.[dep] !== range) {
      problems.push(`dependency "${dep}": expected "${range}", got "${pkg.dependencies?.[dep]}"`);
    }
  }
  for (const [peer, range] of Object.entries(expectedPeers)) {
    if (pkg.peerDependencies?.[peer] !== range) {
      problems.push(`peerDependency "${peer}": expected "${range}", got "${pkg.peerDependencies?.[peer]}"`);
    }
    if (!pkg.peerDependenciesMeta?.[peer]?.optional) {
      problems.push(`peerDependenciesMeta.${peer}.optional must be true`);
    }
  }

  // Verify every concrete export target exists on disk.
  for (const [sub, target] of Object.entries(pkg.exports ?? {})) {
    if (sub.includes("*")) continue;
    const paths = typeof target === "string" ? [target] : Object.values(target);
    for (const rel of paths) {
      const full = path.join(PKG_DIR, rel);
      if (!fs.existsSync(full)) problems.push(`missing built file for export "${sub}": ${rel}`);
    }
  }

  // Verify zero leftover @dranz-oss/* imports or removed openai SDK imports in dist/.
  if (fs.existsSync(OUT_DIR)) {
    walkFiles(OUT_DIR, (file, name) => {
      if (file.includes(`${path.sep}ui${path.sep}registry${path.sep}`)) return;
      if (!/\.(js|mjs|d\.ts)$/.test(name)) return;
      const text = fs.readFileSync(file, "utf8");
      if (/from\s+["']@dranz-oss\//.test(text) || /import\(["']@dranz-oss\//.test(text)) {
        problems.push(`leftover @dranz-oss/* import in ${path.relative(PKG_DIR, file)}`);
      }
      if (/\.js$/.test(name) && /\bfrom\s+["']openai["']|import\(["']openai["']\)/.test(text)) {
        problems.push(`removed openai SDK import in ${path.relative(PKG_DIR, file)}`);
      }
      // It brings Express, which nobody here uses. Only tests have it, to play the servers and clients people already run.
      if (/["']@modelcontextprotocol\/sdk\b/.test(text)) problems.push(`first MCP SDK in ${path.relative(PKG_DIR, file)}`);
    });
  } else {
    problems.push("packages/dranz/dist does not exist");
  }

  if (problems.length > 0) {
    console.error("dranz package verification failed:\n  - " + problems.join("\n  - "));
    process.exit(1);
  }
  console.log(`Verified dranz (${Object.keys(pkg.exports).length} exports, ${Object.keys(pkg.peerDependencies).length} optional peers)`);
}

const expected = computeExpected();
if (!VERIFY_ONLY) build(expected);
verify(expected);
