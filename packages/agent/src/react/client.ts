import type { ApprovalRequest, GrantRecord, HybridRoutingMode, PermissionMode } from "@dranz-oss/protocol";
import { EventSource } from "eventsource";
import {
  DEFAULT_PATH,
  PING_MS,
  type AgentEvent,
  type AgentMessage,
  type AgentSnapshot,
  type AgentStatus,
  type AgentThread,
  type ApprovalChoice,
  type GrantsAnswer,
  type LeavingAnswer,
  type ModelsAnswer,
  type Route,
  type SendBody,
  type ThreadRow,
} from "../shared.js";
import { isNewKey, readLink, storedKey, storeKey } from "./key.js";

/** Two missed pings mean the connection is dead, even when the browser has not noticed. */
const SILENCE_MS = PING_MS * 2 + 5_000;
const RETRY_MS = 1_500;
const NO_KEY = "This page needs the current key. Open the link the server printed when it started.";

export interface AgentState {
  project: string | null;
  connected: boolean;
  /** As last heard, so a short loss of connection does not make a running turn look finished. */
  status: Exclude<AgentStatus, "connecting">;
  threads: ThreadRow[];
  thread: AgentThread | null;
  messages: AgentMessage[];
  approvals: ApprovalRequest[];
  defaults: AgentSnapshot["defaults"] | null;
  /** The last request that failed. A failed turn says so on its own message. */
  error: string | null;
  /** What is typed but not sent. */
  draft: string;
  /** Choices for a thread that starts with the next message. */
  next: { route?: Route; permissionMode?: PermissionMode; routing?: HybridRoutingMode };
  /** A message that waits for someone to agree that it may leave this computer, and who would get it. */
  leaving: { to: string; text: string; agents?: number } | null;
  models: ModelsAnswer | null;
  modelsLoading: boolean;
  grants: GrantRecord[];
}

const bearer = (key: string): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {});

const EMPTY: AgentState = {
  project: null,
  connected: false,
  status: "ready",
  threads: [],
  thread: null,
  messages: [],
  approvals: [],
  defaults: null,
  error: null,
  draft: "",
  next: {},
  leaving: null,
  models: null,
  modelsLoading: false,
  grants: [],
};

/** One page's connection to an agent server. The hooks share it, so a page has one stream however many it uses. */
export class AgentClient {
  private state = EMPTY;
  private readonly listeners = new Set<() => void>();
  private source?: EventSource;
  private timer?: ReturnType<typeof setTimeout>;
  private heardAt = 0;
  /** `latest` until the first answer, `null` for a thread that has not started. */
  private wanted: string | null;
  private key = "";
  /** Keys the server has refused. */
  private readonly refused = new Set<string>();
  private readonly onChanged = new Set<() => void>();
  private metBefore = false;

  constructor(private readonly url: string) {
    this.wanted = this.remembered() ?? "latest";
  }

