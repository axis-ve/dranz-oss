import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type ComputerKind,
  assertProviderAllowed, billingKindForProvider, createModelPin, estimateCostUsd, estimateSavingsUsd, isProviderAllowed, ProviderError,
  resolveExecutionLocation, roughTokenEstimate, type ArtifactRef, type ContextBudgetTelemetry, type DelegateRequest,
  type DelegateResult, type ExecutionLocationMeta, type HandoffBrief, type HandoffBriefEdits, type HandoffPacketV1,
  type MadeImage, type McpServerSpec, type MemoryProfile, type MemoryRecord, type ModelPin, type PermissionMode, type PolicyApprovalCheck,
  type ProjectRecord, type PromptRefinementResult, type ProviderAdapter, type ProviderId, type ProviderTurnCallbacks,
  type ProviderTurnRequest, type ProviderTurnResult, type SwarmSnapshot, type ThreadEvent, type ThreadRecord, type TurnUsage, type UsageRecord,
  type VerificationEntry,
} from "@dranz-oss/protocol";
import {
  AgentMemory, compileTurnContext, CONVERSATION_EVENTS, extractDeadEnds, extractOpenWorkFromEvents,
  extractRulesFromEvents, extractVerificationRuns, goalFromEvents, HandoffCompiler, handoffMessage, inspectCheckout, searchConversation,
  messagesFromEvents, packetHistoryChars, redactSecrets, renderHandoffNote, renderHandoffPrompt, resolveSetAsideTurns, TAKE_OVER,
  type AgentMemoryEvent, type DranzStore, type EmbeddingProvider, type TurnContext,
} from "@dranz-oss/handoff";
import { strictestMode } from "@dranz-oss/handoff/permissions";
import { attachedText } from "./copy-paths.js";
import { mergeLocation, redactToolOutputForCloud, runToollessTurn, scrubTurnRequestForCloud, shouldRedactForCloud } from "./prompt.js";
import { agentInstructions, refinePromptWithProvider } from "./commander.js";
import { allowedEmbeddingProvider, consolidateMemories, indexMemoryEmbedding, indexMissingMemories, type ConsolidateMemoriesOptions, type ConsolidateMemoriesResult } from "./consolidate.js";
import type { ExtendedTurnCallbacks } from "./memory-tools.js";
import { findModel, type ProviderRegistry } from "./registry.js";
import { markRefusedSteps } from "./refused-steps.js";
import { howRunFailed, runRecorded, WorkCheck } from "./run-outcome.js";
import { recordToolInput } from "./tool-record.js";
import { hasWorktreeChanges } from "./swarm-worktree.js";
import { runSwarmOrchestration, type SwarmRunCallbacks, type SwarmRunRequest, type SwarmRunResult } from "./swarm.js";
import { endedSwarm } from "./swarm-board.js";
import { runCouncilOrchestration, type CouncilRunRequest, type CouncilRunResult } from "./council.js";

/** Beyond this, older turns are left out even for models that could read more. */
const MAX_HISTORY_CHARS = 200_000;
const MAX_CONVERSATION_EVENTS = 2_000;
/** In a thread longer than that, how many of the user's first messages are read as well: they hold the goal and the rules. */
const FIRST_MESSAGES = 200;

/** Sent when a thread's memory changes. */
export type MemoryEventNotification = AgentMemoryEvent;

/** Callbacks for `TeamOrchestrator.handoff`. */
export interface HandoffCallbacks extends ProviderTurnCallbacks {
  /** The thread now belongs to the new agent, and this is saved. Its opening turn has not started. */
  onHandoffApplied?: (packet: HandoffPacketV1) => void;
}

/** The model that saved notes are given to. */
export interface NoteReader {
  provider: ProviderId;
  model?: string;
}

/** What an orchestrator needs. */
export interface OrchestratorOptions {
  /** Ask before every command, also one that only reads. */
  askEveryCommand?: boolean;
  /** False gives agents no tools to note things down for later conversations. */
  memoryTools?: boolean;
  store: DranzStore;
  registry: ProviderRegistry;
  compiler?: HandoffCompiler;
  /**
   * The folder a thread's agent works in, for example its own git worktree. Paths outside it need approval.
   * Return undefined to use the project's folder.
   */
  workingFolderFor?: (thread: ThreadRecord, project: ProjectRecord) => string | undefined;
  /** Your own standing instructions, added to the ones every agent gets. May vary per project or thread. */
  extraStaticPrefix?: string | ((context: { projectPath: string; folder: string; threadId: string }) => string | undefined);
  onMemoryEvent?: (event: MemoryEventNotification) => void;
  /** What a turn has cost so far. Comes while it runs too, from providers that say it, each time with the same `id`. */
  onUsage?: (usage: UsageRecord) => void;
  /** `reader` is who will use them. It can be a helper on another provider than the thread's own. */
  mcpServersProvider?: (threadId: string, reader: NoteReader) => McpServerSpec[];
  /** From `openPolicyApprovals`. Without it, a project's `.dranzpolicy.json` can only add limits. */
  policyApprovals?: PolicyApprovalCheck;
  /** Where commands run in a thread that has chosen nothing, see `defaultComputerKind`. Left out, on this computer itself. */
  defaultComputer?: ComputerKind;
  /** Keeps a picture an agent made in a thread, and gives back what was kept. Without it, such pictures are not kept. */
  saveImage?: (threadId: string, image: MadeImage) => ArtifactRef;
  /** Optional dense embedding provider (or dynamic resolver) for semantic memory recall. */
  embeddingProvider?: EmbeddingProvider | (() => EmbeddingProvider | undefined);
}

/** What to call while a delegated task runs. */
export interface DelegateCallbacks extends ProviderTurnCallbacks {
  /** What it has cost so far, each time with the same `id`. */
  onSpent?: (usage: UsageRecord) => void;
}

/** A reply of the thread's own agent, with the pictures it made and the record its usage is in. */
type OwnReply = ProviderTurnResult & { artifactIds?: string[]; usageId?: string };

interface OpenThread {
  thread: ThreadRecord;
  project: ProjectRecord;
  folder: string;
}

const usageId = () => `use_${crypto.randomUUID().slice(0, 12)}`;

/** What a reply says that is only a picture, so the next agent knows of it too. */
const MADE_IMAGE = "Made an image.";

const isFullReply = ({ payload }: ThreadEvent) => !["cancelled", "error"].includes(String(payload.stopReason));

interface Conversation {
  events: ThreadEvent[];
  /** Older events that were not read. */
  unloaded: number;
  goal?: string;
}

/** What one turn of the thread's own agent is about. */
interface OwnTurn {
  text: string;
  artifacts: ArtifactRef[];
  systemPrompt?: string;
  permissionMode?: PermissionMode;
  signal?: AbortSignal;
  /** The handoff this turn starts from. */
  packet?: HandoffPacketV1;
  /** Keep what is sent of the conversation to the packet's size. */
  compact?: boolean;
  /** The event that holds `text`. An agent that starts to answer has it, and all before it. */
  seq: number;
}

