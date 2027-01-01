import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HybridRoutingMode, ProviderId } from "@dranz-oss/protocol";
import { createAgentServer, type AgentSnapshot } from "@dranz-oss/agent/server";
import { fakeProvider, until } from "./fake-provider.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function at(id: ProviderId, endpoint: string) {
  const provider = fakeProvider(id);
  const probe = provider.adapter.probe;
  provider.adapter.probe = async (opts) => ({ ...(await probe(opts)), endpoint });
  return provider;
}

function open(routing: HybridRoutingMode, { store = ":memory:", ollama = "http://127.0.0.1:11434", maxAgents = 1 } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-routing-")));
  cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder });
  const local = at("ollama", ollama);
  const venice = at("venice", "https://api.venice.ai/api/v1");
  // Venice is named first, so nothing here can pass by luck of the order.
  const agent = createAgentServer({ providers: [venice.adapter, local.adapter], project: folder, store: store === ":memory:" ? store : path.join(folder, store), routing, maxAgents });
  cleanups.push(() => agent.close());
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${agent.token}` };
  const post = async (route: string, body: unknown) => {
    const res = await agent.handler(new Request(`http://localhost:4321/api/agent${route}`, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as { threadId: string; error?: string; leaving?: string } };
  };
  const look = async (thread = "latest") => {
    const res = await agent.handler(new Request(`http://localhost:4321/api/agent/events?thread=${thread}`, { headers }));
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("\n\n")) text += (await reader.read()).value ?? "";
    await reader.cancel();
    return JSON.parse(text.split("\n\n")[0]!.replace(/^data: /, "")) as AgentSnapshot;
  };
  const say = async (body: object) => {
    const answer = await post("/messages", { text: "Hi", ...body });
    if (answer.status === 202) await until(() => agent.store.db.prepare("SELECT 1 FROM agent_messages WHERE thread_id = ? AND json_extract(message_json, '$.role') = 'assistant' AND json_extract(message_json, '$.status') IS NULL").get(answer.body.threadId));
    return answer;
  };
  return { agent, folder, local, venice, post, look, say };
}
const VENICE = { provider: "venice", model: "venice-big" };

describe("where a thread may run", () => {
  it("keeps a local-only thread here after its first message, whatever a page asks for", async () => {
    const { local, venice, post, look, say } = open("local_first", { maxAgents: 3 });
    const { threadId } = (await say({ routing: "local_only" })).body;
    expect((await look()).thread).toMatchObject({ provider: "ollama", routing: { mode: "local_only", mayLeave: false } });
    expect((await post(`/threads/${threadId}/route`, VENICE)).status).toBe(403);
    expect((await say({ routing: "local_only", route: VENICE, leave: true })).status).toBe(403);
    expect(local.requests[0]!.privacyTier).toBe("strict_local");
    expect(venice.requests).toEqual([]);
  });

  it("asks once per thread before anything leaves, and saves nothing until then", async () => {
    const { venice, look, say } = open("local_first");
    const refused = await say({ route: VENICE });
    expect(refused).toMatchObject({ status: 409, body: { leaving: "Venice" } });
    expect((await look()).threads).toEqual([]);
    const { threadId } = (await say({ route: VENICE, leave: true })).body;
    expect((await look()).messages.at(-1)).toMatchObject({ provider: "venice", locationLabel: "Sent to Venice" });
    expect((await say({ threadId })).status).toBe(202);
    await until(() => venice.requests.length === 2);
    expect((await say({ route: VENICE })).status).toBe(409);
  });

  it("does not take a server on another computer for a local one", async () => {
    const { local, say } = open("local_only", { ollama: "http://192.168.1.20:11434" });
    expect((await say({ route: { provider: "ollama", model: "ollama-big" } })).status).toBe(403);
    expect(local.requests).toEqual([]);
  });

  it("does not take a model that Ollama runs on its own servers for a local one", async () => {
    const { local, say } = open("local_first");
    const probe = local.adapter.probe;
    local.adapter.probe = async (opts) => {
      const status = await probe(opts);
      return { ...status, models: [{ id: "huge-cloud", label: "Huge", isDefault: true, remoteHost: "https://ollama.com:443" }, ...status.models.map((m) => ({ ...m, isDefault: false }))] };
    };
    const cloud = { provider: "ollama", model: "huge-cloud" };
    expect(await say({ route: cloud })).toMatchObject({ status: 409, body: { leaving: "ollama.com" } });
    expect((await say({ route: cloud, routing: "local_only", leave: true })).status).toBe(403);
    expect(local.requests).toEqual([]);
    await say({});
    expect(local.requests[0]!.pin.model).toBe("ollama-small");
  });

  it("moves the thread with the mode, and never picks what Venice should cost", async () => {
    const { venice, post, look, say } = open("local_first");
    const { threadId } = (await say({})).body;
    await post(`/threads/${threadId}/routing`, { mode: "venice_only" });
    expect((await look()).thread).toMatchObject({ provider: "venice", model: "" });
    expect((await say({ threadId, leave: true })).body.error).toBe("Choose a model first.");
    await post(`/threads/${threadId}/routing`, { mode: "local_only" });
    expect((await look()).thread).toMatchObject({ provider: "ollama", model: "ollama-big", routing: { mode: "local_only" } });
    expect(venice.requests).toEqual([]);
  });

  it("offers Venice when a conversation gets long, and only offers", async () => {
    const { local, look, say } = open("local_first");
    await say({ text: "a".repeat(30_000) });
    expect((await look()).thread).toMatchObject({ provider: "ollama", routing: { offer: "This conversation is getting long for a local model." } });
    expect(local.requests).toHaveLength(1);
  });
});

