import { safeGit } from "@dranz-oss/handoff/git";
import type { ComputerKind, ComputerTarget } from "@dranz-oss/protocol";
import { run } from "./process.js";
import { bwrapVersion, hasBwrap, hasSeatbelt } from "./sandbox.js";

interface Codespace {
  name: string;
  displayName?: string;
  repository?: string;
  state?: string;
  machineName?: string;
}

function parseGitHubRepo(remoteUrl: string): string | undefined {
  const cleaned = remoteUrl.trim();
  const match =
    /github\.com(?::\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(cleaned);
  return match?.[1];
}

async function codespaces(projectPath: string): Promise<ComputerTarget[]> {
  const origin = await safeGit(projectPath, ["remote", "get-url", "origin"], { timeoutMs: 3_000 });
  const repo = origin.ok && parseGitHubRepo(origin.stdout)?.toLowerCase();
  if (!repo) return [];
  const out = await run("gh", ["codespace", "list", "--limit", "30", "--json", "name,displayName,repository,state,machineName"]);
  let list: Codespace[];
  try {
    list = JSON.parse(out || "[]") as Codespace[];
  } catch {
    return [];
  }
  return list
    .filter((c) => c.repository?.toLowerCase() === repo)
    .map((c) => ({
      kind: "codespace",
      id: c.name,
      label: c.displayName || c.name,
      available: !/^(Failed|Deleted|Moved|Unavailable|Unknown)$/i.test(c.state ?? ""),
      isolated: true,
      detail: `GitHub Codespace · ${c.state ?? "unknown"}${c.machineName ? ` · ${c.machineName}` : ""}`,
    }));
}

/** Where commands should run when nobody has chosen: the OS sandbox on macOS or Linux, or else this computer itself. */
export async function defaultComputerKind(): Promise<ComputerKind> {
  if (await hasSeatbelt()) return "seatbelt";
  if (await hasBwrap()) return "bwrap";
  return "host";
}

/** The places a command can run for this project: a sandbox, a container, a codespace, or this computer itself. */
export async function detectComputers(projectPath: string): Promise<ComputerTarget[]> {
  const [seatbelt, bwrapReady, bwrap, docker, spaces] = await Promise.all([
    hasSeatbelt(),
    hasBwrap(),
    bwrapVersion(),
    run("docker", ["info", "--format", "{{.ServerVersion}}"]),
    codespaces(projectPath),
  ]);
  return [
    {
      kind: "seatbelt",
      label: "Sandbox (macOS)",
      available: seatbelt,
      isolated: true,
      detail: seatbelt
        ? "Writes locked to this folder; keys, Keychain and other apps on this Mac blocked"
        : process.platform === "darwin"
          ? "macOS sandbox-exec unavailable inside current environment"
          : "Available on macOS only",
    },
    ...(process.platform === "linux"
      ? [{
          kind: "bwrap" as const,
          label: "Linux sandbox (bwrap)",
          available: bwrapReady,
          isolated: true,
          detail: !bwrapReady
            ? bwrap !== undefined
              ? "bubblewrap (bwrap) is installed, but this kernel or container blocks unprivileged user namespaces"
              : "bubblewrap (bwrap) not installed or unavailable"
            : `Linux bubblewrap sandbox${bwrap ? ` (${bwrap})` : ""}; writes locked to this folder, network unshared by default`,
        }]
      : []),
    {
      kind: "docker",
      label: "Docker container",
      available: docker !== undefined,
      isolated: true,
      detail: docker === undefined ? "Docker daemon not running or not installed" : `Isolated Linux container${docker ? ` (Docker ${docker})` : ""} mounting only this folder`,
    },
    ...spaces,
    { kind: "host", label: "This computer", available: true, isolated: false, detail: "Runs directly in your checkout (still gated by permission policy)" },
  ];
}