  readonly getState = () => this.state;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.connect();
      document.addEventListener("visibilitychange", this.wake);
      window.addEventListener("online", this.wake);
      window.addEventListener("hashchange", this.onLink);
      window.addEventListener("storage", this.onStorage);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.disconnect();
      document.removeEventListener("visibilitychange", this.wake);
      window.removeEventListener("online", this.wake);
      window.removeEventListener("hashchange", this.onLink);
      window.removeEventListener("storage", this.onStorage);
    };
  };

  /** Calls back when the app's own data may be different. */
  readonly whenChanged = (listener: () => void) => {
    this.onChanged.add(listener);
    return () => void this.onChanged.delete(listener);
  };

  /** One of the app's own addresses. A page may ask before its stream is open, so the keys are tried here as well. */
  readonly own = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const known = [this.key, readLink(this.url), storedKey(this.url)].filter((k) => k && !this.refused.has(k));
    let res: Response | undefined;
    for (const key of known.length > 0 ? new Set(known) : [""]) {
      res = await fetch(`${this.url}/app${path.startsWith("/") ? path : `/${path}`}`, { ...init, headers: { ...init.headers, ...bearer(key) } });
      if (res.status !== 401) return res;
    }
    return res!;
  };

  /** Opens a thread, or an empty page for a new one. */
  readonly openThread = (threadId: string | null) => {
    if (threadId !== null && threadId === this.state.thread?.id) return;
    this.wanted = threadId;
    this.remember(threadId);
    this.set({ thread: null, messages: [], approvals: [], connected: false, status: "ready", error: null, draft: "", next: {}, leaving: null });
    this.connect();
  };

  readonly send = async (text: string, { agents, leave }: { agents?: number; leave?: boolean } = {}): Promise<boolean> => {
    const { thread, next, models } = this.state;
    // A new thread goes to the model on the screen. Left to choose again, the server could take another one by now.
    const shown = next.route ?? (next.routing ? undefined : models?.route);
    const body: SendBody = { text, ...(thread ? { threadId: thread.id } : { ...next, ...(shown ? { route: shown } : {}) }), ...(agents ? { agents } : {}), ...(leave ? { leave } : {}) };
    this.set({ draft: "", error: null, leaving: null });
    const answer = await this.post<{ threadId: string }>("/messages", body, ({ leaving }) => this.set({ leaving: { to: leaving, text, ...(agents ? { agents } : {}) } }));
    if (!answer) {
      this.set({ draft: this.state.draft || text });
      return false;
    }
    if (!thread) {
      this.wanted = answer.threadId;
      this.remember(answer.threadId);
      this.connect();
    }
    return true;
  };

  /** What was said in a WAV file. */
  readonly transcribe = async (recording: Blob, signal?: AbortSignal): Promise<string> => {
    const thread = this.state.thread?.id;
    const answer = await this.request<{ text: string }>(`/speech${thread ? `?thread=${encodeURIComponent(thread)}` : ""}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: recording, signal });
    if (!answer) {
      // The microphone says it beside its button, so the page does not say it again.
      const why = this.state.error ?? "The recording could not be read.";
      this.set({ error: null });
      throw new Error(why);
    }
    return answer.text;
  };

  readonly stop = () => void this.post(this.threadPath("/stop"), {});

  readonly answer = (approvalId: string, choice: ApprovalChoice, input?: Record<string, unknown>) =>
    void this.post(this.threadPath(`/approvals/${encodeURIComponent(approvalId)}`), { choice, ...(input ? { input } : {}) }).then(() => {
      if (choice === "branch") void this.loadGrants();
    });

  readonly setRoute = (route: Route) => {
    if (this.state.thread) void this.post(this.threadPath("/route"), route);
    else this.set({ next: { ...this.state.next, route } });
  };

  /** The server moves an open thread to a provider the mode allows. A new one is worked out here. */
  readonly setRouting = (routing: HybridRoutingMode) => {
    if (this.state.thread) return void this.post(this.threadPath("/routing"), { mode: routing });
    const route = routing === "venice_only" ? { provider: "venice" as const, model: "" } : this.state.models?.local?.route;
    this.set({ next: { ...this.state.next, routing, ...(route ? { route } : {}) } });
  };

  /** The answer to "send this off this computer?". The message is still in the composer after a no. */
  readonly answerLeaving = (yes: boolean) => {
    const { leaving } = this.state;
    this.set({ leaving: null });
    if (leaving && yes) void this.send(leaving.text, { agents: leaving.agents, leave: true });
  };

  readonly setPermissionMode = (permissionMode: PermissionMode) => {
    if (this.state.thread) void this.post(this.threadPath("/permission-mode"), { permissionMode });
    else this.set({ next: { ...this.state.next, permissionMode } });
  };

  readonly setDraft = (draft: string) => this.set({ draft });

  readonly loadModels = async (refresh = false) => {
    if (this.state.modelsLoading) return;
    this.set({ modelsLoading: true });
    const models = await this.request<ModelsAnswer>(refresh ? "/models?refresh=1" : "/models");
    this.set({ modelsLoading: false, ...(models ? { models } : {}) });
  };

  readonly loadGrants = async () => {
    const answer = await this.request<GrantsAnswer>("/grants");
    if (answer) this.set({ grants: answer.grants });
  };

  readonly revokeGrant = async (id: string) => {
    await this.post(`/grants/${encodeURIComponent(id)}/revoke`, {});
    await this.loadGrants();
  };

  private connect(): void {
    this.disconnect();
    this.heardAt = Date.now();
    // Each key this page may have is tried, so a bad link never costs it the one that works. Last comes none at all.
    const known = [this.key, readLink(this.url), storedKey(this.url)].filter(Boolean);
    const key = [...known, ""].find((k) => !this.refused.has(k));
    if (key === undefined) {
      this.set({ connected: false, error: NO_KEY });
      return;
    }
    this.key = key;
    const query = this.wanted === null ? "" : `?thread=${encodeURIComponent(this.wanted)}`;
    // The browser's own event stream cannot send a header.
    const source = new EventSource(`${this.url}/events${query}`, {
      fetch: (address, init) => fetch(address, { ...init, headers: { ...init.headers, ...bearer(key) } }),
    });
    this.source = source;
    source.onmessage = ({ data }) => {
      this.refused.clear();
      storeKey(this.url, key);
      this.heardAt = Date.now();
      this.watch(SILENCE_MS);
      this.apply(JSON.parse(data) as AgentEvent);
    };
    source.onerror = ({ code }) => {
      this.set({ connected: false });
      if (code === 401) {
        this.refused.add(key);
        this.connect();
        return;
      }
      // A dropped connection is retried by itself, but not when the answer is an error.
      if (source.readyState !== EventSource.CLOSED) return;
      this.watch(RETRY_MS);
      // An event stream cannot say why it failed. Any other request can.
      void this.loadGrants();
    };
    this.watch(SILENCE_MS);
  }

  private disconnect(): void {
    clearTimeout(this.timer);
    this.source?.close();
    this.source = undefined;
  }

  private watch(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), ms);
  }

  /** A new link opened in this tab changes only the part after the #, which does not load the page again. */
  private readonly onLink = () => {
    const key = readLink(this.url);
    if (key && !this.state.connected && !this.refused.has(key)) this.connect();
  };

  private readonly onStorage = (event: StorageEvent) => {
    if (!this.state.connected && isNewKey(event, this.url)) this.connect();
  };

  /** After sleep a connection can look open and be dead, and timers may have stood still. */
  private readonly wake = () => {
    if (document.visibilityState !== "visible" || Date.now() - this.heardAt <= PING_MS + 5_000) return;
    this.refused.clear();
    this.connect();
  };

  private apply(event: AgentEvent): void {
    switch (event.type) {
      case "snapshot": {
        const { type: _type, ...snapshot } = event;
        if (this.state.models === null) void this.loadModels();
        this.wanted = snapshot.thread?.id ?? null;
        const wasAway = !this.state.connected && this.metBefore;
        this.metBefore = true;
        this.set({ ...snapshot, connected: true, ...(this.state.connected ? {} : { error: null }) });
        // Whatever happened while the page was away.
        if (wasAway) for (const listener of this.onChanged) listener();
        return;
      }
      case "message": {
        const { messages } = this.state;
        const at = messages.findIndex((m) => m.id === event.message.id);
        this.set({ messages: at < 0 ? [...messages, event.message] : messages.with(at, event.message) });
        return;
      }
      case "delta":
        this.set({
          messages: this.state.messages.map((m) => (m.id === event.id ? { ...m, text: m.text + event.text } : m)),
        });
        return;
      case "thread":
        this.set({ thread: event.thread });
        return;
      case "threads":
        this.set({ threads: event.threads });
        return;
      case "status":
        this.set({ status: event.status, approvals: event.approvals });
        return;
      case "changed":
        for (const listener of this.onChanged) listener();
        return;
      case "ping":
        return;
    }
  }

  private threadPath(rest: string): string {
    return `/threads/${encodeURIComponent(this.state.thread?.id ?? "")}${rest}`;
  }

  private post<T = unknown>(path: string, body: unknown, onLeaving?: (answer: LeavingAnswer) => void): Promise<T | undefined> {
    return this.request<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, onLeaving);
  }

  private async request<T>(path: string, init?: RequestInit, onLeaving?: (answer: LeavingAnswer) => void): Promise<T | undefined> {
    try {
      const res = await fetch(`${this.url}${path}`, { ...init, headers: { ...init?.headers, ...bearer(this.key) } });
      const body = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (onLeaving && "leaving" in body) {
        onLeaving(body as unknown as LeavingAnswer);
        return undefined;
      }
      if (!res.ok) throw new Error(body.error ?? "The agent server did not answer.");
      return body;
    } catch (err) {
      this.set({ error: err instanceof TypeError ? "The agent server cannot be reached." : (err as Error).message });
      return undefined;
    }
  }

  private set(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Each tab comes back to its own thread after a reload. */
  private remember(threadId: string | null): void {
    sessionStorage.setItem(`dranz-agent:${this.url}`, threadId ?? "");
  }

  private remembered(): string | null | undefined {
    if (typeof sessionStorage === "undefined") return undefined;
    return sessionStorage.getItem(`dranz-agent:${this.url}`) ?? undefined;
  }
}

const clients = new Map<string, AgentClient>();

export function agentClient(url = DEFAULT_PATH): AgentClient {
  let client = clients.get(url);
  if (!client) clients.set(url, (client = new AgentClient(url)));
  return client;
}
