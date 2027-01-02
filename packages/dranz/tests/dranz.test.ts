import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PKG_DIR = path.resolve(import.meta.dirname, "..");
const PKG = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8")) as {
  name: string;
  engines: { node: string };
  sideEffects: string[];
  exports: Record<string, string | { types: string; default: string }>;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional?: boolean }>;
};

describe("the README, which is the page on npm", () => {
  for (const file of [path.join(PKG_DIR, "README.md"), path.join(PKG_DIR, "../../README.md")]) {
    const text = fs.readFileSync(file, "utf8");
    const page = /```tsx\n([\s\S]*?)```/.exec(text)?.[1] ?? "";

    it(`${path.relative(path.join(PKG_DIR, "../.."), file)} has a page that a new Vite app can use as it is`, () => {
      expect(page).toContain("export default function App()");
      expect(page).toContain("agent.error");
      expect(text).toContain("npm run build && node server.ts");
    });

    it(`${path.relative(path.join(PKG_DIR, "../.."), file)} names what the terminal and Claude Code need`, () => {
      for (const name of ["@xterm/xterm", "@xterm/addon-fit", "@anthropic-ai/claude-agent-sdk"]) expect(text).toContain(name);
    });
  }
});

describe("dranz unified package", () => {
  it("runs no text as code, in any file it ships", () => {
    const files = fs.readdirSync(path.join(PKG_DIR, "dist"), { recursive: true, encoding: "utf8" }).filter((file) => /\.[cm]?js$/.test(file));
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) expect(/\beval\(|new Function\(/.test(fs.readFileSync(path.join(PKG_DIR, "dist", file), "utf8")), file).toBe(false);
  });

  it("exposes all documented subpaths with existing built files", () => {
    const required = [
      ".",
      "./server",
      "./react",
      "./ui",
      "./ui/terminal",
      "./ui/blocks",
      "./ui/tokens.css",
      "./ui/classic.css",
      "./ui/styles.css",
      "./ui/theme.css",
      "./ui/tokens.json",
      "./ui/components.json",
      "./ui/registry/*",
      "./claude",
      "./codex",
      "./antigravity",
      "./grok",
      "./ollama",
      "./lmstudio",
      "./venice",
      "./openai-compatible",
      "./providers",
      "./handoff",
      "./permissions",
      "./mcp",
      "./types",
      "./package.json",
    ];
    for (const sub of required) {
      expect(PKG.exports[sub], `missing export ${sub}`).toBeDefined();
      if (sub.includes("*")) continue;
      const target = PKG.exports[sub]!;
      const files = typeof target === "string" ? [target] : [target.types, target.default];
      for (const rel of files) {
        expect(fs.existsSync(path.join(PKG_DIR, rel)), `missing file ${rel} for ${sub}`).toBe(true);
      }
    }
  });

  it("keeps heavy UI/terminal dependencies as optional peers and removes the 37 MB openai SDK", () => {
    expect(PKG.dependencies.openai).toBeUndefined();
    expect(PKG.peerDependencies.openai).toBeUndefined();
    expect(PKG.dependencies.ai).toBeDefined();
    expect(PKG.dependencies["@ai-sdk/openai-compatible"]).toBeDefined();
    expect(PKG.dependencies.react).toBeUndefined();
    expect(PKG.dependencies["react-dom"]).toBeUndefined();
    expect(PKG.dependencies["@xterm/xterm"]).toBeUndefined();
    expect(PKG.dependencies.tailwindcss).toBeUndefined();
    for (const peer of ["react", "react-dom", "tailwindcss", "@xterm/xterm", "@xterm/addon-fit"]) {
      expect(PKG.peerDependencies[peer], `missing peer ${peer}`).toBeDefined();
      expect(PKG.peerDependenciesMeta[peer]?.optional, `${peer} must be optional`).toBe(true);
    }
    expect(PKG.engines.node).toBe(">=22.18.0");
    expect(PKG.peerDependencies.react).toBe(">=19.0.0");
    expect(PKG.peerDependencies["react-dom"]).toBe(">=19.0.0");
    expect(PKG.sideEffects).toContain("**/*.css");
  });

  it("uses Vercel AI SDK with zero openai SDK or @dranz-oss/* references in built JS", () => {
    const loop = fs.readFileSync(path.join(PKG_DIR, "dist/providers/openai-loop.js"), "utf8");
    expect(loop).toContain("@ai-sdk/openai-compatible");
    expect(loop).not.toMatch(/from\s+["']openai["']/);
    expect(loop).not.toContain("@dranz-oss/");
  });

  it("loads core subpaths cleanly", async () => {
    const root = await import("../dist/index.js");
    const server = await import("../dist/agent/server/index.js");
    const claude = await import("../dist/providers/adapters/claude-code.js");
    const codex = await import("../dist/providers/adapters/codex-app-server.js");
    const grok = await import("../dist/providers/adapters/grok-acp.js");
    const ollama = await import("../dist/providers/adapters/ollama.js");
    const perms = await import("../dist/handoff/entries/permissions.js");
    const handoff = await import("../dist/handoff/index.js");
    const mcp = await import("../dist/mcp/index.js");
    const types = await import("../dist/protocol/index.js");

    expect(typeof root.createAgentServer).toBe("function");
    expect(typeof root.createModelPin).toBe("function");
    expect(typeof server.createAgentServer).toBe("function");
    expect(typeof server.serve).toBe("function");
    expect(typeof claude.ClaudeCodeAdapter).toBe("function");
    expect(typeof codex.CodexAppServerAdapter).toBe("function");
    expect(typeof grok.GrokAcpAdapter).toBe("function");
    expect(typeof ollama.OllamaAdapter).toBe("function");
    expect(typeof perms.evaluatePermission).toBe("function");
    expect(typeof handoff.DranzStore).toBe("function");
    expect(typeof mcp.createDranzMcpServer).toBe("function");
    expect(typeof types.VERSION).toBe("string");
  });
});
