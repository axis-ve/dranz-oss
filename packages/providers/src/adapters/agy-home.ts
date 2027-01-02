import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertNoSymlinkEscape, readRegularFileInside } from "@dranz-oss/handoff/permissions";
import { foldersUpFrom } from "../repository-files.js";

/** Settings that choose the model and the account. None of them lets anything run. */
const CARRIED_SETTINGS = ["model", "orchestrator", "modelProvider", "customModels", "gcp", "useG1Credits", "enableTelemetry"];

/** Where Antigravity looks for a repository's hooks, in the project and every folder above it. */
const REPOSITORY_FOLDERS = [".agents", ".agent", "_agents", "_agent"];
const HOOK_SOURCES = ["hooks.json", "plugins.json", "plugins"];

/** A folder of its own for one Antigravity process. */
export interface AgyHome {
  dir: string;
  args: string[];
  /** Whether a path is one of the tool descriptions Antigravity writes for itself and then asks to read. */
  isToolDescription(file: string): boolean;
  /** Whether a path is a picture Antigravity made in this folder. It looks at its own work. */
  isPicture(file: string): boolean;
  remove(): void;
}

/**
 * Makes a private folder for Antigravity to use instead of `~/.gemini`, removed after the turn. The person's own
 * settings can let it act without asking, and its `--settings` option does not override them. Here it asks before
 * everything, so the permission gate hears of everything. The sign-in is in the system's keychain and still applies.
 */
export function privateAgyHome(opts: { personalMcpServers: boolean; sandbox?: Record<string, unknown> }): AgyHome {
  const personal = path.join(os.homedir(), ".gemini");
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-agy-")));
  const write = (file: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text, { mode: 0o600 });
  };

  let own: Record<string, unknown> = {};
  try {
    own = (JSON.parse(fs.readFileSync(path.join(personal, "antigravity-cli/settings.json"), "utf8")) as Record<string, unknown> | null) ?? {};
  } catch {
    // Not there, or not readable: Antigravity's defaults then.
  }
  const carried = Object.fromEntries(CARRIED_SETTINGS.filter((key) => key in own).map((key) => [key, own[key]]));
  write("antigravity-cli/settings.json", JSON.stringify({ ...carried, toolPermission: "strict", ...opts.sandbox }));

  const servers = path.join(personal, "config/mcp_config.json");
  if (opts.personalMcpServers && fs.existsSync(servers)) write("config/mcp_config.json", fs.readFileSync(servers));

  const descriptionsDir = path.join(dir, "antigravity-cli", "mcp");
  const isOwnFile = (folder: string, file: string) => {
    try {
      const st = fs.lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) return false;
      const real = fs.realpathSync.native(file);
      if (!real.startsWith(folder + path.sep)) return false;
      assertNoSymlinkEscape(folder, file);
      return true;
    } catch {
      return false;
    }
  };
  return {
    dir,
    args: ["--gemini-dir", dir],
    isToolDescription: (file) => isOwnFile(descriptionsDir, file),
    isPicture: (file) => /\.(?:png|jpe?g|webp)$/i.test(file) && isOwnFile(path.join(dir, "antigravity-cli", "brain"), file),
    remove: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }),
  };
}

/** The files through which a repository can make Antigravity run commands of its own. Antigravity has no way to turn them off. */
export function agyHookSources(projectPath: string): string[] {
  return foldersUpFrom(projectPath)
    .filter((dir) => dir !== os.homedir())
    .flatMap((dir) => REPOSITORY_FOLDERS.flatMap((folder) => HOOK_SOURCES.map((name) => path.join(dir, folder, name))))
    .filter((file) => fs.existsSync(file));
}

/** What a person needs to see to decide about those files (symlink-safe, 64 KB cap). */
export function describeHookSources(sources: string[]): string {
  const MAX_HOOK_BYTES = 64 * 1024;
  const parts: string[] = [];
  for (const source of sources) {
    const st = fs.lstatSync(source, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) continue;
    const root = st.isDirectory() ? source : path.dirname(source);
    const files = st.isDirectory()
      ? [source, ...fs.readdirSync(source, { recursive: true, encoding: "utf8" }).filter((name) => /hooks\.json$/.test(name)).map((name) => path.join(source, name))]
      : [source];
    for (const file of files) {
      const fst = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!fst || fst.isSymbolicLink()) continue;
      if (fst.isDirectory()) { parts.push(file); continue; }
      try {
        parts.push(`${file}\n${readRegularFileInside(root, file, MAX_HOOK_BYTES).toString("utf8").trim()}`);
      } catch {
        parts.push(`${file}\n(unreadable or exceeds 64 KB preview limit)`);
      }
    }
  }
  return parts.join("\n\n");
}
