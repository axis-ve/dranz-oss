import crypto from "node:crypto";
import os from "node:os";
import type { Context, MiddlewareHandler } from "hono";
import { RequestError } from "./threads.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const isLoopback = (hostname: string) => LOOPBACK.has(hostname.toLowerCase()) || hostname === "::1";

/**
 * The addresses to take as well when a server listens on all of them. macOS lets any other program take one of
 * them for itself, and it would then get the requests meant for this server, with the key in them.
 */
export function ownAddresses(host: string): string[] {
  if (process.platform !== "darwin" || (host !== "0.0.0.0" && host !== "::")) return [];
  const all = Object.values(os.networkInterfaces()).flatMap((list) => list ?? []);
  const ipv4 = all.filter((net) => net.family === "IPv4").map((net) => net.address);
  if (host !== "::") return ipv4;
  const ipv6 = all
    .filter((net) => net.family === "IPv6" && !net.address.toLowerCase().startsWith("fe80:"))
    .map((net) => net.address);
  return [...new Set([...ipv4, "::1", ...ipv6])];
}

export const newToken = () => crypto.randomBytes(24).toString("hex");

const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
const same = (a: string, b: string) => crypto.timingSafeEqual(digest(a), digest(b));

const CORS_ALLOW_METHODS = "GET, POST, OPTIONS";
const CORS_ALLOW_HEADERS = "Authorization, Content-Type, Accept, Cache-Control, Last-Event-ID";

/** Normalises a list of origin strings into exact `http(s)://host[:port]` origins, rejecting opaque `"null"` or non-HTTP origins. */
export function normalizeOrigins(input: Array<string | undefined>): Set<string> {
  const out = new Set<string>();
  for (const raw of input) {
    const trimmed = raw?.trim();
    if (!trimmed || trimmed.toLowerCase() === "null" || !URL.canParse(trimmed)) continue;
    const parsed = new URL(trimmed);
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin !== "null") {
      out.add(parsed.origin);
    }
  }
  return out;
}

/** Attaches CORS headers for an explicitly allowed cross-origin request onto a response or Hono context. */
export function applyCorsHeaders(c: Context, origin: string): void {
  c.header("Access-Control-Allow-Origin", origin);
  c.header("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
  c.header("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
  c.header("Vary", "Origin");
}

export interface GuardOptions {
  /** Undefined only when the developer switched it off on purpose. */
  token: string | undefined;
  /** Pages on other addresses that may use the agent, as `scheme://host:port`. */
  allowedOrigins: string[];
}

/**
 * Who may talk to the agent. The token decides. A local address proves nothing: every page and program on this
 * computer has one, and a proxy can pass on any Host. The page a request came from is checked as well, exactly,
 * because another port on localhost is another app.
 *
 * Explicitly configured cross-origin addresses receive full CORS support (including `OPTIONS` preflight);
 * unconfigured origins are rejected with `403` and no CORS headers.
 */
export function guard({ token, allowedOrigins }: GuardOptions): MiddlewareHandler {
  const allowed = normalizeOrigins(allowedOrigins);
  const allowedHosts = new Set([...allowed].flatMap((origin) => (URL.canParse(origin) ? [new URL(origin).host] : [])));

  return async (c, next) => {
    // The header and not the URL: Next.js writes its own address into the URL, whatever the browser asked for.
    const host = (c.req.header("host") ?? new URL(c.req.url).host).toLowerCase();
    // Reject userinfo (`@`), paths, queries, fragments, or whitespace in Host before URL parsing.
    if (/[@/\\?#\s]/.test(host)) {
      throw new RequestError(403, `Invalid Host header: ${host}.`);
    }
    if (!token && !allowedHosts.has(host) && !isLoopback(URL.canParse(`http://${host}`) ? new URL(`http://${host}`).hostname : "")) {
      // Without a token this is what stops a website that points its own name at this computer.
      throw new RequestError(403, `Requests to ${host} are not allowed. Add its address to allowedOrigins.`);
    }
    const origin = c.req.header("origin");
    const isAllowedCrossOrigin = origin !== undefined && allowed.has(origin);
    if (origin !== undefined && !isAllowedCrossOrigin) {
      // Whoever adds HTTPS in front says so here. A page elsewhere cannot send this header without asking first.
      const scheme = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() ?? new URL(c.req.url).protocol.slice(0, -1);
      if (origin !== `${scheme}://${host}`) {
        throw new RequestError(403, `Requests from ${origin} are not allowed. If that is your page, add it to allowedOrigins.`);
      }
    }
    const fetchSite = c.req.header("sec-fetch-site")?.toLowerCase();
    if (!isAllowedCrossOrigin && fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      throw new RequestError(403, "Cross-origin requests are not allowed. Add the page to allowedOrigins.");
    }

    if (isAllowedCrossOrigin) {
      applyCorsHeaders(c, origin);
      if (c.req.method === "OPTIONS") {
        c.header("Access-Control-Max-Age", "600");
        return c.body(null, 204);
      }
    }

    if (c.req.method === "POST" && !/^(application\/json|audio\/wav)\b/.test(c.req.header("content-type") ?? "")) {
      // A page elsewhere can only send these after the browser has asked us, and unconfigured origins are rejected above.
      throw new RequestError(400, "Send JSON.");
    }
    if (token && !same(/^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "", token)) {
      throw new RequestError(401, "This page needs the current key. Open the link the server printed when it started.");
    }
    await next();
    if (isAllowedCrossOrigin) {
      c.res.headers.set("Access-Control-Allow-Origin", origin);
      c.res.headers.set("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
      c.res.headers.set("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
      c.res.headers.set("Vary", "Origin");
    }
  };
}
