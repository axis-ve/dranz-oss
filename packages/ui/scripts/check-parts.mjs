#!/usr/bin/env node
// Every part of the kit has five things, or nobody finds it and nobody sees it break: an export, an item in the
// registry, a place of its own in the gallery, a test and a line in the README. This says which one is missing.
//   node scripts/check-parts.mjs
// A part is a file in src/components. `ModelPicker.effort.tsx` is the part ModelPickerEffort. A file with a dot that
// exports nothing to an app, such as Markdown.body.tsx, is the inside of another part and is left out.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const filesIn = (folder) => fs.readdirSync(path.join(root, folder)).filter((file) => file.endsWith(".tsx")).map((file) => `${folder}/${file}`);
const parse = (file) => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);

/** The components a piece of code draws: `<Button>`, and `<K.Button>` or `<kit.Button>`. */
function drawnIn(node, found = new Set()) {
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) found.add(node.tagName.getText().split(".").at(-1));
  ts.forEachChild(node, (child) => void drawnIn(child, found));
  return found;
}
/** Every name a piece of code uses, for what it draws through a table of its own, as Markdown does. */
function namesIn(node, found = new Set()) {
  if (ts.isIdentifier(node)) found.add(node.text);
  ts.forEachChild(node, (child) => void namesIn(child, found));
  return found;
}
const drawnBy = (files) => new Set(files.flatMap((file) => [...drawnIn(parse(file))]));

/** What an app can import: everything `export *` passes on, and what is named. Terminal has an entry of its own. */
const index = read("src/index.ts");
const wholeFiles = new Set([...index.matchAll(/^export \* from "\.\/(.+)\.js"/gm)].map((match) => match[1]));
const named = new Set([...index.matchAll(/^export \{([^}]*)\} from/gm)].flatMap((match) => match[1].split(",").map((name) => name.trim())));
const ownEntry = new Set(Object.values(JSON.parse(read("package.json")).exports).flatMap((entry) => (/^\.\/dist\/(.+)\.js$/.exec(entry.import ?? "") ?? []).slice(1)));

const draws = new Map(); // every component, and every table of them, with what it uses
const parts = [];
for (const file of filesIn("src/components")) {
  const from = file.replace(/^src\/|\.tsx$/g, "");
  const components = [];
  for (const node of parse(file).statements) {
    for (const [name, body] of ts.isFunctionDeclaration(node) ? [[node.name?.text, node]] : ts.isVariableStatement(node) ? node.declarationList.declarations.map((one) => [one.name.getText(), one]) : []) {
      draws.set(name, namesIn(body));
      if (/^[A-Z][a-z]/.test(name ?? "") && node.modifiers?.some((word) => word.kind === ts.SyntaxKind.ExportKeyword)) components.push(name);
    }
  }
  const name = path.basename(from).split(".").map((word) => word[0].toUpperCase() + word.slice(1)).join("");
  const exported = components.filter((one) => wholeFiles.has(from) || ownEntry.has(from) || named.has(one));
  const inside = path.basename(from).includes(".") && !exported.includes(name);
  parts.push({ name, file: path.basename(file), inside, exported, missing: [] });
}

const readme = read("README.md");
const gallery = new Set([...read("gallery/catalog.tsx").matchAll(/\bname: "([^",]+)/g)].map((match) => match[1]));
// The accessibility test goes through the gallery. It never says what a part has to do.
const tested = drawnBy(filesIn("tests").filter((file) => !file.endsWith("/a11y.test.tsx")));
// A piece of a part shows in the gallery when something that stands there draws it.
const seen = drawnBy(filesIn("gallery"));
for (const name of seen) for (const other of draws.get(name) ?? []) seen.add(other);

const missing = [];
for (const { name, file, inside, exported } of parts) {
  const say = (what) => missing.push(`${name}: ${what}`);
  const item = file.split(".")[0].replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  const shipped = fs.existsSync(path.join(root, "registry", `${item}.json`)) ? JSON.parse(read(`registry/${item}.json`)).files : [];
  if (!shipped.some((one) => one.path === `src/components/${file}`)) say(`is in no item of the registry. Run pnpm registry`);
  for (const one of exported) {
    if (!new RegExp(`\`${one}\\b`).test(readme)) missing.push(`${one}: has no line in README.md`);
    if (one !== "Terminal" && !seen.has(one)) missing.push(`${one}: nothing in the gallery draws it`);
  }
  if (inside) continue;
  if (exported.length === 0) say("is not exported from src/index.ts");
  // It needs xterm.js, which the gallery loads only on a page of its own: ?view=terminal.
  if (name !== "Terminal" && !gallery.has(name)) say("has no entry in gallery/catalog.tsx");
  if (!(exported.includes(name) ? [name] : exported).some((one) => tested.has(one))) say("has no test that draws it");
}

if (missing.length > 0) {
  console.error(missing.join("\n"));
  console.error(`\n${missing.length} missing. See "Working on the kit" in README.md.`);
  process.exit(1);
}
console.log(`All ${parts.filter((part) => !part.inside).length} parts have an export, a registry item, a gallery entry, a test and a README line.`);
