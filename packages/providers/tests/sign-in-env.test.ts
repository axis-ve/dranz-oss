import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModelPin, type ProviderAdapter } from "@dranz-oss/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcpAdapter, AntigravityAcpAdapter, ClaudeCodeAdapter, CodexAppServerAdapter, defaultComputerKind } from "../src/index.js";

let top: string;
beforeEach(() => {
  top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-sign-in-")));
  const home = path.join(top, "home");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  for (const [name, value] of Object.entries({ HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: path.join(home, ".codex") })) vi.stubEnv(name, value);
  // Secrets of other work, which no agent needs to sign in.
  for (const name of OTHERS) vi.stubEnv(name, `not-real-${name}`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(top, { recursive: true, force: true });
});
const OTHERS = ["STRIPE_SECRET_KEY", "DATABASE_PASSWORD", "GOOGLE_CLIENT_SECRET", "AWS_SES_SMTP_PASSWORD", "NPM_TOKEN"];

const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(top, "home", file)), { recursive: true });
  fs.writeFileSync(path.join(top, "home", file), text);
};
/** Sets variables with made-up values. */
const set = (...names: string[]) => names.forEach((name) => vi.stubEnv(name, `not-real-${name}`));

const started = () => fs.readFileSync(path.join(top, "seen.json"), "utf8");

/** Starts a program that only notes its environment, and returns the names from `names` that reached it. */
async function reached(make: (program: string) => ProviderAdapter, names: string[]): Promise<string[]> {
  const seen = path.join(top, "seen.json");
  const program = path.join(top, "program.mjs");
  fs.writeFileSync(program, `#!/usr/bin/env node\nimport fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ env: process.env, args: process.argv.slice(2) }));\n`, { mode: 0o755 });
  const adapter = make(program);
  await adapter.runTurn({ threadId: "t", projectId: "p", projectPath: top, branch: "main", pin: createModelPin(adapter.id, "m"), prompt: "go", permissionMode: "ask" }).catch(() => {});
  const { env } = JSON.parse(started()) as { env: Record<string, string> };
  return [...names, ...OTHERS].filter((name) => env[name] !== undefined);
}

