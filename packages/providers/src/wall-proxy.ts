import crypto from "node:crypto";
import dns from "node:dns/promises";
import http from "node:http";
import net from "node:net";

/** A host and port a sandboxed command asked to reach over HTTP/HTTPS. */
export interface WallNetworkRequest {
  host: string;
  port: number;
  /** Aborts once the program that asked has gone, so nobody is asked for it any more. */
  signal?: AbortSignal;
}

export interface WallProxyOptions {
  /** `"ask"` prompts per unknown host via `onNetworkRequest`; `"full"` allows public hosts automatically. */
  mode: "ask" | "full";
  /** Hostnames already approved for this run or branch (case-insensitive, supports leading `*.`). */
  allowedHosts?: Iterable<string>;
  /** Hostnames explicitly denied (checked before allowlist and callback). */
  deniedHosts?: Iterable<string>;
  /** Called once per unique unknown host in `"ask"` mode. Return `true`/`false` or `{ allowed, remember }` (`remember: false` keeps `"Allow once"` single-use). */
  onNetworkRequest?: (req: WallNetworkRequest) => Promise<boolean | { allowed: boolean; remember?: boolean }>;
  /** Require Basic Proxy-Authorization token (defaults to `true`). Set `false` only for loopback sandboxes that take a bare port (e.g. Claude `httpProxyPort`). */
  requireAuth?: boolean;
}

export interface WallProxy {
  readonly port: number;
  readonly token: string;
  readonly url: string;
  readonly blockedHosts: ReadonlySet<string>;
  readonly allowedHosts: ReadonlySet<string>;
  /** Proxy environment variables (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, lowercase mirrors). */
  env(): Record<string, string>;
  close(): Promise<void>;
}

const PRIVATE_NETS = new net.BlockList();
// IPv4 loopback, private, link-local, CGNAT, unspecified, broadcast, multicast
PRIVATE_NETS.addSubnet("0.0.0.0", 8, "ipv4");
PRIVATE_NETS.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE_NETS.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE_NETS.addSubnet("127.0.0.0", 8, "ipv4");
PRIVATE_NETS.addSubnet("169.254.0.0", 16, "ipv4");
PRIVATE_NETS.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE_NETS.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE_NETS.addSubnet("198.18.0.0", 15, "ipv4");
PRIVATE_NETS.addSubnet("224.0.0.0", 4, "ipv4");
PRIVATE_NETS.addSubnet("240.0.0.0", 4, "ipv4");
// IPv6 unspecified, loopback, NAT64 well-known prefix, unique-local, link-local, multicast
// Note: Node's net.BlockList auto-maps IPv4 into `::ffff:0:0/96`, so IPv4-mapped/compatible IPv6 are checked in `isPrivateIp`.
PRIVATE_NETS.addAddress("::", "ipv6");
PRIVATE_NETS.addAddress("::1", "ipv6");
PRIVATE_NETS.addSubnet("64:ff9b::", 96, "ipv6");
PRIVATE_NETS.addSubnet("64:ff9b:1::", 48, "ipv6");
PRIVATE_NETS.addSubnet("fc00::", 7, "ipv6");
PRIVATE_NETS.addSubnet("fe80::", 10, "ipv6");
PRIVATE_NETS.addSubnet("fec0::", 10, "ipv6");
PRIVATE_NETS.addSubnet("ff00::", 8, "ipv6");

function normalizeHost(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, "");
  return trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
}

