import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync, mkdirSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRegistry } from "../scripts/build-registry.mjs";
import { readTheme, splitStyles } from "../scripts/registry-css.mjs";
import { cloneDir } from "../scripts/test-registry.mjs";

const files = buildRegistry() as Map<string, any>;
const items = [...files].filter(([name]) => !["index.json", "registry.json"].includes(name)).map(([, item]) => item);

const item = (name: string, classes: string, siblings: string[] = []) => ({
  name,
  path: `${name}.tsx`,
  npm: new Set<string>(),
  siblings: new Set(siblings),
  literals: [{ text: classes, open: classes.endsWith("-") }],
});
const split = (css: string, ...list: ReturnType<typeof item>[]) =>
  splitStyles(css, new Map(list.map((i) => [i.name, i])), { themeName: "theme", renameTokens: (text: string) => text });

describe("registry", () => {
it("installs what the terminal needs", () => {
  const item = JSON.parse(readFileSync(new URL("../registry/terminal.json", import.meta.url), "utf8")) as { dependencies: string[] };
  expect(item.dependencies.map((name) => name.replace(/(.)@.*/, "$1")).sort()).toEqual(["@xterm/addon-fit", "@xterm/xterm"]);
});

  it("has one item per component, with its parts inside it", () => {
    const components = readdirSync(join(import.meta.dirname, "../src/components")).filter((file) => file.split(".").length === 2);
    expect(items.filter((i) => i.type === "registry:ui")).toHaveLength(components.length);
  });

  it("ships each block with its sample data, into the project's components folder", () => {
    const blocks = items.filter((i) => i.type === "registry:block");
    expect(blocks.map((b) => b.name)).toEqual(["compliance-review", "incident-room", "spend-and-usage"]);
    for (const block of blocks) {
      expect(block.files.map((f: { type: string; target: string }) => [f.type, f.target])).toEqual([
        ["registry:component", `@components/dranz/${block.name}.tsx`],
        ["registry:component", `@components/dranz/${block.name}-sample.ts`],
      ]);
      expect(block.registryDependencies[0]).toBe("@dranz/theme");
      expect(block.registryDependencies.join()).not.toContain(block.name);
    }
  });

  it("points only at its own @dranz/ items and at published packages", () => {
    for (const { name, registryDependencies = [], dependencies = [], files: own = [] } of items) {
      for (const dep of registryDependencies) {
        expect(dep, `${name} -> ${dep}`).toMatch(/^@dranz\/[a-z0-9-]+$/);
        expect(files.has(`${dep.slice("@dranz/".length)}.json`), `${name} -> ${dep}`).toBe(true);
      }
      for (const dep of dependencies) expect(dep, name).toMatch(/^(?!@dranz-oss\/).+@[\^~]?\d/);
      for (const file of own) expect(file.content, name).not.toMatch(/from "\.|from "@dranz-oss\//);
    }
  });

  it("keeps the committed files in step with src", () => {
    const committed = JSON.parse(readFileSync(join(import.meta.dirname, "../registry/registry.json"), "utf8"));
    expect(committed.items.map((i: { name: string }) => i.name)).toEqual(items.map((i) => i.name));
    for (const [name, value] of buildRegistry()) {
      expect(JSON.parse(readFileSync(join(import.meta.dirname, "../registry", name), "utf8")), `${name}: run pnpm registry`).toEqual(value);
    }
  });

  it("keeps composer, app-shell, and report-card decoupled from unrelated heavy trees", () => {
    const byName = new Map(items.map((entry) => [entry.name as string, entry]));
    const walk = (name: string, seen = new Set<string>(), npm = new Set<string>()) => {
      if (seen.has(name)) return { seen, npm };
      seen.add(name);
      const entry = byName.get(name);
      if (!entry) return { seen, npm };
      for (const dep of entry.dependencies ?? []) npm.add(String(dep).replace(/(.)@.*/, "$1"));
      for (const reg of entry.registryDependencies ?? []) walk(String(reg).replace(/^@dranz\//, ""), seen, npm);
      return { seen, npm };
    };

    const composer = walk("composer");
    expect(composer.seen.has("agent-count")).toBe(true);
    for (const unwanted of ["swarm", "markdown", "code-block", "highlight", "highlighter", "activity-trace", "pixel-canvas"]) {
      expect(composer.seen.has(unwanted), `composer should not pull @dranz/${unwanted}`).toBe(false);
    }
    for (const unwantedPkg of ["highlight.js", "lowlight", "react-markdown", "remark-gfm", "remark-breaks", "hast-util-to-jsx-runtime"]) {
      expect(composer.npm.has(unwantedPkg), `composer should not pull npm package ${unwantedPkg}`).toBe(false);
    }

    for (const consumer of ["app-shell", "report-card"]) {
      const result = walk(consumer);
      expect(result.seen.has("companion-portrait"), `${consumer} should pull companion-portrait`).toBe(true);
      for (const unwanted of ["companion", "account-panel", "meter"]) {
        expect(result.seen.has(unwanted), `${consumer} should not pull @dranz/${unwanted}`).toBe(false);
      }
    }
  });

  it("gives every registry item a real description without fallback boilerplate", () => {
    const fallback = items.filter((entry) => /from dranz\/ui\.$/.test(String(entry.description ?? ""))).map((entry) => entry.name);
    expect(fallback).toEqual([]);
  });
});

describe("registry styles", () => {
  it("gives a rule to the item that uses it, and shared rules to the theme", () => {
    const out = split(
      ".lit-a { color: red } .lit-a .lit-b { top: 0 } .lit-shared { left: 0 } .lit-unused { right: 0 } pre { margin: 0 }",
      item("a", "lit-a lit-shared", ["b"]),
      item("b", "lit-b"),
      item("c", "lit-shared"),
    );
    expect(Object.fromEntries(out)).toEqual({
      a: { ".lit-a": { color: "red" }, ".lit-a .lit-b": { top: "0" } },
      theme: { ".lit-shared": { left: "0" } },
    });
  });

  it("splits :is() lists and stops motion only for its own rules", () => {
    const out = split(":is(.lit-a, .lit-b):hover { animation: lit-x 1s } @keyframes lit-x { to { top: 0 } }", item("a", "lit-a"), item("b", "p-2"));
    expect(out.get("a")).toEqual({
      "@keyframes lit-x": { to: { top: "0" } },
      ":is(.lit-a):hover": { animation: "lit-x 1s" },
      "@media (prefers-reduced-motion: reduce)": { ":is(.lit-a):hover": { transition: "none !important", animation: "none !important" } },
    });
    expect(out.has("b")).toBe(false);
  });

  it("fails when a used class has rules no item can ship", () => {
    expect(() => split(".lit-a.lit-b { top: 0 }", item("a", "lit-a"), item("b", "lit-b"))).toThrow(/\.lit-a\.lit-b/);
    expect(() => split(".lit-row-one { top: 0 }", item("a", "lit-row-"))).toThrow(/full class names/);
  });

  it("ships the scrollbars, which wait for the app's attribute, and no other global rule", () => {
    const css = '[data-scrollbars="lit"] ::-webkit-scrollbar { width: 1px } ::selection { color: red }';
    expect(JSON.stringify([...split(css, item("a", "lit-a"))])).toBe(JSON.stringify([["theme", { '[data-scrollbars="lit"] ::-webkit-scrollbar': { width: "1px" } }]]));
  });

  it("resolves token aliases and leaves fonts and radius to the project", () => {
    const { cssVars, renameTokens } = readTheme(
      ':where(:root[data-theme="night"]) { --radius: 0px; --font-sans: X } [data-theme="light"] { --foreground: #000 } [data-theme="dark"] { --foreground: #fff; --ink: var(--foreground); --pace: 1ms }',
      "@theme inline { --color-foreground: var(--ink); --radius-sm: 0px }",
    );
    expect(cssVars).toEqual({
      theme: { "color-foreground": "var(--foreground)", pace: "1ms" },
      light: { foreground: "#000" },
      dark: { foreground: "#fff" },
    });
    expect(renameTokens("var(--ink) var(--ink-2)")).toBe("var(--foreground) var(--ink-2)");
  });

  it("ships the heights and the shape every component reads, and leaves the radius to the project", () => {
    const { css } = readTheme(
      ':root { --control: 32px; --control-compact: 28px; --radius: 0px } @media (pointer: coarse) { :root { --control: 40px; --control-compact: 36px } } .dark, [data-theme="dark"] { --foreground: #fff } :root, [data-theme="light"] { --foreground: #000 }',
      "",
    );
    expect(css["@layer base"]).toEqual({
      ":root": { "--control": "32px", "--control-compact": "28px" },
      "@media (pointer: coarse)": { ":root": { "--control": "40px", "--control-compact": "36px" } },
    });

    const theme = files.get("theme.json") as { css: Record<string, Record<string, Record<string, unknown>>> };
    expect(theme.css["@layer base"]?.[":root"]).toMatchObject({ "--control": "32px", "--control-compact": "28px" });
    expect(theme.css["@layer base"]?.["@media (pointer: coarse)"]).toEqual({
      ":root": { "--control": "40px", "--control-compact": "36px" },
    });
  });

  it("gives a value for every variable a component reads", () => {
    const files = buildRegistry();
    const { cssVars, css } = files.get("theme.json") as unknown as { cssVars: Record<string, Record<string, string>>; css: Record<string, unknown> };
    const known = new Set([...Object.keys({ ...cssVars.theme, ...cssVars.light }).map((name) => `--${name}`), ...(JSON.stringify(css).match(/--[\w-]+(?=":)/g) ?? [])]);
    const used = new Set<string>();
    for (const [name, item] of files) {
      if (name === "theme.json" || name === "classic.json") continue;
      // A variable the component sets itself is written as a string key or an arbitrary property.
      for (const { content = "" } of (item as { files?: Array<{ content?: string }> }).files ?? []) {
        for (const [, variable] of content.matchAll(/-\((--[\w-]+)\)/g)) if (!content.includes(`"${variable}"`) && !content.includes(`${variable}:`)) used.add(variable!);
      }
    }
    expect([...used].filter((name) => !known.has(name) && !name.startsWith("--radix-") && !name.startsWith("--font-"))).toEqual([]);
  });

  it("clones a directory tree verbatim (preserving symlinks without nesting)", async () => {
    const root = mkdtempSync(join(tmpdir(), "dranz-clone-test-"));
    try {
      const src = join(root, "base");
      const dst = join(root, "copy");
      mkdirSync(join(src, "nested"), { recursive: true });
      writeFileSync(join(src, "hello.txt"), "world\n");
      writeFileSync(join(src, "nested", "a.txt"), "nested-content");
      symlinkSync("../hello.txt", join(src, "nested", "link.txt"));

      await cloneDir(`${src}/`, dst);

      expect(readFileSync(join(dst, "hello.txt"), "utf8")).toBe("world\n");
      expect(readFileSync(join(dst, "nested", "a.txt"), "utf8")).toBe("nested-content");
      expect(lstatSync(join(dst, "nested", "link.txt")).isSymbolicLink()).toBe(true);
      // Windows keeps the target of a link with its own slashes.
      expect(readlinkSync(join(dst, "nested", "link.txt")).replaceAll("\\", "/")).toBe("../hello.txt");
      expect(readdirSync(dst).sort()).toEqual(["hello.txt", "nested"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
