// Reads the kit's sources with the TypeScript compiler, so every registry item's
// files, npm packages and siblings come from its real imports.
import { basename, join, posix, relative } from "node:path";
import { readFileSync } from "node:fs";
import ts from "typescript";

/** Sub-folder inside the consumer's ui and lib folders. */
export const FOLDER = "dranz";

const FOLDERS = { "src/components/": "ui", "src/lib/": "lib", "src/blocks/": "block" };
/** How a project imports each kind, before the CLI puts in the project's own aliases. */
const IMPORTS = { ui: "components/ui", lib: "lib", block: "components" };

const kebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

function applyEdits(text, edits) {
  return edits
    .sort((a, b) => b.start - a.start)
    .reduce((out, { start, end, value }) => out.slice(0, start) + value + out.slice(end), text);
}

function isModuleSpecifier(node) {
  const { parent } = node;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
    (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword)
  );
}

function importsOnlyTypes(node) {
  if (ts.isLiteralTypeNode(node.parent)) return true;
  const clause = ts.isImportDeclaration(node.parent) ? node.parent.importClause : undefined;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const named = clause.namedBindings;
  return !clause.name && !!named && ts.isNamedImports(named) && named.elements.every((el) => el.isTypeOnly);
}

const packageOf = (specifier) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

/** Writes out the named exports of a module as plain types, with everything they refer to. */
function printTypes(checker, moduleSymbol, names) {
  const exported = new Map(checker.getExportsOfModule(moduleSymbol).map((symbol) => [symbol.name, symbol]));
  const printed = new Map();
  const queue = [...names];
  const printer = ts.createPrinter();
  const flags = ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias | ts.NodeBuilderFlags.MultilineObjectLiterals;
  while (queue.length > 0) {
    const name = queue.shift();
    if (printed.has(name)) continue;
    const symbol = exported.get(name);
    if (!symbol) throw new Error(`Type ${name} is not exported by ${moduleSymbol.name}`);
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = target.declarations.find(ts.isInterfaceDeclaration);
    const text = declaration
      ? declaration.getText().replace(/^(export )?(declare )?/, "export ")
      : `export type ${name} = ${printer.printNode(
          ts.EmitHint.Unspecified,
          checker.typeToTypeNode(checker.getDeclaredTypeOfSymbol(target), undefined, flags),
          target.declarations[0].getSourceFile(),
        )};`;
    printed.set(name, text);
    const visit = (node) => {
      if (ts.isTypeReferenceNode(node) && exported.has(node.typeName.getText())) queue.push(node.typeName.getText());
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile("types.ts", text, ts.ScriptTarget.Latest, true));
  }
  return [...printed.keys()].sort().map((name) => printed.get(name)).join("\n\n");
}

/**
 * One item per file in src/components, src/lib and src/blocks. A block's `<name>-sample.ts` ships
 * inside the block's own item, as its second file. So does a component's `<Name>.<part>.tsx`.
 * `renameTokens` maps text in string literals (used to resolve token aliases).
 */
