// Buttons, fields and menus that stand side by side have one height. The main button stands out by its fill, never by its size.
// Run: node scripts/check-pairs.mjs [folder...]
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const folders = process.argv.slice(2);
if (folders.length === 0) folders.push("src");
const files = folders.flatMap((dir) =>
  fs.readdirSync(dir, { recursive: true }).map((file) => path.join(dir, file)).filter((file) => file.endsWith(".tsx") && !file.includes("node_modules")),
);

const tagOf = (node) => (ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined);
const attribute = (tag, name) => tag.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.text === name);
/** "tall" (32px) or "compact" (28px). Undefined when the code decides it. */
function heightOf(tag, name) {
  if (name === "Input") return attribute(tag, "className")?.getText().includes("--control-compact") ? "compact" : "tall";
  const size = attribute(tag, "size")?.initializer;
  if (!size) return "compact";
  return ts.isStringLiteral(size) ? (size.text === "lg" ? "tall" : "compact") : undefined;
}

let bad = 0;
for (const file of files) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node) => {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const found = [];
      // Buttons shown only under a condition are still beside the others. A child element starts a group of its own.
      const collect = (child) => {
        const tag = tagOf(child);
        if (!tag) return void ts.forEachChild(child, collect);
        const name = tag.tagName.getText(source);
        if (/^(Button|Input|SelectMenu|Picks)$/.test(name)) found.push([heightOf(tag, name), source.getLineAndCharacterOfPosition(child.getStart()).line + 1]);
        else if (/^(Collapsible\.Trigger|Dialog\.Close|Popover\.(Trigger|Close))$/.test(name)) ts.forEachChild(child, collect);
      };
      node.children.forEach(collect);
      const heights = new Set(found.map(([height]) => height).filter(Boolean));
      if (heights.size > 1) {
        bad++;
        console.log(`${file}:${found[0][1]}  ${found.map(([height, line]) => `${height ?? "?"} (line ${line})`).join(", ")}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
console.log(bad ? `\n${bad} uneven rows.` : "Every row is even.");
process.exit(bad ? 1 : 0);
