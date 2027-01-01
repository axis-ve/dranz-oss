import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  createModelPin,
  type MadeImage,
  type ProviderTurnRequest,
} from "@dranz-oss/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AntigravityAcpAdapter } from "../src/adapters/agy-acp.js";
import { CodexAppServerAdapter } from "../src/adapters/codex-app-server.js";
import {
  OpenAiCompatibleAdapter,
  parseOpenAiImageModels,
} from "../src/adapters/openai-compat.js";
import { VeniceAdapter } from "../src/adapters/venice.js";
import { imageFromBase64, imageTypeOf, PictureFolder } from "../src/images.js";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("a picture"),
]);
const JPG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from("another one"),
]);

let dir: string;
let server: http.Server | undefined;
beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "dranz-images-")),
  );
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  server?.close();
  server = undefined;
});

function script(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  return file;
}
const read = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
const request = (
  provider: "codex" | "agy",
  more: Partial<ProviderTurnRequest> = {},
): ProviderTurnRequest => ({
  threadId: "t",
  projectId: "p",
  projectPath: dir,
  branch: "main",
  pin: createModelPin(provider, "m"),
  prompt: "go",
  permissionMode: "ask",
  ...more,
});

const LINES = `
import fs from "node:fs"; import path from "node:path"; import readline from "node:readline";
const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const save = (name, value) => fs.writeFileSync(path.join(${"DIR"}, name), JSON.stringify(value));
`;

function codex(
  turn: string,
  answers: { account?: unknown; can?: boolean; old?: boolean } = {},
) {
  const { account = { type: "chatgpt" }, can = true, old = false } = answers;
  return new CodexAppServerAdapter({
    args: [],
    binaryPath: script(
      "codex.mjs",
      `${LINES.replace("DIR", JSON.stringify(dir))}
      const note = (method, params) => say({ method, params: { threadId: "th", ...params } });
      let asked = 0; const open = new Map();
      const ask = (method, params) => new Promise((r) => { const id = "q" + ++asked; open.set(id, r); say({ id, method, params }); });
      readline.createInterface({ input: process.stdin }).on("line", async (line) => {
        const m = JSON.parse(line);
        if (!m.method) return open.get(m.id)?.(m.result);
        const give = (result) => say({ id: m.id, result });
        if (m.method === "initialize") give({ userAgent: "codex/0.180.0" });
        else if (m.method === "account/read") give({ account: ${JSON.stringify(account)}, requiresOpenaiAuth: true });
        else if (m.method === "modelProvider/capabilities/read") ${old ? `say({ id: m.id, error: { code: -32601, message: "unknown" } })` : `give({ imageGeneration: ${can}, webSearch: true })`};
        else if (m.method === "model/list") give({ data: [{ id: "chosen-by-codex", isDefault: true }] });
        else if (m.method === "config/read") give({ config: {} });
        else if (m.method === "thread/start") { save("started.json", { ...m.params, files: fs.readdirSync(m.params.cwd) }); give({ thread: { id: "th" } }); }
        else if (m.method === "turn/start") { save("turn.json", m.params); give({ turn: { id: "turn" } }); ${turn}; note("turn/completed", { turn: { id: "turn", status: "completed" } }); }
      });`,
    ),
  });
}
const picture = (item: Record<string, unknown>) => `
  note("item/started", { item: { type: "imageGeneration", id: "i", status: "in_progress", result: "", revisedPrompt: null } });
  note("item/completed", { item: { type: "imageGeneration", id: "i", status: "completed", revisedPrompt: "a boat", ...${JSON.stringify(item)} } });`;

