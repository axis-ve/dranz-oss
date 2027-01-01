import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CONVERSATION_EVENTS, type DranzStore } from "@dranz-oss/handoff";
import {
  MemoryKindSchema, MemoryScopeSchema, PermissionModeSchema, PrivacyTierSchema, ProviderIdSchema,
  type PermissionMode, type PrivacyTier, type ThreadEventType,
} from "@dranz-oss/protocol";
import { z } from "zod";
import type { AgentMessage } from "../shared.js";
import { MessageTable } from "./messages.js";

const words = z.string().min(1);
const maybe = z.string().nullish().transform((v) => v || undefined);
const json = z.string().transform((text, ctx): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Said below. */ }
  ctx.addIssue({ code: "custom", message: "not an object" });
  return z.NEVER;
});

const ROWS = {
  projects: z.object({ id: words, name: words, path: words, privacy_tier: PrivacyTierSchema.catch("team_subscriptions") }),
  threads: z.object({
    id: words, project_id: words, title: z.string(), active_provider: ProviderIdSchema, active_model: z.string(), active_effort: maybe,
    permission_mode: PermissionModeSchema.catch("ask"), privacy_tier: PrivacyTierSchema.catch("team_subscriptions"), created_at: words, updated_at: words,
  }),
  events: z.object({
    id: words, thread_id: words, type: z.enum(CONVERSATION_EVENTS as [ThreadEventType, ...ThreadEventType[]]), provider: ProviderIdSchema.nullish().catch(undefined), model: maybe,
    payload_json: json, created_at: words,
  }),
  agent_messages: z.object({ thread_id: words, message_json: json.pipe(z.looseObject({ id: words, role: z.enum(["user", "assistant"]), text: z.string() })) }),
  decisions: z.object({ thread_id: words, statement: words, rationale: maybe, scope: maybe, status: z.literal("active"), source_provider: ProviderIdSchema }),
  memory_nodes: z.object({ project_id: maybe, scope: MemoryScopeSchema, kind: MemoryKindSchema, mem_key: words, mem_value: words, status: z.literal("active"), is_latest: z.literal(1) }),
};

/** The order in which they arrived. A table made elsewhere may have no such column. */
const ORDER: Partial<Record<keyof typeof ROWS, string>> = { events: "seq", agent_messages: "position", memory_nodes: "seq" };

export interface MoveDefaults {
  /** What this server gives a new thread. */
  permissionMode: PermissionMode;
  privacyTier: PrivacyTier;
  /** Threads of the first folder belong to the second from now on: a chat got a project to work in. */
  folder?: { from: string; to: string };
}

const stricter = <T>(order: readonly T[], a: T, b: T): T => order[Math.min(order.indexOf(a), order.indexOf(b))]!;
const PRIVACY: readonly PrivacyTier[] = ["strict_local", "venice_plus_local", "team_subscriptions"];

/**
 * Brings the threads of a store that an agent could write to into a new one. What was said comes along as it is. So do notes
 * and decisions, but as the agent's own: whether the person confirmed them can no longer be known. What was allowed, a session
 * to resume and a looser setting than this server's do not count. Rows are read as plain data and go in through the new store,
 * so nothing built into the old file can act. Returns how many threads came along.
 */
export function bringThreadsOver(file: string, store: DranzStore, defaults: MoveDefaults): number {
  const old = new DatabaseSync(file, { readOnly: true });
  try {
    old.exec("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;");
    const tables = new Set(
      old.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all()
        .filter(({ sql }) => typeof sql === "string" && !/^\s*CREATE\s+VIRTUAL\b/i.test(sql))
        .map(({ name }) => String(name)),
    );
    const read = <K extends keyof typeof ROWS>(table: K): Array<z.infer<(typeof ROWS)[K]>> => {
      if (!tables.has(table)) return [];
      const rows = old.prepare(`SELECT * FROM ${table}`).all();
      const by = ORDER[table];
      if (by && rows.every((row) => typeof row[by] === "number")) rows.sort((a, b) => Number(a[by]) - Number(b[by]));
      return rows.flatMap((row) => {
        const { data } = ROWS[table].safeParse(row);
        return data ? [data as z.infer<(typeof ROWS)[K]>] : [];
      });
    };

    store.db.exec("BEGIN IMMEDIATE");
    try {
      const projects = new Map<string, string>();
      for (const p of read("projects")) {
        const here = defaults.folder && p.path === defaults.folder.from;
        const { id } = store.createProject({ ...(here ? { name: path.basename(defaults.folder!.to), path: defaults.folder!.to } : { id: p.id, name: p.name, path: p.path }), privacyTier: stricter(PRIVACY, p.privacy_tier, defaults.privacyTier) });
        projects.set(p.id, id);
      }
      const threads = new Map<string, string>();
      for (const t of read("threads")) {
        const projectId = projects.get(t.project_id);
        if (!projectId || threads.has(t.id)) continue;
        store.createThread({
          id: t.id, projectId, title: t.title, activeProvider: t.active_provider, activeModel: t.active_model, activeEffort: t.active_effort, createdAt: t.created_at,
          permissionMode: stricter(PermissionModeSchema.options, t.permission_mode, defaults.permissionMode),
          privacyTier: stricter(PRIVACY, t.privacy_tier, defaults.privacyTier),
        });
        threads.set(t.id, t.updated_at);
      }
      for (const e of read("events")) {
        if (threads.has(e.thread_id)) store.appendEvent({ id: e.id, threadId: e.thread_id, type: e.type, provider: e.provider ?? undefined, model: e.model, payload: e.payload_json, createdAt: e.created_at });
      }
      const messages = new MessageTable(store.db);
      for (const m of read("agent_messages")) if (threads.has(m.thread_id)) messages.save(m.thread_id, m.message_json as unknown as AgentMessage);
      for (const d of read("decisions")) {
        if (threads.has(d.thread_id)) store.recordDecision({ threadId: d.thread_id, statement: d.statement, rationale: d.rationale, scope: d.scope, sourceProvider: d.source_provider, recordedBy: "agent" });
      }
      for (const [id, updatedAt] of threads) store.db.prepare("UPDATE threads SET updated_at = ? WHERE id = ?").run(updatedAt, id);
      store.db.exec("COMMIT");
      // A note goes through the same check as one an agent saves, and one that is refused does not hold up the rest.
      for (const n of read("memory_nodes")) {
        const projectId = n.project_id && projects.get(n.project_id);
        if (n.scope === "project" && !projectId) continue;
        try {
          store.rememberMemory({ scope: n.scope, ...(projectId ? { projectId } : {}), kind: n.kind, key: n.mem_key, value: n.mem_value, source: "commander", trustTier: "agent_inferred" });
        } catch { /* It stays in the old file. */ }
      }
      return threads.size;
    } catch (err) {
      if (store.db.isTransaction) store.db.exec("ROLLBACK");
      throw err;
    }
  } finally {
    old.close();
  }
}
