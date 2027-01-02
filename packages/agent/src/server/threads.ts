import crypto from "node:crypto";
import {
  createGitCheckpoint,
  diffSinceCheckpoint,
  findSensitivePath,
  isDeniedPath,
  loadRepoPolicy,
  redactSecrets,
  watchFolder,
  type CheckpointDiffSummary,
  type FolderChanges,
  type DranzStore,
} from "@dranz-oss/handoff";
import {
  PermissionModeSchema,
  pickDefaultModel,
  type ApprovalDecision,
  type ApprovalRequest,
  type ComputerKind,
  type GrantRecord,
  type HybridRoutingMode,
  type McpServerSpec,
  type PermissionMode,
  type ProjectRecord,
  type ProviderTurnCallbacks,
  type ThreadRecord,
} from "@dranz-oss/protocol";
import { findModel, TeamOrchestrator, type ProviderRegistry } from "@dranz-oss/providers";
import type {
  AgentEvent,
  AgentMessage,
  AgentSnapshot,
  AgentThread,
  ApprovalChoice,
  ChangedFile,
  ModelsAnswer,
  Route,
  SendBody,
  ThreadRow,
} from "../shared.js";
import { MessageTable } from "./messages.js";
import { Routing } from "./routing.js";
import type { OwnTools } from "./tools.js";
import { Turn } from "./turn.js";

export interface ThreadsOptions {
  store: DranzStore;
  registry: ProviderRegistry;
  project: ProjectRecord;
  permissionMode: PermissionMode;
  askEveryCommand?: boolean;
  memory?: boolean;
  sandbox?: ComputerKind;
  /** No thread goes above this, whatever a page asks for. */
  maxPermissionMode: PermissionMode;
  maxAgents: number;
  routing?: HybridRoutingMode;
  tools: boolean;
  mcpServers: McpServerSpec[];
  instructions: string;
  ownTools: OwnTools;
}

interface Run {
  controller: AbortController;
  turn: Turn;
  over: Promise<void>;
  /** Set when it could not be written down, in words for the person. */
  unsaved?: string;
  questions: Map<string, { request: ApprovalRequest; settle: (decision: ApprovalDecision) => void }>;
}

type Listener = (event: AgentEvent) => void;

/** A request that cannot be carried out, with a reason for the person who made it. */
export class RequestError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409,
    message: string,
    /** Who would receive the message, when someone has to agree to that first. */
    readonly leaving?: string,
  ) {
    super(message);
  }
}

const DIFF_STATUS = { added: "A", modified: "M", deleted: "D", renamed: "R" } as const;
const TITLE_LENGTH = 80;
const SAVE_TEXT_EVERY_MS = 1_000;
const isAbove = (mode: PermissionMode, max: PermissionMode) =>
  PermissionModeSchema.options.indexOf(mode) > PermissionModeSchema.options.indexOf(max);

const firstLine = (text: string) => text.trim().split("\n")[0]!.slice(0, TITLE_LENGTH);

function lastUsed(iso: string): string {
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat("en", today ? { timeStyle: "short" } : { month: "short", day: "numeric" }).format(date);
}

/** Runs the turns, holds the open questions, and tells every open page what changed. */
export class Threads {
  private readonly orchestrator: TeamOrchestrator;
  private readonly messages: MessageTable;
  private readonly routing?: Routing;
  private readonly ownServers = new Map<string, McpServerSpec[]>();
  private readonly runs = new Map<string, Run>();
  /** Threads currently inside async pre-flight (`checkWhere`/`defaultRoute`) before `runs.set`. */
  private readonly starting = new Set<string>();
  private readonly listeners = new Map<Listener, string | null>();

  constructor(private readonly options: ThreadsOptions) {
    const { store, registry, mcpServers } = options;
    this.orchestrator = new TeamOrchestrator({
      store,
      registry,
      askEveryCommand: options.askEveryCommand,
      memoryTools: options.memory,
      ...(options.sandbox ? { defaultComputer: options.sandbox } : {}),
      mcpServersProvider: (thread) => [...(this.ownServers.get(thread) ?? []), ...mcpServers],
    });
    this.messages = new MessageTable(store.db);
    if (options.routing) this.routing = new Routing(store, registry, options.routing);
  }