/** Expands any valid IPv6 address (including compressed `::` and trailing dotted IPv4) into 8 16-bit groups. */
function expandIpv6(ip: string): number[] | null {
  let raw = ip;
  const lastColon = raw.lastIndexOf(":");
  if (lastColon >= 0 && raw.slice(lastColon + 1).includes(".")) {
    const v4 = raw.slice(lastColon + 1);
    if (net.isIP(v4) !== 4) return null;
    const octets = v4.split(".").map(Number);
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    raw = `${raw.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const all = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...right];
  if (all.length !== 8) return null;
  const groups: number[] = [];
  for (const part of all) {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

const ipv4FromGroups = (hi: number, lo: number): string =>
  `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;

/** True when `ip` is loopback, private, link-local, CGNAT, unspecified, NAT64, SIIT, 6to4, Teredo, or IPv4-mapped/compatible IPv6. */
export function isPrivateIp(rawIp: string): boolean {
  const ip = normalizeHost(rawIp).replace(/%.+$/, "");
  const family = net.isIP(ip);
  if (family === 4) return PRIVATE_NETS.check(ip, "ipv4");
  if (family === 6) {
    if (PRIVATE_NETS.check(ip, "ipv6")) return true;
    const g = expandIpv6(ip);
    if (!g) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
    // IPv4-compatible (::/96, incl. 0::7f00:1) & IPv4-mapped (::ffff:0:0/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0 || g5 === 0xffff)) {
      return isPrivateIp(ipv4FromGroups(g6, g7));
    }
    // RFC 2765 SIIT IPv4-translated (::ffff:0:0:0/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
      return isPrivateIp(ipv4FromGroups(g6, g7));
    }
    // 6to4 (2002::/16 — embeds IPv4 in groups 1..2)
    if (g0 === 0x2002) {
      return isPrivateIp(ipv4FromGroups(g1, g2));
    }
    // Teredo (2001:0000::/32 — embeds bitwise-inverted client IPv4 in groups 6..7)
    if (g0 === 0x2001 && g1 === 0x0000) {
      return isPrivateIp(ipv4FromGroups(g6 ^ 0xffff, g7 ^ 0xffff));
    }
    return false;
  }
  return true;
}

function matchesHostPortList(host: string, port: number, list: ReadonlySet<string>): boolean {
  const key = `${host}:${port}`;
  if (list.has(key)) return true;
  // Bare hostnames (e.g. `example.com` or `*.example.com`) only cover standard HTTP/HTTPS ports unless a specific port was approved.
  const standardPort = port === 80 || port === 443;
  if (standardPort && list.has(host)) return true;
  for (const entry of list) {
    if (entry.startsWith("*.")) {
      const colon = entry.lastIndexOf(":");
      const hasPort = colon > 1 && /^\d+$/.test(entry.slice(colon + 1));
      const suffix = hasPort ? entry.slice(1, colon) : entry.slice(1);
      const entryPort = hasPort ? Number(entry.slice(colon + 1)) : undefined;
      if (host.endsWith(suffix) && host.length > suffix.length) {
        if (entryPort !== undefined ? entryPort === port : standardPort) return true;
      }
    }
  }
  return false;
}

function parseAuthority(authority: string, defaultPort: number): { host: string; port: number } | null {
  const trimmed = authority.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const close = trimmed.indexOf("]");
    if (close < 0) return null;
    const host = normalizeHost(trimmed.slice(1, close));
    const rest = trimmed.slice(close + 1);
    const port = rest.startsWith(":") ? Number(rest.slice(1)) : defaultPort;
    return host && Number.isInteger(port) && port > 0 && port < 65_536 ? { host, port } : null;
  }
  const colon = trimmed.lastIndexOf(":");
  const host = normalizeHost(colon >= 0 ? trimmed.slice(0, colon) : trimmed);
  const port = colon >= 0 ? Number(trimmed.slice(colon + 1)) : defaultPort;
  return host && Number.isInteger(port) && port > 0 && port < 65_536 ? { host, port } : null;
}

function checkProxyAuth(header: string | undefined, expectedAuth: Buffer): boolean {
  if (!header || !header.startsWith("Basic ")) return false;
  const given = Buffer.from(header.slice(6).trim(), "utf8");
  return given.length === expectedAuth.length && crypto.timingSafeEqual(given, expectedAuth);
}