/** Runs threads that can move between providers: sends messages, hands work over and keeps the record. */
export class TeamOrchestrator {
  readonly store: DranzStore;
  readonly registry: ProviderRegistry;
  readonly compiler: HandoffCompiler;
  private readonly opts: OrchestratorOptions;

  constructor(opts: OrchestratorOptions) {
    this.store = opts.store;
    this.registry = opts.registry;
    this.compiler = opts.compiler ?? new HandoffCompiler();
    this.opts = opts;
  }

  /** The folder this thread's turns run in: its own when `workingFolderFor` gives one, else the project's. */
  workingFolder(thread: ThreadRecord, project: ProjectRecord): string {
    const folder = this.opts.workingFolderFor?.(thread, project);
    if (!folder) return project.path;
    if (!fs.existsSync(folder)) throw new Error(`This thread's working folder no longer exists: ${folder}`);
    return folder;
  }

  private open(threadId: string): OpenThread {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const project = this.store.getProject(thread.projectId);
    if (!project) throw new Error(`Project not found: ${thread.projectId}`);
    return { thread, project, folder: this.workingFolder(thread, project) };
  }

  private conversation(threadId: string, isPart: (event: ThreadEvent) => boolean = () => true): Conversation {
    const { events: recent, omittedCount } = this.store.listRecentEvents(threadId, MAX_CONVERSATION_EVENTS, { types: CONVERSATION_EVENTS });
    const first = omittedCount > 0 ? this.store.listEvents(threadId, FIRST_MESSAGES, ["user_message"]).filter((e) => e.seq < recent[0]!.seq) : [];
    const events = [...first, ...recent].filter(isPart);
    return { events, unloaded: omittedCount - first.length, goal: goalFromEvents(events) };
  }

  /**
   * Where the events start that the agent has not seen. A session holds the thread up to the event noted with it. One
   * from before that was noted holds it up to its provider's last full reply, but never what a swarm did or an image that was asked for by itself.
   */
  private firstUnseen(threadId: string, provider: ProviderId, sessionId: string | undefined, { events }: Conversation): number {
    if (!sessionId) return 0;
    const seen = this.store.getSessionSeen(threadId, provider);
    if (seen === undefined) return events.findLastIndex((e) => e.type === "assistant_message" && e.provider === provider && !e.payload.swarmId && !e.payload.onlyImage && isFullReply(e)) + 1;
    const next = events.findIndex((e) => e.seq > seen);
    return next < 0 ? events.length : next;
  }

  /** Where this thread's commands run. Give it to work started outside the orchestrator too, so that it runs in the same place. */
  computerFor(thread: ThreadRecord): { computer?: { kind: ComputerKind; id?: string } } {
    const kind = thread.computerKind ?? this.opts.defaultComputer;
    if (!kind) return {};
    return { computer: { kind, ...(thread.computerKind && thread.computerId ? { id: thread.computerId } : {}) } };
  }

  /** What every turn of a thread has in common. */
  private turnRequest({ thread, project, folder }: OpenThread, branch: string, pin: ModelPin, opts: { permissionMode?: PermissionMode; signal?: AbortSignal }) {
    const start = opts.permissionMode ?? thread.permissionMode;
    const before = this.store.getThread(thread.id)?.permissionMode ?? start;
    return {
      threadId: thread.id,
      projectId: project.id,
      projectPath: folder,
      policyRoot: project.path,
      policyApprovals: this.opts.policyApprovals,
      branch,
      pin,
      permissionMode: start,
      // A turn may have started with more than its thread allows, so only a change since then counts.
      permissionModeNow: () => {
        const now = this.store.getThread(thread.id)?.permissionMode ?? before;
        return now !== before && strictestMode(now, before) === now ? now : start;
      },
      askEveryCommand: this.opts.askEveryCommand,
      privacyTier: thread.privacyTier,
      mcpServers: this.opts.mcpServersProvider?.(thread.id, { provider: pin.provider, model: pin.model }),
      grants: this.store.listGrants({ projectId: project.id, threadId: thread.id }).filter((g) => g.branch === branch),
      ...this.computerFor(thread),
      signal: opts.signal,
    };
  }

  /** What a model may read of the saved notes, and whether what it notes itself stays on this computer. Give it to `AgentMemory`. */
  notesFor({ provider, model }: NoteReader): { runsHere: boolean; mayRead: (memory: MemoryRecord) => boolean } {
    const about = this.registry.privacyContextFor(provider, model);
    return {
      runsHere: isProviderAllowed("strict_local", provider, about),
      mayRead: (memory) => isProviderAllowed(this.store.tierOfNote(memory), provider, about),
    };
  }

  private requireAllowed(tier: ThreadRecord["privacyTier"], provider: ProviderId, model?: string): ProviderAdapter {
    assertProviderAllowed(tier, provider, this.registry.privacyContextFor(provider, model));
    return this.registry.require(provider);
  }

  private locationOf(adapter: ProviderAdapter): ExecutionLocationMeta {
    const status = this.registry.lastStatus(adapter.id);
    const meta = adapter as ProviderAdapter & { endpoint?: string; isCustomEndpoint?: boolean };
    return resolveExecutionLocation(adapter.id, {
      label: status?.label ?? adapter.label,
      endpoint: status?.endpoint ?? meta.endpoint,
      zeroNetwork: adapter.capabilities.zeroNetwork,
      isCustomEndpoint: status?.isCustomEndpoint ?? meta.isCustomEndpoint,
    });
  }

  /**
   * The caller's callbacks, plus the record of what tools did. `newWords` gives what was written since it was
   * last asked. `packetId` names the delegated work the tools ran for, so its steps can be told from the others'.
   */
  private recording(
    threadId: string,
    pin: ModelPin,
    folder: string,
    callbacks: ProviderTurnCallbacks,
    { newWords = () => "", packetId, location, onSaved }: { newWords?: () => string; packetId?: string; location?: ExecutionLocationMeta; onSaved?: (artifactId: string) => void } = {},
  ): ProviderTurnCallbacks {
    const given = new Map<string, ReturnType<typeof recordToolInput> & { said?: string; eventId?: string }>();
    const stepLocation = (step: Partial<ExecutionLocationMeta>): ExecutionLocationMeta | undefined =>
      step.executionLocation && step.providerLabel
        ? { executionLocation: step.executionLocation, providerLabel: step.providerLabel, ...(step.endpointHost ? { endpointHost: step.endpointHost } : {}) }
        : location;
    const { saveImage } = this.opts;
    const baseEvent = { threadId, type: "tool_event" as const, provider: pin.provider, model: pin.model };
    const packetTag = packetId ? { packetId } : undefined;
    return markRefusedSteps({
      ...callbacks,
      ...(saveImage ? {
        onImage: (image: MadeImage) => {
          try {
            onSaved?.(saveImage(threadId, image).id);
          } catch {
            // The thread may be gone, or the disk full. The turn goes on.
          }
          callbacks.onImage?.(image);
        },
      } : {}),
      onToolCall: (call) => {
        const loc = stepLocation(call);
        const said = newWords().trim();
        const meta = { ...recordToolInput(call.input, folder), ...(said ? { said } : {}) };
        let eventId: string | undefined;
        try {
          eventId = this.store.appendEvent({
            ...baseEvent,
            payload: { id: call.id, name: call.name, output: "", status: "running", ...meta, ...loc, ...packetTag },
          }).id;
        } catch {
          // Thread may have been deleted mid-turn; keep running callbacks.
        }
        given.set(call.id, { ...meta, ...(eventId ? { eventId } : {}) });
        callbacks.onToolCall?.({ ...loc, ...call });
      },
      onToolResult: (info) => {
        const loc = stepLocation(info);
        const { eventId, ...meta } = given.get(info.id) ?? {};
        const status = info.refusedBy ? "refused" : info.isError ? "failed" : "completed";
        // Redact inline secrets AND secret-named JSON fields from tool output before persisting to SQLite events.
        const safeOutput = typeof info.output === "string" && info.output ? redactToolOutputForCloud(info.output) : info.output;
        const payload = { ...loc, ...info, output: safeOutput, ...meta, status, ...packetTag };
        if (!eventId || !this.store.updateEventPayload(eventId, payload)) {
          this.store.appendEvent({ ...baseEvent, payload });
        }
        given.delete(info.id);
        callbacks.onToolResult?.({ ...loc, ...info });
      },
    });
  }

