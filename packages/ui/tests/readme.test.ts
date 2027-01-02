import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path/posix";
import ts from "typescript";
import { expect, it } from "vitest";
import * as kit from "../src/index.js";

/** With `/` on Windows too, because that is how the compiler names every file. */
const ROOT = join(import.meta.dirname.replaceAll("\\", "/"), "..");
const README = readFileSync(join(ROOT, "README.md"), "utf8");

/** What a strict compiler says about each piece of code, in a project that has the built kit. */
function problems(examples: string[]): string[] {
  const files = new Map(examples.map((code, i) => [join(ROOT, `tests/example-${i}.tsx`), code]));
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
    paths: {
      "dranz/ui": [join(ROOT, "dist/index.d.ts")],
      "dranz/ui/terminal": [join(ROOT, "dist/components/Terminal.d.ts")],
      "dranz/ui/blocks": [join(ROOT, "dist/blocks/index.d.ts")],
    },
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (name) => files.has(name) || fileExists(name);
  host.getSourceFile = (name, target) => (files.has(name) ? ts.createSourceFile(name, files.get(name)!, target, true) : getSourceFile(name, target));
  host.getCurrentDirectory = () => dirname(ROOT);
  const found = ts.getPreEmitDiagnostics(ts.createProgram([...files.keys()], options, host));
  return found.map((d) => `${d.file?.fileName.split("/").pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

it("has examples that compile", () => {
  const examples = [...README.matchAll(/```tsx\n([\s\S]*?)```/g)].map((match) => match[1]!).filter((code) => !code.includes('"@/'));
  expect(examples.length).toBeGreaterThan(3);
  expect(problems(examples)).toEqual([]);
}, 30_000);

it("lets an app import every protocol type its parts use from the kit itself", () => {
  const used = new Set<string>();
  for (const folder of ["src/components", "src/lib", "src/blocks"]) {
    for (const file of readdirSync(join(ROOT, folder))) {
      const source = readFileSync(join(ROOT, folder, file), "utf8");
      for (const [, names] of source.matchAll(/import type \{([^}]*)\} from "@dranz-oss\/protocol"/g)) {
        for (const name of names!.split(",")) if (name.trim()) used.add(name.trim().split(" as ").at(-1)!);
      }
    }
  }
  expect(used.size).toBeGreaterThan(15);
  expect(problems([...used].map((name) => `import type { ${name} } from "@dranz-oss/ui";\nexport type Mine = ${name};\n`))).toEqual([]);
}, 30_000);

it("names only parts and files that exist", () => {
  // Scripts of the kit, and what a sentence says a part is: "`Card` is the frame they share".
  for (const [, file] of README.matchAll(/node_modules\/@dranz-oss\/ui\/([\w./-]+)/g)) expect(existsSync(join(ROOT, file!)), file).toBe(true);
  expect([...README.matchAll(/^.*`([A-Z][A-Za-z]+)` is the /gm)].map((match) => match[1]!).filter((name) => !(name in kit))).toEqual([]);
  const tables = README.split("\n").filter((line) => line.startsWith("|")).join("\n");
  const named = [...tables.matchAll(/`([A-Z][A-Za-z]+)`/g)].map((match) => match[1]!).filter((name) => name !== "Terminal");
  expect(named.length).toBeGreaterThan(60);
  expect(named.filter((name) => !(name in kit))).toEqual([]);
});

/** The kit as the compiler reads it. */
const program = ts.createProgram([join(ROOT, "src/index.ts"), join(ROOT, "src/blocks/index.ts")], {
  target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX, strict: true, skipLibCheck: true, noEmit: true,
});

it("says which parts take no ref and no className", () => {
  const checker = program.getTypeChecker();
  const without = (prop: string, entry: string) => {
    const module = checker.getSymbolAtLocation(program.getSourceFile(join(ROOT, entry))!)!;
    return checker.getExportsOfModule(module).flatMap((exported) => {
      const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      if (!/^[A-Z][a-z]/.test(exported.name) || !(symbol.flags & ts.SymbolFlags.Value)) return [];
      const [call] = checker.getTypeOfSymbol(symbol).getCallSignatures();
      const [props] = call?.getParameters() ?? [];
      if (!props || !/Element|ReactNode/.test(checker.typeToString(call!.getReturnType()))) return [];
      return checker.getTypeOfSymbol(props).getProperty(prop) ? [] : [exported.name];
    });
  };
  // Two that are no parts but contexts.
  const parts = (names: string[]) => names.filter((name) => name !== "ShortcutKeys" && name !== "FileLinks").sort();
  const [line] = /^- Parts take `className` and `ref`\..*$/m.exec(README)!;
  const [noRef, noClass] = line.split("No `ref`:")[1]!.split("whole screens.") as [string, string];
  const named = (text: string) => [...text.matchAll(/`([A-Z][A-Za-z]+)`/g)].map((match) => match[1]!).sort();
  expect(parts(without("ref", "src/index.ts"))).toEqual(named(noRef));
  expect(parts(without("className", "src/index.ts"))).toEqual(named(noClass));
  expect(without("className", "src/blocks/index.ts")).toEqual([]);
}, 30_000);

it("has no comment that the compiler takes for a tag, which cuts off the rest of it in the table of props", () => {
  const cut: string[] = [];
  const own = program.getSourceFiles().filter((file) => file.fileName.startsWith(join(ROOT, "src")));
  expect(own.length).toBeGreaterThan(100);
  for (const source of own) {
    const visit = (node: ts.Node) => {
      for (const tag of ts.getJSDocTags(node)) cut.push(`${source.fileName.split("/").pop()}: @${tag.tagName.text}`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(cut).toEqual([]);
}, 30_000);
