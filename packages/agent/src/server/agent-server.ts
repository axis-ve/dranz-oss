import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DranzStore, staysInside } from "@dranz-oss/handoff";
import { MAX_SPEECH_BYTES, type ProviderRegistry, type SpeechToText } from "@dranz-oss/providers";
import { HybridRoutingModeSchema, PermissionModeSchema, ProviderIdSchema, type ComputerKind, type HybridRoutingMode, type McpServerSpec, type PermissionMode } from "@dranz-oss/protocol";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z, ZodError } from "zod";
import { DEFAULT_PATH, PING_MS, type AgentEvent, type GrantsAnswer, type ModelsAnswer } from "../shared.js";
import { applyCorsHeaders, guard, newToken, normalizeOrigins } from "./guard.js";
import { createAsk, type Ask } from "./ask.js";
import { createRegistry, publicStatus, type ProviderChoice } from "./providers.js";
import { mountRoutes, watchFiles, type OwnRoutes } from "./routes.js";
import { RequestError, Threads } from "./threads.js";
import { bringThreadsOver, type MoveDefaults } from "./old-store.js";
import { OwnTools, type AgentTool } from "./tools.js";

export interface AgentServerOptions {
  /** Who can answer. The first one that is ready is used for a new thread. */
  providers: ProviderChoice[];
  /** The folder the agent works in. Needed unless `tools` is false. */
  project?: string;
  /**
   * What the agent can do. Left out: read, search, write and run commands in `project`. A list of your own tools, made
   * with `defineTool`, comes on top of those. False is a chat that can do none of it.
   */
  tools?: boolean | AgentTool[];
  /**
   * False leaves the agent only the tools in `tools`: it cannot read a file or run a command. For an app that does one
   * thing. Works with Claude Code and every model reached by an address or an API key.
   */
  builtInTools?: boolean;
  /** What new threads may do without asking. Default `ask`: every edit needs a yes, and every command that does more than read. */
  permissionMode?: PermissionMode;
  /** Ask before every command, also one that only reads, such as `ls`. Codex runs some of those before anyone can be asked. */
  askEveryCommand?: boolean;
  /**
   * Runs the commands of models without tools of their own in a sandbox: they see the project and little else, have no
   * keys, and ask every time they need the internet. Seatbelt on macOS, bubblewrap on Linux. Left out, a command can do
   * what you can. Claude Code and Codex bring their own way of running commands.
   */
  sandbox?: boolean;
  /** False gives the agent no tools to note things down for later conversations. Default true. */
  memory?: boolean;
  /**
   * The most a page may switch a thread to. Default: the same as `permissionMode`, so a page can only make the
   * agent ask more. Set it higher to offer the menu in the composer.
   */
  maxPermissionMode?: PermissionMode;
  /**
   * How many agents may share one job, up to 8. Default 1. With more, a page can ask for a team: each agent works in
   * its own copy of the project and their work is joined at the end. Needs a git repository.
   */
  maxAgents?: number;
  /**
   * Makes the server watch where a thread runs, and says how new ones start. `local_only` never leaves this computer:
   * other providers are refused, and commands run without a network. `local_first` starts here, and asks once per
   * thread before anything leaves. `venice_only` uses Venice, and asks the same. Left out, nothing is asked. Whoever
   * has the page can change it for a thread. To rule out other providers for everyone, leave them out of `providers`.
   */
  routing?: HybridRoutingMode;
  /** Turns speech into text, for a microphone in the composer: `createWhisperCpp()` listens on this computer. */
  speech?: SpeechToText;
  /** Extra tools, as MCP servers. */
  mcpServers?: McpServerSpec[];
  /** What the agent should know or how it should behave, in plain words. */
  instructions?: string;
  /** Where threads are kept: a file, or a store you already have. Default `.dranz/agent.db`, or a folder in `~/.dranz-oss` when the agent may change files in this one. */
  store?: string | DranzStore;
  /**
   * The key everyone who connects needs. Left out, a new one is made on every start, which is best on your own
   * computer: a command the agent runs could read one from a file or the environment.
   */
  token?: string;
  /** Lets everyone who can reach the server use the agent, and so your files and commands. Only for a server that something else guards. */
  dangerouslyAllowAnyone?: boolean;
  /** Where your page is, when `serve` does not serve it: the address of a dev server. The link to open goes there. */
  page?: string;
  /** Pages on other addresses that may use this agent, for example `https://app.example.com`. */
  allowedOrigins?: string[];
  /** Alias for `allowedOrigins`: one origin or a list of origins allowed to call this agent cross-origin. */
  corsOrigin?: string | string[];
  /** Where the handler is mounted. Default `/api/agent`. */
  path?: string;
  /** Addresses of your own, behind the same key: `(app) => app.get("/visits", (c) => c.json(visits()))`. The page calls them with `api("/visits")`. */
  routes?: OwnRoutes;
  /** Files of your data. When one changes, whoever changed it, every `useData` on the page reads again. */
  watch?: string[];
  /** How many questions `ask` sends to the model at the same time. The others wait. Default 3. */
  maxAsks?: number;
}