  /** `latest` opens the thread used last. The first event holds everything, the rest are changes to it. */
  listen(wanted: string | null, listener: Listener): () => void {
    const { store, project, registry, permissionMode, maxPermissionMode, maxAgents, routing } = this.options;
    const id = wanted === "latest" ? store.listThreads(project.id)[0]?.id : wanted;
    const thread = id ? this.find(id) : undefined;
    listener({
      type: "snapshot",
      project: this.options.tools ? project.name : null,
      threads: this.rows(),
      thread: thread ? this.toAgentThread(thread) : null,
      messages: thread ? this.transcript(thread.id) : [],
      ...this.activity(thread?.id),
      defaults: { provider: registry.list()[0]!.id, permissionMode, maxPermissionMode, maxAgents, ...(routing ? { routing } : {}) },
    });
    this.listeners.set(listener, thread?.id ?? null);
    return () => this.listeners.delete(listener);
  }

  async defaultRoute(mode = this.options.routing): Promise<Route> {
    const providers = await this.options.registry.probeAll();
    const chosen = mode && this.routing?.route(mode, providers);
    if (chosen) return chosen;
    const usable = providers.find((p) => p.available && p.models.length > 0) ?? providers[0]!;
    return { provider: usable.id, model: pickDefaultModel(usable.models)?.id ?? "" };
  }

  /** Who runs on this computer. Undefined when the server does not watch where threads run. */
  async local(): Promise<ModelsAnswer["local"]> {
    if (!this.routing) return undefined;
    const statuses = await this.options.registry.probeAll();
    const route = this.routing.route("local_only", statuses);
    return { providers: statuses.filter((s) => this.routing!.isLocal({ provider: s.id, model: "" }, s)).map((s) => s.id), ...(route ? { route } : {}) };
  }

  async send({ text, threadId, route, permissionMode, agents = 1, routing: mode, leave }: SendBody): Promise<string> {
    if (permissionMode) this.allowMode(permissionMode);
    if (agents > this.options.maxAgents) throw new RequestError(403, `This server allows no more than ${this.options.maxAgents} at once.`);
    const open = threadId ? this.require(threadId) : undefined;
    if (open && (this.runs.has(open.id) || this.starting.has(open.id))) {
      throw new RequestError(409, "The agent is still working on the last message.");
    }
    if (open) this.starting.add(open.id);
    try {
      const first = open ? undefined : (route ?? (await this.defaultRoute(mode)));
      // Re-read thread after any await and validate against current routing before mutating anything.
      const currentOpen = open ? this.require(open.id) : undefined;
      const where = await this.checkWhere(
        currentOpen,
        first ?? { provider: currentOpen!.activeProvider, model: currentOpen!.activeModel },
        mode,
        leave,
      );
      if (currentOpen && this.runs.has(currentOpen.id)) {
        throw new RequestError(409, "The agent is still working on the last message.");
      }
      let thread = currentOpen ?? this.create(text, first!, permissionMode);
      if (where) thread = this.routing!.set(thread, where);
      if (this.runs.has(thread.id)) throw new RequestError(409, "The agent is still working on the last message.");
      // Take an immutable execution snapshot before releasing `starting` / starting async work.
      const snapshot: ThreadRecord = { ...thread };
      let savedAt = 0;
      const turn = new Turn({
        projectPath: this.options.project.path,
        ownName: (reported) => this.options.ownTools.find(reported)?.name,
        ownResult: (output) => this.options.ownTools.resultFor(snapshot.id, output),
        onChange: (message) => this.post(snapshot.id, message),
        onText: (id, delta) => {
          this.emit(snapshot.id, { type: "delta", id, text: delta });
          // What a person has read should still be there if the computer goes down now.
          if (!turn.current || Date.now() - savedAt < SAVE_TEXT_EVERY_MS) return;
          savedAt = Date.now();
          this.save(snapshot.id, turn.current);
        },
      });
      const run: Run = { controller: new AbortController(), questions: new Map(), turn, over: Promise.resolve() };
      this.runs.set(snapshot.id, run);
      this.post(snapshot.id, { id: crypto.randomUUID(), role: "user", text });
      this.emitActivity(snapshot.id);
      run.over = this.runTurn(snapshot, text, agents, run);
      return snapshot.id;
    } finally {
      if (open) this.starting.delete(open.id);
    }
  }