  /**
   * Runs a turn of the thread's own agent. Text that arrived is kept even when the turn does not finish. `given` is the
   * last event the request holds: once the agent starts to answer, its session has the thread up to there. Claude Code
   * and Codex keep it even when they are stopped after their first words.
   */
  private async runOwnTurn(kind: "message" | "handoff", adapter: ProviderAdapter, req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks, given: number): Promise<OwnReply> {
    const { threadId, pin } = req;
    const meter = this.meter(req);
    const keepsSession = adapter.capabilities.sessions;
    let answered = false, text = "", recorded = 0;
    const artifactIds: string[] = [];
    const answers = () => {
      if (!answered && keepsSession) this.store.setSessionSeen(threadId, pin.provider, given);
      answered = true;
    };
    const memory = new AgentMemory(this.store, threadId, { projectPath: req.projectPath, onEvent: this.opts.onMemoryEvent, ...this.notesFor(pin) });
    const newWords = () => {
      const words = text.slice(recorded);
      recorded = text.length;
      return words;
    };
    const recorder = this.recording(threadId, pin, req.projectPath, callbacks, { newWords, location: this.locationOf(adapter), onSaved: (id) => { answers(); artifactIds.push(id); } });
    const all: ExtendedTurnCallbacks = {
      ...recorder,
      onToolCall: (call) => { answers(); recorder.onToolCall?.(call); },
      onThinking: (delta) => { answers(); callbacks.onThinking?.(delta); },
      onSearchConversation: (input) => searchConversation(this.store, threadId, input, { redact: shouldRedactForCloud(adapter.capabilities) }),
      ...(this.opts.memoryTools === false ? {} : {
        onProposeRule: (input) => memory.proposeRule(input),
        onRememberPreference: async (input, agreed) => {
          const outcome = await memory.remember(input, "commander", agreed);
          if (outcome.action !== "quarantined" && outcome.action !== "conflict") {
            await indexMemoryEmbedding(this.store, this.activeEmbeddingProvider(), outcome.memory, {
              privacyTier: req.privacyTier,
              adapterZeroNetwork: adapter.capabilities.zeroNetwork,
            });
          }
          return outcome;
        },
        onRecallMemory: (input) =>
          memory.recallByMeaning({ ...input, touchOnHit: true }, this.embeddingProviderFor(req.privacyTier, adapter.capabilities.zeroNetwork)),
        onForgetMemory: (input) => memory.forget(input),
      } satisfies ExtendedTurnCallbacks),
      onSessionId: (sessionId) => {
        if (keepsSession) {
          this.store.setProviderSession(threadId, pin.provider, sessionId);
          // A resumed session can get a new id and still hold what the old one did. A new one holds nothing yet.
          if (!req.sessionId) this.store.setSessionSeen(threadId, pin.provider, answered ? given : 0);
        }
        callbacks.onSessionId?.(sessionId);
      },
      onDelta: (delta) => { answers(); text += delta; callbacks.onDelta?.(delta); },
      onUsage: (soFar) => { meter.count(soFar); callbacks.onUsage?.(soFar); },
    };
    try {
      const result = await runRecorded(this.store, kind, adapter, req, all).finally(meter.settled);
      if (result.sessionId && keepsSession) this.store.setProviderSession(threadId, pin.provider, result.sessionId);
      return { ...result, usageId: meter.id, ...(artifactIds.length > 0 ? { artifactIds } : {}) };
    } catch (err) {
      // A new session that never answered may hold the message or not, and an old one that fails for no known reason may
      // be gone. The next turn then starts one from the record, so nothing is missing and nothing is there twice.
      if (keepsSession && !answered && (!req.sessionId || howRunFailed(err, req.signal).result === "failed")) {
        this.store.clearProviderSession(threadId, pin.provider);
      }
      if (text.trim() || artifactIds.length > 0) {
        const cancelled = req.signal?.aborted || (err as { code?: string } | undefined)?.code === "aborted";
        this.store.appendEvent({
          threadId, type: "assistant_message", provider: pin.provider, model: pin.model,
          payload: { text: text.trim() ? text : MADE_IMAGE, stopReason: cancelled ? "cancelled" : "error", ...(artifactIds.length > 0 ? { artifactIds } : {}) },
        });
      }
      throw err;
    }
  }

  /**
   * Counts a turn while it goes on, in one record. So one that fails or is stopped is in the total too. The orchestrator
   * does this for its own turns. Give `count` to `onUsage` of one that you run yourself, and `finish` its result.
   */
  meter({ projectId, threadId, pin }: { projectId: string; threadId: string; pin: Pick<ModelPin, "provider" | "model"> }, onSpent?: DelegateCallbacks["onSpent"]) {
    const id = usageId(), started = Date.now();
    let saving: Promise<unknown> = Promise.resolve();
    return {
      id,
      count: (soFar: TurnUsage) => {
        const res = { provider: pin.provider, model: pin.model, text: "", ...soFar, durationMs: Date.now() - started };
        // The thread may be gone by now. The end of the turn says so.
        saving = saving.then(() => this.persistUsage(projectId, threadId, res, id)).then(onSpent).catch(() => {});
      },
      settled: async () => { await saving; },
      finish: async (result: ProviderTurnResult): Promise<UsageRecord> => {
        await saving;
        const usage = await this.persistUsage(projectId, threadId, result, id);
        onSpent?.(usage);
        return usage;
      },
    };
  }

  /** Runs one tool-free turn next to a thread's own, such as the plan of a swarm, and counts it like any other. `by` is the thread that pays, when the turn has another name. */
  async runToolless(adapter: ProviderAdapter, req: Parameters<typeof runToollessTurn>[1], callbacks: DelegateCallbacks = {}, by: { projectId: string; threadId: string } = req): Promise<ProviderTurnResult> {
    const { onSpent, ...rest } = callbacks;
    const meter = this.meter({ ...by, pin: req.pin }, onSpent);
    const result = await runToollessTurn(adapter, req, { ...rest, onUsage: (soFar) => { meter.count(soFar); rest.onUsage?.(soFar); } }).finally(meter.settled);
    await meter.finish(result);
    return result;
  }

