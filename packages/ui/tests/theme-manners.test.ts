import { readdirSync, readFileSync } from "node:fs";
import postcss, { type AtRule, type Rule } from "postcss";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const read = (file: string) => postcss.parse(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8")).nodes;
const props = (rule: Rule) => rule.nodes.flatMap((node) => (node.type === "decl" ? [node.prop] : []));

/** One line of ours once turned a whole site black and square. */
describe("the kit's stylesheet in a site that has its own", () => {
  const theme = read("theme.css").filter((node): node is AtRule => node.type === "atrule");
  const tokens = read("tokens.css").filter((node): node is Rule => node.type === "rule");

  it("puts every colour in the first layer and every Tailwind name as a default, so the site's own win in any order", () => {
    for (const file of ["tokens.css", "classic.css"]) expect(theme.find((node) => node.params.includes(file))?.params).toBe(`"./${file}" layer(theme)`);
    expect(theme.filter((node) => node.name === "theme").map((node) => node.params)).toEqual(["default inline"]);
  });

  it("brings its corners and letters only when the page asks for the look of Dranz", () => {
    const own = tokens.filter((rule) => props(rule).some((prop) => /^--(radius|font-)/.test(prop)));
    expect(own.map((rule) => rule.selector)).toEqual([':where(:root[data-theme="night"], :root[data-theme="paper"])', ':root:is([data-theme="night"], [data-theme="paper"])']);
  });

  it("is light where the page says nothing, and leaves its color-scheme alone", () => {
    const plain = tokens.filter((rule) => rule.selectors.includes(":root"));
    expect(plain.flatMap(props)).not.toContain("color-scheme");
    expect(plain.at(-1)?.selectors).toContain('[data-theme="paper"]');
  });

  it("keeps an iPhone from zooming into its own fields, and leaves the site's fields alone", () => {
    const touch = theme.find((node) => node.name === "supports" && node.params.includes("touch-callout"))!;
    const selectors = touch.nodes!.flatMap((node) => (node.type === "rule" ? node.selectors : []));
    // Not by data-slot: shadcn/ui gives the site's fields the same names.
    expect(selectors.filter((selector) => !selector.startsWith('[data-zoom="off"]'))).toEqual([]);
    // Every field the kit draws for text says so, or it zooms again.
    const folder = new URL("../src/components/", import.meta.url);
    const fields: string[] = [];
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".tsx"))) {
      const source = ts.createSourceFile(file, readFileSync(new URL(file, folder), "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isJsxSelfClosingElement(node) && ["input", "textarea", "Command.Input"].includes(node.tagName.getText())) fields.push(`${file}: ${node.attributes.getText()}`);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    // A file picker and a stand-in for a form are never tapped, and a task's box holds no text.
    const typed = fields.filter((field) => !/type="file"|aria-hidden|appearance-none rounded-sm/.test(field));
    expect(typed).toHaveLength(7);
    expect(typed.filter((field) => !field.includes('data-zoom="off"'))).toEqual([]);
  });

  it("styles focus and selection only on its own parts, or on a page with its theme", () => {
    const base = read("styles.css").find((node): node is AtRule => node.type === "atrule" && node.params === "base")!;
    const everywhere = base.nodes!.filter((node): node is Rule => node.type === "rule").flatMap((rule) => rule.selectors);
    expect(everywhere.filter((selector) => !/^(\[data-slot\]|:root\[data-theme\])/.test(selector))).toEqual([]);
  });
});
