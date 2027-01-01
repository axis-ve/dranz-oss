import crypto from "node:crypto";
import http from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isLoopbackHostname } from "@dranz-oss/protocol";

const MIN_TOKEN_LENGTH = 16;
const MAX_CONCURRENT_REQUESTS = 64;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
const sameToken = (a: string, b: string) => crypto.timingSafeEqual(digest(a), digest(b));

/** A per-thread / per-project credential scoped to one MCP server factory. */
export interface ScopedMcpCredential {
  url: string;
  token: string;
  revoke(): void;
}

/** An MCP server on this computer's own address, with the token it needs. */
export interface HttpMcpBridge {
  url: string;
  token: string;
  /** Mints a separate bearer token pinned to one server factory (e.g. one project + one thread). */
  registerScope(createScopedServer: () => McpServer): ScopedMcpCredential;
  close(): Promise<void>;
}

/** Serves the MCP tools on 127.0.0.1 only, behind a token, so agents this app starts share its store. */
export async function startLoopbackMcpBridge(
  createServer: () => McpServer,
  opts?: { port?: number; token?: string; allowDefaultToken?: boolean },
): Promise<HttpMcpBridge> {
  const token = opts?.token ?? crypto.randomBytes(24).toString("hex");
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`MCP bridge token must be at least ${MIN_TOKEN_LENGTH} characters long.`);
  }
  const allowDefaultToken = opts?.allowDefaultToken !== false;
  const scopedFactories = new Map<string, () => McpServer>();
  const port = opts?.port ?? 0;
  let activeRequests = 0;

  const resolveFactory = (presented: string): (() => McpServer) | undefined => {
    for (const [scopeToken, factory] of scopedFactories) {
      if (sameToken(presented, scopeToken)) return factory;
    }
    if (allowDefaultToken && sameToken(presented, token)) return createServer;
    return undefined;
  };

  const httpServer = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.origin !== undefined) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Browser cross-origin requests are not allowed on the MCP bridge." }));
      return;
    }
    const fetchSite = typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"].toLowerCase() : undefined;
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Cross-site browser requests are not allowed on the MCP bridge." }));
      return;
    }
    const hostHeader = req.headers.host;
    if (!hostHeader || /[@/\\?#\s]/.test(hostHeader)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid or missing Host header rejected." }));
      return;
    }
    const parsedHost = URL.canParse(`http://${hostHeader}`) ? new URL(`http://${hostHeader}`).hostname : "";
    if (!isLoopbackHostname(parsedHost)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Non-loopback Host header rejected." }));
      return;
    }

    const presented = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const factory = presented ? resolveFactory(presented) : undefined;
    if (!factory) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized MCP bridge request" }));
      return;
    }

    if (req.url !== "/mcp") {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }

    const contentLength = Number(req.headers["content-length"] ?? 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "MCP bridge request body too large." }));
      return;
    }

    if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Too many concurrent MCP bridge requests." }));
      return;
    }
    activeRequests++;

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const mcpServer = factory();
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      activeRequests = Math.max(0, activeRequests - 1);
      void transport.close();
      void mcpServer.close();
    };
    // Before the work starts, so a caller that hangs up during it is cleaned up too.
    res.on("close", cleanup);
    try {
      let parsedBody: unknown = undefined;
      if (req.method === "POST") {
        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          receivedBytes += buf.byteLength;
          if (receivedBytes > MAX_BODY_BYTES) {
            if (!res.headersSent) {
              res.writeHead(413, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "MCP bridge request body too large." }));
            }
            cleanup();
            return;
          }
          chunks.push(buf);
        }
        const rawText = Buffer.concat(chunks).toString("utf8");
        if (rawText.trim()) {
          try {
            parsedBody = JSON.parse(rawText);
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Invalid JSON body" }));
            cleanup();
            return;
          }
        }
      }
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch {
      cleanup();
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal MCP bridge error" }));
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, "127.0.0.1", () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://127.0.0.1:${actualPort}/mcp`;
  return {
    url,
    token,
    registerScope(createScopedServer) {
      const scopeToken = crypto.randomBytes(24).toString("hex");
      scopedFactories.set(scopeToken, createScopedServer);
      return {
        url,
        token: scopeToken,
        revoke: () => {
          scopedFactories.delete(scopeToken);
        },
      };
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        scopedFactories.clear();
        httpServer.close((err) => (err ? reject(err) : resolve()));
        // An event stream that is still open would otherwise keep it from ever closing.
        httpServer.closeAllConnections();
      }),
  };
}