export interface AgentServer {
  /** A standard web handler: use it in Hono, a Next.js route, or anything that speaks Request and Response. */
  handler: (request: Request) => Promise<Response>;
  readonly path: string;
  /** Undefined only with `dangerouslyAllowAnyone`. */
  readonly token: string | undefined;
  /** The address of a page with the key in it. Opening it once is all a person has to do. */
  link: (page: string) => string;
  /** As given in the options. */
  readonly page: string | undefined;
  readonly store: DranzStore;
  /** One question to the model without a conversation, as text or in a form of yours. */
  ask: Ask;
  /** Makes every `useData` on the page read again. It happens by itself after your own routes and tools, and for files in `watch`. */
  changed: () => void;
  /** Stops every running turn and closes the store. */
  close(): Promise<void>;
}

const MIN_TOKEN_LENGTH = 16;
const MAX_AGENTS = 8;
/** A page this far behind is better off starting again from a fresh snapshot. */
const MAX_BACKLOG = 2_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** A file a person hands to the app is larger than a message. */
const MAX_OWN_BODY_BYTES = 32 * 1024 * 1024;
const MAX_SSE_CLIENTS = 256;
const MAX_TEXT = 400_000;

const RouteBody = z.object({ provider: ProviderIdSchema, model: z.string().max(256), effort: z.string().min(1).max(64).optional() });
const Body = {
  send: z.object({
    text: z.string().trim().min(1).max(MAX_TEXT),
    threadId: z.string().min(1).max(128).optional(),
    route: RouteBody.optional(),
    permissionMode: PermissionModeSchema.optional(),
    agents: z.number().int().min(1).max(MAX_AGENTS).optional(),
    routing: HybridRoutingModeSchema.optional(),
    leave: z.boolean().optional(),
  }),
  routing: z.object({ mode: HybridRoutingModeSchema }),
  permissionMode: z.object({ permissionMode: PermissionModeSchema }),
  answer: z.object({ choice: z.enum(["once", "branch", "deny"]), input: z.record(z.string(), z.unknown()).optional() }),
};

/** A folder that keeps itself out of git and private to this user. */
function privateFolder(folder: string): string {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try { fs.chmodSync(folder, 0o700); } catch { /* ignore */ }
  }
  const ignore = path.join(folder, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n", { mode: 0o600 });
  return folder;
}

function resolveProject(project: string | undefined, tools: boolean): string {
  if (!project) {
    if (tools) throw new Error("Say which folder the agent works in: createAgentServer({ project: \"./my-project\" }).");
    // A chat still needs somewhere to stand. An empty folder has nothing in it to pick up.
    return privateFolder(path.resolve(".dranz/chat"));
  }
  const folder = path.resolve(project.replace(/^~(?=$|\/)/, os.homedir()));
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`There is no folder at ${folder}.`);
  return folder;
}

