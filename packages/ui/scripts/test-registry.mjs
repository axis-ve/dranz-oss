#!/usr/bin/env node
// Installs the registry with the real shadcn CLI into clean Vite + React 19 + Tailwind v4 projects,
// then runs strict tsc and a vite build in each. Needs the network.
//   node scripts/test-registry.mjs [--every] [--keep] [--cli version]
//   --every  also install each item alone (default: a few)
//   --keep   leave the projects on disk and print where
import { execFile } from "node:child_process";
import { constants, existsSync, rmSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildRegistry } from "./build-registry.mjs";

// "card" is here because it has the fewest packages: npm hoisting hides a missing one when another package brings it.
const SINGLES = ["card", "button", "composer", "ask-dock", "markdown", "thread-switcher", "thread-inbox", "highlight", "audit-log", "incident-room"];
const PARALLEL = 6;

const DEFAULT_ALIASES = { components: "@/components", ui: "@/components/ui", lib: "@/lib", utils: "@/lib/utils", hooks: "@/hooks" };
const OTHER_ALIASES = { components: "~/parts", ui: "~/parts/kit", lib: "~/shared", utils: "~/shared/utils", hooks: "~/shared/hooks" };

const FICLONE_FALLBACK_CODES = new Set(["EXDEV", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EINVAL"]);
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

const activeChildren = new Set();

function killChild(child, sig = "SIGTERM") {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform !== "win32") process.kill(-child.pid, sig);
    else child.kill(sig);
  } catch {
    try {
      child.kill(sig);
    } catch {}
  }
}

function execAsync(command, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      { ...opts, ...(process.platform !== "win32" ? { detached: true } : {}) },
      (error, stdout, stderr) => {
        activeChildren.delete(child);
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
        } else {
          resolve({ stdout, stderr });
        }
      },
    );
    activeChildren.add(child);
  });
}

async function copyDirFiclone(from, to, { signal } = {}) {
  signal?.throwIfAborted();
  await mkdir(to, { recursive: true });
  const entries = await readdir(from, { withFileTypes: true });
  for (const entry of entries) {
    signal?.throwIfAborted();
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) {
      await copyDirFiclone(src, dst, { signal });
    } else if (entry.isSymbolicLink()) {
      await symlink(await readlink(src), dst);
    } else if (entry.isFile()) {
      try {
        await copyFile(src, dst, constants.COPYFILE_FICLONE);
      } catch (error) {
        if (!FICLONE_FALLBACK_CODES.has(error?.code)) throw error;
        await copyFile(src, dst);
      }
    }
  }
}

/**
 * Clones a directory tree using copy-on-write reflinks whenever the OS supports them
 * (APFS `cp -cRP` on macOS, `cp --reflink=auto -a` on Linux), falling back to per-file
 * `COPYFILE_FICLONE` copies. Avoids Node's `fs.cp`, which silently ignores `COPYFILE_FICLONE`.
 */
export async function cloneDir(from, to, { signal } = {}) {
  signal?.throwIfAborted();
  const src = from.replace(/[/\\]+$/, "");
  const dst = to.replace(/[/\\]+$/, "");
  if (existsSync(dst)) await rm(dst, { recursive: true, force: true });
  await mkdir(dirname(dst), { recursive: true });

  if (process.platform === "darwin") {
    try {
      await execAsync("cp", ["-cRP", src, dst], { maxBuffer: 1e7, signal });
      return;
    } catch (error) {
      if (signal?.aborted) throw error;
      await rm(dst, { recursive: true, force: true });
      await copyDirFiclone(src, dst, { signal });
      return;
    }
  }

  if (process.platform === "linux") {
    try {
      await execAsync("cp", ["--reflink=auto", "-a", src, dst], { maxBuffer: 1e7, signal });
      return;
    } catch (error) {
      if (signal?.aborted) throw error;
      await rm(dst, { recursive: true, force: true });
      await copyDirFiclone(src, dst, { signal });
      return;
    }
  }

  await copyDirFiclone(src, dst, { signal });
}

const project = (aliases, registries = {}) => {
  const root = aliases.lib.split("/")[0];
  return {
    "package.json": {
      name: "consumer",
      private: true,
      type: "module",
      dependencies: { react: "^19.1.0", "react-dom": "^19.1.0" },
      devDependencies: {
        "@tailwindcss/vite": "^4.1.0",
        "@types/react": "^19.1.0",
        "@types/react-dom": "^19.1.0",
        "@vitejs/plugin-react": "^5.0.0",
        tailwindcss: "^4.1.0",
        typescript: "^5.9.0",
        vite: "^7.0.0",
      },
    },
    "components.json": {
      $schema: "https://ui.shadcn.com/schema.json",
      style: "new-york",
      rsc: false,
      tsx: true,
      tailwind: { config: "", css: "src/index.css", baseColor: "neutral", cssVariables: true },
      aliases,
      ...(Object.keys(registries).length > 0 ? { registries } : {}),
    },
    // The flags of Vite's own react-ts template.
    "tsconfig.json": {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        lib: ["ES2022", "DOM", "DOM.Iterable"],
        types: ["vite/client"],
        moduleResolution: "bundler",
        jsx: "react-jsx",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        verbatimModuleSyntax: true,
        erasableSyntaxOnly: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        noFallthroughCasesInSwitch: true,
        paths: { [`${root}/*`]: ["./src/*"] },
      },
      include: ["src"],
    },
    "vite.config.js": `import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default {
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "${root}": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { chunkSizeWarningLimit: 5000 },
};
`,
    "index.html": '<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>\n',
    "src/index.css": '@import "tailwindcss";\n',
    "src/main.tsx": "export {};\n",
  };
};

