#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ArtifactStore, DranzStore } from "@dranz-oss/handoff";
import {
  AntigravityAcpAdapter,
  ClaudeCodeAdapter,
  CodexAppServerAdapter,
  LmStudioAdapter,
  OllamaAdapter,
  ProviderRegistry,
  TeamOrchestrator,
  VeniceAdapter,
} from "@dranz-oss/providers";
import { createDranzMcpServer } from "./server.js";

async function main(): Promise<void> {
  const dataDir = process.env.DRANZ_DATA_DIR?.trim() || path.join(os.homedir(), ".dranz-oss");
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(dataDir, 0o700);
    } catch {
      // Best-effort permission hardening on platforms/filesystems supporting POSIX modes.
    }
  }

  const workspaceDir = path.resolve(process.env.DRANZ_MCP_CWD?.trim() || process.cwd());
  const store = new DranzStore(path.join(dataDir, "dranz.db"));
  const artifacts = new ArtifactStore(dataDir);
  const registry = new ProviderRegistry();
  registry.register(new VeniceAdapter());
  registry.register(new AntigravityAcpAdapter());
  registry.register(new ClaudeCodeAdapter());
  registry.register(new CodexAppServerAdapter());
  registry.register(new OllamaAdapter());
  registry.register(new LmStudioAdapter());

  const orchestrator = new TeamOrchestrator({ store, registry });
  const server = createDranzMcpServer({
    store,
    artifacts,
    orchestrator,
    lockedProjectPath: workspaceDir,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[dranz-mcp]", err);
  process.exit(1);
});
