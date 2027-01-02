import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { create, nextSteps, packageName, providersFor, TEMPLATES, type Template } from "../src/create.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const CLI = path.join(ROOT, "packages/create-dranz/dist/index.js");
let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "create-dranz-"));
});
const read = (...parts: string[]) => fs.readFileSync(path.join(folder, ...parts), "utf8");
const run = (...args: string[]) => {
  // On Windows vitest hands on every name in capitals too, and the first of the two would count.
  const others = Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "npm_config_user_agent");
  const env = { ...Object.fromEntries(others), npm_config_user_agent: "npm/11.0.0" };
  try {
    return { code: 0, text: execFileSync("node", [CLI, ...args], { cwd: folder, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (err) {
    const { status, stdout } = err as { status: number; stdout: string };
    return { code: status, text: stdout };
  }
};

describe("create", () => {
  it.each(Object.keys(TEMPLATES) as Template[])("copies %s as it stands in examples/", (template) => {
    create({ directory: path.join(folder, "app"), template });
    for (const file of ["server.ts", "index.html", "src/App.tsx", "src/main.tsx", "src/styles.css", ".gitignore"]) {
      expect(read("app", file)).toBe(fs.readFileSync(path.join(ROOT, "examples", template, file), "utf8"));
    }
    // Without it a Mac with a mouse, and Windows, draw a wide light grey bar over a dark page.
    expect(read("app", "index.html")).toMatch(/<html[^>]* data-scrollbars="lit"/);
    const pkg = JSON.parse(read("app", "package.json"));
    expect(pkg.name).toBe("app");
    expect(pkg.dependencies.dranz).toMatch(/^\^\d/);
    expect(JSON.stringify(pkg)).not.toContain("@dranz-oss/");
    expect(JSON.stringify(pkg)).not.toContain("workspace:");
    expect(fs.existsSync(path.join(folder, "app/.git"))).toBe(true);
  });

  it.each(Object.keys(TEMPLATES) as Template[])("changes the provider of %s on its one line", (template) => {
    for (const provider of providersFor(template)) {
      const app = `${template}-${provider}`;
      const { env } = create({ directory: path.join(folder, app), template, providers: [provider], git: false });
      const text = read(app, "server.ts");
      expect(text.match(/providers:/g)).toHaveLength(1);
      if (provider === "openai-compatible") {
        expect(env).toEqual(["OPENAI_BASE_URL", "OPENAI_API_KEY"]);
        expect(text).toContain("baseUrl: process.env.OPENAI_BASE_URL!");
        expect(read(app, ".env.example")).toBe("OPENAI_BASE_URL=\nOPENAI_API_KEY=\n");
        expect(JSON.parse(read(app, "package.json")).scripts.start).toBe("node --env-file-if-exists=.env server.ts");
        expect(read(app, "try.ts").includes("write_file")).toBe(!["chat", "records"].includes(template));
        expect(JSON.parse(read(app, "package.json")).scripts.check).toContain("node check.ts");
        expect(read(app, "check.ts")).toContain("await app.done();");
      } else if (provider === "venice") {
        expect(env).toEqual(["VENICE_API_KEY"]);
        expect(text).toContain('  providers: ["venice"],\n');
        expect(read(app, ".env.example")).toBe("VENICE_API_KEY=\n");
        expect(JSON.parse(read(app, "package.json")).scripts.start).toBe("node --env-file-if-exists=.env server.ts");
      } else {
        expect(text).toContain(`  providers: ["${provider}"],\n`);
      }
    }
  });

  it("takes dranz from a version, a single tarball, or a folder of tarballs", () => {
    create({ directory: path.join(folder, "a"), template: "chat", packages: "next", git: false });
    expect(JSON.parse(read("a", "package.json")).dependencies.dranz).toBe("next");

    const packs = path.join(folder, "packs");
    fs.mkdirSync(packs);
    const tarball = path.join(packs, "dranz-0.2.2.tgz");
    fs.writeFileSync(tarball, "");
    create({ directory: path.join(folder, "b"), template: "chat", packages: packs, git: false });
    expect(JSON.parse(read("b", "package.json")).dependencies.dranz).toBe(`file:${tarball}`);

    create({ directory: path.join(folder, "c"), template: "chat", packages: tarball, git: false });
    expect(JSON.parse(read("c", "package.json")).dependencies.dranz).toBe(`file:${tarball}`);

    // Beside the app's own files, it is named from there.
    fs.mkdirSync(path.join(folder, "d/kit"), { recursive: true });
    fs.writeFileSync(path.join(folder, "d/kit/dranz.tgz"), "");
    create({ directory: path.join(folder, "d"), template: "chat", packages: path.join(folder, "d/kit/dranz.tgz"), git: false });
    expect(JSON.parse(read("d", "package.json")).dependencies.dranz).toBe("file:./kit/dranz.tgz");
  });

  it("makes a package name from any folder name", () => {
    expect(packageName("/x/My App!")).toBe("my-app");
    expect(packageName("/x/__")).toBe("my-agent");
  });
});

describe("the command", () => {
  it("gives next steps that the terminal of the system takes", () => {
    expect(nextSteps("my-app", "pnpm", "darwin")).toEqual(["cd my-app && pnpm install", "pnpm run dev"]);
    // The PowerShell that comes with Windows stops at `&&`.
    expect(nextSteps("my-app", "npm", "win32")).toEqual(["cd my-app", "npm install", "npm run dev"]);
    expect(nextSteps("my first app", "npm", "win32")[0]).toBe('cd "my first app"');
  });

  it("runs without questions and says what to do next", () => {
    const { code, text } = run("my-app", "--template", "coding-agent", "--provider", "codex", "--yes");
    expect(code).toBe(0);
    for (const line of nextSteps("my-app", "npm")) expect(text).toContain(line);
    expect(read("my-app", "server.ts")).toContain('providers: ["codex"]');
  });

  it("scaffolds Local + Venice with OllamaAdapter, VeniceAdapter, 3-mode toggle, and VENICE_API_KEY env", () => {
    const { code, text } = run("hybrid-app", "--template", "local-venice", "--yes");
    expect(code).toBe(0);
    expect(text).toContain("VENICE_API_KEY");
    expect(read("hybrid-app", "server.ts")).toContain("OllamaAdapter");
    expect(read("hybrid-app", "server.ts")).toContain("VeniceAdapter");
    expect(read("hybrid-app", "src/App.tsx")).toContain("local_only");
    expect(read("hybrid-app", "src/App.tsx")).toContain("local_first");
    expect(read("hybrid-app", "src/App.tsx")).toContain("venice_only");
    expect(read("hybrid-app", ".env.example")).toBe("VENICE_API_KEY=\n");
  });

  it("explains what is wrong and creates nothing", () => {
    expect(run("a", "--template", "nope", "--yes")).toMatchObject({ code: 1, text: expect.stringContaining('There is no template "nope"') });
    expect(run("a", "--template", "chat", "--provider", "antigravity").text).toContain("There is no provider for chat");
    expect(run("a").text).toContain("Nobody is here to answer questions");
    expect(fs.readdirSync(folder)).toEqual([]);
    fs.writeFileSync(path.join(folder, "package.json"), "mine");
    expect(run(".", "--yes").text).toContain("already has package.json");
    expect(fs.readFileSync(path.join(folder, "package.json"), "utf8")).toBe("mine");
  });

  it("starts beside notes that are there already, and leaves a page for coding agents", () => {
    fs.writeFileSync(path.join(folder, "NOTES.md"), "mine");
    expect(run(".", "--template", "chat", "--provider", "ollama").code).toBe(0);
    expect(fs.readFileSync(path.join(folder, "NOTES.md"), "utf8")).toBe("mine");
    expect(fs.readFileSync(path.join(folder, "AGENTS.md"), "utf8")).toContain("node_modules/dranz/AGENTS.md");
  });
});

it("sends a coding agent to one page, which the package has", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "pages-"));
  create({ directory: folder, template: "chat", git: false });
  const named = [...fs.readFileSync(path.join(folder, "AGENTS.md"), "utf8").matchAll(/`node_modules\/dranz\/(\S+\.md)`/g)].map((m) => m[1]!);
  expect(named).toEqual(["AGENTS.md"]);
  expect(fs.existsSync(path.join(import.meta.dirname, "../../dranz", named[0]!))).toBe(true);
  fs.rmSync(folder, { recursive: true });
});