async function writeFiles(dir, files) {
  for (const [name, value] of Object.entries(files)) {
    const path = join(dir, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
  }
}

async function sourcesIn(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile() && /\.tsx?$/.test(e.name)).map((e) => join(e.parentPath, e.name));
}

/** Imports every installed file, so tsc and vite have to resolve all of them. */
async function writeEntry(dir) {
  const src = join(dir, "src");
  const files = (await sourcesIn(src)).filter((file) => file !== join(src, "main.tsx")).sort();
  const lines = files.map((file, i) => `import * as m${i} from "./${relative(src, file).replaceAll("\\", "/").replace(/\.tsx?$/, "")}";`);
  await writeFile(join(src, "main.tsx"), `import "./index.css";\n${lines.join("\n")}\nconsole.log(${files.map((_, i) => `m${i}`).join(", ")});\n`);
  return files;
}

const registryNames = (names) => names.map((name) => `@dranz/${name}`);
const depItemName = (ref) => (ref.startsWith("@") ? ref.split("/").slice(1).join("/") : ref.split("/").pop().replace(".json", ""));
const kitClasses = (text) => new Set([...text.matchAll(/\.(lit-[\w-]+)/g)].map((m) => m[1]));

async function main() {
  const { values: options } = parseArgs({
    options: { every: { type: "boolean" }, keep: { type: "boolean" }, cli: { type: "string", default: "latest" } },
  });

  const stop = new AbortController();
  const work = await mkdtemp(join(tmpdir(), "dranz-registry-"));
  let terminating = false;

  const cleanupSync = () => {
    for (const child of activeChildren) killChild(child, "SIGKILL");
    if (options.keep || !existsSync(work)) return;
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {}
  };

  const cleanupAsync = async () => {
    if (options.keep || !existsSync(work)) return;
    try {
      await rm(work, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
    } catch {
      try {
        rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {}
    }
  };

  async function sh(cwd, command, ...args) {
    try {
      return (
        await execAsync(command, args, {
          cwd,
          maxBuffer: 1e8,
          timeout: 240_000,
          signal: stop.signal,
          env: { ...process.env, CI: "1" },
        })
      ).stdout;
    } catch (error) {
      throw new Error(`${command === process.execPath ? "" : `${command} `}${args.join(" ").slice(0, 300)}\n${error.stdout ?? ""}${error.stderr ?? error.message}`);
    }
  }

  async function check(files, installed, dir) {
    await sh(dir, process.execPath, "node_modules/typescript/bin/tsc", "-p", ".");
    await sh(dir, process.execPath, "node_modules/vite/bin/vite.js", "build", "--logLevel", "warn");
    const assets = join(dir, "dist/assets");
    const cssFile = (await readdir(assets)).find((name) => name.endsWith(".css"));
    const css = await readFile(join(assets, cssFile), "utf8");
    const wanted = kitClasses(installed.map((name) => JSON.stringify(files.get(`${name}.json`).css ?? {})).join());
    const missing = [...wanted].filter((name) => !kitClasses(css).has(name));
    if (missing.length > 0) throw new Error(`The built CSS lacks ${missing.join(", ")}`);
    if (installed.includes("theme") && !css.includes("--primary:")) throw new Error("The built CSS lacks the theme's variables");
  }

  let files = new Map();
  const server = createServer((req, res) => {
    const file = files.get(req.url?.replace(/^\/r\//, "") ?? "");
    res.writeHead(file ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(file ?? { error: "not found" }));
  });

  const onSignal = (sig) => {
    if (terminating) return;
    terminating = true;
    const children = [...activeChildren];
    for (const child of children) killChild(child, "SIGTERM");
    stop.abort(new Error(`Interrupted by ${sig}`));
    server.close();
    const waitForChildren = Promise.all(
      children.map(
        (child) =>
          new Promise((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
            const killTimer = setTimeout(() => killChild(child, "SIGKILL"), 400);
            const giveUp = setTimeout(resolve, 1000);
            child.once("close", () => {
              clearTimeout(killTimer);
              clearTimeout(giveUp);
              resolve();
            });
          }),
      ),
    );
    void waitForChildren.then(() => cleanupAsync()).finally(() => {
      cleanupSync();
      process.exit(128 + (SIGNALS[sig] ?? 1));
    });
  };

  for (const sig of Object.keys(SIGNALS)) process.on(sig, onSignal);
  process.on("exit", cleanupSync);

  const failures = [];
  async function step(label, job) {
    const start = Date.now();
    try {
      await job();
      console.log(`ok    ${label}  ${((Date.now() - start) / 1000).toFixed(1)}s`);
    } catch (error) {
      if (stop.signal.aborted) return;
      failures.push(label);
      console.error(`FAIL  ${label}\n${error.message}\n`);
    }
  }

  try {
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const baseUrl = `http://127.0.0.1:${server.address().port}/r`;
    const registries = { "@dranz": `${baseUrl}/{name}.json` };
    files = buildRegistry();
    const names = files.get("registry.json").items.map((item) => item.name);

    const closureOf = (name, seen = new Set()) => {
      if (seen.has(name)) return seen;
      seen.add(name);
      for (const ref of files.get(`${name}.json`).registryDependencies ?? []) closureOf(depItemName(ref), seen);
      return seen;
    };

    const cliDir = join(work, "cli");
    const base = join(work, "base");
    await writeFiles(cliDir, { "package.json": { name: "cli", private: true } });
    await writeFiles(base, project(DEFAULT_ALIASES, registries));
    await Promise.all([
      sh(cliDir, "npm", "install", "--no-audit", "--no-fund", `shadcn@${options.cli}`),
      sh(base, "npm", "install", "--no-audit", "--no-fund"),
    ]);
    const cli = join(cliDir, "node_modules/shadcn/dist/index.js");
    console.log(`shadcn ${JSON.parse(await readFile(join(cliDir, "node_modules/shadcn/package.json"), "utf8")).version}, ${names.length} items`);

    // Each project gets its own copy of node_modules, so a package an item forgot to declare is really missing.
    const consumer = async (folder, overrides = {}) => {
      const dir = join(work, folder);
      await cloneDir(base, dir, { signal: stop.signal });
      await writeFiles(dir, overrides);
      return dir;
    };
    const add = (dir, items) => sh(dir, process.execPath, cli, "add", "--yes", ...items);

    const install = (label, folder, items) => () =>
      step(label, async () => {
        const dir = await consumer(folder);
        await add(dir, registryNames(items));
        const written = await writeEntry(dir);
        const installed = [...new Set(items.flatMap((name) => [...closureOf(name)]))];
        const expected = installed.reduce((sum, name) => sum + (files.get(`${name}.json`).files?.length ?? 0), 0);
        if (written.length !== expected) throw new Error(`Expected ${expected} files, found ${written.length}`);
        await check(files, installed, dir);
      });

    // A project with its own aliases, colors and button, using the registry as a namespace.
    const existing = () =>
      step("existing project: other aliases, own theme and button", async () => {
        const own = {
          "src/parts/kit/button.tsx": "export const Button = () => null;\n",
          "src/index.css": '@import "tailwindcss";\n\n:root {\n  --primary: rebeccapurple;\n}\n',
        };
        const config = project(OTHER_ALIASES, registries);
        const dir = await consumer("existing", {
          ...own,
          "tsconfig.json": config["tsconfig.json"],
          "vite.config.js": config["vite.config.js"],
          "components.json": config["components.json"],
        });
        await add(dir, ["@dranz/composer", "@dranz/diff-view", "@dranz/dialog", "@dranz/spend-and-usage"]);
        const written = await writeEntry(dir);
        const stray = written.filter((file) => !/src\/(parts|parts\/kit|shared)\/dranz\/|parts\/kit\/button\.tsx$/.test(file.replaceAll("\\", "/")));
        if (stray.length > 0) throw new Error(`Files outside the project's aliases: ${stray.join(", ")}`);
        if ((await readFile(join(dir, "src/parts/kit/button.tsx"), "utf8")) !== own["src/parts/kit/button.tsx"]) throw new Error("The project's button.tsx was changed");
        const css = await readFile(join(dir, "src/index.css"), "utf8");
        const root = css.match(/:root\s*\{[^}]*\}/)[0];
        if (!root.includes("--primary: rebeccapurple") || root.match(/--primary:/g).length !== 1) throw new Error("The project's --primary was changed");
        await check(files, ["composer", "diff-view", "dialog", "spend-and-usage"].flatMap((name) => [...closureOf(name)]), dir);
      });

    const jobs = [
      install("all items in one project", "all", names),
      existing,
      ...(options.every ? names.filter((name) => files.get(`${name}.json`).files) : SINGLES).map((name) => install(`${name} alone`, `one-${name}`, [name])),
    ];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (jobs.length > 0 && !stop.signal.aborted) await jobs.shift()();
      }),
    );
  } catch (error) {
    if (terminating || stop.signal.aborted) return;
    throw error;
  } finally {
    if (!terminating) {
      for (const sig of Object.keys(SIGNALS)) process.off(sig, onSignal);
      process.off("exit", cleanupSync);
      server.close();
      if (options.keep) console.log(`Projects kept in ${work}`);
      else await cleanupAsync();
    }
  }

  if (terminating) return;
  if (failures.length > 0) {
    console.error(`${failures.length} failed: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("Registry test passed.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