/** Purely syntactic local/private host rejection (NO DNS lookup — prevents pre-auth DNS exfiltration). */
function isSyntacticallyPrivateOrLocal(rawHost: string): boolean {
  const host = normalizeHost(rawHost);
  if (!host || host.includes("%") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (net.isIP(host) !== 0) return isPrivateIp(host);
  if (!host.includes("*") && !host.includes(":")) {
    try {
      const canonical = normalizeHost(new URL(`http://${host}`).hostname);
      if (net.isIP(canonical) !== 0) return isPrivateIp(canonical);
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Resolves `host` and verifies EVERY returned IP is public, returning one validated IP to connect to directly
 * (closing DNS-rebinding TOCTOU and SSRF to localhost / LAN / cloud metadata).
 */
async function resolvePublicIp(host: string): Promise<string | null> {
  if (isSyntacticallyPrivateOrLocal(host)) return null;
  if (net.isIP(host) !== 0) return isPrivateIp(host) ? null : host;
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    return null;
  }
  if (records.length === 0) return null;
  if (records.some((r) => isPrivateIp(r.address))) return null;
  return records.find((r) => r.family === 4)?.address ?? records[0]!.address;
}

/**
 * Starts a loopback HTTP + CONNECT proxy for sandboxed commands.
 * Every outbound web request from inside the OS sandbox passes through this proxy, which enforces:
 * - per-run random Proxy-Authorization token
 * - SSRF / private-network / localhost / DNS-rebinding block
 * - per-website approval callback in `"ask"` mode (deduplicated across parallel connections)
 */
export async function startWallProxy(opts: WallProxyOptions): Promise<WallProxy> {
  const token = crypto.randomBytes(16).toString("hex");
  const requireAuth = opts.requireAuth !== false;
  const expectedAuth = Buffer.from(Buffer.from(`dranz:${token}`, "utf8").toString("base64"), "utf8");
  const allowed = new Set([...(opts.allowedHosts ?? [])].map(normalizeHost).filter(Boolean));
  const denied = new Set([...(opts.deniedHosts ?? [])].map(normalizeHost).filter(Boolean));
  const blocked = new Set<string>();
  const pendingAsks = new Map<string, { answer: Promise<boolean>; waiting: Set<net.Socket>; gone: AbortController }>();
  const activeSockets = new Set<net.Socket>();

  /** Several connections can wait for one answer. When the last of them closes, the question is taken back. */
  const waitFor = (ask: { answer: Promise<boolean>; waiting: Set<net.Socket>; gone: AbortController }, socket: net.Socket) => {
    ask.waiting.add(socket);
    const left = () => {
      ask.waiting.delete(socket);
      if (ask.waiting.size > 0) return;
      // Whoever comes next asks a new question, also when this one is still on somebody's screen.
      for (const [key, pending] of pendingAsks) if (pending === ask) pendingAsks.delete(key);
      ask.gone.abort();
    };
    // A waiting tunnel is not read from, and only a read finds out that the other side has gone. What it sent early stays for the tunnel.
    const look = () => void (socket.readableLength === 0 && socket.read());
    if (socket.destroyed || socket.readableEnded) left();
    socket.on("close", left).on("end", left).on("readable", look);
    return ask.answer.finally(() => socket.off("close", left).off("end", left).off("readable", look));
  };

  const authorize = async (host: string, port: number, socket: net.Socket): Promise<boolean> => {
    const key = `${host}:${port}`;
    if (matchesHostPortList(host, port, denied)) {
      blocked.add(host);
      return false;
    }
    if (opts.mode === "full" || matchesHostPortList(host, port, allowed)) return true;
    if (!opts.onNetworkRequest) {
      blocked.add(host);
      return false;
    }
    const existing = pendingAsks.get(key);
    if (existing) return waitFor(existing, socket);
    const gone = new AbortController();
    const answer = Promise.resolve()
      .then(() => opts.onNetworkRequest!({ host, port, signal: gone.signal }))
      .then((res) => {
        // Taken back is not a no: the next command may ask again.
        if (gone.signal.aborted) return false;
        const ok = typeof res === "boolean" ? res : Boolean(res?.allowed);
        const remember = typeof res === "boolean" ? ok : Boolean(res?.allowed && res?.remember);
        if (ok) {
          // Only promote host approvals across future commands/ports when `remember` is true ("Allow on branch").
          if (remember) {
            allowed.add(key);
            if (port === 80 || port === 443) allowed.add(host);
          }
        } else {
          denied.add(key);
          blocked.add(host);
        }
        return ok;
      })
      .catch(() => {
        if (gone.signal.aborted) return false;
        denied.add(key);
        blocked.add(host);
        return false;
      })
      .finally(() => {
        if (pendingAsks.get(key) === ask) pendingAsks.delete(key);
      });
    const ask = { answer, waiting: new Set<net.Socket>(), gone };
    pendingAsks.set(key, ask);
    return waitFor(ask, socket);
  };

  const track = (sock: net.Socket) => {
    activeSockets.add(sock);
    sock.once("close", () => activeSockets.delete(sock));
  };

  const server = http.createServer(async (req, res) => {
    if (requireAuth && !checkProxyAuth(req.headers["proxy-authorization"], expectedAuth)) {
      res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="dranz-wall"' });
      res.end("Proxy authentication required");
      return;
    }
    let target: URL;
    try {
      target = new URL(req.url ?? "");
      if (target.protocol !== "http:") throw new Error("Only http:// allowed on plain proxy requests");
    } catch {
      res.writeHead(400);
      res.end("Bad proxy request");
      return;
    }
    const host = normalizeHost(target.hostname);
    const port = target.port ? Number(target.port) : 80;
    // Reject syntactic local/private hosts and require authorization BEFORE performing any host DNS lookup.
    if (isSyntacticallyPrivateOrLocal(host)) {
      blocked.add(host);
      res.writeHead(403, { "X-Dranz-Blocked-Host": host });
      res.end(`Blocked private or local host: ${host}`);
      return;
    }
    if (!(await authorize(host, port, req.socket))) {
      res.writeHead(403, { "X-Dranz-Blocked-Host": host });
      res.end(`Blocked by sandbox wall: ${host}`);
      return;
    }
    const safeIp = await resolvePublicIp(host);
    if (!safeIp) {
      blocked.add(host);
      res.writeHead(403, { "X-Dranz-Blocked-Host": host });
      res.end(`Blocked private or unresolvable host: ${host}`);
      return;
    }
    const headers: http.IncomingHttpHeaders = { ...req.headers, host: target.host };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const upstream = http.request(
      { host: safeIp, port, method: req.method, path: `${target.pathname}${target.search}`, headers },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end("Bad Gateway");
    });
    req.pipe(upstream);
  });

  server.on("connection", track);

  server.on("connect", async (req, clientSocket, head) => {
    track(clientSocket as net.Socket);
    // A program can break off at any moment, also while its question is open. Without this the whole process would end.
    clientSocket.on("error", () => clientSocket.destroy());
    const fail = (status: number, reason: string, host?: string) => {
      const extra = host ? `X-Dranz-Blocked-Host: ${host}\r\n` : "";
      try {
        clientSocket.write(`HTTP/1.1 ${status} ${reason}\r\n${extra}Connection: close\r\n\r\n`);
      } catch {
        // Client already closed.
      }
      clientSocket.destroy();
    };
    if (requireAuth && !checkProxyAuth(req.headers["proxy-authorization"], expectedAuth)) {
      try {
        clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="dranz-wall"\r\nConnection: close\r\n\r\n');
      } catch {
        // Client already closed.
      }
      clientSocket.destroy();
      return;
    }
    const parsed = parseAuthority(req.url ?? "", 443);
    if (!parsed) return fail(400, "Bad Request");
    // Syntactic local/private check + user authorization MUST precede DNS lookup to prevent DNS exfiltration.
    if (isSyntacticallyPrivateOrLocal(parsed.host)) {
      blocked.add(parsed.host);
      return fail(403, "Forbidden", parsed.host);
    }
    if (!(await authorize(parsed.host, parsed.port, clientSocket as net.Socket))) {
      return fail(403, "Forbidden", parsed.host);
    }
    const safeIp = await resolvePublicIp(parsed.host);
    if (!safeIp) {
      blocked.add(parsed.host);
      return fail(403, "Forbidden", parsed.host);
    }
    const upstream = net.connect({ host: safeIp, port: parsed.port }, () => {
      try {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head && head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      } catch {
        upstream.destroy();
        clientSocket.destroy();
      }
    });
    track(upstream);
    upstream.on("error", () => fail(502, "Bad Gateway"));
    clientSocket.on("error", () => upstream.destroy());
    clientSocket.on("close", () => upstream.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as net.AddressInfo).port;
  const url = `http://dranz:${token}@127.0.0.1:${port}`;

  return {
    port,
    token,
    url,
    blockedHosts: blocked,
    allowedHosts: allowed,
    env() {
      return {
        HTTP_PROXY: url,
        HTTPS_PROXY: url,
        ALL_PROXY: url,
        http_proxy: url,
        https_proxy: url,
        all_proxy: url,
        NO_PROXY: "localhost,127.0.0.1,::1",
        no_proxy: "localhost,127.0.0.1,::1",
      };
    },
    async close() {
      for (const sock of activeSockets) sock.destroy();
      activeSockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