  /** The new route applies from the next message. Switching provider hands the conversation over then. */
  setRoute(threadId: string, { provider, model, effort }: Route): void {
    this.options.registry.require(provider);
    const thread = this.require(threadId);
    const currentMode = this.routing?.of(thread).mode;
    if (currentMode === "local_only" && !this.routing!.isLocal({ provider, model })) {
      throw new RequestError(403, "This thread stays on this computer. Change where it may run first.");
    }
    if (currentMode === "venice_only" && provider !== "venice" && !this.routing!.isLocal({ provider, model })) {
      throw new RequestError(403, "This thread is set to Venice only. Choose Venice or a local model, or change where it may run.");
    }
    this.changed(
      this.options.store.updateThread(threadId, { activeProvider: provider, activeModel: model, activeEffort: effort ?? null }),
    );
  }

  /** Also moves the thread to a provider the mode allows, from the next message. */
  async setRouting(threadId: string, mode: HybridRoutingMode): Promise<void> {
    if (!this.routing) throw new RequestError(400, "This server does not watch where threads run.");
    const thread = this.require(threadId);
    if (this.runs.has(threadId) || this.starting.has(threadId)) {
      throw new RequestError(409, "Wait until the agent has finished, or stop it first.");
    }
    const local = this.routing.isLocal({ provider: thread.activeProvider, model: thread.activeModel });
    const moves = mode === "venice_only" ? thread.activeProvider !== "venice" : !local;
    const route = moves ? this.routing.route(mode, await this.options.registry.probeAll(), this.messages.list(threadId)) : undefined;
    // Re-check active/starting run after async probeAll() so a concurrent send() cannot be mutated mid-flight.
    if (this.runs.has(threadId) || this.starting.has(threadId)) {
      throw new RequestError(409, "Wait until the agent has finished, or stop it first.");
    }
    if (moves && !route) throw new RequestError(400, mode === "venice_only" ? "Venice is not set up here." : "No local model is set up here.");
    // The lock comes first: if the rest fails, it fails on the safe side.
    const nextMayLeave = mode === "local_only" ? false : this.routing.of(thread).mayLeave;
    this.routing.set(thread, { mode, mayLeave: nextMayLeave });
    this.changed(this.options.store.updateThread(threadId, route ? { activeProvider: route.provider, activeModel: route.model, activeEffort: null } : {}));
  }

  /** Refuses what the thread's mode does not allow, and asks before the first message that leaves this computer. */
  private async checkWhere(thread: ThreadRecord | undefined, { provider, model }: Route, mode?: HybridRoutingMode, leave = false) {
    if (!this.routing) return undefined;
    // Asks a provider that was never looked at where it runs.
    if (!this.options.registry.lastStatus(provider)) await this.options.registry.probeAll();
    const now = thread ? this.routing.of(thread) : { mode: mode ?? this.routing.start, mayLeave: false };
    if (this.routing.isLocal({ provider, model })) return now;
    if (now.mode === "local_only") throw new RequestError(403, "This thread stays on this computer. Choose a local model, or change where it may run.");
    if (now.mode === "venice_only" && provider !== "venice") {
      throw new RequestError(403, "This thread is set to Venice only. Choose Venice or a local model, or change where it may run.");
    }
    if (!model) throw new RequestError(409, "Choose a model first.");
    const leaving = this.routing.leavingTo({ provider, model }, now.mayLeave || leave);
    if (leaving) throw new RequestError(409, `Nobody has agreed to send this thread to ${leaving} yet.`, leaving);
    return { ...now, mayLeave: true };
  }

