import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path/posix";
import { DranzPolicyFileSchema } from "../../packages/protocol/src/index.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// With `/` on Windows too, because that is how the compiler names every file.
const ROOT = join(import.meta.dirname.replaceAll("\\", "/"), "../..");

/** Each document, and a folder whose dependencies its examples may use. */
const DOCS = [
  ["README.md", "examples/workbench"],
  ["EXTENDING.md", "examples/workbench"],
  ["packages/dranz/README.md", "examples/workbench"],
  ["packages/dranz/AGENTS.md", "examples/workbench"],
  ...[
    "existing",
    "chat",
    "tools",
    "data",
    "model",
    "parts",
    "check",
    "coding",
  ].map(
    (page) =>
      [`packages/dranz/docs/${page}.md`, "examples/workbench"] as const,
  ),
  ["packages/protocol/README.md", "examples/workbench"],
  ["packages/handoff/README.md", "examples/workbench"],
  ["packages/providers/README.md", "examples/workbench"],
  ["packages/mcp/README.md", "examples/workbench"],
] as const;

const blocks = (doc: string, language: string) =>
  [
    ...readFileSync(join(ROOT, doc), "utf8").matchAll(
      new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, "g"),
    ),
  ].map((match) => match[1]!);

/** What a strict compiler says about each example, with the built packages. */
function problems(
  folder: string,
  examples: Map<string, string>,
): string[] {
  const files = new Map(
    [...examples].map(([name, code]) => [
      join(ROOT, folder, name),
      code,
    ]),
  );
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    allowImportingTsExtensions: true,
    skipLibCheck: true,
    noEmit: true,
    types: ["node"],
    typeRoots: [join(ROOT, "node_modules/@types")],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (name) => files.has(name) || fileExists(name);
  host.getSourceFile = (name, target) =>
    files.has(name)
      ? ts.createSourceFile(name, files.get(name)!, target, true)
      : getSourceFile(name, target);
  return (
    ts
      .getPreEmitDiagnostics(
        ts.createProgram([...files.keys()], options, host),
      )
      .map(
        (d) =>
          `${d.file?.fileName.split("/").pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`,
      )
      .filter((text) => !text.includes("side-effect import"))
      // The script in check.md stands in an app, beside a browser.
      .filter(
        (text) =>
          !/Cannot find module '(playwright|\.\/server\.ts)'/.test(
            text,
          ),
      )
  );
}

describe("the examples in the documents", () => {
  it.each(DOCS)(
    "%s compiles",
    (doc, folder) => {
      const examples = new Map(
        ["ts", "tsx"].flatMap((language) =>
          blocks(doc, language).map(
            (code, i) => [`doc-${i}.${language}`, code] as const,
          ),
        ),
      );
      expect(examples.size).toBeGreaterThan(0);
      expect(problems(folder, examples)).toEqual([]);
    },
    60_000,
  );

  const page = readFileSync(
    join(ROOT, "packages/dranz/AGENTS.md"),
    "utf8",
  );

  it("the page for coding agents stands on its own, and lists every detail page at its end", () => {
    const [start, more] = page.split(
      "## Only if this page does not answer it",
    );
    expect(start).not.toMatch(/\w+\.md\b/);
    const named = [...more!.matchAll(/^- `(\w+\.md)`/gm)].map(
      (match) => match[1]!,
    );
    expect(named.toSorted()).toEqual(
      readdirSync(join(ROOT, "packages/dranz/docs")).toSorted(),
    );
    for (const template of [
      "chat",
      "records",
      "coding-agent",
      "team",
      "workbench",
      "local-venice",
    ]) {
      expect(page).toContain(`\`${template}\``);
      expect(existsSync(join(ROOT, "examples", template))).toBe(true);
    }
    // An agent pays for every word of it, in every app.
    expect(page.length).toBeLessThan(16_000);
  });

  it("its example has the kit's own tabs, menu and labels", () => {
    const app = blocks("packages/dranz/AGENTS.md", "tsx")[0]!;
    for (const part of ["<Picks", "<SelectMenu", "<Badge"])
      expect(app).toContain(part);
    expect(app).not.toMatch(/<(?:select|button|input|textarea)\b/);
  });

  it.each([
    ["AGENTS.md", "## Parts", "Colours have"],
    ["docs/parts.md", "# The page", "## Look"],
  ])("%s names only parts that dranz/ui has", async (doc, from, to) => {
    const ui = await import("../../packages/ui/dist/index.js");
    const text = readFileSync(
      join(ROOT, "packages/dranz", doc),
      "utf8",
    );
    const table = text.slice(text.indexOf(from), text.indexOf(to));
    const names = [...table.matchAll(/`([A-Z][A-Za-z]+)`/g)].map(
      (match) => match[1]!,
    );
    expect(names.length).toBeGreaterThan(12);
    expect(
      names.filter((name) => name !== "AppShell" && !(name in ui)),
    ).toEqual([]);
  });

  it("shows a policy file the gate accepts", () => {
    const [policy] = blocks("EXTENDING.md", "json");
    expect(() =>
      DranzPolicyFileSchema.parse(JSON.parse(policy!)),
    ).not.toThrow();
  });

  it.each(["README.md", "packages/dranz/README.md"])(
    "%s gives the first MessageList example a bounded flex viewport height so it never collapses to 0px",
    (doc) => {
      const [firstUi] = blocks(doc, "tsx");
      expect(firstUi).toBeDefined();
      expect(firstUi).toMatch(
        /<main[^>]*className="[^"]*\bflex\b[^"]*\bh-(?:d?vh|screen)\b[^"]*\bflex-col\b/,
      );
      expect(firstUi).toMatch(
        /<MessageList[^>]*className="[^"]*\bmin-h-0\b[^"]*\bflex-1\b/,
      );
    },
  );
});
