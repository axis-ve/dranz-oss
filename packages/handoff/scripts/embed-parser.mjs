/**
 * Writes src/parser-files.ts: the grammar of tree-sitter-bash and the program of web-tree-sitter, compressed, as text.
 * As text they survive every bundler, so an app made with esbuild or Electron needs no extra files beside it.
 *
 *   npm pack tree-sitter-bash@0.25.1 && tar xzf tree-sitter-bash-0.25.1.tgz
 *   node scripts/embed-parser.mjs <that folder>/package
 *
 * It also writes src/vendor/web-tree-sitter.js: the same program's JavaScript, which looks for its own address when it
 * starts. In a CommonJS bundle a module has none, and it would not start. It needs no address here, so it gets a folder.
 * The two places where it could run a script out of a grammar are closed.
 *
 * Only the .wasm is taken. The npm package itself is 20 MB, with native builds and an install script.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import zlib from "node:zlib";

const from = process.argv[2];
if (!from) throw new Error("Name the unpacked tree-sitter-bash package.");
const runtimeFolder = path.dirname(createRequire(import.meta.url).resolve("web-tree-sitter/web-tree-sitter.wasm"));

const read = (folder, file) => {
  const { name, version, license } = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
  if (license !== "MIT") throw new Error(`${name} is ${license} now. Check that before you ship it.`);
  const bytes = fs.readFileSync(path.join(folder, file));
  const packed = zlib.brotliCompressSync(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
  return { title: `${name} ${version}`, licence: fs.readFileSync(path.join(folder, "LICENSE"), "utf8").trim(), sha256: crypto.createHash("sha256").update(bytes).digest("hex"), text: packed.toString("base64") };
};
const runtime = read(runtimeFolder, "web-tree-sitter.wasm");
const grammar = read(from, "tree-sitter-bash.wasm");

const notice = [runtime, grammar].map(({ title, licence }) => `${title}\n\n${licence}`).join("\n\n");
const entry = (name, { title, sha256, text }) => `/** ${title}, ${name === "RUNTIME" ? "web-tree-sitter.wasm" : "tree-sitter-bash.wasm"}. */\nexport const ${name} = {\n  sha256: "${sha256}",\n  brotli:\n    "${text}",\n};\n`;
fs.writeFileSync(
  path.join(import.meta.dirname, "../src/parser-files.ts"),
  `/*! Written by scripts/embed-parser.mjs. Do not edit.\n\n${notice}\n*/\n\n${entry("RUNTIME", runtime)}\n${entry("GRAMMAR", grammar)}`,
);

const code = fs.readFileSync(path.join(runtimeFolder, "web-tree-sitter.js"), "utf8").replace(/\n\/\/# sourceMappingURL=.*\n?$/, "\n");
const own = code.split("import.meta.url");
if (own.length !== 4) throw new Error("web-tree-sitter.js asks for its address in other places now. Check them.");

// It can run scripts that a grammar brings along as text. Ours brings none, and a program that judges commands should not be able to.
const scripts = /= eval\(func\);/g;
if (code.match(scripts)?.length !== 2) throw new Error("web-tree-sitter.js runs text in other places now. Check them.");
const bare = (text) => text.replace(scripts, '= (() => { throw new Error("This grammar brings a script."); })();');
fs.mkdirSync(path.join(import.meta.dirname, "../src/vendor"), { recursive: true });
fs.writeFileSync(
  path.join(import.meta.dirname, "../src/vendor/web-tree-sitter.js"),
  `/*! Written by scripts/embed-parser.mjs. Do not edit.\n\n${runtime.title}\n\n${runtime.licence}\n*/\nconst HERE = \`${"${globalThis.process?.cwd()}"}/\`;\n${bare(own.join("HERE"))}`,
);
fs.writeFileSync(path.join(import.meta.dirname, "../src/vendor/web-tree-sitter.d.ts"), 'export * from "web-tree-sitter";\n');
