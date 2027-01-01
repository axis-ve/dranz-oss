import { describe, expect, it } from "vitest";
import {
  AuditEventSchema,
  DranzPolicyFileSchema,
  ExtensionManifestSchema,
  ExtensionMcpPresetSchema,
  ExtensionToolSpecSchema,
  ExtensionWorkflowSchema,
  type AuditSink,
} from "@dranz-oss/protocol";

describe("@dranz-oss/protocol extension & policy seams", () => {
  it("validates a complete ExtensionManifest and applies defaults", () => {
    const minimal = ExtensionManifestSchema.parse({
      name: "@example/format-tools",
      version: "1.2.3",
      description: "Adds repository formatting helpers.",
    });
    expect(minimal.permissions).toEqual([]);
    expect(minimal.tools).toEqual([]);
    expect(minimal.mcpPresets).toEqual([]);
    expect(minimal.workflows).toEqual([]);

    const full = ExtensionManifestSchema.parse({
      name: "git-helper",
      version: "0.1.0-alpha.1",
      description: "Read-only git status tools and workflow presets.",
      permissions: ["read", "mcp", "handoff"],
      tools: [
        {
          name: "repo_summary",
          description: "Summarize repository layout.",
          inputSchema: { type: "object", properties: {} },
          kind: "read",
          risk: "low",
        },
      ],
      mcpPresets: [
        {
          id: "local-docs",
          name: "Local Docs MCP",
          transport: "stdio",
          command: "npx",
          args: ["-y", "docs-mcp"],
          envKeys: ["DOCS_DIR"],
        },
        {
          id: "remote-status",
          name: "Status HTTP",
          transport: "streamable_http",
          url: "https://example.com/mcp",
        },
      ],
      workflows: [
        {
          id: "daily-check",
          name: "Daily Check",
          trigger: "manual",
          steps: ["Inspect git status", "Run typecheck"],
          permissions: ["read"],
        },
      ],
      entry: "dist/index.js",
    });

    expect(full.tools).toHaveLength(1);
    expect(full.mcpPresets).toHaveLength(2);
    expect(full.workflows).toHaveLength(1);
    expect(full.entry).toBe("dist/index.js");
  });

  it("rejects invalid ExtensionManifest, tool, MCP preset, and workflow specs", () => {
    // Invalid semver
    expect(() =>
      ExtensionManifestSchema.parse({
        name: "bad-semver",
        version: "v1.0",
        description: "Invalid version format",
      }),
    ).toThrow();

    // Path traversal in entry
    expect(() =>
      ExtensionManifestSchema.parse({
        name: "traversal",
        version: "1.0.0",
        description: "Escapes extension folder",
        entry: "../outside/index.js",
      }),
    ).toThrow();

    // Absolute entry path
    expect(() =>
      ExtensionManifestSchema.parse({
        name: "abs-entry",
        version: "1.0.0",
        description: "Absolute entry path",
        entry: "/usr/local/bin/ext.js",
      }),
    ).toThrow();

    // Unknown permission
    expect(() =>
      ExtensionManifestSchema.parse({
        name: "bad-perm",
        version: "1.0.0",
        description: "Unknown permission",
        permissions: ["root_admin"],
      }),
    ).toThrow();

    // Invalid tool name with spaces
    expect(() =>
      ExtensionToolSpecSchema.parse({
        name: "bad tool name",
        description: "Contains spaces",
      }),
    ).toThrow();

    // MCP preset missing both command and url
    expect(() =>
      ExtensionMcpPresetSchema.parse({
        id: "empty-preset",
        name: "Missing Endpoint",
      }),
    ).toThrow();

    // Workflow with empty steps
    expect(() =>
      ExtensionWorkflowSchema.parse({
        id: "empty-wf",
        name: "Empty Workflow",
        steps: [],
      }),
    ).toThrow();
  });

  it("validates DranzPolicyFileSchema strictly", () => {
    const empty = DranzPolicyFileSchema.parse({});
    expect(empty.allowReadPatterns).toEqual([]);
    expect(empty.denyPatterns).toEqual([]);
    expect(empty.denyPaths).toEqual([]);
    expect(empty.requireApprovalPatterns).toEqual([]);
    expect(empty.defaultMode).toBeUndefined();

    const populated = DranzPolicyFileSchema.parse({
      allowReadPatterns: ["pnpm typecheck", "vitest run *"],
      denyPatterns: ["npm publish*"],
      denyPaths: ["secrets/**", "*.pem"],
      requireApprovalPatterns: ["git push*"],
      defaultMode: "scoped_auto",
    });
    expect(populated.defaultMode).toBe("scoped_auto");

    // Reject unknown keys (catches typos like allow_read_patterns)
    expect(() =>
      DranzPolicyFileSchema.parse({
        allow_read_patterns: ["ls"],
      }),
    ).toThrow();

    // Reject invalid defaultMode
    expect(() =>
      DranzPolicyFileSchema.parse({
        defaultMode: "unsafe_auto",
      }),
    ).toThrow();
  });

  it("validates AuditEventSchema and compiles against AuditSink", async () => {
    const event = AuditEventSchema.parse({
      id: "aud_1",
      timestamp: "2026-12-29T00:00:00.000Z",
      action: "permission.evaluate",
      projectId: "proj_1",
      branch: "main",
      toolName: "run_shell",
      toolKind: "shell",
      decision: "ask",
      risk: "medium",
      reason: "Shell command requires approval",
      metadata: { source: "unit-test" },
    });

    const recorded: string[] = [];
    const sink: AuditSink = {
      record(ev) {
        recorded.push(ev.id);
      },
      flush() {},
    };
    await sink.record(event);
    expect(recorded).toEqual(["aud_1"]);
  });
});