  /** A stricter mode counts at once, also for an agent that is at work. A looser one counts from the next message. */
  setPermissionMode(threadId: string, permissionMode: PermissionMode): void {
    this.allowMode(permissionMode);
    this.require(threadId);
    this.changed(this.options.store.updateThread(threadId, { permissionMode }));
  }

  private allowMode(mode: PermissionMode): void {
    const { maxPermissionMode } = this.options;
    if (isAbove(mode, maxPermissionMode)) throw new RequestError(403, `This server allows no more than "${maxPermissionMode}".`);
  }

  /** Whether nothing of a thread may leave this computer. Fails closed for unknown threads and unapproved routing. */
  staysHere(threadId: string | undefined): boolean {
    if (!threadId) return this.options.routing !== undefined;
    const thread = this.find(threadId);
    if (!thread) return true;
    if (thread.privacyTier !== "team_subscriptions") return true;
    if (this.routing) {
      const state = this.routing.of(thread);
      if (state.mode === "local_only" || !state.mayLeave) return true;
    }
    return false;
  }

  stop(threadId: string): void {
    this.runs.get(threadId)?.controller.abort();
  }

  /** `input` is what the person made of it before the yes, for a tool of the app's own. */
  async answer(threadId: string, approvalId: string, choice: ApprovalChoice, input?: Record<string, unknown>): Promise<void> {
    const question = this.runs.get(threadId)?.questions.get(approvalId);
    if (!question) throw new RequestError(409, "This question was already answered or withdrawn.");
    const { request, settle } = question;
    if (input !== undefined && choice === "branch") throw new RequestError(400, "This can only be allowed as it is.");
    const wanted = choice === "branch" ? "allow_always" : choice === "once" ? "allow_once" : "deny";
    const option = request.options.find((o) => o.kind === wanted);
    if (choice === "branch") {
      if (!option || !request.grant) throw new RequestError(400, "This cannot be allowed for the whole branch.");
      // Stored from what the agent asked for, never from what the browser says it was.
      this.options.store.createGrant({
        projectId: this.options.project.id,
        threadId,
        branch: request.branch,
        ...request.grant,
        duration: "for_project",
      });
    }
    if (input !== undefined && choice !== "deny") {
      const own = this.options.ownTools.find(request.toolName);
      if (!own || !request.input || choice !== "once") throw new RequestError(400, "This can only be allowed as it is.");
      // What the person made of it can be impossible too. The question then stays open, with the reason beside it.
      const wanted = await this.options.ownTools.checked(threadId, own, input).catch((err: unknown) => {
        throw err instanceof Error && err.name !== "ZodError" ? new RequestError(409, err.message) : err;
      });
      if (this.runs.get(threadId)?.questions.get(approvalId) !== question) throw new RequestError(409, "This question was already answered or withdrawn.");
      this.options.ownTools.change(threadId, own, request.input, wanted);
    }
    if (choice === "deny") {
      const own = this.options.ownTools.find(request.toolName, { requireServerPrefix: true });
      if (own) void this.options.ownTools.declined(threadId, own, request.input).catch((err: unknown) => console.error(err));
    }
    settle({ approved: choice !== "deny", ...(option ? { optionId: option.id } : {}) });
  }

  grants(): GrantRecord[] {
    return this.options.store.listGrants({ projectId: this.options.project.id });
  }

  revokeGrant(id: string): void {
    if (!this.grants().some((g) => g.id === id)) throw new RequestError(404, "That permission is already gone.");
    this.options.store.revokeGrant(id);
  }

  /** Resolves once every turn has stopped and been written down. */
  async close(): Promise<void> {
    const running = [...this.runs.values()];
    for (const { controller } of running) controller.abort();
    await Promise.all(running.map((run) => run.over));
    this.listeners.clear();
  }

