import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSecretName } from "@dranz-oss/handoff/context";
import { parse as parseToml } from "smol-toml";

/**
 * Which variables each command-line agent signs in with, as its own documentation names them. Variables that hold no
 * secret reach an agent anyway; the others only from here, and only for the service the person has set the agent to use.
 */

const names = (text: string): string[] => text.trim().split(/\s+/);

// The AWS SDK's own chain, which both Claude Code and Codex use: https://docs.aws.amazon.com/sdkref/latest/guide/settings-reference.html
const AWS = names(`
  AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_BEARER_TOKEN_BEDROCK AWS_PROFILE AWS_REGION AWS_DEFAULT_REGION
  AWS_CONFIG_FILE AWS_SHARED_CREDENTIALS_FILE AWS_ROLE_ARN AWS_ROLE_SESSION_NAME AWS_WEB_IDENTITY_TOKEN_FILE
  AWS_CONTAINER_AUTHORIZATION_TOKEN AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE AWS_CONTAINER_CREDENTIALS_FULL_URI AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`);
const GOOGLE = names("GOOGLE_APPLICATION_CREDENTIALS GOOGLE_CLOUD_PROJECT GOOGLE_CLOUD_LOCATION GCLOUD_PROJECT CLOUD_ML_REGION CLOUDSDK_CONFIG");
// What the Azure SDK's default chain reads: https://learn.microsoft.com/en-us/javascript/api/@azure/identity/environmentcredential
const AZURE = names(`
  AZURE_TENANT_ID AZURE_CLIENT_ID AZURE_CLIENT_SECRET AZURE_CLIENT_CERTIFICATE_PATH AZURE_CLIENT_CERTIFICATE_PASSWORD
  AZURE_USERNAME AZURE_PASSWORD AZURE_FEDERATED_TOKEN_FILE AZURE_CONFIG_DIR`);

/** https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.mdx */
export const GEMINI_SIGN_IN: readonly string[] = names(`
  GEMINI_API_KEY GOOGLE_API_KEY GOOGLE_APPLICATION_CREDENTIALS GOOGLE_CLOUD_PROJECT GOOGLE_CLOUD_PROJECT_ID GOOGLE_CLOUD_LOCATION`);

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function managedClaudeSettings(): string {
  if (process.platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-settings.json";
  if (process.platform === "win32") return "C:\\Program Files\\ClaudeCode\\managed-settings.json";
  return "/etc/claude-code/managed-settings.json";
}

/**
 * Claude Code on a cloud: https://code.claude.com/docs/en/amazon-bedrock, /google-vertex-ai, /microsoft-foundry and
 * /claude-platform-on-aws. The switch that turns one on is a variable, or the same name under `env` in its settings.
 */
export function claudeCloudSignIn(env: NodeJS.ProcessEnv = process.env): string[] {
  const settings = [path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "settings.json"), managedClaudeSettings()];
  const switches = [env, ...settings.map((file) => {
    try {
      return (JSON.parse(readText(file)) as { env?: Record<string, unknown> } | null)?.env ?? {};
    } catch {
      return {};
    }
  })];
  const uses = (...services: string[]) =>
    switches.some((from) => services.some((service) => /^(?:1|true|yes|on)$/i.test(String(from[`CLAUDE_CODE_USE_${service}`] ?? "").trim())));
  return [
    ...(uses("BEDROCK", "MANTLE", "ANTHROPIC_AWS") ? AWS : []),
    ...(uses("VERTEX", "ANTHROPIC_GOOGLE_CLOUD") ? GOOGLE : []),
    ...(uses("FOUNDRY") ? AZURE : []),
  ];
}

/** Settings for Claude Code's sandbox that keep the secret ones from the commands it runs. */
export function claudeCommandsWithout(signIn: readonly string[]): { credentials?: { envVars: Array<{ name: string; mode: "deny" }> } } {
  const envVars = signIn.filter(isSecretName).map((name) => ({ name, mode: "deny" as const }));
  return envVars.length > 0 ? { credentials: { envVars } } : {};
}

/** One `key=value` after `-c`. Codex takes a value that is no TOML as plain text. */
function readOverride(text: string): Record<string, unknown> {
  try {
    return parseToml(text);
  } catch {
    const at = text.indexOf("=");
    try { return at < 0 ? {} : parseToml(`${text.slice(0, at)} = ${JSON.stringify(text.slice(at + 1).trim())}`); } catch { return {}; }
  }
}

/**
 * Codex signs in to other services with variables that its `config.toml` names (`env_key`, `env_http_headers`), and to
 * MCP servers likewise: https://learn.chatgpt.com/docs/config-file/config-advanced#custom-model-providers.
 */
export function codexSignIn(args: readonly string[], opts: { mcpServers: boolean }, env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const after = (...flags: string[]) => args.flatMap((arg, i) => {
    const flag = flags.find((f) => arg === f || (f.startsWith("--") && arg.startsWith(`${f}=`)));
    return flag ? [arg === flag ? (args[i + 1] ?? "") : arg.slice(flag.length + 1)] : [];
  });
  const profiles = after("-p", "--profile").filter((name) => /^[\w-]+$/.test(name)).map((name) => path.join(home, `${name}.config.toml`));
  const files = [...(process.platform === "win32" ? [] : ["/etc/codex/config.toml"]), path.join(home, "config.toml"), ...profiles];
  const settings = [
    ...files.map((file) => { try { return parseToml(readText(file)); } catch { return {}; } }),
    ...after("-c", "--config").map(readOverride),
  ];

  const found = new Set<string>();
  const add = (names: unknown) => {
    for (const name of [names].flat()) {
      const text = name && typeof name === "object" ? (name as { name?: unknown }).name : name;
      if (typeof text === "string" && /^[A-Za-z_]\w*$/.test(text)) found.add(text);
    }
  };
  const look = (table: unknown) => {
    if (!table || typeof table !== "object") return;
    for (const [key, value] of Object.entries(table)) {
      if (key === "mcp_servers" && !opts.mcpServers) continue;
      if (key === "env_key" || key === "bearer_token_env_var" || key === "env_vars") add(value);
      else if (key === "env_http_headers") add(Object.values(value ?? {}));
      else if (key === "model_provider") {
        if (String(value).startsWith("amazon-bedrock")) add(AWS);
        if (value === "gcp") add(GOOGLE);
      } else look(value);
    }
  };
  settings.forEach(look);
  return [...found];
}

/** Whether a command for the Agent Client Protocol starts Gemini CLI, by itself or through `npx`. */
export const isGeminiCli = (agent: { id: string; command?: string; args: readonly string[] }): boolean =>
  /^gemini(?:$|[-_])/i.test(agent.id) || /^gemini(?:$|[-_.])/i.test(path.basename(agent.command ?? "")) || agent.args.some((arg) => /^@google\/gemini-cli(?:$|@)/.test(arg));
