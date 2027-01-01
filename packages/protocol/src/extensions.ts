import { z } from "zod";
import {
  PermissionModeSchema,
  ProviderIdSchema,
  RiskLevelSchema,
  ToolKindSchema,
} from "./base.js";

/** Checks an `ExtensionPermission`. */
export const ExtensionPermissionSchema = z.enum([
  "read",
  "search",
  "edit",
  "shell",
  "network",
  "git_write",
  "mcp",
  "delegate",
  "handoff",
]);
/** Something an extension may ask to do. */
export type ExtensionPermission = z.infer<typeof ExtensionPermissionSchema>;

/** Checks an `ExtensionToolSpec`. */
export const ExtensionToolSpecSchema = z.object({
  name: z.string().min(1).regex(/^[a-zA-Z0-9._-]+$/),
  description: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  kind: ToolKindSchema.optional(),
  risk: RiskLevelSchema.optional(),
});
/** A tool an extension adds. */
export type ExtensionToolSpec = z.infer<typeof ExtensionToolSpecSchema>;

/** Checks an `ExtensionMcpPreset`. */
export const ExtensionMcpPresetSchema = z
  .object({
    id: z.string().min(1).regex(/^[a-zA-Z0-9._-]+$/),
    name: z.string().min(1),
    description: z.string().min(1).optional(),
    transport: z.enum(["stdio", "sse", "streamable_http"]).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    envKeys: z.array(z.string().min(1)).optional(),
    url: z
      .string()
      .url()
      .refine(
        (raw) => {
          try {
            const proto = new URL(raw).protocol;
            return proto === "http:" || proto === "https:";
          } catch {
            return false;
          }
        },
        { message: "MCP preset url must use http: or https:." },
      )
      .optional(),
    headers: z.record(z.string(), z.string()).optional(),
  })
  .refine((preset) => Boolean(preset.command || preset.url), {
    message: "MCP preset must define either a command or a url.",
  });
/** An MCP server an extension suggests. Secrets are named, never included. */
export type ExtensionMcpPreset = z.infer<typeof ExtensionMcpPresetSchema>;

/** Checks an `ExtensionWorkflow`. */
export const ExtensionWorkflowSchema = z.object({
  id: z.string().min(1).regex(/^[a-zA-Z0-9._-]+$/),
  name: z.string().min(1),
  description: z.string().min(1).optional(),
  trigger: z.string().min(1).optional(),
  steps: z.array(z.string().min(1)).min(1),
  permissions: z.array(ExtensionPermissionSchema).optional(),
});
/** A list of steps an extension offers. */
export type ExtensionWorkflow = z.infer<typeof ExtensionWorkflowSchema>;

const RelativeEntryPathSchema = z
  .string()
  .min(1)
  .refine(
    (entry) => {
      if (entry !== entry.trim()) return false;
      if (/[\x00-\x1f\x7f:]/.test(entry)) return false;
      if (entry.startsWith("/") || entry.startsWith("\\")) {
        return false;
      }
      const segments = entry.replace(/\\/g, "/").split("/");
      return segments.every((seg) => {
        if (!seg || seg === "." || seg === "..") return false;
        // Reject Windows trailing dot/space normalization tricks like ".. /x" or "foo.".
        if (/[. ]$/.test(seg)) return false;
        return true;
      });
    },
    { message: "Extension entry must be a relative path within the extension directory." },
  );

/** Checks an `ExtensionManifest`. */
export const ExtensionManifestSchema = z.object({
  name: z.string().min(1).regex(/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i),
  version: z.string().min(1).regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
  description: z.string().min(1),
  permissions: z.array(ExtensionPermissionSchema).default([]),
  tools: z.array(ExtensionToolSpecSchema).default([]),
  mcpPresets: z.array(ExtensionMcpPresetSchema).default([]),
  workflows: z.array(ExtensionWorkflowSchema).default([]),
  entry: RelativeEntryPathSchema.optional(),
});
/** The file that describes an extension. */
export type ExtensionManifest = z.infer<typeof ExtensionManifestSchema>;

/** Checks a `DranzPolicyFile`. */
export const DranzPolicyFileSchema = z
  .object({
    allowReadPatterns: z.array(z.string().min(1)).default([]),
    denyPatterns: z.array(z.string().min(1)).default([]),
    denyPaths: z.array(z.string().min(1)).default([]),
    requireApprovalPatterns: z.array(z.string().min(1)).default([]),
    defaultMode: PermissionModeSchema.optional(),
  })
  .strict();
/** A repository's own rules for agents, kept in the repository. */
export type DranzPolicyFile = z.infer<typeof DranzPolicyFileSchema>;

/** Checks an `AuditEvent`. */
export const AuditEventSchema = z.object({
  id: z.string().min(1),
  timestamp: z.string().min(1),
  action: z.string().min(1),
  projectId: z.string().min(1).optional(),
  threadId: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  provider: ProviderIdSchema.optional(),
  model: z.string().min(1).optional(),
  toolName: z.string().min(1).optional(),
  toolKind: ToolKindSchema.optional(),
  decision: z.enum(["allow", "ask", "deny"]).optional(),
  risk: RiskLevelSchema.optional(),
  reason: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
/** One line of an audit log. */
export type AuditEvent = z.infer<typeof AuditEventSchema>;

/** Somewhere to send audit events. */
export interface AuditSink {
  record(event: AuditEvent): void | Promise<void>;
  flush?(): void | Promise<void>;
}