  private toAgentThread(t: ThreadRecord): AgentThread {
    const offer = this.runs.has(t.id) ? undefined : this.routing?.offer(t, this.messages.list(t.id));
    return {
      id: t.id,
      provider: t.activeProvider,
      model: t.activeModel,
      ...(t.activeEffort ? { effort: t.activeEffort } : {}),
      permissionMode: t.permissionMode,
      ...(this.routing ? { routing: { ...this.routing.of(t), ...(offer ? { offer } : {}) } } : {}),
    };
  }

  private create(text: string, { provider, model, effort }: Route, permissionMode?: PermissionMode): ThreadRecord {
    this.options.registry.require(provider);
    return this.options.store.createThread({
      projectId: this.options.project.id,
      title: firstLine(text),
      activeProvider: provider,
      activeModel: model,
      ...(effort ? { activeEffort: effort } : {}),
      permissionMode: permissionMode ?? this.options.permissionMode,
      ...(this.options.sandbox ? { computerKind: this.options.sandbox } : {}),
    });
  }

  private async runTurn(thread: ThreadRecord, text: string, agents: number, run: Run): Promise<void> {
    const { registry, project, tools } = this.options;
    const { turn } = run;
    const { signal } = run.controller;
    let watched: FolderChanges | null = null;
    let before: Awaited<ReturnType<typeof createGitCheckpoint>> = null;
    const changes = async () => {
      const found = before ? await diffSinceCheckpoint(project.path, before) : await watched?.changes();
      return found && toChangedFiles(found, project.path);
    };
    try {
      this.ownServers.set(thread.id, await this.options.ownTools.servers(thread.id));
      const route = await this.resolveModel(thread);
      const status = registry.lastStatus(route.activeProvider) ?? (await registry.status(route.activeProvider));
      turn.begin({
        provider: route.activeProvider,
        model: route.activeModel,
        modelLabel: findModel(status, route.activeModel)?.label ?? route.activeModel,
        // A server of the builder's own goes by the name they gave it, not by the place it takes in the list.
        ...(status?.isCustomEndpoint ? { providerLabel: status.label, customProvider: true } : {}),
        ...(this.routing ? { locationLabel: this.routing.label({ provider: route.activeProvider, model: route.activeModel }) } : {}),
      });
      await this.handOver(route, text, turn);
      before = tools ? await createGitCheckpoint(project.path) : null;
      if (tools && !before) watched = await watchFolder(project.path);
      signal.throwIfAborted();
      const onPermissionRequest: ProviderTurnCallbacks["onPermissionRequest"] = (request, opts) => this.ask(thread.id, run, request, opts?.signal);
      const turnSnapshot = {
        provider: route.activeProvider,
        model: route.activeModel,
        effort: route.activeEffort ?? null,
        permissionMode: route.permissionMode,
        privacyTier: route.privacyTier,
      };
      const onTurn: ProviderTurnCallbacks = {
        onDelta: (delta) => turn.text(delta),
        onToolCall: (call) => turn.stepStarted(call),
        onToolResult: (result) => turn.stepEnded(result),
      };
      if (agents > 1) {
        const { snapshot, synthesisText, alone } = await this.orchestrator.runSwarm(
          { threadId: thread.id, goal: text, maxWorkers: agents, permissionMode: route.permissionMode, snapshot: turnSnapshot, systemPrompt: this.options.instructions, signal },
          { onSwarmUpdate: (swarm) => turn.swarm(swarm), onPermissionRequest, onAlone: onTurn },
        );
        signal.throwIfAborted();
        // A job that did not split was answered as it was written, like any message.
        if (!alone) {
          turn.swarm(snapshot);
          turn.text(synthesisText);
        }
      } else {
        await this.orchestrator.sendMessage(
          {
            threadId: route.id,
            text,
            systemPrompt: this.options.instructions,
            snapshot: turnSnapshot,
            signal,
          },
          { ...onTurn, onPermissionRequest },
        );
      }
      turn.finish(await changes());
      if (run.unsaved) throw new Error(run.unsaved);
    } catch (err) {
      // It may have changed files before it was stopped. Those are shown too.
      turn.cutShort(run.unsaved ?? (signal.aborted ? undefined : err instanceof Error ? err.message : String(err)), await changes().catch(() => undefined));
    } finally {
      watched?.close();
      this.ownServers.delete(thread.id);
      await this.options.ownTools.hangUp(thread.id).catch(() => undefined);
      this.runs.delete(thread.id);
      this.emitActivity(thread.id);
      const now = this.routing && this.find(thread.id);
      if (now) this.changed(now);
    }
  }

