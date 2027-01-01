import http from "node:http";
import type { AddressInfo } from "node:net";

/** What the app sent to the model. */
export interface FakeModelRequest {
  /** The person's last message. */
  said: string;
  /** What the tools gave back since then, oldest first. */
  results: string[];
  /** The tools the model may use. */
  tools: string[];
  model: string;
  /** Everything that was sent, as text: search it for what must never leave. */
  all: string;
}

/** Words to say, or a tool to use. */
export type FakeModelReply = string | { tool: string; input?: Record<string, unknown> };

export interface FakeModelOptions {
  /** Decides what the model does. Left out, it repeats what was said. */
  reply?: (request: FakeModelRequest) => FakeModelReply | Promise<FakeModelReply>;
  /** The names in the list of models. */
  models?: string[];
  /** Milliseconds between words. */
  pause?: number;
  port?: number;
}

export interface FakeModel {
  /** Use it as `baseUrl`. */
  url: string;
  /** Every request so far. */
  requests: FakeModelRequest[];
  /** The most requests it had to answer at the same time. */
  busiest: number;
  /** How many answers it is writing at this moment. */
  busy: number;
  /** Set it to true to see what the app does when the model server cannot be reached. */
  down: boolean;
  close(): Promise<void>;
}

interface WireMessage { role: string; content?: string | Array<{ text?: string }> | null }

const textOf = ({ content }: WireMessage): string =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");

/** Tools that come through MCP carry the name of their server, as in `mcp__app__lookup_order`. */
const findTool = (tools: string[], name: string): string | undefined =>
  tools.find((tool) => tool === name) ?? tools.find((tool) => tool.endsWith(`__${name}`));

/**
 * A model server for tests: it speaks OpenAI's Chat Completions, costs nothing and does exactly what `reply` says.
 * It runs only on this computer.
 */
export async function fakeModel(options: FakeModelOptions = {}): Promise<FakeModel> {
  const { models = ["test-model"], pause = 10, port = 0, reply = ({ said }) => said } = options;
  const requests: FakeModelRequest[] = [];
  let count = 0;
  let open = 0;

  const server = http.createServer(async (req, res) => {
    if (model.down) return void req.socket.destroy();
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = req.url?.split("?")[0] ?? "";
    if (url.endsWith("/models")) return json(200, { object: "list", data: models.map((id) => ({ id, object: "model" })) });
    if (!url.endsWith("/chat/completions")) return json(404, { error: { message: "This test model only knows /models and /chat/completions." } });
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as { model: string; stream?: boolean; messages: WireMessage[]; tools?: Array<{ function: { name: string } }> };
      const last = body.messages.findLastIndex((m) => m.role === "user");
      const request: FakeModelRequest = {
        said: last < 0 ? "" : textOf(body.messages[last]!),
        results: body.messages.slice(last + 1).filter((m) => m.role === "tool").map(textOf),
        tools: (body.tools ?? []).map((tool) => tool.function.name),
        model: body.model,
        all: raw,
      };
      requests.push(request);
      model.busiest = Math.max(model.busiest, ++open);
      model.busy = open;
      res.once("close", () => { model.busy = --open; });
      const answer = await reply(request);
      const id = `fake-${++count}`;
      const tool = typeof answer === "string" ? undefined : findTool(request.tools, answer.tool);
      if (typeof answer !== "string" && !tool) {
        return json(400, { error: { message: `The app has no tool "${answer.tool}". It has: ${request.tools.join(", ") || "none"}.` } });
      }
      const call = typeof answer === "string" ? undefined : { id: `call-${count}`, type: "function", function: { name: tool!, arguments: JSON.stringify(answer.input ?? {}) } };
      const finish = call ? "tool_calls" : "stop";
      const usage = { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: 10, total_tokens: Math.ceil(raw.length / 4) + 10 };
      if (!body.stream) {
        const message = { role: "assistant", content: call ? null : answer, ...(call ? { tool_calls: [call] } : {}) };
        return json(200, { id, object: "chat.completion", model: body.model, choices: [{ index: 0, message, finish_reason: finish }], usage });
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (more: object) => res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: body.model, ...more })}\n\n`);
      const step = (delta: object, finish_reason: string | null = null) => send({ choices: [{ index: 0, delta, finish_reason }] });
      if (call) step({ role: "assistant", content: null, tool_calls: [{ index: 0, ...call }] });
      else {
        for (const word of (answer as string).match(/\s*\S+\s*/g) ?? []) {
          if (res.destroyed) return;
          step({ role: "assistant", content: word });
          await new Promise((resolve) => setTimeout(resolve, pause));
        }
      }
      step({}, finish);
      send({ choices: [], usage });
      res.end("data: [DONE]\n\n");
    } catch (error) {
      if (res.headersSent) res.destroy();
      else json(500, { error: { message: error instanceof Error ? error.message : String(error) } });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const model: FakeModel = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    busiest: 0,
    busy: 0,
    down: false,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
  return model;
}

export { tryApp, type TriedApp, type TryAppOptions } from "./try-app.js";
