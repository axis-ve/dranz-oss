import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "vite";
import { describe, expect, it } from "vitest";

/** Never written: the plugin below answers for it. */
const ENTRY = join(import.meta.dirname, "entry.js");

/** Bundles one import from the built package as an app would, and says what came with it. */
async function bundle(code: string) {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    root: join(import.meta.dirname, ".."),
    plugins: [{ name: "entry", enforce: "pre", resolveId: (id) => (id === ENTRY ? id : null), load: (id) => (id === ENTRY ? code : null) }],
    build: { write: false, minify: true, lib: { entry: ENTRY, formats: ["es"] }, rollupOptions: { external: [/^react($|\/)/, /^react-dom($|\/)/] } },
  });
  const chunks = (Array.isArray(result) ? result : [result]).flatMap((one) => ("output" in one ? one.output : [])).filter((file) => file.type === "chunk");
  const packages = new Set(chunks.flatMap((chunk) => Object.entries(chunk.modules)).filter(([, module]) => module.renderedLength > 0).map(([id]) => /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1]).filter((name) => name !== undefined));
  return { packages: [...packages].sort(), kb: gzipSync(chunks.map((chunk) => chunk.code).join("\n")).length / 1024 };
}
const pull = (names: string, from = "@dranz-oss/ui") => bundle(`import { ${names} } from "${from}"; console.log(${names});`);

describe("what an import brings with it", () => {
  it("keeps Button small", async () => {
    const { packages, kb } = await pull("Button");
    expect(packages).toEqual(["@radix-ui/react-compose-refs", "@radix-ui/react-slot", "@radix-ui/utils", "class-variance-authority", "clsx", "tailwind-merge"]);
    expect(kb).toBeLessThan(18);
  });

  it("gives a plain chat's composer no search, markdown or code colours", async () => {
    const { packages } = await pull("Composer");
    for (const heavy of ["cmdk", "highlight.js", "lowlight", "react-markdown", "react-virtuoso", "@tanstack/table-core", "diff"]) expect(packages).not.toContain(heavy);
  });

  it("brings tables only with the parts that are tables", async () => {
    expect((await pull("ApprovalChain, RunQueue, Card")).packages.filter((name) => name.startsWith("@tanstack"))).toEqual([]);
    expect((await pull("AuditLog")).packages).toContain("@tanstack/table-core");
  });
});