describe.skipIf(process.platform === "win32")("the variables a provider signs in with", async () => {
  it("reach Claude for the cloud it is set to use, and for no other", async () => {
    const claude = (binaryPath: string) => new ClaudeCodeAdapter({ binaryPath });
    const aws = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_BEARER_TOKEN_BEDROCK", "AWS_PROFILE", "AWS_REGION", "AWS_SHARED_CREDENTIALS_FILE"];
    const google = ["GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "CLOUD_ML_REGION"];
    const azure = ["AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_TENANT_ID"];
    const secret = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_BEARER_TOKEN_BEDROCK", "GOOGLE_APPLICATION_CREDENTIALS", "AZURE_CLIENT_SECRET"];
    set(...aws, ...google, ...azure, "ANTHROPIC_API_KEY");
    expect(await reached(claude, [...secret, "ANTHROPIC_API_KEY"])).toEqual(["ANTHROPIC_API_KEY"]);
    vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", "1");
    expect(await reached(claude, [...aws, "GOOGLE_APPLICATION_CREDENTIALS", "AZURE_CLIENT_SECRET"])).toEqual(aws);
    vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", undefined);
    // Where the documentation puts the switch.
    put(".claude/settings.json", JSON.stringify({ env: { CLAUDE_CODE_USE_VERTEX: "1" } }));
    expect(await reached(claude, [...google, "AWS_SECRET_ACCESS_KEY", "AZURE_CLIENT_SECRET"])).toEqual(google);
    put(".claude/settings.json", JSON.stringify({ env: { CLAUDE_CODE_USE_FOUNDRY: "1" } }));
    expect(await reached(claude, [...azure, "AWS_SECRET_ACCESS_KEY", "GOOGLE_APPLICATION_CREDENTIALS"])).toEqual(azure);
  });

  it.skipIf((await defaultComputerKind()) === "host")("are kept from the commands that Claude runs in its sandbox", async () => {
    set("AWS_SECRET_ACCESS_KEY");
    vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", "1");
    await reached((binaryPath) => new ClaudeCodeAdapter({ binaryPath }), []);
    const { args } = JSON.parse(started()) as { args: string[] };
    const settings = args.flatMap((arg) => /^(?:--settings=)?(\{.*\})$/s.exec(arg)?.[1] ?? []).map((text) => JSON.parse(text) as { sandbox?: { credentials?: { envVars?: unknown[] } } });
    expect(settings.find((one) => one.sandbox)?.sandbox?.credentials?.envVars).toContainEqual({ name: "AWS_SECRET_ACCESS_KEY", mode: "deny" });
  });

  it("reach Codex when its own settings name them", async () => {
    const codex = (opts: { personalMcpServers?: boolean; args?: string[] } = {}) => (binaryPath: string) => new CodexAppServerAdapter({ binaryPath, ...opts });
    const names = ["OPENROUTER_API_KEY", "AZURE_OPENAI_API_KEY", "TEAM_HEADER_SECRET", "OLD_API_KEY", "MCP_AUTH_TOKEN", "MCP_OTHER_TOKEN", "AWS_SECRET_ACCESS_KEY", "OPENAI_API_KEY"];
    set(...names);
    expect(await reached(codex(), names)).toEqual(["OPENAI_API_KEY"]);
    put(".codex/config.toml", `
model_provider = "openrouter" # was "azure"
[model_providers.openrouter]
base_url = "https://openrouter.ai/api/v1#a"
env_key = "OPENROUTER_API_KEY"
# env_key = "OLD_API_KEY"
env_http_headers = { "X-Team" = "TEAM_HEADER_SECRET" }

[model_providers]
azure = { name = "Azure", env_key = 'AZURE_OPENAI_API_KEY' }
[mcp_servers.docs]
bearer_token_env_var = "MCP_AUTH_TOKEN"
[mcp_servers.more]
env_vars = [
  "MCP_OTHER_TOKEN",
]
`);
    const own = ["OPENROUTER_API_KEY", "AZURE_OPENAI_API_KEY", "TEAM_HEADER_SECRET"];
    expect(await reached(codex(), names)).toEqual([...own, "OPENAI_API_KEY"]);
    expect(await reached(codex({ personalMcpServers: true }), names)).toEqual([...own, "MCP_AUTH_TOKEN", "MCP_OTHER_TOKEN", "OPENAI_API_KEY"]);
    put(".codex/config.toml", 'model_provider = "amazon-bedrock"\n');
    expect(await reached(codex(), names)).toEqual(["AWS_SECRET_ACCESS_KEY", "OPENAI_API_KEY"]);
    put(".codex/config.toml", "");
    expect(await reached(codex({ args: ["-c", 'model_providers.mine.env_key="OPENROUTER_API_KEY"', "app-server"] }), names)).toEqual(["OPENROUTER_API_KEY", "OPENAI_API_KEY"]);
  });

  it("reach Codex also when it is asked whether it can make images", async () => {
    set("OPENROUTER_API_KEY");
    put(".codex/config.toml", '[model_providers.openrouter]\nenv_key = "OPENROUTER_API_KEY"\n');
    const program = path.join(top, "codex.mjs");
    // Signed in only while it has the variable, and it notes which others it was given.
    fs.writeFileSync(program, `#!/usr/bin/env node
import fs from "node:fs"; import readline from "node:readline";
fs.writeFileSync(${JSON.stringify(path.join(top, "seen.json"))}, JSON.stringify({ env: process.env }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  const result = method === "account/read" ? { account: process.env.OPENROUTER_API_KEY ? { type: "apiKey" } : null, requiresOpenaiAuth: true } : method === "modelProvider/capabilities/read" ? { imageGeneration: true } : {};
  if (id) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`, { mode: 0o755 });
    expect(await new CodexAppServerAdapter({ binaryPath: program }).imageSupport()).toEqual({ ready: true, models: [] });
    const { env } = JSON.parse(started()) as { env: Record<string, string> };
    expect(OTHERS.filter((name) => env[name] !== undefined)).toEqual([]);
  });

  it("reach Gemini CLI through the Agent Client Protocol, and no other agent there", async () => {
    const names = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "OPENAI_API_KEY"];
    const gemini = names.slice(0, 3);
    set(...names);
    expect(await reached((command) => new AcpAdapter({ id: "gemini", label: "Gemini CLI", command, args: ["--acp"] }), names)).toEqual(gemini);
    expect(await reached((command) => new AcpAdapter({ id: "mine", label: "Mine", command, args: ["-y", "@google/gemini-cli@latest", "--acp"] }), names)).toEqual(gemini);
    expect(await reached((command) => new AcpAdapter({ id: "goose", label: "Goose", command, args: ["acp"] }), names)).toEqual([]);
    expect(await reached((binaryPath) => new AntigravityAcpAdapter({ binaryPath }), names)).toEqual(gemini);
  });
});
