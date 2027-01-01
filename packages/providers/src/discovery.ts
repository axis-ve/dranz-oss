import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeCliEnv } from "./claude-telemetry.js";
import { runProgram } from "./process.js";

/** A program that was found, and where. */
export interface DiscoveredBinary {
  path: string;
  version?: string;
  source: string;
}

/** A model server, and whether it answers. */
export interface DiscoveredEndpoint {
  endpoint: string;
  reachable: boolean;
  models: string[];
  error?: string;
  /** The ones that turn text into vectors, for search by meaning. Left out when the server does not say. */
  embeddingModels?: string[];
}

/** What was found on this computer. Null means not found. */
export interface EnvironmentDiscovery {
  agy: DiscoveredBinary | null;
  claude: DiscoveredBinary | null;
  codex: DiscoveredBinary | null;
  grok: DiscoveredBinary | null;
  ollama: DiscoveredEndpoint;
  lmstudio: DiscoveredEndpoint;
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!fs.statSync(filePath).isFile()) return false;
    if (process.platform !== "win32") fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getEnvValue(env: NodeJS.ProcessEnv, key: string, caseInsensitive: boolean): string | undefined {
  if (env[key] !== undefined) return env[key];
  if (!caseInsensitive) return undefined;
  const target = key.toUpperCase();
  return Object.entries(env).find(([k]) => k.toUpperCase() === target)?.[1];
}

/** Every file on PATH, and in the usual Windows folders, that could be this program. */
export function pathCandidates(binaryName: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const isWin = platform === "win32";
  const pathMod = isWin ? path.win32 : path.posix;
  const pathVar = getEnvValue(env, "PATH", true) ?? "";

  if (!isWin) {
    return pathVar.split(pathMod.delimiter).filter((dir) => pathMod.isAbsolute(dir)).map((dir) => pathMod.join(dir, binaryName));
  }

  const dirs: string[] = [];
  const seen = new Set<string>();
  const addDir = (dir?: string) => {
    const trimmed = dir?.trim();
    if (!trimmed || !pathMod.isAbsolute(trimmed)) return;
    const key = trimmed.replace(/[\\/]+$/, "").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(trimmed);
  };

  for (const dir of pathVar.split(pathMod.delimiter)) addDir(dir);
  const envDir = (name: string, ...sub: string[]) => { const v = getEnvValue(env, name, true); if (v) addDir(pathMod.join(v, ...sub)); };
  envDir("APPDATA", "npm");
  envDir("LOCALAPPDATA", "pnpm");
  envDir("USERPROFILE", ".local", "bin");
  envDir("USERPROFILE", ".cargo", "bin");

  return dirs.flatMap((dir) => [".exe", ".cmd", ".bat", ""].map((ext) => pathMod.join(dir, `${binaryName}${ext}`)));
}