export function readItems(pkgRoot, { renameTokens }) {
  const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
  const { config } = ts.readConfigFile(join(pkgRoot, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, pkgRoot);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const checker = program.getTypeChecker();

  const items = new Map();
  const itemOfFile = new Map();
  for (const fileName of [...parsed.fileNames].sort()) {
    const path = relative(pkgRoot, fileName).replaceAll("\\", "/");
    const kind = FOLDERS[Object.keys(FOLDERS).find((folder) => path.startsWith(folder))];
    if (!kind || path === "src/blocks/index.ts") continue;
    const name = kebab(basename(path).replace(/\.tsx?$/, ""));
    if (items.has(name)) throw new Error(`${path} and ${items.get(name).path} would both be the registry item "${name}"`);
    const item = { name, kind, path, file: name + path.match(/\.tsx?$/)[0], npm: new Set(), siblings: new Set(), literals: [] };
    items.set(name, item);
    itemOfFile.set(fileName, item);
  }

  const importPath = (item) => `@/${IMPORTS[item.kind]}/${FOLDER}/${item.name}`;
  const borrowed = new Map(); // unpublished package -> { item, moduleSymbol, names }

  function borrowTypes(specifier, node, from) {
    if (!importsOnlyTypes(node) || !ts.isImportDeclaration(node.parent)) {
      throw new Error(`${from.path} imports a value from ${specifier}, which is not on npm. Import only types from it, or move the code to src/lib.`);
    }
    const name = `${basename(specifier)}-types`;
    if (!borrowed.has(specifier)) {
      const moduleSymbol = checker.getSymbolAtLocation(node);
      if (!moduleSymbol) throw new Error(`Cannot resolve ${specifier}. Build it before the registry.`);
      const item = { name, kind: "lib", path: `src/lib/${name}.ts`, file: `${name}.ts`, npm: new Set(), siblings: new Set(), literals: [] };
      borrowed.set(specifier, { item, moduleSymbol, names: new Set() });
    }
    const entry = borrowed.get(specifier);
    for (const el of node.parent.importClause.namedBindings.elements) entry.names.add((el.propertyName ?? el.name).text);
    return entry.item;
  }

  for (const [fileName, item] of itemOfFile) {
    const source = program.getSourceFile(fileName);
    const edits = [];

    const onImport = (node) => {
      const specifier = node.text;
      let sibling;
      if (specifier.startsWith(".")) {
        // TypeScript keys parsed.fileNames with forward slashes on Windows too.
        const base = posix.join(posix.dirname(fileName), specifier).replace(/\.js$/, "");
        sibling = itemOfFile.get(`${base}.ts`) ?? itemOfFile.get(`${base}.tsx`);
        if (!sibling) throw new Error(`${item.path} imports ${specifier}, which is not in src/components, src/lib or src/blocks`);
      } else {
        const name = packageOf(specifier);
        // Every React project has the required peers. An optional one is something the item has to bring along.
        if (name in pkg.peerDependencies && !pkg.peerDependenciesMeta[name]?.optional) return;
        const range = pkg.dependencies[name] ?? pkg.peerDependencies[name];
        if (!range) throw new Error(`${item.path} imports ${name}, which is not in package.json dependencies`);
        if (!range.startsWith("workspace:")) {
          item.npm.add(`${name}@${range}`);
          return;
        }
        sibling = borrowTypes(specifier, node, item);
      }
      item.siblings.add(sibling.name);
      edits.push({ start: node.getStart(source), end: node.end, value: JSON.stringify(importPath(sibling)) });
    };

    const visit = (node) => {
      if (ts.isStringLiteral(node) && isModuleSpecifier(node)) onImport(node);
      else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
        const start = node.getStart(source);
        const raw = source.text.slice(start, node.end);
        const value = renameTokens(raw);
        if (value !== raw) edits.push({ start, end: node.end, value });
        item.literals.push({ text: renameTokens(node.text), open: ts.isTemplateHead(node) || ts.isTemplateMiddle(node) });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);

    item.content = applyEdits(source.text, edits);
  }

  for (const sample of [...items.values()].filter((i) => i.kind === "block" && i.name.endsWith("-sample"))) {
    const block = items.get(sample.name.replace(/-sample$/, ""));
    if (!block) throw new Error(`${sample.path} has no block beside it`);
    for (const name of sample.npm) block.npm.add(name);
    for (const name of sample.siblings) block.siblings.add(name);
    block.siblings.delete(block.name);
    block.siblings.delete(sample.name);
    block.literals.push(...sample.literals);
    block.extra = [sample];
    items.delete(sample.name);
  }

  // `ModelPicker.list.tsx` is a part of ModelPicker, not a component of its own.
  const ownerOf = (name) => name.split(".")[0];
  for (const part of [...items.values()].filter((i) => i.name.includes("."))) {
    const owner = items.get(ownerOf(part.name));
    if (!owner) throw new Error(`${part.path} has no component beside it`);
    for (const name of part.npm) owner.npm.add(name);
    for (const name of part.siblings) owner.siblings.add(name);
    owner.literals.push(...part.literals);
    owner.extra = [...(owner.extra ?? []), part];
    items.delete(part.name);
  }
  for (const item of items.values()) item.siblings = new Set([...item.siblings].map(ownerOf).filter((name) => name !== item.name));

  for (const [specifier, { item, moduleSymbol, names }] of borrowed) {
    item.content = `// Generated from the types of ${specifier}.\n\n${printTypes(checker, moduleSymbol, names)}\n`;
    items.set(item.name, item);
  }
  return items;
}