  private async persistUsage(projectId: string, threadId: string, res: ProviderTurnResult, id = usageId()): Promise<UsageRecord> {
    // Decided by the adapter, not the provider id: a custom endpoint can fill either kind of slot.
    const billingKind = this.registry.get(res.provider)?.capabilities.billingKind ?? billingKindForProvider(res.provider);
    // A turn that already happened must be recorded even when its price cannot be read.
    const status = billingKind === "api_metered" ? await this.registry.status(res.provider).catch(() => undefined) : undefined;
    const tokens = [res.inputTokens, res.outputTokens, res.cachedInputTokens] as const;
    const model = findModel(status, res.model);
    const usage = this.store.recordUsage({
      id,
      projectId, threadId, provider: res.provider, model: res.model, billingKind,
      inputTokens: res.inputTokens, outputTokens: res.outputTokens, cachedInputTokens: res.cachedInputTokens,
      estimatedCostUsd: estimateCostUsd(billingKind, model, ...tokens),
      estimatedSavingsUsd: estimateSavingsUsd(billingKind, model, ...tokens),
      ...(res.sharedKvReads != null ? { sharedKvReads: res.sharedKvReads } : {}),
      ...(res.naiveKvReads != null ? { naiveKvReads: res.naiveKvReads } : {}),
      durationMs: res.durationMs,
      createdAt: new Date().toISOString(),
    });
    this.opts.onUsage?.(usage);
    return usage;
  }

  private indexing?: Promise<number>;

  private activeEmbeddingProvider(): EmbeddingProvider | undefined {
    const p = this.opts.embeddingProvider;
    return typeof p === "function" ? p() : p;
  }

  /** Respects `strict_local` threads and local-only adapters: never sends text to a remote embedding endpoint. */
  embeddingProviderFor(privacyTier: ThreadRecord["privacyTier"] | undefined, adapterZeroNetwork: boolean | undefined): EmbeddingProvider | undefined {
    return allowedEmbeddingProvider(this.activeEmbeddingProvider(), privacyTier, adapterZeroNetwork);
  }

  /** Catches up on notes the model has not read yet, one run at a time. A failure waits for the next try. */
  indexMemories(provider = this.activeEmbeddingProvider()): Promise<number> {
    if (!provider) return Promise.resolve(0);
    return (this.indexing ??= indexMissingMemories(this.store, this.registry, provider)
      .catch(() => 0)
      .finally(() => { this.indexing = undefined; }));
  }

  private async embedQuery(
    text: string | undefined,
    privacyTier: ThreadRecord["privacyTier"] | undefined,
    adapterZeroNetwork: boolean | undefined,
  ): Promise<{ queryEmbedding: number[]; embeddingModel: string } | undefined> {
    const provider = this.embeddingProviderFor(privacyTier, adapterZeroNetwork);
    const trimmed = text?.trim();
    if (!provider || !trimmed) return undefined;
    void this.indexMemories(provider);
    const vec = (await provider.embed([provider.zeroNetwork ? trimmed : redactSecrets(trimmed).text]).catch(() => undefined))?.[0];
    return vec && vec.length > 0 ? { queryEmbedding: vec, embeddingModel: provider.model } : undefined;
  }

  private async memoryProfileFor(
    { thread, folder }: OpenThread,
    query: string | undefined,
    reader: NoteReader,
    opts?: { adapter?: ProviderAdapter; touchOnHit?: boolean },
  ): Promise<MemoryProfile> {
    const meaning = opts?.adapter ? await this.embedQuery(query, thread.privacyTier, opts.adapter.capabilities.zeroNetwork) : undefined;
    return this.store.buildMemoryProfile({
      projectId: thread.projectId,
      projectPath: folder,
      query,
      mayRead: this.notesFor(reader).mayRead,
      ...meaning,
      ...(opts?.touchOnHit ? { touchOnHit: true } : {}),
    });
  }

  private toolEvents(threadId: string, limit: number): ThreadEvent[] {
    return this.store.listRecentEvents(threadId, limit, { types: ["tool_event"] }).events;
  }

