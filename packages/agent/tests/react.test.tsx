import { page } from "./page.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { serve as listen } from "@hono/node-server";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentServer, type AgentServerOptions } from "@dranz-oss/agent/server";
import { useAgent, useModels, useThreads, type Agent } from "@dranz-oss/agent/react";
import { Composer, AskDock, DiffView, Message, ModelPicker, ThreadSwitcher } from "@dranz-oss/ui";
import { fakeProvider, until } from "./fake-provider.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  document.body.innerHTML = "";
});

/** The kit's components take what the hooks return. If a shape drifts, this stops compiling. */
function App({ url, seen }: { url: string; seen: (agent: Agent) => void }) {
  const agent = useAgent({ url });
  const models = useModels({ url });
  const threads = useThreads({ url });
  seen(agent);
  return (
    <>
      <ThreadSwitcher {...threads} />
      <button onClick={threads.onNewThread}>New</button>
      {threads.items.map((t) => (
        <button key={t.id} data-thread={t.title} onClick={() => threads.onValueChange(t.id)} />
      ))}
      <main>{agent.messages.map((m) => <Message key={m.id} message={m} />)}</main>
      {agent.changes.length > 0 ? <DiffView title="Changes" files={agent.changes} /> : null}
      {agent.approvals[0] ? <AskDock request={agent.approvals[0]} onDecide={agent.answer} /> : null}
      <Composer {...agent.composer} modelSlot={<ModelPicker {...models} />} />
    </>
  );
}

async function open(options: Partial<AgentServerOptions> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "agent-react-"));
  const provider = fakeProvider();
  const make = () => createAgentServer({ providers: [provider.adapter], project: folder, store: ":memory:", ...options });
  let agent = make();
  let server: Server;
  let asked = 0;
  const up = (port = 0) =>
    new Promise<number>((resolve) => {
      server = listen({ fetch: (req: Request) => (asked++, agent.handler(req)), port, hostname: "127.0.0.1" }, (info) => resolve(info.port)) as Server;
    });
  const down = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  const port = await up();
  const url = `http://127.0.0.1:${port}/api/agent`;
  page.happyDOM.setURL(agent.link(`http://127.0.0.1:${port}/`));

  let latest!: Agent;
  const mount = () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    root.render(
      <StrictMode>
        <App url={url} seen={(value) => (latest = value)} />
      </StrictMode>,
    );
    return () => root.unmount();
  };
  const unmount = mount();
  cleanups.push(
    () => fs.rmSync(folder, { recursive: true, force: true }),
    () => agent.close(),
    down,
    unmount,
  );
  await until(() => latest?.status === "ready");
  return {
    provider,
    folder,
    port,
    up,
    down,
    /** Stops the server and starts it again, as a person would. It has another key then. */
    async restart() {
      await down();
      await agent.close();
      agent = make();
      await up(port);
    },
    link: () => agent.link(`http://127.0.0.1:${port}/`),
    asked: () => asked,
    get agent() {
      return latest;
    },
    said: () => [...document.querySelectorAll("main article :is(p, strong)")].map((e) => e.textContent),
    button: (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label) || b.getAttribute("aria-label") === label),
  };
}

