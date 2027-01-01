import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAgentServer, type AgentServerOptions } from "@dranz-oss/agent/server";
import { fakeModel, type FakeModel } from "@dranz-oss/agent/testing";
import type { AgentMessage } from "../src/shared.js";
import { until } from "./fake-provider.js";

let folder: string;
let model: FakeModel;
const cwd = process.cwd();
const servers: Array<{ close(): Promise<void> }> = [];

beforeEach(async () => {
  folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "old-store-")));
  fs.mkdirSync(path.join(folder, "app"));
  vi.stubEnv("DRANZ_HOME", path.join(folder, "home"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  model = await fakeModel({ pause: 0, reply: ({ said }) => `You said ${said}.` });
  process.chdir(path.join(folder, "app"));
});
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  await model.close();
  process.chdir(cwd);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(folder, { recursive: true, force: true });
});

function start(options: Partial<AgentServerOptions>) {
  const agent = createAgentServer({ providers: [{ baseUrl: model.url, providerLabel: "Test" }], ...options });
  servers.push(agent);
  const call = (route: string, body?: unknown) =>
    agent.handler(new Request(`http://localhost:1/api/agent${route}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${agent.token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const messages = (thread: string) => (agent.store.db.prepare("SELECT message_json FROM agent_messages WHERE thread_id = ? ORDER BY position").all(thread) as Array<{ message_json: string }>).map((m) => JSON.parse(m.message_json) as AgentMessage);
  const say = async (text: string, threadId?: string) => {
    const res = await call("/messages", { text, ...(threadId ? { threadId } : {}) });
    expect(res.ok, await res.clone().text()).toBe(true);
    const thread = ((await res.json()) as { threadId: string }).threadId;
    await until(() => messages(thread).at(-1)?.text === `You said ${text}.` && !messages(thread).at(-1)?.status, "the reply");
    return thread;
  };
  return { agent, say, messages };
}

/** An app that kept its threads in the project folder, as a chat without tools does. */
async function oldApp() {
  const before = start({ tools: false });
  const first = await before.say("The gate code is teal");
  await before.say("And the bell is broken", first);
  const second = await before.say("Something else");
  before.agent.store.recordDecision({ threadId: first, statement: "Open at nine", sourceProvider: "openai-compatible" as never, recordedBy: "user" });
  before.agent.store.rememberMemory({ scope: "global", kind: "preference", key: "tone", value: "Short answers", source: "user" });
  await servers.pop()!.close();
  expect(fs.existsSync(".dranz/agent.db")).toBe(true);
  return { first, second, shown: before };
}

it("keeps every message when the threads move out of the agent's reach, and goes on from them", async () => {
  const { first, second } = await oldApp();
  const { agent, say, messages } = start({ project: "." });
  expect(fs.existsSync(".dranz/agent.db")).toBe(false);
  expect(agent.store.listThreads().map((t) => t.id).toSorted()).toEqual([first, second].toSorted());
  expect(messages(first).map((m) => m.text)).toEqual(["The gate code is teal", "You said The gate code is teal.", "And the bell is broken", "You said And the bell is broken."]);
  expect(agent.store.getThread(first)?.title).toContain("gate code");
  expect(agent.store.search("teal", { threadId: first }).length).toBeGreaterThan(0);

  // A model that is not on this computer may still answer, and it is told what was said.
  expect(agent.store.getThread(first)?.privacyTier).toBe("team_subscriptions");
  await say("Go on", first);
  expect(model.requests.at(-1)!.all).toContain("The gate code is teal");
});

it("brings notes and decisions along, as the agent's own", async () => {
  const { first } = await oldApp();
  const { agent } = start({ project: "." });
  expect(agent.store.listDecisions(first)).toMatchObject([{ statement: "Open at nine", recordedBy: "agent" }]);
  expect(agent.store.listMemoryNodes({ status: "all" })).toMatchObject([{ value: "Short answers", trustTier: "agent_inferred" }]);
});

it("keeps the old file, and says where it is when it cannot be read", async () => {
  await oldApp();
  fs.writeFileSync(".dranz/agent.db", "not a database at all, but someone's only copy");
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(`.dranz/agent.db${suffix}`, { force: true });
  const { agent } = start({ project: "." });
  expect(agent.store.listThreads()).toEqual([]);
  const said = vi.mocked(console.warn).mock.calls.flat().join(" ");
  const kept = /they are in (\S+\.db)/.exec(said)?.[1];
  expect(fs.readFileSync(kept!, "utf8")).toContain("someone's only copy");
});

it("never makes a thread looser than this server's own setting", async () => {
  const { first } = await oldApp();
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(".dranz/agent.db");
  db.prepare("UPDATE threads SET permission_mode = 'full_auto' WHERE id = ?").run(first);
  db.close();
  const { agent } = start({ project: ".", permissionMode: "scoped_auto", routing: "local_first" });
  expect(agent.store.getThread(first)).toMatchObject({ permissionMode: "scoped_auto", privacyTier: "strict_local" });
});
