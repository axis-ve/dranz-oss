import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { lookCss } from "./look.js";

export const TEMPLATES = {
  chat: "Chat only. It cannot read files or run commands.",
  records: "No chat: your own data on a page, and a model that works on it.",
  "coding-agent": "One agent that works in one folder and asks before it changes anything.",
  team: "A coding agent that can split a job between several, and shows their work being joined.",
  "local-venice": "Local + Venice: start on this computer, offer Venice when needed, confirm before leaving.",
  workbench: "Several providers, threads, handoff, command palette and settings.",
} as const;
export type Template = keyof typeof TEMPLATES;

/** These have no files and no commands. */
const WITHOUT_TOOLS = new Set<Template>(["chat", "records"]);

export const TEMPLATE_LABELS: Record<Template, string> = {
  chat: "Chat",
  records: "Your own data",
  "coding-agent": "Coding agent",
  team: "Team of agents",
  "local-venice": "Local + Venice",
  workbench: "Workbench",
};

interface Provider {
  label: string;
  hint: string;
  /** What goes into `providers: [...]` in server.ts. */
  code: string;
  /** Names the app reads from .env. */
  env?: readonly string[];
  /** It cannot switch all its tools off, so it cannot be used where there are none. */
  alwaysHasTools?: boolean;
}

export const PROVIDERS = {
  "claude-code": { label: "Claude Code", hint: "Your Claude plan, through the claude CLI", code: '"claude-code"' },
  codex: { label: "Codex", hint: "Your ChatGPT plan, through the codex CLI", code: '"codex"', alwaysHasTools: true },
  antigravity: { label: "Antigravity", hint: "Your Google plan, through the agy CLI", code: '"antigravity"', alwaysHasTools: true },
  grok: { label: "Grok Build", hint: "Your Grok plan, through the grok CLI", code: '"grok"', alwaysHasTools: true },
  ollama: { label: "Ollama", hint: "Models on this computer", code: '"ollama"' },
  lmstudio: { label: "LM Studio", hint: "Models on this computer", code: '"lmstudio"' },
  venice: { label: "Venice", hint: "Private online models, with your Venice API key", code: '"venice"', env: ["VENICE_API_KEY"] },
  "openai-compatible": {
    label: "OpenAI-compatible server",
    hint: "Any address that speaks the OpenAI API, with your key",
    code: `{
      providerLabel: "My server",
      baseUrl: process.env.OPENAI_BASE_URL!,
      apiKey: process.env.OPENAI_API_KEY,
    }`,
    env: ["OPENAI_BASE_URL", "OPENAI_API_KEY"],
  },
} as const satisfies Record<string, Provider>;
export type ProviderName = keyof typeof PROVIDERS;

export const providersFor = (template: Template): ProviderName[] =>
  (Object.keys(PROVIDERS) as ProviderName[]).filter((name) => !WITHOUT_TOOLS.has(template) || !(PROVIDERS[name] as Provider).alwaysHasTools);

export interface CreateOptions {
  directory: string;
  template: Template;
  /** Left out, the template keeps its own. */
  providers?: ProviderName[];
  /** Where the dranz package comes from: a version, a tag, a .tgz tarball, or a folder of packed tarballs. */
  packages?: string;
  git?: boolean;
  /** What the app is called, in its header and its tab. */
  name?: string;
  /** One colour, such as `#1f5c46`. The app gets a look of its own from it, by day and by night. */
  colour?: string;
}

const TEMPLATE_ROOT = path.resolve(import.meta.dirname, "../templates");
const PROVIDER_LINE = /^  providers: \[.*\],$/m;

/** Laid out as prettier would, so the first format of a new app changes nothing. */
function providerLine(names: ProviderName[]): string {
  const code = names.map((name) => PROVIDERS[name].code);
  const line = `  providers: [${code.join(", ")}],`;
  if (line.length <= 80 && !line.includes("\n")) return line;
  return `  providers: [\n${code.map((entry) => `    ${entry},\n`).join("")}  ],`;
}

/** What a coding agent reads by itself when it opens the folder. */
const FOR_AGENTS = (checked: boolean) => ({
  "AGENTS.md": `# This app

It is built with dranz, and it already runs: the server, the streaming, the questions and the page are there. Work in this order.

1. **Read \`node_modules/dranz/AGENTS.md\` once.** It is one page with a complete app. It is enough to write this one.
2. **Write \`server.ts\`${checked ? ", \`src/App.tsx\` and \`check.ts\`" : " and \`src/App.tsx\`"},** each in one go, from what is there. Do not look up names or options first: step 3 tells you about a wrong one sooner.
${checked ? `3. **Run \`npm run check\`.** It checks the types, builds the page and uses the app in a browser with a pretend model.
4. **Fix what it says. When every step says \`ok\`, you are done.**` : `3. **Run \`npm run build\`.** It checks the types and builds the page.
4. **Fix what it says, open the app once and use it. When it does its job, you are done.**`} That is the proof. Write no second test and no server to test with.

Do not open \`node_modules/dranz/dist\`. In \`node_modules/dranz/docs\` there is a page for each special task, such as files and CSV, or many items with progress and Stop. Open the one you need, not all of them.

\`npm start\` runs the app.${checked ? " \`npm run try\` runs it with a pretend model, for you to look at." : ""}
`,
  "CLAUDE.md": "@AGENTS.md\n",
});