/** Takes a store with all of its files along without following symlinks. False when none or unsafe. */
function moveStore(from: string, to: string): boolean {
  const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
  const mainStat = fs.lstatSync(from, { throwIfNoEntry: false });
  if (!mainStat || mainStat.isSymbolicLink() || !mainStat.isFile()) return false;
  const suffixes: string[] = [];
  for (const suffix of ["-wal", "-shm", ""]) {
    const st = fs.lstatSync(from + suffix, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isSymbolicLink() || !st.isFile()) return false;
    suffixes.push(suffix);
  }
  for (const suffix of suffixes) {
    const srcFd = fs.openSync(from + suffix, fs.constants.O_RDONLY | noFollow);
    try {
      if (!fs.fstatSync(srcFd).isFile()) return false;
      const data = fs.readFileSync(srcFd);
      const dstFd = fs.openSync(to + suffix, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
      try {
        fs.writeFileSync(dstFd, data);
      } finally {
        fs.closeSync(dstFd);
      }
    } finally {
      fs.closeSync(srcFd);
    }
  }
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(from + suffix, { force: true });
  return true;
}

function openStore(store: AgentServerOptions["store"], projectFolder: string | undefined, defaults: Omit<MoveDefaults, "folder">): DranzStore {
  if (store instanceof DranzStore) return store;
  if (store) return new DranzStore(store);
  const localDir = path.resolve(".dranz");
  // Never place the default SQLite grants/routing database inside the agent's editable workspace.
  const targetDir =
    projectFolder && staysInside(projectFolder, localDir)
      ? path.join(process.env.DRANZ_HOME ? path.resolve(process.env.DRANZ_HOME) : path.join(os.homedir(), ".dranz-oss"), "agent-stores", crypto.createHash("sha256").update(projectFolder).digest("hex").slice(0, 16))
      : localDir;
  const dbPath = path.join(privateFolder(targetDir), "agent.db");
  // The old file is kept beside the new one, so nothing is lost when something in it cannot be read.
  const oldFile = path.join(targetDir, "before-the-move.db");
  const moved = targetDir !== localDir && !fs.existsSync(dbPath) && moveStore(path.join(localDir, "agent.db"), oldFile);
  const opened = new DranzStore(dbPath);
  if (moved) {
    try {
      const threads = bringThreadsOver(oldFile, opened, { ...defaults, folder: { from: path.join(localDir, "chat"), to: projectFolder! } });
      console.log(`Your ${threads === 1 ? "thread is" : `${threads} threads are`} now in ${dbPath}, where the agent cannot change ${threads === 1 ? "it" : "them"}.`);
    } catch (err) {
      console.warn(`Your old threads could not be read (${err instanceof Error ? err.message : String(err)}). Nothing was deleted: they are in ${oldFile}.`);
    }
  }
  if (process.platform !== "win32") {
    for (const suffix of ["", "-wal", "-shm"]) {
      const f = `${dbPath}${suffix}`;
      if (fs.existsSync(f)) { try { fs.chmodSync(f, 0o600); } catch { /* ignore */ } }
    }
  }
  return opened;
}

/** The sandbox of this computer. It is never quietly left out. */
function sandboxHere(platform = process.platform): ComputerKind {
  if (platform === "darwin") return "seatbelt";
  if (platform === "linux") return "bwrap";
  throw new Error("There is no sandbox for commands on this system. Leave `sandbox` out, or run the server in a container.");
}

export function createAgentServer(options: AgentServerOptions): AgentServer {
  const { permissionMode = "ask", maxPermissionMode = permissionMode, page, path: base = DEFAULT_PATH } = options;
  const own = Array.isArray(options.tools) ? options.tools : [];
  // Whether it works in a folder, with files and commands.
  const tools = options.tools !== false && options.builtInTools !== false;
  if (options.dangerouslyAllowAnyone && options.token !== undefined) {
    throw new Error("Give a token or dangerouslyAllowAnyone, not both.");
  }
  const modes = PermissionModeSchema.options;
  if (modes.indexOf(maxPermissionMode) < modes.indexOf(permissionMode)) {
    throw new Error(`New threads start with "${permissionMode}", which is more than maxPermissionMode allows.`);
  }
  const maxAgents = options.maxAgents ?? 1;
  if (!Number.isInteger(maxAgents) || maxAgents < 1 || maxAgents > MAX_AGENTS) throw new Error(`maxAgents must be a whole number from 1 to ${MAX_AGENTS}.`);
  if (maxAgents > 1 && !tools) throw new Error("Agents without tools have no work to share. Leave maxAgents out, or allow tools.");
  const token = options.dangerouslyAllowAnyone ? undefined : (options.token ?? newToken());
  if (token !== undefined && token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`The token must be at least ${MIN_TOKEN_LENGTH} characters long.`);
  }
  const registry = createRegistry(options.providers, tools ? "all" : own.length > 0 ? "own" : "none");
  const folder = resolveProject(options.project, tools);
  const store = openStore(options.store, tools ? folder : undefined, { permissionMode, privacyTier: options.routing ? "strict_local" : "team_subscriptions" });
  const ownTools = new OwnTools(own, folder, () => threads.dataChanged());
  const userMcpServers = options.mcpServers ?? [];
  if (userMcpServers.some((s) => s.name.trim().toLowerCase() === "app")) {
    throw new Error('The MCP server name "app" is reserved for built-in app tools.');
  }
  const threads = new Threads({
    ownTools,
    store,
    registry,
    project: store.createProject({ name: path.basename(folder), path: folder }),
    permissionMode,
    askEveryCommand: options.askEveryCommand,
    memory: options.memory,
    sandbox: options.sandbox ? sandboxHere() : undefined,
    maxPermissionMode,
    maxAgents,
    routing: options.routing,
    tools,
    mcpServers: userMcpServers,
    instructions: options.instructions?.trim() ?? "",
  });

  const shutdown = new AbortController();
  const app = new Hono().basePath(base);
  const configuredOrigins = [
    ...(options.allowedOrigins ?? []),
    ...(typeof options.corsOrigin === "string" ? [options.corsOrigin] : (options.corsOrigin ?? [])),
    ...(page ? [page] : []),
  ];
  const allowedOriginSet = normalizeOrigins(configuredOrigins);

  app.onError((err, c) => {
    const origin = c.req.header("origin");
    if (origin && allowedOriginSet.has(origin)) {
      applyCorsHeaders(c, origin);
    }
    if (err instanceof RequestError) return c.json({ error: err.message, ...(err.leaving ? { leaving: err.leaving } : {}) }, err.status);
    if (err instanceof ZodError && err.issues.some((i) => i.code === "too_big" && i.path[0] === "text")) {
      return c.json({ error: "That message is too long. Put the text in a file in the project, and ask about the file." }, 413);
    }
    if (err instanceof ZodError || err instanceof SyntaxError) return c.json({ error: "The request was not understood." }, 400);
    console.error(err);
    return c.json({ error: "Internal server error." }, 500);
  });

  // Chats and keys to files are in these answers, so no browser or proxy keeps them. A route of your own may say otherwise.
  app.use(async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
  });
  app.use(guard({ token, allowedOrigins: configuredOrigins }));
  const tooLarge = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "Request body too large." }, 413) });
  const speechPath = `${base.replace(/\/+$/, "")}/speech`;
  // A recording is larger than any message, and has a limit of its own (exact route match only).
  const ownPath = `${base.replace(/\/+$/, "")}/app`;
  const ownTooLarge = bodyLimit({ maxSize: MAX_OWN_BODY_BYTES, onError: (c) => c.json({ error: "That is too large." }, 413) });
  app.use((c, next) => (c.req.path === speechPath ? next() : c.req.path.startsWith(`${ownPath}/`) ? ownTooLarge(c, next) : tooLarge(c, next)));
  if (options.routes) app.route("/app", mountRoutes(options.routes, () => threads.dataChanged()));

  let sseClients = 0;
  app.get("/events", (c) => {
    if (sseClients >= MAX_SSE_CLIENTS) return c.json({ error: "Too many open event streams." }, 429);
    sseClients++;
    return streamSSE(c, async (stream) => {
      const waiting: AgentEvent[] = [];
      let wake = () => {};
      const push = (event: AgentEvent) => {
        waiting.push(event);
        wake();
      };
      const leave = threads.listen(c.req.query("thread") ?? null, push);
      const ping = setInterval(() => push({ type: "ping" }), PING_MS);
      let ended = false;
      const end = () => {
        if (ended) return;
        ended = true;
        sseClients = Math.max(0, sseClients - 1);
        clearInterval(ping);
        leave();
        wake();
      };
      stream.onAbort(end);
      shutdown.signal.addEventListener("abort", end, { once: true });
      try {
        while (!stream.aborted && !shutdown.signal.aborted && waiting.length < MAX_BACKLOG) {
          const event = waiting.shift();
          if (event) await stream.writeSSE({ data: JSON.stringify(event) });
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      } finally {
        shutdown.signal.removeEventListener("abort", end);
        end();
      }
    });
  });

  app.get("/models", async (c) => {
    const statuses = await registry.probeAll({ forceRefresh: c.req.query("refresh") === "1" });
    const route = await threads.defaultRoute();
    const local = await threads.local();
    const { speech } = options;
    const missing = await speech?.missing();
    return c.json({
      providers: statuses.map(publicStatus), route, ...(local ? { local } : {}),
      ...(speech ? { speech: { label: speech.label, ...(missing ? { missing } : {}) } } : {}),
    } satisfies ModelsAnswer);
  });

  app.post("/speech", bodyLimit({ maxSize: MAX_SPEECH_BYTES, onError: (c) => c.json({ error: "That recording is too long." }, 413) }), async (c) => {
    const { speech } = options;
    if (!speech) throw new RequestError(404, "This agent does not listen.");
    if (!speech.local && threads.staysHere(c.req.query("thread"))) throw new RequestError(409, `This thread stays on this computer, and ${speech.label} is not on it.`);
    return c.json({ text: await speech.transcribe(new Uint8Array(await c.req.arrayBuffer()), { signal: c.req.raw.signal }) });
  });

  app.post("/messages", async (c) => {
    const threadId = await threads.send(Body.send.parse(await c.req.json()));
    return c.json({ threadId }, 202);
  });

  app.post("/threads/:id/route", async (c) => {
    threads.setRoute(c.req.param("id"), RouteBody.parse(await c.req.json()));
    return c.json({ ok: true });
  });

  app.post("/threads/:id/permission-mode", async (c) => {
    threads.setPermissionMode(c.req.param("id"), Body.permissionMode.parse(await c.req.json()).permissionMode);
    return c.json({ ok: true });
  });

  app.post("/threads/:id/routing", async (c) => {
    await threads.setRouting(c.req.param("id"), Body.routing.parse(await c.req.json()).mode);
    return c.json({ ok: true });
  });

  app.post("/threads/:id/stop", (c) => {
    threads.stop(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.post("/threads/:id/approvals/:approval", async (c) => {
    const { choice, input } = Body.answer.parse(await c.req.json());
    await threads.answer(c.req.param("id"), c.req.param("approval"), choice, input);
    return c.json({ ok: true });
  });

  app.get("/grants", (c) => c.json({ grants: threads.grants() } satisfies GrantsAnswer));

  app.post("/grants/:id/revoke", (c) => {
    threads.revokeGrant(c.req.param("id"));
    return c.json({ ok: true });
  });

  const unwatch = watchFiles(options.watch ?? [], () => threads.dataChanged());
  let asking: ProviderRegistry | undefined;
  const ask = createAsk({ registry: () => (asking ??= createRegistry(options.providers, "own")), folder, limit: options.maxAsks ?? 3, ...(options.routing ? { routing: options.routing } : {}) });

  const shutDown = async () => {
    unwatch();
    await threads.close();
    await ownTools.close();
    shutdown.abort();
    store.close();
  };
  let closing: Promise<void> | undefined;
  return {
    handler: async (request) => app.fetch(request),
    path: base,
    token,
    page,
    link: (address) => {
      const url = new URL(address);
      if (token) url.hash = `agent-key=${encodeURIComponent(token)}`;
      return url.href;
    },
    store,
    ask,
    changed: () => threads.dataChanged(),
    close: () => (closing ??= shutDown()),
  };
}