  private async resolveModel(thread: ThreadRecord): Promise<ThreadRecord> {
    if (thread.activeModel) return thread;
    const status = await this.options.registry.status(thread.activeProvider);
    // With `routing`, a model nobody chose is one that runs where the thread was said to run.
    const model = pickDefaultModel((status?.models ?? []).filter((m) => !this.routing || !m.remoteHost));
    if (!model) throw new Error(status?.modelsError ?? status?.reason ?? "This provider lists no models.");
    const next = this.options.store.updateThread(thread.id, { activeModel: model.id });
    this.changed(next);
    // Preserve the turn-start snapshot (permissionMode, privacyTier, activeProvider) rather than returning mutated DB fields.
    return { ...thread, activeModel: model.id };
  }

  /**
   * Records the switch when someone else answered last. The orchestrator then gives the new agent the conversation,
   * and only once. The instructions go with every turn, the same each time, so providers can cache them.
   */
  private async handOver(thread: ThreadRecord, text: string, turn: Turn): Promise<void> {
    const last = this.messages.list(thread.id).findLast((m) => m.provider && m.id !== turn.current?.id);
    if (!last?.provider || last.provider === thread.activeProvider) return;
    const { packet } = await this.orchestrator.handoff({
      threadId: thread.id,
      source: { provider: last.provider, model: last.model || "unknown" },
      targetProvider: thread.activeProvider,
      targetModel: thread.activeModel,
      ...(thread.activeEffort ? { effort: thread.activeEffort } : {}),
      snapshot: {
        provider: thread.activeProvider,
        model: thread.activeModel,
        effort: thread.activeEffort ?? null,
        permissionMode: thread.permissionMode,
        privacyTier: thread.privacyTier,
      },
      goal: text,
    });
    turn.handedOver(packet);
  }

  private async ask(threadId: string, run: Run, request: ApprovalRequest, withdrawn?: AbortSignal): Promise<ApprovalDecision> {
    // The app said that this tool of its own only reads (require explicit app server prefix).
    const own = this.options.ownTools.find(request.toolName, { requireServerPrefix: true });
    if (own?.ask === false) return { approved: true };
    const why = own?.check && (await this.options.ownTools.refusal(threadId, own, inputOf(request.detail).input));
    if (why !== undefined) return { approved: false, refusedBy: "rules", reason: why };
    if (withdrawn?.aborted || run.controller.signal.aborted || this.runs.get(threadId) !== run) return { approved: false, unanswered: true, reason: "Request withdrawn" };
    return new Promise((resolve) => {
      const settle = (decision: ApprovalDecision) => {
        if (!run.questions.delete(request.id)) return;
        resolve(decision);
        this.emitActivity(threadId);
      };
      run.questions.set(request.id, { request: own ? { ...request, title: `Use ${own.name}`, ...inputOf(request.detail) } : request, settle });
      withdrawn?.addEventListener("abort", () => settle({ approved: false, unanswered: true, reason: "Request withdrawn" }), { once: true });
      this.emitActivity(threadId);
    });
  }

  /** The saved messages, with the text that has arrived since the last save. */
  private transcript(threadId: string): AgentMessage[] {
    const turn = this.runs.get(threadId)?.turn;
    turn?.flush();
    return this.messages.list(threadId).map((m) => (m.id === turn?.current?.id ? turn.current : m));
  }

