import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAgentServer, defineTool, type AgentMessage, type AgentServerOptions } from "@dranz-oss/agent/server";
import { fakeModel, type FakeModelOptions } from "@dranz-oss/agent/testing";
import { MessageTable } from "../src/server/messages.js";
import { fakeProvider, until } from "./fake-provider.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function start(options: Partial<AgentServerOptions>) {
  const agent = createAgentServer({ store: ":memory:", tools: false, ...options } as AgentServerOptions);
  cleanups.push(() => agent.close());
  const call = async (route: string, body?: unknown) => {
    const res = await agent.handler(new Request(`http://localhost:4321/api/agent${route}`, {
      headers: { Authorization: `Bearer ${agent.token}`, "Content-Type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    }));
    return { status: res.status, json: () => res.json() as Promise<unknown> };
  };
  /** The conversation as a page that opens now gets it. */
  const read = async (thread: string): Promise<{ messages: AgentMessage[]; status: string; approvals: Array<{ id: string; toolName: string }> }> => {
    const leave = new AbortController();
    const res = await agent.handler(new Request(`http://localhost:4321/api/agent/events?thread=${thread}`, { signal: leave.signal, headers: { Authorization: `Bearer ${agent.token}` } }));
    const { value } = await res.body!.pipeThrough(new TextDecoderStream()).getReader().read();
    leave.abort();
    return JSON.parse(value!.split("\n\n")[0]!.replace(/^data: /, "")) as never;
  };
  const send = async (text: string) => ((await (await call("/messages", { text })).json()) as { threadId: string }).threadId;
  const ended = async (thread: string) => {
    let now = await read(thread);
    for (let i = 0; i < 200 && now.status !== "ready"; i++) {
      // Without a sandbox, as on Windows, a tool server starts only after a yes.
      for (const { id, toolName } of now.approvals) if (toolName === "mcp_server") await call(`/threads/${thread}/approvals/${id}`, { choice: "once" });
      await new Promise((r) => setTimeout(r, 20));
      now = await read(thread);
    }
    return now.messages.at(-1)!;
  };
  return { agent, call, send, ended };
}

async function withModel(model: FakeModelOptions, options: Partial<AgentServerOptions> = {}) {
  const fake = await fakeModel({ pause: 1, ...model });
  cleanups.push(() => fake.close());
  return start({ providers: [{ baseUrl: fake.url, providerLabel: "Test" }], ...options });
}

describe("one part breaks and the rest goes on", () => {
  it("still offers the other providers when the check of one goes wrong", async () => {
    const [good, bad] = [fakeProvider("claude"), fakeProvider("codex")];
    bad.adapter.probe = async () => { throw new Error("The config file cannot be read."); };
    const { call, send, ended } = start({ providers: [bad.adapter, good.adapter] });
    const models = (await (await call("/models")).json()) as unknown as { providers: Array<{ id: string; available: boolean; reason?: string }>; route: { provider: string } };
    expect(models.providers.map((p) => [p.id, p.available, p.reason])).toEqual([["codex", false, "The config file cannot be read."], ["claude", true, undefined]]);
    expect(models.route.provider).toBe("claude");
    expect((await ended(await send("Hello"))).text).toBe("Hello.");
  });

  it("ends the turn with the reason, and not the server, when nothing can be written down", async () => {
    const provider = fakeProvider();
    let full = false;
    const save = MessageTable.prototype.save;
    vi.spyOn(MessageTable.prototype, "save").mockImplementation(function (this: MessageTable, ...args) {
      if (full) throw new Error("database or disk is full");
      return save.apply(this, args);
    });
    provider.does(async ({ say }) => {
      say("One ");
      await new Promise((r) => setTimeout(r, 30));
      full = true;
      for (let i = 0; i < 60; i++) { say("more "); await new Promise((r) => setTimeout(r, 25)); }
    });
    const { call, send } = start({ providers: [provider.adapter] });
    const thread = await send("Go on for a while");
    await until(() => full, "the disk to be full");
    let status = "";
    for (let i = 0; i < 150 && status !== "free"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      status = (await call(`/threads/${thread}/permission-mode`, { permissionMode: "ask" })).status < 500 ? status : "";
      const answer = await call("/messages", { text: "Still there?", threadId: thread });
      if (answer.status !== 409) status = "free";
    }
    expect(status).toBe("free");
    full = false;
    provider.does(async ({ say }) => say("Yes."));
    expect((await call("/models")).status).toBe(200);
  });

  it("names a tool server that did not start in the answer", async () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-break-")));
    cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
    const { send, ended } = await withModel({ reply: () => "Done without it." }, { tools: undefined, project: folder, mcpServers: [{ name: "shop", command: path.join(os.tmpdir(), "no-such-program-here") }] });
    const { text } = await ended(await send("Look in the shop"));
    expect(text).toContain("Done without it.");
    expect(text).toContain('The tool server "shop" did not start');
  });
});

it("hears nothing more from a provider that goes on after its turn is over", async () => {
  const provider = fakeProvider();
  let late: (() => void) | undefined;
  provider.does(async ({ say }) => { say("Done."); late = () => say(" And more."); });
  const { agent, send, ended } = start({ providers: [provider.adapter] });
  const thread = await send("Hello");
  expect((await ended(thread)).text).toBe("Done.");
  late!();
  await new Promise((r) => setTimeout(r, 150));
  expect((await ended(thread)).text).toBe("Done.");
  late!();
  await agent.close();
  await new Promise((r) => setTimeout(r, 150));
});

describe("a tool of the app's own", () => {
  it("hears that the person pressed Stop", async () => {
    let signal: AbortSignal | undefined;
    const slow = defineTool({
      name: "import_orders", description: "Takes long.", input: z.object({}), ask: false,
      run: (_, context) => new Promise((resolve) => { signal = context.signal; signal.addEventListener("abort", () => resolve("stopped")); }),
    });
    const { call, send, ended } = await withModel({ reply: ({ results }) => (results.length ? "Done." : { tool: "import_orders", input: {} }) }, { tools: [slow], builtInTools: false });
    const thread = await send("Import them");
    await until(() => signal !== undefined, "the tool to run");
    expect(signal!.aborted).toBe(false);
    await call(`/threads/${thread}/stop`, {});
    await until(() => signal!.aborted, "the tool to hear of it");
    expect((await ended(thread)).status).toBe("stopped");
  });

  it("keeps no permission from an answer it has to refuse", async () => {
    const provider = fakeProvider();
    provider.does(async ({ act, say }) => { await act({ name: "Bash", input: { command: "npm publish" } }); say("ok"); });
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-break-")));
    cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
    const { agent, call, send } = start({ providers: [provider.adapter], project: folder, tools: undefined });
    const thread = await send("Publish");
    const waiting = async () => {
      const leave = new AbortController();
      const res = await agent.handler(new Request(`http://localhost:4321/api/agent/events?thread=${thread}`, { signal: leave.signal, headers: { Authorization: `Bearer ${agent.token}` } }));
      const { value } = await res.body!.pipeThrough(new TextDecoderStream()).getReader().read();
      leave.abort();
      return (JSON.parse(value!.split("\n\n")[0]!.replace(/^data: /, "")) as { approvals: Array<{ id: string }> }).approvals[0]?.id;
    };
    let id: string | undefined;
    for (let i = 0; i < 100 && !id; i++) { await new Promise((r) => setTimeout(r, 20)); id = await waiting(); }
    expect((await call(`/threads/${thread}/approvals/${id}`, { choice: "branch", input: { command: "ls" } })).status).toBe(400);
    expect(await (await call("/grants")).json()).toEqual({ grants: [] });
    await call(`/threads/${thread}/approvals/${id}`, { choice: "deny" });
  });
});