/** Starts the app with a model that follows a script, so all of it can be tried without a key. */
const tryScript = (tools: boolean) => `// \`npm run build && npm run try\` starts the app with a pretend model: no key, no cost. Open the link and type
// ${tools ? '"change", "run", "secret"' : "something"}, or whatever you add below.
import { mkdtempSync${tools ? ", writeFileSync" : ""} } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeModel } from "dranz/testing";

const project = mkdtempSync(join(tmpdir(), "try-"));
${tools ? `writeFileSync(join(project, "notes.txt"), "red fox\\n");
writeFileSync(join(project, ".env"), "KEY=only-a-test\\n");
` : ""}
const model = await fakeModel({
  pause: 30,
  reply: ({ said${tools ? ", results" : ""} }) => {
${tools ? `    if (results.length) return \`The tool said: \${results.at(-1)}\`;
    if (said === "change")
      return {
        tool: "write_file",
        input: { path: "notes.txt", content: "blue whale\\n" },
      };
    if (said === "run")
      return { tool: "run_shell", input: { command: "touch made.txt" } };
    if (said === "secret")
      return { tool: "read_file", input: { path: ".env" } };
    // A tool of your own: return { tool: "its_name", input: { ... } };
` : ""}    return \`You said **\${said}**.\`;
  },
});

// What server.ts reads.
Object.assign(process.env, {
  OPENAI_BASE_URL: model.url,
  PROJECT: project,
});
await import("./server.ts");
`;

/** Uses the app in a browser, like a person, with a model that follows a script. */
const checkScript = (template: Template) => {
  const [reply, steps] = CHECKS[template] ?? CHECKS.chat!;
  return `// \`npm run check\` builds the app and uses it in a browser, with a pretend model: no key, no cost.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tryApp } from "dranz/testing";

const folder = mkdtempSync(join(tmpdir(), "check-"));
const app = await tryApp({
  // What server.ts reads.
  env: (model) => ({
    OPENAI_BASE_URL: model.url,
    DATA_DIR: folder,
    PROJECT: folder,
  }),
  // What the model does. More words: node_modules/dranz/docs/check.md
  reply: ${reply},
});

${steps}
await app.done();
`;
};

const CHECKS: Partial<Record<Template, [reply: string, steps: string]>> = {
  records: [
    `() => "Two notes about tea."`,
    `await app.step("keeps a note", async () => {
  await app.fill("Note", "Buy tea", { enter: true });
  await app.see("Buy tea");
  await app.restart();
  await app.see("Buy tea");
});
await app.step("sums them up", async () => {
  await app.click("Sum up");
  await app.see("Two notes about tea.");
});`,
  ],
  chat: [
    `({ said }) => \`You said **\${said}**.\``,
    `await app.step("answers, and remembers it", async () => {
  await app.say("hello");
  await app.see("You said hello.");
  await app.reload();
  await app.see("You said hello.");
});`,
  ],
  "coding-agent": [
    `({ said, results }) => {
    if (results.length) return "It is written.";
    if (said !== "write") return "Hello.";
    return {
      tool: "write_file",
      input: { path: "notes.txt", content: "blue whale\\n" },
    };
  }`,
    `await app.step("asks before it writes a file", async () => {
  await app.say("write");
  await app.see("blue whale");
  await app.click("Allow once");
  await app.see("It is written.");
});`,
  ],
};

/** What to type next, line by line. The PowerShell that comes with Windows does not know `&&`. */
export function nextSteps(folder: string, manager: string, platform: NodeJS.Platform = process.platform): string[] {
  const enter = `cd ${/\s/.test(folder) ? `"${folder}"` : folder}`, install = `${manager} install`, start = `${manager} run dev`;
  return platform === "win32" ? [enter, install, start] : [`${enter} && ${install}`, start];
}