describe("a picture from Codex", () => {
  it("says it can only when it is signed in and its plan makes images", async () => {
    expect(await codex("").imageSupport()).toEqual({ ready: true, models: [] });
    expect(await codex("", { account: null }).imageSupport()).toMatchObject({
      ready: false,
      reason: expect.stringContaining("Sign in to Codex"),
    });
    expect(await codex("", { can: false }).imageSupport()).toMatchObject({
      ready: false,
    });
    expect(await codex("", { old: true }).imageSupport()).toMatchObject({
      ready: false,
      reason: expect.stringContaining("Update"),
    });
  });

  it("works in an empty folder, leaves nothing in the person's list, and stops once the picture is there", async () => {
    // It would go on for a minute after the picture.
    const made = await codex(
      `${picture({ result: PNG.toString("base64") })} await new Promise((r) => setTimeout(r, 60_000))`,
    ).makeImage({ prompt: "a red boat", aspectRatio: "16:9" });
    expect(Buffer.from(made.bytes)).toEqual(PNG);
    expect(made.mimeType).toBe("image/png");
    expect(read("started.json")).toMatchObject({
      ephemeral: true,
      model: "chosen-by-codex",
      files: [],
    });
    expect(fs.existsSync(read("started.json").cwd)).toBe(false);
    const said = read("turn.json").input[0].text;
    expect(said).toContain("a red boat");
    expect(said).toContain("16:9");
  });

  it("refuses whatever else it wants to do", async () => {
    await codex(
      `save("answer.json", await ask("item/commandExecution/requestApproval", { itemId: "c", command: "curl example.com", cwd: process.cwd() })); ${picture({ result: PNG.toString("base64") })}`,
    ).makeImage({ prompt: "x" });
    expect(read("answer.json")).toEqual({ decision: "decline" });
  });

  it("tells why there is no picture", async () => {
    await expect(
      codex(
        picture({
          status: "failed",
          failure: {
            type: "usageLimitExceeded",
            limitId: "images",
            resetsAt: null,
          },
        }),
      ).makeImage({ prompt: "x" }),
    ).rejects.toThrow("no more images for now");
    await expect(
      codex(
        `note("item/completed", { item: { type: "agentMessage", id: "a", text: "I can't draw that." } })`,
      ).makeImage({ prompt: "x" }),
    ).rejects.toThrow("I can't draw that.");
    await expect(codex("").makeImage({ prompt: "x" })).rejects.toThrow(
      "made no image",
    );
  });

  it("is stopped by the person", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 400);
    await expect(
      codex(`await new Promise((r) => setTimeout(r, 60_000))`).makeImage({
        prompt: "x",
        signal: stop.signal,
      }),
    ).rejects.toMatchObject({ code: "aborted" });
  });

  it("hands over a picture it made in a normal turn, as a step of that turn", async () => {
    const images: MadeImage[] = [],
      steps: string[] = [];
    await codex(picture({ result: PNG.toString("base64") })).runTurn(
      request("codex"),
      { onImage: (i) => images.push(i), onToolCall: (c) => steps.push(c.name) },
    );
    expect(images).toHaveLength(1);
    expect(steps).toEqual(["generate_image"]);
    // A thread someone goes on with stays in Codex's own list.
    expect(read("started.json")).not.toHaveProperty("ephemeral");
  });

  it("does not read a file from another place than Codex's own picture folder", async () => {
    fs.writeFileSync(path.join(dir, "private.png"), PNG);
    const images: MadeImage[] = [];
    await codex(
      picture({ result: "", savedPath: path.join(dir, "private.png") }),
    ).runTurn(request("codex"), { onImage: (i) => images.push(i) });
    expect(images).toEqual([]);
  });
});

/** Saves its picture in its own folder and only says so, as Antigravity does. */
const agy = (after = "") =>
  new AntigravityAcpAdapter({
    binaryPath: script(
      "agy.mjs",
      `${LINES.replace("DIR", JSON.stringify(dir))}
      const home = process.argv[process.argv.indexOf("--gemini-dir") + 1];
      readline.createInterface({ input: process.stdin }).on("line", async (line) => {
        const m = JSON.parse(line);
        const give = (result) => say({ id: m.id, result });
        if (m.method === "initialize") give({ protocolVersion: 1, agentCapabilities: {} });
        else if (m.method === "session/new") give({ sessionId: "s-1", models: { currentModelId: "own", availableModels: [{ modelId: "own", name: "Own" }] } });
        else if (m.method === "session/set_model") save("model.json", m.params);
        else if (m.method === "session/prompt") {
          const brain = path.join(home, "antigravity-cli", "brain");
          save("home.json", home);
          fs.mkdirSync(path.join(brain, "s-1"), { recursive: true }); fs.mkdirSync(path.join(brain, "other"));
          fs.writeFileSync(path.join(brain, "other", "not-ours.jpg"), ${JSON.stringify(JPG.toString("latin1"))}, "latin1");
          fs.writeFileSync(path.join(brain, "s-1", "boat.jpg"), ${JSON.stringify(JPG.toString("latin1"))}, "latin1");
          ${after}
          give({ stopReason: "end_turn" });
        }
      });`,
    ),
  });

describe("a picture from Antigravity", () => {
  it("is ready once it lists models, and says what it calls its image maker", async () => {
    expect(await agy().imageSupport()).toMatchObject({
      ready: true,
      models: [],
      tool: expect.any(String),
    });
  });

  it("is taken from the private folder before that is removed, on the model Antigravity is set to", async () => {
    const made = await agy(
      `await new Promise((r) => setTimeout(r, 60_000));`,
    ).makeImage({ prompt: "a boat" });
    expect(Buffer.from(made.bytes)).toEqual(JPG);
    expect(made.mimeType).toBe("image/jpeg");
    expect(fs.existsSync(path.join(dir, "model.json"))).toBe(false);
    await expect.poll(() => fs.existsSync(read("home.json"))).toBe(false);
  });

  it("comes with a normal turn too, once, and only from its own session", async () => {
    const images: MadeImage[] = [];
    await agy(`await new Promise((r) => setTimeout(r, 1_800));`).runTurn(
      request("agy", { pin: createModelPin("agy", "own") }),
      { onImage: (i) => images.push(i) },
    );
    expect(images).toHaveLength(1);
  });
});

