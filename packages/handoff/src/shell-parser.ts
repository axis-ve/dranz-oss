import zlib from "node:zlib";
import { Language, Parser, type Tree } from "./vendor/web-tree-sitter.js";
import { GRAMMAR, RUNTIME } from "./parser-files.js";

/** The parts of it used here. Node has it, its types do not. */
declare const WebAssembly: { Module: new (bytes: Uint8Array) => object; Instance: new (module: object, imports: object) => object };

const unpack = ({ brotli }: { brotli: string }) => new WebAssembly.Module(new Uint8Array(zlib.brotliDecompressSync(Buffer.from(brotli, "base64"))));

let parser: Parser | undefined;

async function start(): Promise<boolean> {
  const runtime = unpack(RUNTIME);
  await Parser.init({
    instantiateWasm: (imports: object, done: (instance: object, module: object) => void) =>
      done(new WebAssembly.Instance(runtime, imports), runtime),
  });
  const ready = new Parser();
  ready.setLanguage(Language.loadSync(unpack(GRAMMAR)));
  parser = ready;
  return true;
}

/**
 * Resolves once commands can be read, a moment after this package loads, or with false when they never can. Until then
 * the gate asks about every command, and with Full access about those that delete. Nothing waits for it while loading: `require()` and CommonJS bundles could not.
 */
export const gateReady: Promise<boolean> = start().catch((err: unknown) => {
  console.warn("The gate cannot read commands, so it will ask about every one.", err);
  return false;
});

/** @internal */
export const canReadCommands = (): boolean => parser !== undefined;

/**
 * Gives the syntax tree of a shell command to `read`. Throws when there is none, and then the gate asks.
 * @internal
 */
export function withTree<T>(source: string, read: (tree: Tree) => T): T {
  const tree = parser?.parse(source);
  if (!tree) throw new Error("The command reader did not start.");
  try {
    return read(tree);
  } finally {
    tree.delete();
  }
}