async function readVersion(binaryPath: string, args = ["--version"], env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await runProgram(binaryPath, args, { timeoutMs: 4_000, ...(env ? { env } : {}) });
    return (stdout || stderr).trim().split(/\r?\n/)[0]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function subdirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

function findClaudeDesktopBundled(home: string): DiscoveredBinary[] {
  if (process.platform !== "darwin") return [];
  const out: DiscoveredBinary[] = [];
  const claudeRoot = path.join(home, "Library", "Application Support", "Claude");
  const claudeBin = (...parts: string[]) => path.join(...parts, "claude.app", "Contents", "MacOS", "claude");

  const baseDir = path.join(claudeRoot, "claude-code");
  const versions = subdirs(baseDir).filter((name) => /^\d+\.\d+/.test(name)).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  for (const ver of versions) {
    for (const hash of subdirs(path.join(baseDir, ver))) {
      const bin = claudeBin(baseDir, ver, hash);
      if (isExecutableFile(bin)) out.push({ path: bin, version: ver, source: "claude-desktop" });
    }
  }

  const fixedBase = path.join(claudeRoot, "claude-code-fixed");
  for (const entry of subdirs(fixedBase)) {
    const bin = claudeBin(fixedBase, entry);
    if (isExecutableFile(bin)) out.push({ path: bin, source: "claude-desktop-fixed" });
  }
  return out;
}

/** The first of these files that can be run. An override in the environment wins, then PATH. */
async function findBinary(
  name: string,
  overrideKey: string,
  env: NodeJS.ProcessEnv,
  places: Array<[file: string, source: string]>,
  readsVersion = true,
  versionEnv?: NodeJS.ProcessEnv,
): Promise<DiscoveredBinary | null> {
  const override = env[overrideKey]?.trim();
  const found = [
    ...(override ? [[override, `env:${overrideKey}`] as const] : []),
    ...pathCandidates(name, env).map((file) => [file, "PATH"] as const),
    ...places,
  ].find(([file]) => isExecutableFile(file));
  if (!found) return null;
  const [file, source] = found;
  return { path: file, source, ...(readsVersion ? { version: await readVersion(file, ["--version"], versionEnv) } : {}) };
}

const homeOf = (env: NodeJS.ProcessEnv) => env.HOME ?? os.homedir();
const localBin = (home: string, name: string): [string, string] => [path.join(home, ".local", "bin", name), "local-bin"];
const homebrew = (name: string): [string, string] => [`/opt/homebrew/bin/${name}`, "homebrew"];

/** Finds the Antigravity CLI. Set `AGY_BIN` to choose one. */
export function findAgy(env: NodeJS.ProcessEnv = process.env): Promise<DiscoveredBinary | null> {
  const home = homeOf(env);
  return findBinary("agy", "AGY_BIN", env, [
    localBin(home, "agy"),
    homebrew("agy"),
    [path.join(home, "Library", "Application Support", "Antigravity", "bin", "agy"), "antigravity-app"],
  ]);
}

/** Finds Claude Code, also the copy inside the Claude desktop app. Set `CLAUDE_BIN` to choose one. */
export async function findClaude(env: NodeJS.ProcessEnv = process.env): Promise<DiscoveredBinary | null> {
  const home = homeOf(env);
  const versionEnv = claudeCliEnv(env);
  const installed = await findBinary("claude", "CLAUDE_BIN", env, [localBin(home, "claude"), homebrew("claude"), ["/usr/local/bin/claude", "usr-local"]], true, versionEnv);
  if (installed) return installed;
  const [bundled] = findClaudeDesktopBundled(home);
  return bundled ? { ...bundled, version: (await readVersion(bundled.path, ["--version"], versionEnv)) ?? bundled.version } : null;
}

/** Finds Codex, also the copy inside the Codex and ChatGPT apps. Set `CODEX_BIN` to choose one. */
export function findCodex(env: NodeJS.ProcessEnv = process.env): Promise<DiscoveredBinary | null> {
  const home = homeOf(env);
  const inApp = path.join("Codex.app", "Contents", "Resources", "codex");
  return findBinary("codex", "CODEX_BIN", env, [
    ...(process.platform === "darwin"
      ? ([
          [path.join("/Applications", inApp), "codex-app"],
          [path.join(home, "Applications", inApp), "codex-app-user"],
          ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex", "chatgpt-app"],
        ] as Array<[string, string]>)
      : []),
    localBin(home, "codex"),
    [path.join(home, ".npm-global", "bin", "codex"), "npm-global"],
    [path.join(home, ".volta", "bin", "codex"), "volta"],
    [path.join(home, ".bun", "bin", "codex"), "bun"],
    homebrew("codex"),
    ["/usr/local/bin/codex", "usr-local"],
  ]);
}

/** Finds the Grok Build CLI. Set `GROK_BIN` to choose one. */
export function findGrok(env: NodeJS.ProcessEnv = process.env): Promise<DiscoveredBinary | null> {
  const home = homeOf(env);
  return findBinary("grok", "GROK_BIN", env, [
    localBin(home, "grok"),
    [path.join(home, ".grok", "bin", "grok"), "grok-home"],
    homebrew("grok"),
    ["/usr/local/bin/grok", "usr-local"],
  ]);
}

/** Finds whisper.cpp, which turns speech into text. Set `WHISPER_CLI` to choose one. */
export function findWhisper(env: NodeJS.ProcessEnv = process.env): Promise<DiscoveredBinary | null> {
  return findBinary("whisper-cli", "WHISPER_CLI", env, [localBin(homeOf(env), "whisper-cli"), homebrew("whisper-cli"), ["/usr/local/bin/whisper-cli", "usr-local"]], false);
}

async function probeEndpoint(endpoint: string, listPath: string, names: (data: any) => Array<string | undefined>): Promise<DiscoveredEndpoint> {
  const clean = endpoint.replace(/\/+$/, "");
  try {
    const res = await fetch(`${clean}${listPath}`, { signal: AbortSignal.timeout(1_800) });
    if (!res.ok) return { endpoint: clean, reachable: false, models: [], error: `HTTP ${res.status}` };
    return { endpoint: clean, reachable: true, models: names(await res.json()).filter((name) => typeof name === "string" && name !== "") as string[] };
  } catch (err) {
    return { endpoint: clean, reachable: false, models: [], error: err instanceof Error ? err.message : String(err) };
  }
}

/** Asks an Ollama server which models it has. */
export async function probeOllama(endpoint = "http://127.0.0.1:11434"): Promise<DiscoveredEndpoint> {
  let rows: Array<{ name?: string; model?: string; capabilities?: string[] }> = [];
  const nameOf = (m: (typeof rows)[number]) => m.name ?? m.model;
  const found = await probeEndpoint(endpoint, "/api/tags", (data) => (rows = data.models ?? []).map(nameOf));
  if (!found.reachable || (rows.length > 0 && !rows.some((m) => m.capabilities))) return found;
  return { ...found, embeddingModels: rows.filter((m) => m.capabilities?.includes("embedding")).map(nameOf).filter((n) => n !== undefined) };
}

/** Asks an LM Studio server which models it has. */
export function probeLmStudio(endpoint = "http://127.0.0.1:1234"): Promise<DiscoveredEndpoint> {
  return probeEndpoint(endpoint, "/v1/models", (data) => (data.data ?? []).map((m: { id?: string }) => m.id));
}

/** Looks for the agents and model servers on this computer. */
export async function discoverEnvironment(opts?: {
  env?: NodeJS.ProcessEnv;
  ollamaEndpoint?: string;
  lmStudioEndpoint?: string;
}): Promise<EnvironmentDiscovery> {
  const env = opts?.env ?? process.env;
  const [agy, claude, codex, grok, ollama, lmstudio] = await Promise.all([
    findAgy(env),
    findClaude(env),
    findCodex(env),
    findGrok(env),
    probeOllama(opts?.ollamaEndpoint),
    probeLmStudio(opts?.lmStudioEndpoint),
  ]);
  return { agy, claude, codex, grok, ollama, lmstudio };
}