describe("a picture with a key", () => {
  const listen = async (
    answer: (url: string, body: any, res: http.ServerResponse) => void,
  ) => {
    server = http.createServer((req, res) => {
      let body = "";
      req
        .on("data", (c) => (body += c))
        .on("end", () => {
          res.setHeader("Content-Type", "application/json");
          answer(req.url!, body ? JSON.parse(body) : undefined, res);
        });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server!.address() as { port: number }).port}/v1`;
  };

  it("finds image models by what the server lists", () => {
    const data = [
      { id: "talker" },
      { id: "acme-image-2" },
      { id: "models/fast-image" },
      {
        id: "router/image-x",
        architecture: { output_modalities: ["image", "text"] },
      },
    ];
    expect(parseOpenAiImageModels({ data }).map((m) => m.id)).toEqual([
      "acme-image-2",
      "fast-image",
    ]);
  });

  it("asks for one image, keeps secrets out, and says which model made it", async () => {
    let asked: any;
    const baseUrl = await listen((url, body, res) => {
      if (url === "/v1/models")
        return res.end(
          JSON.stringify({ data: [{ id: "talker" }, { id: "acme-image" }] }),
        );
      asked = body;
      res.end(JSON.stringify({ data: [{ b64_json: PNG.toString("base64") }] }));
    });
    const adapter = new OpenAiCompatibleAdapter({
      id: "venice",
      baseUrl,
      providerLabel: "Acme",
      apiKey: "k",
      billingKind: "api_metered",
    });
    expect(await adapter.imageSupport()).toEqual({
      ready: true,
      models: [{ id: "acme-image", label: "acme-image" }],
    });
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const made = await adapter.makeImage({
      prompt: `a poster with ${secret}`,
      aspectRatio: "4:3",
    });
    expect(made).toMatchObject({ mimeType: "image/png", model: "acme-image" });
    expect(asked).toMatchObject({ model: "acme-image", n: 1 });
    expect(asked.prompt).toContain("4:3");
    expect(asked.prompt).not.toContain(secret);
  });

  it("does not pass off an answer that is no image", async () => {
    const baseUrl = await listen((_url, _body, res) =>
      res.end(
        JSON.stringify({
          data: [{ b64_json: Buffer.from("<html>").toString("base64") }],
        }),
      ),
    );
    await expect(
      new OpenAiCompatibleAdapter({
        id: "venice",
        baseUrl,
        providerLabel: "Acme",
        billingKind: "api_metered",
      }).makeImage({ prompt: "x", model: "m" }),
    ).rejects.toThrow("not an image");
  });

  it("asks for a Venice key when there is none", async () => {
    expect(
      await new VeniceAdapter({ apiKey: () => undefined }).imageSupport(),
    ).toMatchObject({ ready: false, reason: expect.stringContaining("key") });
  });
});

describe("reading pictures", () => {
  it("goes by the bytes", () => {
    expect(
      [
        PNG,
        JPG,
        Buffer.from("RIFF\0\0\0\0WEBPVP8 "),
        Buffer.from("<svg/>"),
      ].map(imageTypeOf),
    ).toEqual(["image/png", "image/jpeg", "image/webp", undefined]);
    expect(
      imageFromBase64(Buffer.from("<svg/>").toString("base64")),
    ).toBeUndefined();
    expect(
      imageFromBase64(`data:image/png;base64,${PNG.toString("base64")}`)
        ?.mimeType,
    ).toBe("image/png");
  });

  it("waits until a file is written to the end, and gives it once", () => {
    const folder = new PictureFolder(dir),
      file = path.join(dir, "a.png");
    fs.writeFileSync(file, PNG.subarray(0, 9));
    expect(folder.finished()).toEqual([]);
    fs.writeFileSync(file, PNG);
    expect(folder.finished()).toEqual([]);
    expect(folder.finished()).toHaveLength(1);
    expect(folder.finished(true)).toEqual([]);
  });

  it("does not follow a link out of the folder", () => {
    const inside = path.join(dir, "in");
    fs.mkdirSync(inside);
    fs.writeFileSync(path.join(dir, "secret.png"), PNG);
    fs.symlinkSync(path.join(dir, "secret.png"), path.join(inside, "a.png"));
    expect(new PictureFolder(inside).finished(true)).toEqual([]);
  });
});
