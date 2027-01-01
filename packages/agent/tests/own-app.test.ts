import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AnswerError, createAgentServer, defineTool, fromCsv, jsonFile, serve, streamText, toCsv, type AgentEvent, type AgentServerOptions } from "@dranz-oss/agent/server";
import { fakeModel, type FakeModelOptions } from "@dranz-oss/agent/testing";
import { until } from "./fake-provider.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function app(over: Partial<AgentServerOptions> = {}, model: FakeModelOptions = {}) {
  const fake = await fakeModel({ pause: 1, ...model });
  cleanups.push(() => fake.close());
  const agent = createAgentServer({ providers: [{ baseUrl: fake.url, providerLabel: "Test" }], store: ":memory:", tools: false, ...over });
  cleanups.push(() => agent.close());
  const call = (route: string, init: RequestInit & { key?: string } = {}) =>
    agent.handler(new Request(`http://localhost:4321/api/agent${route}`, { ...init, headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${init.key ?? agent.token}`, ...init.headers } }));
  const events: AgentEvent[] = [];
  const listen = async (thread = "latest") => {
    const leave = new AbortController();
    cleanups.push(() => leave.abort());
    const reader = (await call(`/events?thread=${thread}`, { signal: leave.signal })).body!.pipeThrough(new TextDecoderStream()).getReader();
    void (async () => {
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) return;
        buffer += value;
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop()!;
        for (const block of blocks) events.push(JSON.parse(block.replace(/^data: /, "")) as AgentEvent);
      }
    })();
    await until(() => events.length > 0, "the first event");
  };
  const changes = () => events.filter((e) => e.type === "changed").length;
  return { agent, fake, call, listen, events, changes };
}

describe("routes of the app's own", () => {
  const visits = ["Rex"];
  const routes: AgentServerOptions["routes"] = (own) => {
    own.get("/visits", (c) => c.json(visits));
    own.post("/visits", async (c) => {
      const { name } = await c.req.json<{ name: string }>();
      if (visits.includes(name)) throw new Error("That one is already here.");
      visits.push(name);
      return c.json({ ok: true });
    });
    own.get("/broken", () => { throw new TypeError("secret detail"); });
  };

  it("answers behind the key, and to nobody else", async () => {
    const { call } = await app({ routes });
    expect(await (await call("/app/visits")).json()).toEqual(["Rex"]);
    expect((await call("/app/visits", { key: "x".repeat(48) })).status).toBe(401);
    expect((await call("/app/visits", { headers: { Origin: "https://elsewhere.example" } })).status).toBe(403);
    expect((await call("/app/visits", { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
  });

  it("gives the person the words that were thrown, and keeps mistakes in the code to itself", async () => {
    const { call } = await app({ routes });
    const twice = await call("/app/visits", { method: "POST", body: JSON.stringify({ name: "Rex" }) });
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({ error: "That one is already here." });
    const broken = await call("/app/broken");
    expect(broken.status).toBe(500);
    expect(await broken.text()).not.toContain("secret detail");
    expect((await call("/app/nothing")).status).toBe(404);
  });

  it("tells every open page after a change, and not after reading or a refusal", async () => {
    const { call, listen, changes } = await app({ routes });
    await listen();
    await call("/app/visits");
    await call("/app/visits", { method: "POST", body: JSON.stringify({ name: "Rex" }) });
    await call("/app/visits", { method: "POST", body: JSON.stringify({ name: "Basil" }) });
    await until(() => changes() === 1, "one change");
  });

  it("notices a file that another program saves", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "own-app-"));
    cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
    const file = path.join(folder, "clinic.json");
    fs.writeFileSync(file, "{}");
    const { listen, changes } = await app({ watch: [file] });
    await listen();
    await new Promise((r) => setTimeout(r, 900));
    fs.writeFileSync(`${file}.new`, '{"visits":[1]}');
    fs.renameSync(`${file}.new`, file);
    await until(() => changes() > 0, "the change");
  });

  it("streams words while they are written, and says what went wrong before the first", async () => {
    const { call } = await app({ routes: (own) => {
      own.post("/words", () => streamText(async (write) => { for (const word of ["one ", "two ", "three"]) { write(word); await new Promise((r) => setTimeout(r, 5)); } }));
      own.post("/fails", () => streamText(async () => { throw new Error("The model is resting."); }));
    } });
    expect(await (await call("/app/words", { method: "POST", body: "{}" })).text()).toBe("one two three");
    const failed = await call("/app/fails", { method: "POST", body: "{}" });
    expect([failed.status, await failed.json()]).toEqual([400, { error: "The model is resting." }]);
  });
});

describe("one question to the model", () => {
  const form = { name: "sort_comment", input: z.object({ topic: z.enum(["Food", "Staff"]), urgent: z.boolean() }) };

  it("answers in text while it is written, with what was said before", async () => {
    const { agent, fake } = await app({}, { reply: () => "It was very good." });
    const heard: string[] = [];
    expect(await agent.ask("How was it?", { instructions: "Be short.", history: [{ role: "user", content: "We had soup." }, { role: "assistant", content: "Nice." }], onText: (t) => heard.push(t) })).toBe("It was very good.");
    expect(heard.length).toBeGreaterThan(1);
    expect(fake.requests).toHaveLength(1);
    for (const said of ["Be short.", "We had soup.", "Nice.", "How was it?"]) expect(fake.requests[0]!.all).toContain(said);
    expect(fake.requests[0]!.tools).toEqual([]);
  });

  it("fills in a form with one request, under the form's own name", async () => {
    const { agent, fake } = await app({}, { reply: () => ({ tool: "sort_comment", input: { topic: "Food", urgent: true } }) });
    expect(await agent.ask("The soup was cold!", { as: form })).toEqual({ topic: "Food", urgent: true });
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.tools).toEqual(["sort_comment"]);
  });

  it("rejects an answer outside the form, and one without it", async () => {
    const wrong = await app({}, { reply: () => ({ tool: "sort_comment", input: { topic: "Weather", urgent: true } }) });
    await expect(wrong.agent.ask("Rain", { as: form })).rejects.toBeInstanceOf(AnswerError);
    expect(wrong.fake.requests).toHaveLength(1);
    const chatty = await app({}, { reply: () => "I think it is food." });
    await expect(chatty.agent.ask("Soup", { as: form })).rejects.toThrow(/could not be used/);
  });

  it("asks three at a time, and those who wait can leave", async () => {
    let now = 0, most = 0;
    const { agent, fake } = await app({}, { reply: async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 30)); now--; return "Yes."; } });
    const leave = new AbortController();
    const all = Array.from({ length: 8 }, (_, i) => agent.ask(`${i}`, i > 5 ? { signal: leave.signal } : {}).catch(() => "left"));
    leave.abort();
    const answers = await Promise.all(all);
    expect(most).toBe(3);
    expect(answers.filter((a) => a === "left")).toHaveLength(2);
    expect(fake.requests).toHaveLength(6);
  });

  it("says in plain words that the model cannot be reached, and works again once it is back", async () => {
    const { agent, fake } = await app();
    fake.down = true;
    await expect(agent.ask("Hello?")).rejects.toThrow(/reach|connect|answer/i);
    fake.down = false;
    expect(await agent.ask("Hello?")).toBe("Hello?");
  });
});

describe("a check before the question", () => {
  const taken = new Set(["10:00"]);
  const refused: string[] = [];
  const book = defineTool({
    name: "book_visit", description: "Books.", input: z.object({ time: z.string() }),
    check: ({ time }) => { if (taken.has(time)) throw new Error(`${time} is taken.`); },
    declined: ({ time }) => { refused.push(time); },
    run: ({ time }) => { taken.add(time); return { time }; },
  });
  const clinic = (time: string) => app({ tools: [book], builtInTools: false }, { reply: ({ said, results }) => (results.length ? `Told: ${results.at(-1)}` : said === "book" ? { tool: "book_visit", input: { time } } : "Hm.") });
  const send = async ({ call }: Awaited<ReturnType<typeof clinic>>) => ((await (await call("/messages", { method: "POST", body: JSON.stringify({ text: "book" }) })).json()) as { threadId: string }).threadId;

  it("tells the model why, and asks nobody", async () => {
    const it_ = await clinic("10:00");
    const thread = await send(it_);
    await it_.listen(thread);
    await until(() => it_.fake.requests.length === 2, "the model to be told");
    expect(it_.fake.requests[1]!.all).toContain("10:00 is taken.");
    expect(it_.events.some((e) => e.type === "status" && e.approvals.length > 0)).toBe(false);
  });

  it("checks what the person changed as well, and leaves the question open", async () => {
    const it_ = await clinic("11:00");
    const thread = await send(it_);
    await it_.listen(thread);
    const question = () => it_.events.flatMap((e) => (e.type === "status" || e.type === "snapshot" ? e.approvals : [])).at(-1);
    await until(() => question() !== undefined, "the question");
    const answer = (time: string) => it_.call(`/threads/${thread}/approvals/${question()!.id}`, { method: "POST", body: JSON.stringify({ choice: "once", input: { time } }) });
    const no = await answer("10:00");
    expect([no.status, await no.json()]).toEqual([409, { error: "10:00 is taken." }]);
    expect((await answer("12:30")).status).toBe(200);
    await until(() => it_.changes() > 0, "the page to hear of it");
    expect(taken.has("12:30")).toBe(true);
    await until(() => it_.fake.requests.length === 2, "the model to be told");
    expect(it_.fake.requests[1]!.all).toContain("changedByThePerson");
    expect(taken.has("11:00")).toBe(false);
    expect(refused).toEqual([]);
  });

  it("does not call it a change when nothing was changed", async () => {
    const it_ = await clinic("16:00");
    const thread = await send(it_);
    await it_.listen(thread);
    const question = () => it_.events.flatMap((e) => (e.type === "status" || e.type === "snapshot" ? e.approvals : [])).at(-1);
    await until(() => question() !== undefined, "the question");
    await it_.call(`/threads/${thread}/approvals/${question()!.id}`, { method: "POST", body: JSON.stringify({ choice: "once", input: { time: "16:00" } }) });
    await until(() => it_.fake.requests.length === 2, "the model to be told");
    expect(it_.fake.requests[1]!.all).not.toContain("changedByThePerson");
    expect(taken.has("16:00")).toBe(true);
  });

  it("lets the app note a no", async () => {
    const it_ = await clinic("15:00");
    const thread = await send(it_);
    await it_.listen(thread);
    const question = () => it_.events.flatMap((e) => (e.type === "status" || e.type === "snapshot" ? e.approvals : [])).at(-1);
    await until(() => question() !== undefined, "the question");
    await it_.call(`/threads/${thread}/approvals/${question()!.id}`, { method: "POST", body: JSON.stringify({ choice: "deny" }) });
    await until(() => it_.changes() > 0, "the page to hear of it");
    expect(refused).toEqual(["15:00"]);
    expect(taken.has("15:00")).toBe(false);
  });
});

describe("CSV", () => {
  it("reads what a spreadsheet saves", () => {
    expect(fromCsv('\uFEFFid,comment\r\nc1,"Lovely, but we got lost ""twice"""\r\nc2,"two\nlines"\r\n')).toEqual([{ id: "c1", comment: 'Lovely, but we got lost "twice"' }, { id: "c2", comment: "two\nlines" }]);
    expect(fromCsv("a;b\n1,5;x\n\n")).toEqual([{ a: "1,5", b: "x" }]);
    expect(() => fromCsv('a\n"open')).toThrow(/quoted/);
  });

  it("comes back the same, and never as a formula", () => {
    const rows = [{ id: 1, text: 'He said "no", twice\nand left' }, { id: -2, text: " spaced " }];
    expect(fromCsv(toCsv(rows))).toEqual(rows.map((r) => ({ id: String(r.id), text: r.text })));
    expect(toCsv([{ a: "=SUM(1)" }])).toContain("'=SUM(1)");
    expect(toCsv([{ a: 1, b: 2 }], ["b", "a"])).toBe("b,a\r\n2,1\r\n");
  });
});

describe("data in a JSON file", () => {
  it("keeps what others wrote, and saves nothing when the change fails", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "own-json-"));
    cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
    const clinic = jsonFile<{ visits: number[] }>(path.join(folder, "data", "clinic.json"), { visits: [] });
    expect(clinic.read()).toEqual({ visits: [] });
    expect(clinic.change((data) => data.visits.push(1))).toBe(1);
    fs.writeFileSync(clinic.path, '{"visits":[1,2],"note":"theirs"}');
    clinic.change((data) => { data.visits.push(3); });
    expect(JSON.parse(fs.readFileSync(clinic.path, "utf8"))).toEqual({ visits: [1, 2, 3], note: "theirs" });
    expect(() => clinic.change((data) => { data.visits = []; throw new Error("taken"); })).toThrow("taken");
    expect(() => clinic.change(async (data) => { data.visits = []; })).toThrow(/not async/);
    expect(clinic.read().visits).toEqual([1, 2, 3]);
    fs.writeFileSync(clinic.path, '{"vis');
    expect(() => clinic.change((data) => { data.visits = []; })).toThrow(/clinic.json is not readable/);
    expect(fs.readFileSync(clinic.path, "utf8")).toBe('{"vis');
    expect(fs.readdirSync(path.dirname(clinic.path))).toEqual(["clinic.json"]);
  });
});

it("prints the link the way the app wants it, with the key", async () => {
  const { agent } = await app();
  const said: string[] = [];
  const server = await serve(agent, { port: 0, onReady: (link) => said.push(`open: ${link}`) });
  cleanups.push(() => server.close());
  expect(said).toEqual([`open: ${server.link}`]);
  expect(server.link).toContain(`agent-key=${agent.token}`);
  expect(server.url).not.toContain("agent-key");
});