  private find(threadId: string): ThreadRecord | undefined {
    const { store, registry, project, maxPermissionMode, sandbox } = this.options;
    let thread = store.getThread(threadId);
    if (thread?.projectId !== project.id) return undefined;
    // Saved when the server allowed more than it does now, or before `sandbox: true` was enabled.
    const fixes: Partial<{ permissionMode: PermissionMode; computerKind: ComputerKind }> = {};
    if (isAbove(thread.permissionMode, maxPermissionMode)) fixes.permissionMode = maxPermissionMode;
    if (sandbox && thread.computerKind !== sandbox) fixes.computerKind = sandbox;
    if (Object.keys(fixes).length > 0) thread = store.updateThread(threadId, fixes);
    if (registry.get(thread.activeProvider)) return thread;
    // Saved when the app had another provider. One it has now takes the thread over.
    return store.updateThread(threadId, { activeProvider: registry.list()[0]!.id, activeModel: "", activeEffort: null });
  }

  private require(threadId: string): ThreadRecord {
    const thread = this.find(threadId);
    if (!thread) throw new RequestError(404, "Thread not found.");
    return thread;
  }

  private rows(): ThreadRow[] {
    return this.options.store.listThreads(this.options.project.id).map((t) => {
      const { status } = this.activity(t.id);
      return {
        id: t.id,
        title: t.title,
        stateLabel: status === "waiting" ? "Needs you" : status === "working" ? "Working" : lastUsed(t.updatedAt),
        costLabel: "",
        lampMode: status === "ready" ? "off" : status === "waiting" ? "on" : "busy",
        provider: t.activeProvider,
      };
    });
  }

  private activity(threadId: string | undefined): Pick<AgentSnapshot, "status" | "approvals"> {
    const run = threadId ? this.runs.get(threadId) : undefined;
    const approvals = run ? [...run.questions.values()].map((q) => q.request) : [];
    return { status: approvals.length > 0 ? "waiting" : run ? "working" : "ready", approvals };
  }

  /** A disk that is full or locked ends the turn, with the reason in it. It must not end the server. */
  private save(threadId: string, message: AgentMessage): void {
    try {
      this.messages.save(threadId, message);
    } catch (err) {
      const run = this.runs.get(threadId);
      if (!run) throw err;
      run.unsaved ??= `This conversation could not be saved, so the agent was stopped: ${err instanceof Error ? err.message : String(err)}`;
      run.controller.abort();
    }
  }

  private post(threadId: string, message: AgentMessage): void {
    this.save(threadId, message);
    this.emit(threadId, { type: "message", message });
  }

  private changed(thread: ThreadRecord): void {
    this.emit(thread.id, { type: "thread", thread: this.toAgentThread(thread) });
    this.emitAll({ type: "threads", threads: this.rows() });
  }

  /** Tells every open page that the app's own data may be different now. */
  dataChanged(): void {
    this.emitAll({ type: "changed" });
  }

  private emitActivity(threadId: string): void {
    this.emit(threadId, { type: "status", ...this.activity(threadId) });
    this.emitAll({ type: "threads", threads: this.rows() });
  }

  private emit(threadId: string, event: AgentEvent): void {
    for (const [listener, listeningTo] of this.listeners) if (listeningTo === threadId) listener(event);
  }

  private emitAll(event: AgentEvent): void {
    for (const listener of this.listeners.keys()) listener(event);
  }
}

/** What a tool was asked to do, when the provider says so in full. */
function inputOf(detail: string): Pick<ApprovalRequest, "input"> {
  try {
    const input: unknown = JSON.parse(detail);
    return typeof input === "object" && input !== null && !Array.isArray(input) ? { input: input as Record<string, unknown> } : {};
  } catch {
    return {};
  }
}

function toChangedFiles({ files }: CheckpointDiffSummary, projectPath: string): ChangedFile[] | undefined {
  if (files.length === 0) return undefined;
  let policy = null;
  try { policy = loadRepoPolicy(projectPath); } catch { /* ignore invalid policy */ }
  const visible = files
    .filter((f) => !findSensitivePath(`/${f.path}`) && !isDeniedPath(policy, projectPath, f.path))
    .map((f) => ({
      path: f.path,
      status: DIFF_STATUS[f.status],
      diffText: f.patch ? redactSecrets(f.patch).text : f.patch,
      added: f.insertions,
      removed: f.deletions,
    }));
  return visible.length > 0 ? visible : undefined;
}
