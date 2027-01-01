import { page } from "./page.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { createAgentServer, serve, streamText, type AgentServerOptions } from "@dranz-oss/agent/server";
import { api, useData } from "@dranz-oss/agent/react";
import { fakeProvider, until } from "./fake-provider.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); document.body.innerHTML = ""; });

function Visits({ url }: { url: string }) {
  const [day, setDay] = useState("monday");
  const visits = useData<string[]>(`/visits/${day}`, { url });
  return (
    <>
      <button onClick={() => setDay("tuesday")}>Tuesday</button>
      <main>{visits.error ?? (visits.data ? visits.data.join(", ") || "none" : "loading")}</main>
    </>
  );
}

async function open(options: Partial<AgentServerOptions> = {}) {
  const visits: Record<string, string[]> = { monday: ["Rex"], tuesday: [] };
  let reads = 0;
  const make = () => createAgentServer({
    providers: [fakeProvider().adapter], store: ":memory:", tools: false,
    routes: (app) => {
      app.get("/visits/:day", (c) => { reads++; return c.json(visits[c.req.param("day")]); });
      app.post("/visits", async (c) => {
        const { name } = await c.req.json<{ name: string }>();
        if (visits.monday!.includes(name)) throw new Error("That one is already here.");
        visits.monday!.push(name);
        return c.json({ ok: true });
      });
      app.post("/words", () => streamText(async (write) => { for (const word of ["one ", "two"]) { write(word); await new Promise((r) => setTimeout(r, 20)); } }));
    },
    ...options,
  });
  const agent = make();
  const server = await serve(agent, { port: 0, onReady: () => {} });
  const url = `${server.url}/api/agent`;
  page.happyDOM.setURL(server.link);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  root.render(<StrictMode><Visits url={url} /></StrictMode>);
  cleanups.push(() => server.close(), () => root.unmount());
  const shown = () => document.querySelector("main")?.textContent;
  return { agent, server, url, visits, shown, reads: () => reads };
}

it("shows the app's own data, and again after the page changed it", async () => {
  const { url, shown } = await open();
  await until(() => shown() === "Rex", "the first read");
  await api("/visits", { name: "Basil" }, { url });
  await until(() => shown() === "Rex, Basil", "the second read");
  await expect(api("/visits", { name: "Basil" }, { url })).rejects.toThrow("That one is already here.");
});

it("follows a change that happened elsewhere, and another path", async () => {
  const { agent, visits, shown, reads } = await open();
  await until(() => shown() === "Rex", "the first read");
  await new Promise((r) => setTimeout(r, 100));
  expect(reads()).toBeLessThanOrEqual(3);
  visits.monday = ["Rex", "Tom"];
  agent.changed();
  await until(() => shown() === "Rex, Tom", "the change");
  document.querySelector("button")!.click();
  await until(() => shown() === "none", "the other day");
});

it("follows a file that another program writes", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "own-page-"));
  cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, "visits.json");
  fs.writeFileSync(file, '["Rex"]');
  const { shown } = await open({ watch: [file], routes: (app) => { app.get("/visits/:day", (c) => c.json(JSON.parse(fs.readFileSync(file, "utf8")))); } });
  await until(() => shown() === "Rex", "the first read");
  await new Promise((r) => setTimeout(r, 800));
  fs.writeFileSync(file, '["Rex","Mia"]');
  await until(() => shown() === "Rex, Mia", "the new file");
});

it("hands over words while they are written, and says when the server is gone", async () => {
  const { url, server, shown } = await open();
  await until(() => shown() === "Rex", "the first read");
  const heard: string[] = [];
  expect(await api("/words", {}, { url, onText: (t) => heard.push(t) })).toBe("one two");
  expect(heard).toEqual(["one ", "two"]);
  await server.close();
  await expect(api("/visits/monday", undefined, { url })).rejects.toThrow("The app's server cannot be reached.");
});