describe("a single question to the model", () => {
  const down = (provider: ReturnType<typeof at>) => {
    const probe = provider.adapter.probe;
    provider.adapter.probe = async (opts) => ({ ...(await probe(opts)), available: false, models: [], reason: "Ollama is not running." });
  };

  it.each(["local_only", "local_first", "venice_only"] as const)("stays on this computer with %s, also when the local model is not running", async (routing) => {
    const { agent, local, venice } = open(routing);
    expect(await agent.ask("My diary")).toBe("Hello.");
    expect(local.requests[0]).toMatchObject({ prompt: "My diary", privacyTier: "strict_local" });
    await expect(agent.ask("My diary", { model: VENICE })).rejects.toThrow(routing === "local_only" ? "stays on this computer" : "Nobody has agreed to send this to venice");
    const without = open(routing);
    down(without.local);
    await expect(without.agent.ask("My diary")).rejects.toThrow("Ollama is not running.");
    expect([...venice.requests, ...without.venice.requests, ...without.local.requests]).toEqual([]);
  });

  it("leaves only after a yes, and never with local_only", async () => {
    const only = open("local_only");
    down(only.local);
    await expect(only.agent.ask("My diary", { mayLeave: true })).rejects.toThrow("Ollama is not running.");
    expect(only.venice.requests).toEqual([]);

    const first = open("local_first");
    await first.agent.ask("Hi", { mayLeave: true });
    expect([first.local.requests.length, first.venice.requests.length]).toEqual([1, 0]);
    // Ollama lists one of its own servers' models first. The one that runs here still answers.
    const both = open("local_first");
    const probe = both.local.adapter.probe;
    both.local.adapter.probe = async (opts) => {
      const status = await probe(opts);
      return { ...status, models: [{ id: "big-cloud", label: "Big", remoteHost: "https://ollama.com" }, ...status.models] };
    };
    await both.agent.ask("Hi", { mayLeave: true });
    expect(both.local.requests[0]!.pin.model).not.toBe("big-cloud");

    const without = open("local_first");
    down(without.local);
    await without.agent.ask("Hi", { mayLeave: true });
    expect(without.venice.requests[0]!.privacyTier).toBe("team_subscriptions");

    const venice = open("venice_only");
    await venice.agent.ask("Hi", { mayLeave: true });
    expect(venice.venice.requests[0]!.privacyTier).toBe("venice_plus_local");
  });

  it("does not take a server elsewhere for a local one because of its name", async () => {
    const { agent, local, venice } = open("local_only", { ollama: "http://10.0.0.8:11434" });
    await expect(agent.ask("My diary")).rejects.toThrow("No model on this computer is ready to answer.");
    expect([...local.requests, ...venice.requests]).toEqual([]);
  });
});
