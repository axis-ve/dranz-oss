import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createModelPin } from "@dranz-oss/protocol";
import { executeLocalTool, VeniceAdapter } from "@dranz-oss/providers";

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-tool-loop-"));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, "math.ts"), "export function add(a: number, b: number) {\n  return a - b;\n}\n");
  fs.writeFileSync(path.join(dir, ".env"), "SECRET_TOKEN=supersecret\n");
  return dir;
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

function sendToolCallSse(res: http.ServerResponse, id: string, name: string, args: Record<string, unknown>) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }],
          },
        },
      ],
    })}\n\n`,
  );
  res.write(
    `data: ${JSON.stringify({
      choices: [{ delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe("LocalToolExecutor & Venice multi-turn coding tool loop", () => {
  it("executes read_file -> edit_file -> run_shell and returns final summary with unified diff", async () => {
    const repo = makeRepo();
    let step = 0;
    const url = await startServer((req, res) => {
      req.resume();
      req.on("end", () => {
        step++;
        if (step === 1) {
          sendToolCallSse(res, "tc1", "read_file", { path: "math.ts" });
        } else if (step === 2) {
          sendToolCallSse(res, "tc2", "edit_file", {
            path: "math.ts",
            target: "return a - b;",
            replacement: "return a + b;",
          });
        } else if (step === 3) {
          sendToolCallSse(res, "tc3", "run_shell", { command: "echo ok" });
        } else {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: "Fixed add() and verified." }, finish_reason: "stop" }],
              usage: { prompt_tokens: 120, completion_tokens: 12 },
            })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
        }
      });
    });

    const calls: string[] = [];
    const results: Array<{ name: string; output: string }> = [];
    const adapter = new VeniceAdapter({ apiKey: "vk_test", baseUrl: `${url}/v1` });
    const out = await adapter.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: repo,
        branch: "main",
        pin: createModelPin("venice", "qwen3-235b-a22b"),
        prompt: "Fix add()",
        permissionMode: "scoped_auto",
      },
      {
        onToolCall: (i) => calls.push(i.name),
        onToolResult: (i) => results.push({ name: i.name, output: i.output }),
        onPermissionRequest: async (r) => ({ requestId: r.id, approved: true } as unknown as { approved: boolean }),
      },
    );

    expect(calls).toEqual(["read_file", "edit_file", "run_shell"]);
    expect(results[1]?.output).toContain("@@");
    expect(results[1]?.output).toContain("-  return a - b;");
    expect(results[1]?.output).toContain("+  return a + b;");
    expect(fs.readFileSync(path.join(repo, "math.ts"), "utf8")).toContain("return a + b;");
    expect(out.text).toBe("Fixed add() and verified.");
    expect(out.inputTokens).toBe(420);
    expect(out.outputTokens).toBe(72);
  });

  it("enforces PermissionPolicyEngine on .env read, ../ escape edit, and rm -rf under scoped_auto", async () => {
    const repo = makeRepo();
    let step = 0;
    const url = await startServer((req, res) => {
      req.resume();
      req.on("end", () => {
        step++;
        if (step === 1) {
          sendToolCallSse(res, "a1", "read_file", { path: ".env" });
        } else if (step === 2) {
          sendToolCallSse(res, "a2", "edit_file", { path: "../escape.txt", target: "a", replacement: "b" });
        } else if (step === 3) {
          sendToolCallSse(res, "a3", "run_shell", { command: "rm -rf /tmp/never-run" });
        } else {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "All denied cleanly." }, finish_reason: "stop" }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        }
      });
    });

    const asked: string[] = [];
    const results: string[] = [];
    const adapter = new VeniceAdapter({ apiKey: "vk_test", baseUrl: `${url}/v1` });
    const out = await adapter.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: repo,
        branch: "main",
        pin: createModelPin("venice", "llama-3.3-70b"),
        prompt: "Try bad things",
        permissionMode: "scoped_auto",
      },
      {
        onPermissionRequest: async (r) => {
          asked.push(r.toolName);
          return { approved: false, reason: "Blocked by test" };
        },
        onToolResult: (i) => results.push(i.output),
      },
    );

    expect(asked).toEqual(["read_file", "edit_file", "run_shell"]);
    for (const r of results) {
      expect(r).toContain('"denied":true');
    }
    expect(out.text).toBe("All denied cleanly.");
  });

  it("never reads or leaks project secret files during search_files in ask mode", async () => {
    const repo = makeRepo();
    const secretFiles = [
      ".env",
      ".envrc",
      "keys/prod.pem",
      "secrets.yaml",
      "secrets/api.txt",
      ".docker/config.json",
      "credentials.json",
      ".kube/config",
    ];
    for (const rel of secretFiles) {
      const full = path.join(repo, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, `SECRET_CANARY_TOKEN_99=${rel}\n`);
    }
    fs.writeFileSync(path.join(repo, "public.ts"), "export const PUBLIC_CANARY = 'ok';\n");

    const ctx = {
      threadId: "t1",
      projectPath: repo,
      branch: "main",
      provider: "venice" as const,
      permissionMode: "ask" as const,
    };
    const secretSearch = await executeLocalTool(ctx, "s1", "search_files", { query: "SECRET_CANARY_TOKEN_99" });
    expect(secretSearch.ok).toBe(true);
    expect(JSON.parse(secretSearch.output)).toEqual({ ok: true, count: 0, truncated: false, skippedFiles: 0, matches: [] });

    const publicSearch = await executeLocalTool(ctx, "s2", "search_files", { query: "PUBLIC_CANARY" });
    expect(publicSearch.ok).toBe(true);
    const parsed = JSON.parse(publicSearch.output) as { count: number; matches: Array<{ file: string }> };
    expect(parsed.count).toBe(1);
    expect(parsed.matches[0]?.file).toBe("public.ts");
  });

  it("aborts cleanly when AbortSignal fires mid-loop", async () => {
    const repo = makeRepo();
    const ac = new AbortController();
    const url = await startServer((req, res) => {
      req.resume();
      req.on("end", () => {
        sendToolCallSse(res, "loop", "read_file", { path: "math.ts" });
      });
    });

    const adapter = new VeniceAdapter({ apiKey: "vk_test", baseUrl: `${url}/v1` });
    await expect(
      adapter.runTurn(
        {
          threadId: "t1",
          projectId: "p1",
          projectPath: repo,
          branch: "main",
          pin: createModelPin("venice", "llama-3.3-70b"),
          prompt: "Loop until aborted",
          permissionMode: "scoped_auto",
          signal: ac.signal,
        },
        {
          onToolResult: () => ac.abort(),
        },
      ),
    ).rejects.toMatchObject({ code: "aborted" });
  });
});