describe("hooks", () => {
  it("starts a thread with the first message and draws the reply", async () => {
    const page = await open();
    page.provider.does(async ({ say }) => say("Hello **there**."));
    expect(page.agent.thread).toBeNull();
    expect(page.button("Switch thread: New thread")).toBeTruthy();
    page.agent.composer.onValueChange("Hi");
    await until(() => document.querySelector("textarea")!.value === "Hi");
    page.button("Send")!.click();
    await until(() => page.said().join("|") === "Hi|Hello there.|there");
    await until(() => !page.agent.busy);
    expect(document.querySelector("textarea")!.value).toBe("");
    expect(page.button("Switch thread: Hi")).toBeTruthy();
    expect(page.agent.composer.activeModel).toBe("claude-big");
    expect(page.button("Big")).toBeTruthy();
  });

  it("sends a new chat to the model on the screen, also when that one has stopped by then", async () => {
    const [here, elsewhere] = [fakeProvider("lmstudio"), fakeProvider("claude")];
    const probe = here.adapter.probe;
    const page = await open({ providers: [here.adapter, elsewhere.adapter] });
    await until(() => page.agent.composer.activeModel === "lmstudio-big");
    here.adapter.probe = async (opts) => ({ ...(await probe(opts)), available: false, models: [], reason: "Not running." });
    // The server looks again now, and would choose the other one by itself.
    const key = /agent-key=([^&]+)/.exec(page.link())![1];
    const looked = await fetch(`http://127.0.0.1:${page.port}/api/agent/models?refresh=1`, { headers: { Authorization: `Bearer ${key}` } });
    expect(((await looked.json()) as { route: { provider: string } }).route.provider).toBe("claude");
    void page.agent.send("private words");
    await until(() => here.requests.length + elsewhere.requests.length > 0, "the message to arrive");
    expect([here.requests.length, elsewhere.requests.length]).toEqual([1, 0]);
  });

  it("answers a question from the dock", async () => {
    const page = await open();
    const file = path.join(page.folder, "a.txt");
    page.provider.does(async ({ act }) => {
      await act({ name: "Write", input: { file_path: file }, run: () => fs.writeFileSync(file, "x") });
      await act({ name: "Bash", input: { command: "touch b.txt" }, run: () => fs.writeFileSync(`${file}.b`, "x") });
    });
    void page.agent.send("Write");
    await until(() => page.agent.status === "waiting");
    expect(fs.existsSync(file)).toBe(false);
    const allowBtn = await until(() => page.button("Allow once"));
    // Wait past AskDock's 400ms clickjacking arming delay before approving.
    await new Promise((r) => setTimeout(r, 420));
    allowBtn.click();
    await until(() => fs.existsSync(file));
    await until(() => page.agent.approvals[0]?.toolName === "Bash");
    (await until(() => page.button("Deny"))).click();
    await until(() => page.agent.status === "ready");
    expect(fs.existsSync(`${file}.b`)).toBe(false);
    expect(page.agent.steps.map((s) => [s.name, s.detail, s.status])).toEqual([
      ["Write", "a.txt", "completed"],
      ["Bash", "touch b.txt", "refused"],
    ]);
  });

  it("comes back after the server was away, with nothing lost or repeated", async () => {
    const page = await open();
    const words = Array.from({ length: 200 }, (_, i) => `w${i} `);
    page.provider.does(async ({ say }) => {
      for (const word of words) {
        say(word);
        await new Promise((r) => setTimeout(r, 5));
      }
    });
    void page.agent.send("Go");
    await until(() => (page.agent.messages[1]?.text.length ?? 0) > 50);
    await page.down();
    await until(() => page.agent.status === "connecting");
    expect(page.agent.busy).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    await page.up(page.port);
    await until(() => page.agent.status === "working" || page.agent.status === "ready");
    await until(() => page.agent.status === "ready");
    expect(page.agent.messages[1]!.text).toBe(words.join(""));
    expect(page.agent.messages).toHaveLength(2);
  });

  it("says so when a message cannot be sent, and keeps the text", async () => {
    const page = await open();
    await page.down();
    expect(await page.agent.send("Hello?")).toBe(false);
    await until(() => page.agent.error === "The agent server cannot be reached.");
    expect(page.agent.composer.value).toBe("Hello?");
    await page.up(page.port);
    await until(() => page.agent.status === "ready" && page.agent.error === null);
  });

  it("takes the key out of the address and keeps it for this address only", async () => {
    const page = await open();
    expect(location.href).toBe(`http://127.0.0.1:${page.port}/`);
    expect(document.cookie).toBe("");
    expect(Object.values(localStorage)).toContain(new URL(page.link()).hash.slice("#agent-key=".length));
    location.hash = "#section&agent-key=not-the-key";
    await until(() => location.hash === "#section");
    await until(() => page.agent.status === "ready" && page.agent.error === null);
    expect(await page.agent.send("Still here")).toBe(true);
  });

  it("says what to do after a restart, stops asking, and goes on once the new link is opened", async () => {
    const page = await open();
    page.agent.composer.onValueChange("Not sent yet");
    await page.restart();
    await until(() => page.agent.error?.includes("Open the link"), "the message");
    const asked = page.asked();
    await new Promise((r) => setTimeout(r, 2_000));
    expect(page.asked()).toBe(asked);
    expect(page.agent.status).toBe("connecting");
    location.hash = new URL(page.link()).hash;
    await until(() => page.agent.status === "ready" && page.agent.error === null, "the page to go on");
    expect(page.agent.composer.value).toBe("Not sent yet");
    expect(location.hash).toBe("");
  });

  it("offers only the modes the server allows", async () => {
    const page = await open();
    expect(page.agent.composer.permissionMode).toBe("ask");
    expect(page.agent.composer.onPermissionModeChange).toBeUndefined();
    const menu = () => document.querySelector('[aria-label^="Permission mode"]');
    expect(menu()).toBeNull();
    const more = await open({ maxPermissionMode: "scoped_auto" });
    expect(more.agent.composer.maxPermissionMode).toBe("scoped_auto");
    await until(menu, "the menu");
  });

  it("moves between threads", async () => {
    const page = await open();
    page.provider.does(async ({ req, say }) => say(`You said ${req.prompt}`));
    void page.agent.send("one");
    await until(() => page.said().join("|") === "one|You said one" && !page.agent.busy);
    page.button("New")!.click();
    await until(() => page.agent.thread === null && page.said().length === 0 && page.agent.status === "ready");
    void page.agent.send("two");
    await until(() => page.said().join("|") === "two|You said two" && !page.agent.busy);
    document.querySelector<HTMLButtonElement>('[data-thread="one"]')!.click();
    await until(() => page.said().join("|") === "one|You said one");
  });
});
