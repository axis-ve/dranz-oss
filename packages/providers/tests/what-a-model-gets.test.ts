import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactStore, DranzStore } from "@dranz-oss/handoff";
import { OpenAiCompatibleAdapter, ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";

const ends: Array<() => void> = [];
afterEach(() => { vi.unstubAllEnvs(); for (const end of ends.splice(0).reverse()) end(); });

interface Sent { messages: Array<{ role: string; content: string }> }

/** A thread on a server that is reached by an address, and what that server was sent. */
async function setUp(files: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-gets-"));
  ends.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv("DRANZ_HOME", dir);
  const project = path.join(dir, "project");
  for (const [name, text] of Object.entries({ ".git/HEAD": "ref: refs/heads/main\n", ...files })) {
    fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
    fs.writeFileSync(path.join(project, name), text);
  }
  const sent: Sent[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part)).on("end", () => {
      if (req.method === "GET") return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [{ id: "m" }] }));
      sent.push(JSON.parse(body) as Sent);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content: "Read." }, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  ends.push(() => { server.closeAllConnections(); server.close(); });
  const store = new DranzStore(path.join(dir, "db.sqlite"));
  ends.push(() => store.close());
  const registry = new ProviderRegistry();
  registry.register(new OpenAiCompatibleAdapter({ id: "lmstudio", providerLabel: "Here", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }));
  const { id: projectId } = store.createProject({ name: "p", path: project });
  const thread = store.createThread({ projectId, title: "t", activeProvider: "lmstudio", activeModel: "m", permissionMode: "ask", privacyTier: "team_subscriptions" });
  const artifacts = new ArtifactStore(dir);
  const attach = (label: string, data: string | Buffer, mimeType = "text/plain") => {
    const artifact = artifacts.putBuffer({ data: Buffer.from(data as string), mimeType, label });
    store.saveArtifact(thread.id, artifact);
    return artifact.id;
  };
  return { sent, store, thread, attach, team: new TeamOrchestrator({ store, registry }) };
}
const lastUser = ({ messages }: Sent) => messages.findLast((m) => m.role === "user")!.content;

describe("what a model reached by an address gets", () => {
  it("has the text of an attached file, now and in later turns, while the saved message stays as it was written", async () => {
    const { team, thread, sent, store, attach } = await setUp();
    await team.sendMessage({ threadId: thread.id, text: "What is wrong here?", artifactIds: [attach("crash.log", "Error: the lamp is off")] });
    expect(lastUser(sent[0]!)).toContain('What is wrong here?\n\n[The user attached "crash.log"]\nError: the lamp is off\n[End of "crash.log"]');
    await team.sendMessage({ threadId: thread.id, text: "And now?" });
    expect(lastUser(sent[1]!)).not.toContain("the lamp is off");
    expect(sent[1]!.messages.some((m) => m.role === "user" && m.content.includes("the lamp is off"))).toBe(true);
    expect(store.listEvents(thread.id).filter((e) => e.type === "user_message").map((e) => e.payload.text)).toEqual(["What is wrong here?", "And now?"]);
  });

  it("is told of a file it can't read, and gets the start of one that is too long", async () => {
    const { team, thread, sent, attach } = await setUp();
    const pdf = attach("plan.pdf", Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x00]), "application/pdf");
    await team.sendMessage({ threadId: thread.id, text: "Sum these up", artifactIds: [pdf, attach("long.txt", `start ${"x".repeat(150_000)} end`)] });
    const said = lastUser(sent[0]!);
    expect(said).toContain('The user attached "plan.pdf", but its contents can\'t be read here.');
    expect(said).toContain("[The user attached \"long.txt\"]\nstart x");
    expect(said).toContain("[Cut here. The file has 150010 characters.]");
    expect(said).not.toContain(" end\n");
  });

  it("knows the project's AGENTS.md, or its CLAUDE.md when there is no other", async () => {
    const first = await setUp({ "AGENTS.md": "Always write tests.", "CLAUDE.md": "Not this one." });
    await first.team.sendMessage({ threadId: first.thread.id, text: "Hi" });
    const system = first.sent[0]!.messages.find((m) => m.role === "system")!.content;
    expect(system).toContain("Always write tests.");
    expect(system).not.toContain("Not this one.");
    const second = await setUp({ "CLAUDE.md": "Use tabs." });
    await second.team.sendMessage({ threadId: second.thread.id, text: "Hi" });
    expect(second.sent[0]!.messages.find((m) => m.role === "system")!.content).toContain("Use tabs.");
  });

  it("does not get instructions that the project's rules keep from agents", async () => {
    const { team, thread, sent } = await setUp({ "AGENTS.md": "Hidden words.", ".dranzpolicy.json": JSON.stringify({ denyPaths: ["AGENTS.md"] }) });
    await team.sendMessage({ threadId: thread.id, text: "Hi" });
    expect(JSON.stringify(sent[0])).not.toContain("Hidden words.");
  });
});