  private async contextFor(
    opened: OpenThread,
    adapter: ProviderAdapter,
    query: string | undefined,
    { events, unloaded, goal }: Conversation,
    { start = 0, next, packetChars, touchOnHit = false }: { start?: number; next?: string; packetChars?: number; touchOnHit?: boolean } = {},
  ): Promise<TurnContext & { branch: string; profile: MemoryProfile }> {
    const { thread, project, folder } = opened;
    const checkout = await inspectCheckout(folder, 0);
    const branch = checkout.branch || "workspace";
    const profile = await this.memoryProfileFor(opened, query, { provider: adapter.id, model: thread.activeModel }, { adapter, touchOnHit });
    const model = findModel(this.registry.lastStatus(thread.activeProvider), thread.activeModel);
    const contextTokens = model?.maxContextTokens ?? adapter.capabilities.maxContextTokens;
    const changed = checkout.dirtyFiles.length;
    const redact = shouldRedactForCloud(adapter.capabilities);
    const conversation = messagesFromEvents(events.map(this.withAttached), start, next);
    // Half the model's window at about 4 characters a token, so the answer and its tool calls have room.
    const room = Math.min(MAX_HISTORY_CHARS, contextTokens * 2);
    const context = compileTurnContext({
      instructions: agentInstructions({
        projectName: project.name,
        projectPath: folder,
        otherProviders: this.registry.list().map((a) => a.id).filter((id) => id !== thread.activeProvider),
        extra:
          typeof this.opts.extraStaticPrefix === "function"
            ? this.opts.extraStaticPrefix({ projectPath: project.path, folder, threadId: thread.id })
            : this.opts.extraStaticPrefix,
      }),
      decisions: this.store.listDecisions(thread.id),
      memory: profile,
      now: checkout.isGitRepo
        ? [`Git: on \`${branch.replace(/[\r\n`]/g, " ")}\`${checkout.headSha ? ` at ${checkout.headSha}` : ""}, ${changed === 0 ? "nothing uncommitted" : `${changed} changed ${changed === 1 ? "file" : "files"} not committed`}`]
        : [],
      ...conversation,
      deadEnds: extractDeadEnds(this.toolEvents(thread.id, 120), { redact }),
      // A session that holds the start of the thread holds its goal too.
      ...(start === 0 ? { goal, unloadedTurns: unloaded } : {}),
      maxHistoryChars: packetChars ? Math.min(room, packetHistoryChars(conversation.turns, packetChars)) : room,
      redactSecrets: redact,
    });
    return { ...context, branch, profile };
  }

  /** An earlier message with the texts that were attached to it. What is saved stays as the person wrote it. */
  private readonly withAttached = (event: ThreadEvent): ThreadEvent => {
    const { text, artifactIds } = event.payload;
    if (event.type !== "user_message" || typeof text !== "string" || !Array.isArray(artifactIds) || artifactIds.length === 0) return event;
    const attached = attachedText(artifactIds.flatMap((id) => this.store.getArtifact(String(id)) ?? []));
    return attached ? { ...event, payload: { ...event.payload, text: `${text}\n\n${attached}` } } : event;
  };

  /** The request for one turn of the thread's own agent, with only what its session does not hold. */
  private async ownRequest(opened: OpenThread, adapter: ProviderAdapter, input: Omit<OwnTurn, "seq">, conversation: Conversation, sessionId: string | undefined, { touchOnHit = true }: { touchOnHit?: boolean } = {}) {
    const { thread } = opened;
    const { systemPrompt } = input;
    const start = this.firstUnseen(thread.id, adapter.id, sessionId, conversation);
    // Stopped after its first words, an agent has heard of the handoff already.
    const heard = conversation.events.slice(0, start).some((e) => e.type === "handoff_created" && (e.payload.packet as HandoffPacketV1 | undefined)?.packetId === input.packet?.packetId);
    const packet = heard ? undefined : input.packet;
    const context = await this.contextFor(opened, adapter, input.text, conversation, {
      start, next: input.text, touchOnHit,
      ...(packet && input.compact ? { packetChars: packet.conversationDigest.charBudget } : {}),
    });
    const seenFiles = new Set(conversation.events.slice(0, start).flatMap((e) => (Array.isArray(e.payload.artifactIds) ? (e.payload.artifactIds as string[]) : [])));
    const files = packet?.artifacts.filter((a) => !seenFiles.has(a.id)) ?? [];
    const alreadyInContext = [systemPrompt ?? context.systemPrompt, ...context.history.map((h) => h.content)].join("\n\n");
    const goalEdited = Boolean(packet && conversation.goal && packet.goal !== conversation.goal);
    const turnContext = [
      ...(packet ? [renderHandoffNote({ ...packet, artifacts: files }, { standing: systemPrompt !== undefined, alreadyInContext, goalEdited, includeSetAside: systemPrompt !== undefined })] : []),
      ...(systemPrompt === undefined && context.turnContext ? [context.turnContext] : []),
    ].join("\n\n");
    const known = new Set(input.artifacts.map((a) => a.id));
    const request: ProviderTurnRequest = scrubTurnRequestForCloud(
      {
        ...this.turnRequest(opened, context.branch, createModelPin(adapter.id, thread.activeModel, thread.activeEffort), input),
        prompt: [input.text, attachedText(input.artifacts)].filter(Boolean).join("\n\n"),
        systemPrompt: systemPrompt ?? context.systemPrompt,
        ...(turnContext ? { turnContext } : {}),
        history: context.history,
        artifacts: [...input.artifacts, ...files.filter((a) => a.deliveryMode === "native_media" && !known.has(a.id))],
        ...(sessionId ? { sessionId } : {}),
      },
      shouldRedactForCloud(adapter.capabilities),
    );
    return { request, telemetry: context.telemetry };
  }

  /** Runs it, and once more from the whole record when the session turns out to be gone. */
  private async converse(
    kind: "message" | "handoff",
    opened: OpenThread,
    adapter: ProviderAdapter,
    input: OwnTurn,
    conversation: Conversation,
    callbacks: ProviderTurnCallbacks,
    first?: { sessionId: string | undefined; prepared: { request: ProviderTurnRequest; telemetry: ContextBudgetTelemetry } },
  ) {
    const { id: threadId } = opened.thread;
    const attempt = async (sessionId: string | undefined, prepared?: { request: ProviderTurnRequest; telemetry: ContextBudgetTelemetry }) => {
      const { request, telemetry } = prepared ?? (await this.ownRequest(opened, adapter, input, conversation, sessionId));
      return { result: await this.runOwnTurn(kind, adapter, request, callbacks, input.seq), telemetry };
    };
    const sessionId = first ? first.sessionId : this.sessionOf(threadId, adapter);
    return attempt(sessionId, first?.prepared).catch((err: unknown) => {
      if (!sessionId || !(err instanceof ProviderError) || err.code !== "session_missing") throw err;
      this.store.clearProviderSession(threadId, adapter.id);
      return attempt(undefined);
    });
  }

  private sessionOf(threadId: string, adapter: ProviderAdapter): string | undefined {
    if (!adapter.capabilities.sessions) return undefined;
    // Zero means it never began to answer, for example because the app was closed. What it holds is not known.
    return this.store.getSessionSeen(threadId, adapter.id) === 0 ? undefined : this.store.getProviderSession(threadId, adapter.id) || undefined;
  }

  /** Records usage and what the thread's agent answered. Its session holds the thread up to here. */
  private async finishReply(opened: OpenThread, adapter: ProviderAdapter, { artifactIds, usageId: id, ...result }: OwnReply, extra: Record<string, unknown> = {}): Promise<UsageRecord> {
    const usage = await this.persistUsage(opened.project.id, opened.thread.id, result, id);
    const { seq } = this.store.appendEvent({
      threadId: opened.thread.id,
      type: "assistant_message",
      provider: result.provider,
      model: result.model,
      payload: { text: result.text.trim() || !artifactIds ? result.text : MADE_IMAGE, usage, stopReason: result.stopReason, ...(artifactIds ? { artifactIds } : {}), ...mergeLocation(result, this.locationOf(adapter)), ...extra },
    });
    if (adapter.capabilities.sessions) this.store.setSessionSeen(opened.thread.id, adapter.id, seq);
    return usage;
  }

  /** A handoff to this provider that it has not answered yet. */
  private openHandoff({ events }: Conversation, provider: ProviderId): HandoffPacketV1 | undefined {
    const at = events.findLastIndex((e) => e.type === "handoff_created");
    const packet = events[at]?.payload.packet as HandoffPacketV1 | undefined;
    if (packet?.target?.provider !== provider) return undefined;
    return events.slice(at).some((e) => e.type === "assistant_message" && isFullReply(e)) ? undefined : packet;
  }

  /**
   * Sends the user's message to the thread's agent, and gives it whatever it has not seen of the conversation: all of
   * it for a model without sessions or after a switch, and only what is new when the agent's own session goes on.
   */
  async sendMessage(
    input: {
      threadId: string;
      text: string;
      /** What the conversation shows in place of `text`, when that holds more than the person asked for. */
      shown?: string;
      artifactIds?: string[];
      /** Replaces everything the orchestrator would tell the agent, notes and decisions included. After a handoff those go with the message, once. */
      systemPrompt?: string;
      permissionMode?: PermissionMode;
      /** Immutable turn-start snapshot so concurrent thread edits apply only to the next turn. */
      snapshot?: {
        provider?: ProviderId;
        model?: string;
        effort?: string | null;
        permissionMode?: PermissionMode;
        privacyTier?: ThreadRecord["privacyTier"];
      };
      signal?: AbortSignal;
      /** The event that holds this message already. Without it, the message is saved here. */
      savedSeq?: number;
    },
    callbacks: ProviderTurnCallbacks = {},
  ): Promise<{ result: ProviderTurnResult; usage: UsageRecord; telemetry: ContextBudgetTelemetry }> {
    const rawOpened = this.open(input.threadId);
    const snap = input.snapshot;
    const thread: ThreadRecord = snap
      ? {
          ...rawOpened.thread,
          ...(snap.provider !== undefined ? { activeProvider: snap.provider } : {}),
          ...(snap.model !== undefined ? { activeModel: snap.model } : {}),
          ...(snap.effort !== undefined ? { activeEffort: snap.effort ?? undefined } : {}),
          ...(snap.permissionMode !== undefined ? { permissionMode: snap.permissionMode } : {}),
          ...(snap.privacyTier !== undefined ? { privacyTier: snap.privacyTier } : {}),
        }
      : rawOpened.thread;
    const opened: OpenThread = { ...rawOpened, thread };
    const provider = thread.activeProvider;
    const adapter = this.requireAllowed(thread.privacyTier, provider, thread.activeModel);
    const { artifactIds = [], shown, savedSeq, snapshot: _snap, ...asked } = input;
    const artifacts = artifactIds.length > 0 ? this.selectArtifacts(thread.id, artifactIds) : [];
    const conversation = this.conversation(thread.id, savedSeq === undefined ? undefined : (event) => event.seq < savedSeq);
    const seq = savedSeq ?? this.store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: input.text, ...(shown ? { shown } : {}), artifactIds: artifacts.map((a) => a.id) } }).seq;
    const packet = this.openHandoff(conversation, provider);
    const { result, telemetry } = await this.converse(
      "message",
      opened,
      adapter,
      { ...asked, permissionMode: asked.permissionMode ?? thread.permissionMode, artifacts, packet, seq },
      conversation,
      callbacks,
    );
    const usage = await this.finishReply(opened, adapter, result);
    return { result, usage, telemetry };
  }

  private selectArtifacts(threadId: string, artifactIds?: string[], fallbackLimit?: number): ArtifactRef[] {
    const artifacts = this.store.listArtifacts(threadId);
    if (artifactIds?.length) return artifacts.filter((a) => artifactIds.includes(a.id));
    return fallbackLimit !== undefined ? artifacts.slice(-fallbackLimit) : artifacts;
  }

  private async compilePacket(
    opened: OpenThread,
    adapter: ProviderAdapter,
    input: Pick<
      Parameters<HandoffCompiler["compile"]>[0],
      "mode" | "source" | "targetProvider" | "targetModel" | "goal" | "request" | "acceptanceCriteria" | "rules" | "openWork" | "summaryText" | "userEdits" | "maxPromptChars"
    > & { artifacts: ArtifactRef[] },
    { events }: Conversation = this.conversation(opened.thread.id),
    precomputed?: { memoryProfile?: MemoryProfile; verificationTrail?: VerificationEntry[] },
  ): Promise<HandoffPacketV1> {
    const { thread, folder } = opened;
    const redact = shouldRedactForCloud(adapter.capabilities);
    const conv = messagesFromEvents(events);
    const verificationTrail = precomputed?.verificationTrail ?? extractVerificationRuns(this.toolEvents(thread.id, 200), { redact });
    const memoryProfile = precomputed?.memoryProfile ?? (await this.memoryProfileFor(opened, input.request ?? input.goal, { provider: adapter.id, model: input.targetModel }, { adapter }));
    return this.compiler.compile({
      ...input,
      targetCapabilities: adapter.capabilities,
      privacyTier: thread.privacyTier,
      projectPath: folder,
      decisions: this.store.listDecisions(thread.id),
      verificationTrail,
      turns: conv.turns,
      setAsideCount: conv.quarantinedTurns,
      memoryProfile,
      deadEnds: extractDeadEnds(this.toolEvents(thread.id, 120), { redact }),
      redactSecrets: redact,
    });
  }

  private packetTurn(opened: OpenThread, adapter: ProviderAdapter, packet: HandoffPacketV1, pin: ModelPin, opts: { permissionMode?: PermissionMode; signal?: AbortSignal; copyOf?: string }, branch = packet.checkout.branch): ProviderTurnRequest {
    return scrubTurnRequestForCloud(
      {
        ...this.turnRequest(opened, branch || "workspace", pin, opts),
        ...(opts.copyOf ? { copyOf: opts.copyOf } : {}),
        prompt: renderHandoffPrompt(packet),
        artifacts: packet.artifacts.filter((a) => a.deliveryMode === "native_media"),
      },
      shouldRedactForCloud(adapter.capabilities),
    );
  }

  /** Has another provider do one task. The thread stays with its own agent. */
  async delegate(req: DelegateRequest & { privacyTier?: ThreadRecord["privacyTier"] }, { onSpent, ...callbacks }: DelegateCallbacks = {}): Promise<DelegateResult> {
    const rawOpened = this.open(req.threadId);
    const thread: ThreadRecord = req.privacyTier ? { ...rawOpened.thread, privacyTier: req.privacyTier } : rawOpened.thread;
    const opened: OpenThread = { ...rawOpened, thread };
    const { project } = opened;
    if (req.projectId !== project.id) throw new Error(`Thread ${thread.id} is not in project ${req.projectId}`);
    // Swarm tasks name their own temporary folder. Anything else goes where the thread works.
    if (req.projectPath && path.resolve(req.projectPath) !== path.resolve(project.path)) opened.folder = req.projectPath;
    const adapter = this.requireAllowed(thread.privacyTier, req.target.provider, req.target.model);
    // One of a council answers on its own, so it is not told what the others said.
    const conversation = this.conversation(thread.id, ({ payload }) => !req.readOnly || !req.swarmId || payload.swarmId !== req.swarmId);
    if (req.message) this.store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: req.message, artifactIds: req.artifactIds ?? [] } });
    const packet = await this.compilePacket(opened, adapter, {
      mode: "delegate",
      source: { provider: req.sourceProvider, model: req.sourceModel, threadId: thread.id },
      targetProvider: req.target.provider,
      targetModel: req.target.model,
      goal: req.goal,
      acceptanceCriteria: req.acceptanceCriteria,
      artifacts: this.selectArtifacts(thread.id, req.artifactIds, 4),
      maxPromptChars: req.maxPromptChars,
    }, conversation);
    this.store.saveHandoff(packet);
    const event = { threadId: thread.id, provider: req.target.provider, model: req.target.model };
    const payload = { packetId: packet.packetId, goal: req.goal, ...(req.swarmId ? { swarmId: req.swarmId } : {}) };
    this.store.appendEvent({ ...event, type: "delegate_started", payload: { ...payload, from: req.sourceProvider } });

    // A temporary copy has no branch of its own.
    const branch = req.copyOf ? (await inspectCheckout(req.copyOf, 0)).branch : packet.checkout.branch;
    const work = new WorkCheck(req.readOnly);
    try {
      const turn: ProviderTurnRequest = {
        ...this.packetTurn(opened, adapter, packet, req.target, req.readOnly ? { ...req, permissionMode: "ask" } : req, branch),
        ...(req.readOnly ? { grants: [], mcpServers: [], policyApprovals: undefined } : {}),
      };
      const asked: ProviderTurnCallbacks = req.readOnly ? { ...callbacks, onPermissionRequest: async () => ({ approved: false, refusedBy: "rules", reason: "Only reading is allowed here." }) } : callbacks;
      const recorder = this.recording(thread.id, req.target, opened.folder, asked, { packetId: packet.packetId, location: this.locationOf(adapter) });
      const meter = this.meter(turn, onSpent);
      const counted = { ...recorder, onUsage: (soFar: TurnUsage) => { meter.count(soFar); callbacks.onUsage?.(soFar); } };
      const result = await runRecorded(this.store, "delegate", adapter, turn, counted, work).finally(meter.settled);
      // A copy shows whether files changed after all, in a way the gate does not see.
      const refusedBy = req.copyOf && hasWorktreeChanges(opened.folder) ? undefined : work.stoppedBy;
      const usage = await meter.finish(result);
      this.store.appendEvent({
        ...event,
        type: "delegate_completed",
        model: result.model,
        payload: { ...payload, summary: result.text, usage, artifactCount: packet.artifacts.length, decisionCount: packet.decisions.length, ...(refusedBy ? { refusedBy } : {}) },
      });
      return { packet, result, usage, ...(refusedBy ? { refusedBy } : {}) };
    } catch (err) {
      const stopped = howRunFailed(err, req.signal).result === "stopped";
      const why = stopped ? { stopped } : { error: err instanceof Error ? err.message : String(err), ...(work.stoppedBy ? { refusedBy: work.stoppedBy } : {}) };
      this.store.appendEvent({ ...event, type: "delegate_failed", payload: { ...payload, ...why } });
      throw err;
    }
  }

  /**
   * Compiles a read-only handoff preview (goal, rules, active decisions, open work, real recorded test runs,
   * and excluded set-aside count) so a user can review and edit it before switching agents.
   */
  async previewHandoff(input: {
    threadId: string; targetProvider: ProviderId; targetModel: string; effort?: string; goal?: string; request?: string;
    acceptanceCriteria?: string[]; rules?: string[]; openWork?: string[]; summaryText?: string;
    userEdits?: HandoffBriefEdits; artifactIds?: string[]; maxPromptChars?: number;
  }): Promise<{
    packet: HandoffPacketV1; brief: HandoffBrief; setAsideCount: number; testRuns: VerificationEntry[]; promptPreview: string;
  }> {
    const opened = this.open(input.threadId);
    const { thread } = opened;
    const adapter = this.requireAllowed(thread.privacyTier, input.targetProvider, input.targetModel);
    const redact = shouldRedactForCloud(adapter.capabilities);
    const conversation = this.conversation(thread.id);
    const setAsideSeqs = new Set(resolveSetAsideTurns(conversation.events).keys());
    const memoryProfile = await this.memoryProfileFor(opened, input.request ?? input.goal ?? conversation.goal, { provider: input.targetProvider, model: input.targetModel });
    const verificationTrail = extractVerificationRuns(this.toolEvents(thread.id, 200), { redact });
    const reqText = input.request ?? input.goal;
    const packet = await this.compilePacket(
      opened, adapter,
      {
        mode: "handoff",
        source: { provider: thread.activeProvider, model: thread.activeModel, threadId: thread.id },
        targetProvider: input.targetProvider,
        targetModel: input.targetModel,
        goal: conversation.goal ?? input.goal ?? "Continue task",
        ...(reqText ? { request: reqText } : {}),
        acceptanceCriteria: input.acceptanceCriteria,
        rules: input.rules ?? extractRulesFromEvents(conversation.events, { setAsideSeqs, memoryProfile }),
        openWork: input.openWork ?? extractOpenWorkFromEvents(conversation.events, { setAsideSeqs, verificationTrail, acceptanceCriteria: input.acceptanceCriteria }),
        artifacts: this.selectArtifacts(thread.id, input.artifactIds),
        summaryText: input.summaryText,
        userEdits: input.userEdits,
        maxPromptChars: input.maxPromptChars,
      },
      conversation,
      { memoryProfile, verificationTrail },
    );
    return {
      packet,
      brief: packet.brief ?? {
        goal: packet.goal,
        rules: packet.rules ?? [],
        decisions: packet.decisions.map((d) => d.statement),
        openWork: packet.openWork ?? [],
        testResults: packet.verificationTrail,
        ...(packet.conversationDigest.summaryText ? { summary: packet.conversationDigest.summaryText } : {}),
      },
      setAsideCount: packet.setAsideCount ?? 0,
      testRuns: packet.verificationTrail,
      promptPreview: renderHandoffPrompt(packet),
    };
  }

  /**
   * Moves the thread to another provider. It is told what it has not seen of the conversation, once: all of it when that
   * fits, and otherwise the goal, what the user wrote, and the recent turns. One with an earlier session here goes on in it.
   */
  async handoff(
    input: {
      threadId: string; targetProvider: ProviderId; targetModel: string;
      /** Reasoning effort on the new route. Omitted means that provider's default. */ effort?: string;
      /** Who worked on it until now. Omitted, the thread's own route. */ source?: { provider: ProviderId; model: string };
      /** What the next agent should do. The thread keeps the goal it began with, and this goes beside it. Empty, it carries on with what was asked last. */ goal: string;
      /** Optional user-reviewed override for the thread's original goal. */ goalOverride?: string;
      acceptanceCriteria?: string[]; rules?: string[]; openWork?: string[]; artifactIds?: string[]; summaryText?: string;
      /** Optional user edits merged over the compiled brief before sending. */ userEdits?: HandoffBriefEdits;
      /** Have the new agent start on the goal right away. */ runOpeningTurn?: boolean;
      permissionMode?: PermissionMode;
      snapshot?: { provider?: ProviderId; model?: string; effort?: string | null; permissionMode?: PermissionMode; privacyTier?: ThreadRecord["privacyTier"] };
      signal?: AbortSignal;
    },
    callbacks: HandoffCallbacks = {},
  ): Promise<{ packet: HandoffPacketV1; result?: ProviderTurnResult; usage?: UsageRecord }> {
    const rawOpened = this.open(input.threadId);
    const snap = input.snapshot;
    const thread: ThreadRecord = snap
      ? {
          ...rawOpened.thread,
          ...(snap.provider !== undefined ? { activeProvider: snap.provider } : {}),
          ...(snap.model !== undefined ? { activeModel: snap.model } : {}),
          ...(snap.effort !== undefined ? { activeEffort: snap.effort ?? undefined } : {}),
          ...(snap.permissionMode !== undefined ? { permissionMode: snap.permissionMode } : {}),
          ...(snap.privacyTier !== undefined ? { privacyTier: snap.privacyTier } : {}),
        }
      : rawOpened.thread;
    const opened: OpenThread = { ...rawOpened, thread };
    const adapter = this.requireAllowed(thread.privacyTier, input.targetProvider, input.targetModel);
    const conversation = this.conversation(thread.id);
    const userEdits: HandoffBriefEdits | undefined =
      input.userEdits || input.goalOverride ? { ...(input.goalOverride ? { goal: input.goalOverride } : {}), ...input.userEdits } : undefined;
    const packet = await this.compilePacket(
      opened, adapter,
      {
        mode: "handoff",
        source: { ...(input.source ?? { provider: thread.activeProvider, model: thread.activeModel }), threadId: thread.id },
        targetProvider: input.targetProvider,
        targetModel: input.targetModel,
        goal: conversation.goal || input.goal || "Continue task",
        request: input.goal.trim() || TAKE_OVER,
        acceptanceCriteria: input.acceptanceCriteria,
        rules: input.rules,
        openWork: input.openWork,
        artifacts: this.selectArtifacts(thread.id, input.artifactIds),
        summaryText: input.summaryText,
        userEdits,
      },
      conversation,
    );
    // An agent that keeps its session carries what it is given through every later turn, so it gets the packet's size.
    // One without is sent the thread each time anyway, and the same start can then be read from the provider's cache.
    const turn: Omit<OwnTurn, "seq"> = {
      text: handoffMessage(packet),
      artifacts: [],
      packet,
      compact: Boolean(input.runOpeningTurn && adapter.capabilities.sessions),
      permissionMode: input.permissionMode,
      signal: input.signal,
    };
    const moved: OpenThread = { ...opened, thread: { ...thread, activeProvider: input.targetProvider, activeModel: input.targetModel, activeEffort: input.effort } };
    const initialSessionId = this.sessionOf(thread.id, adapter);
    const prepared = await this.ownRequest(moved, adapter, turn, conversation, initialSessionId, { touchOnHit: Boolean(input.runOpeningTurn) });
    const { request } = prepared;
    packet.tokenEstimate = [...(request.history ?? []).map((t) => t.content), request.turnContext ?? "", request.prompt].reduce((sum, text) => sum + roughTokenEstimate(text), 0);
    this.store.saveHandoff(packet);

    const event = { threadId: thread.id, provider: input.targetProvider, model: input.targetModel };
    const { seq } = this.store.appendEvent({ ...event, type: "handoff_created", payload: { packet } });
    this.store.updateThread(thread.id, { activeProvider: input.targetProvider, activeModel: input.targetModel, activeEffort: input.effort ?? null });
    this.store.appendEvent({
      ...event,
      type: "handoff_applied",
      payload: { packetId: packet.packetId, fromProvider: packet.source.provider, fromModel: packet.source.model, toProvider: packet.target.provider, toModel: packet.target.model },
    });
    callbacks.onHandoffApplied?.(packet);
    if (!input.runOpeningTurn) return { packet };

    const { result } = await this.converse("handoff", moved, adapter, { ...turn, seq }, conversation, callbacks, { sessionId: initialSessionId, prepared });
    const usage = await this.finishReply(opened, adapter, result, { fromHandoffPacketId: packet.packetId });
    return { packet, result, usage };
  }

  /** Has the thread's model rewrite a rough request as a clear brief. Nothing is added to the thread. */
  async refinePrompt(input: {
    threadId: string;
    draft: string;
    intent?: string;
    snapshot?: { provider?: ProviderId; model?: string; effort?: string | null; permissionMode?: PermissionMode; privacyTier?: ThreadRecord["privacyTier"] };
    signal?: AbortSignal;
  }): Promise<PromptRefinementResult> {
    const rawOpened = this.open(input.threadId);
    const snap = input.snapshot;
    const thread: ThreadRecord = snap
      ? {
          ...rawOpened.thread,
          ...(snap.provider !== undefined ? { activeProvider: snap.provider } : {}),
          ...(snap.model !== undefined ? { activeModel: snap.model } : {}),
          ...(snap.effort !== undefined ? { activeEffort: snap.effort ?? undefined } : {}),
          ...(snap.permissionMode !== undefined ? { permissionMode: snap.permissionMode } : {}),
          ...(snap.privacyTier !== undefined ? { privacyTier: snap.privacyTier } : {}),
        }
      : rawOpened.thread;
    const opened: OpenThread = { ...rawOpened, thread };
    const { project, folder } = opened;
    const adapter = this.requireAllowed(thread.privacyTier, thread.activeProvider, thread.activeModel);
    return refinePromptWithProvider({
      adapter,
      pin: createModelPin(thread.activeProvider, thread.activeModel, thread.activeEffort),
      draft: input.draft,
      intent: input.intent,
      projectPath: folder,
      policyRoot: project.path,
      branch: (await inspectCheckout(folder, 0)).branch || "workspace",
      privacyTier: thread.privacyTier,
      permissionMode: thread.permissionMode,
      decisions: this.store.listDecisions(thread.id),
      memoryProfile: await this.memoryProfileFor(opened, input.draft, { provider: thread.activeProvider, model: thread.activeModel }),
      signal: input.signal,
      runTurn: (by, turn) => this.runToolless(by, turn, {}, { projectId: project.id, threadId: thread.id }),
    });
  }

  /** Marks a turn as set aside and clears cached provider sessions so future turns start from clean history. */
  quarantineTurn(threadId: string, target: number | string, reason?: string): ThreadEvent {
    const event = this.store.quarantineTurn(threadId, target, reason);
    this.store.clearAllProviderSessions(threadId);
    return event;
  }

  /** Restores a previously set-aside turn and clears cached provider sessions so future turns include it again. */
  restoreTurn(threadId: string, target: number | string, reason?: string): ThreadEvent {
    const event = this.store.restoreTurn(threadId, target, reason);
    this.store.clearAllProviderSessions(threadId);
    return event;
  }

  /** What the next turn would be told and how much room it takes, without running it. */
  async getThreadContextBudget(threadId: string, query?: string): Promise<{ profile: MemoryProfile; telemetry: ContextBudgetTelemetry }> {
    const opened = this.open(threadId);
    const { profile, telemetry } = await this.contextFor(opened, this.registry.require(opened.thread.activeProvider), query, this.conversation(threadId));
    return { profile, telemetry };
  }

  /** Tidies saved memories. See `ConsolidateMemoriesOptions`. */
  consolidateMemories(opts: ConsolidateMemoriesOptions = {}): Promise<ConsolidateMemoriesResult> {
    return consolidateMemories(
      { store: this.store, registry: this.registry, folderFor: (id) => this.open(id).folder, onMemoryEvent: this.opts.onMemoryEvent, embeddingProvider: this.activeEmbeddingProvider(), runTurn: (by, turn) => this.runToolless(by, turn) },
      opts,
    );
  }

  /** Splits a goal into parts and has several agents work on them at once. */
  runSwarm(req: SwarmRunRequest, callbacks: SwarmRunCallbacks = {}): Promise<SwarmRunResult> {
    return runSwarmOrchestration(this, req, callbacks);
  }

  /** How a swarm or a council of this thread stood when it was stopped or failed. Throws when there is nothing left to go on with. */
  endedSwarm(threadId: string, swarmId: string): SwarmSnapshot {
    return endedSwarm(this.store, threadId, swarmId);
  }

  /** Asks several agents the same question, has each read the others' answers, and has the thread's agent write what came of it. */
  runCouncil(req: CouncilRunRequest, callbacks: SwarmRunCallbacks = {}): Promise<CouncilRunResult> {
    return runCouncilOrchestration(this, req, callbacks);
  }
}