/** Copies a starter into a new folder. Returns the names it still needs in .env. */
export function create({ directory, template, providers, packages, git = true, name, colour }: CreateOptions): { env: string[] } {
  const look = colour && lookCss(colour); // first, so that a wrong colour leaves nothing behind
  const target = path.resolve(directory);
  // Notes or a repository may be there already. Nothing of them is written over.
  const taken = [...fs.readdirSync(path.join(TEMPLATE_ROOT, template)).map((name) => (name === "_gitignore" ? ".gitignore" : name)), ...Object.keys(FOR_AGENTS(false)), ".env.example", "try.ts", "check.ts"]
    .filter((name) => fs.existsSync(path.join(target, name)));
  if (taken.length > 0) throw new Error(`${target} already has ${taken.join(", ")}. Choose another folder, or move them first.`);
  fs.cpSync(path.join(TEMPLATE_ROOT, template), target, { recursive: true });
  fs.renameSync(path.join(target, "_gitignore"), path.join(target, ".gitignore"));

  const manifest = path.join(target, "package.json");
  const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
  pkg.name = packageName(target);
  if (packages) usePackagesFrom(pkg, packages, target);
  // Its engine is a large download, so only an app that uses Claude gets it.
  if (providers && !providers.includes("claude-code")) delete pkg.dependencies["@anthropic-ai/claude-agent-sdk"];
  const env = providers
    ? providers.flatMap((name) => (PROVIDERS[name] as Provider).env ?? [])
    : template === "local-venice"
      ? ["VENICE_API_KEY"]
      : [];
  if (providers?.includes("openai-compatible")) {
    pkg.scripts.try = "node try.ts";
    fs.writeFileSync(path.join(target, "try.ts"), tryScript(!WITHOUT_TOOLS.has(template)));
    pkg.scripts.check = "tsc && vite build --logLevel error && node check.ts";
    pkg.devDependencies.playwright = "^1.66.1";
    fs.writeFileSync(path.join(target, "check.ts"), checkScript(template));
  }
  if (env.length > 0) {
    for (const script of ["dev", "start"]) pkg.scripts[script] = pkg.scripts[script].replace("node ", "node --env-file-if-exists=.env ");
    fs.writeFileSync(path.join(target, ".env.example"), env.map((name) => `${name}=\n`).join(""));
  }
  fs.writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);

  if (providers) {
    const server = path.join(target, "server.ts");
    fs.writeFileSync(server, fs.readFileSync(server, "utf8").replace(PROVIDER_LINE, () => providerLine(providers)));
  }
  if (look) fs.appendFileSync(path.join(target, "src/styles.css"), look);
  if (name) nameIt(target, name);
  for (const [name, text] of Object.entries(FOR_AGENTS(Boolean(providers?.includes("openai-compatible"))))) fs.writeFileSync(path.join(target, name), text);
  if (git) startRepository(target);
  return { env };
}

/** Puts the app's name where the starter has its own: in the tab, and in the header when it holds plain words. */
function nameIt(target: string, name: string): void {
  const html = path.join(target, "index.html");
  const safe = name.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  fs.writeFileSync(html, fs.readFileSync(html, "utf8").replace(/<title>[^<]*<\/title>/, () => `<title>${safe}</title>`));
  const app = path.join(target, "src/App.tsx");
  const words = /[{}<>&]/.test(name) ? `{${JSON.stringify(name)}}` : name;
  fs.writeFileSync(app, fs.readFileSync(app, "utf8").replace(/(<h1[^>]*>)[^<{]+(<\/h1>)/, (_all, open: string, close: string) => open + words + close));
}

export function packageName(target: string): string {
  const name = path
    .basename(target)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|-+$/g, "");
  return name || "my-agent";
}

function usePackagesFrom(pkg: { dependencies: Record<string, string>; overrides?: Record<string, string> }, source: string, target: string): void {
  // Packages inside the app are named from there, so the folder can be moved.
  const from = (file: string) => {
    const inside = path.relative(target, path.resolve(file));
    return `file:${inside.startsWith("..") || path.isAbsolute(inside) ? path.resolve(file) : `./${inside.replaceAll("\\", "/")}`}`;
  };
  const stat = fs.statSync(source, { throwIfNoEntry: false });
  if (stat?.isFile()) {
    const spec = from(source);
    if (pkg.dependencies.dranz) pkg.dependencies.dranz = spec;
    return;
  }
  if (!stat?.isDirectory()) {
    if (pkg.dependencies.dranz) pkg.dependencies.dranz = source;
    for (const name of Object.keys(pkg.dependencies)) if (name.startsWith("@dranz-oss/")) pkg.dependencies[name] = source;
    return;
  }
  const folder = path.resolve(source);
  const overrides: Record<string, string> = {};
  for (const file of fs.readdirSync(folder)) {
    if (/^dranz-\d+\.\d+\.\d+.*\.tgz$/.test(file)) {
      const spec = from(path.join(folder, file));
      if (pkg.dependencies.dranz) pkg.dependencies.dranz = spec;
      continue;
    }
    const [, short] = /^dranz-oss-(.+)-\d+\.\d+\.\d+.*\.tgz$/.exec(file) ?? [];
    if (!short) continue;
    const name = `@dranz-oss/${short}`;
    const spec = from(path.join(folder, file));
    if (pkg.dependencies[name]) pkg.dependencies[name] = spec;
    overrides[name] = spec;
  }
  if (Object.keys(overrides).length > 0) pkg.overrides = overrides;
}

/** A new app starts as a repository. */
function startRepository(target: string): void {
  // Windows looks for a program in the working folder first, so that is not the new app's.
  const run = (...args: string[]) => execFileSync("git", ["-C", target, ...args], { cwd: path.dirname(process.execPath), stdio: "ignore" });
  try {
    run("rev-parse", "--is-inside-work-tree");
  } catch {
    try {
      run("init");
    } catch {
      // No git on this computer. The app works without it.
    }
  }
}
