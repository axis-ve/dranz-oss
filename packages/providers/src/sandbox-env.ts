import path from "node:path";
import { isSecretName, redactSecrets } from "@dranz-oss/handoff/context";
import { withoutModelKeys } from "./model-keys.js";
import { runProgram } from "./process.js";

/** What this app is told, or local multiplexer/IPC sockets that could escape an offline sandbox. */
const OWN_NAME = /^(?:CLOAKY|DRANZ)_|^(?:TMUX|TMUX_PANE|STY|DBUS_SESSION_BUS_ADDRESS|WEZTERM_UNIX_SOCKET|KITTY_LISTEN_ON)$|^(?:VSCODE_IPC_HOOK|ZELLIJ)/i;

/** An environment without keys, and without the ways to reach an agent that holds them. */
export function withoutSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) => value !== undefined && !OWN_NAME.test(name) && !isSecretName(name) && redactSecrets(value).redactionCount === 0,
    ),
  );
}

/**
 * The environment to start a provider's CLI with: no secrets of other work, no tokens of this app and no keys of other
 * models. Only what the provider itself signs in with is kept, by the start of its name or by its whole name.
 */
export function providerChildEnv(keepNames?: RegExp, extra?: Record<string, string>, signIn: readonly string[] = []): Record<string, string> {
  const base = withoutModelKeys(withoutSecrets(process.env));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === "string") out[k] = v;
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && (keepNames?.test(k) || signIn.includes(k)) && !OWN_NAME.test(k)) out[k] = v;
  }
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/**
 * What a login shell would set, such as PATH, without the keys. The shell in the sandbox may then start without reading
 * the person's own startup files, where many keep `export …_API_KEY=`.
 */
export async function sandboxEnv(cwd: string): Promise<NodeJS.ProcessEnv> {
  let env: NodeJS.ProcessEnv = { ...process.env };
  try {
    const { stdout } = await runProgram("/bin/sh", ["-lc", "/usr/bin/env -0"], { cwd: path.dirname(process.execPath), timeoutMs: 5_000 });
    const found = stdout.split("\0").flatMap((entry) => {
      const [, name, value] = /(?:^|\n)([A-Za-z_]\w*)=([\s\S]*)$/.exec(entry) ?? [];
      return name ? [[name, value]] : [];
    });
    if (found.length > 0) env = Object.fromEntries(found) as NodeJS.ProcessEnv;
  } catch {
    // Without a working login shell the app's own environment has to do.
  }
  return { ...withoutModelKeys(withoutSecrets(env)), PWD: cwd };
}
