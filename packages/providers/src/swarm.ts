import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertProviderAllowed, billingKindForProvider, createModelPin, moneyText,
  type DelegateRequest, type DelegateResult, type PermissionMode, type ProjectRecord, type ProviderAdapter, type ProviderId,
  type ProviderTurnCallbacks, type ProviderTurnRequest, type ProviderTurnResult, type RefusedBy, type SwarmSnapshot, type SwarmTask,
  type ThreadRecord,
} from "@dranz-oss/protocol";
import { inspectCheckout, type DranzStore } from "@dranz-oss/handoff";
import { z } from "zod";
import { fromFolder } from "./copy-paths.js";
import { parseJsonWithSchema } from "./json-reply.js";
import { gaveNoAnswer } from "./reply-text.js";
import type { DelegateCallbacks, TeamOrchestrator } from "./orchestrator.js";
import { findModel, type ProviderRegistry } from "./registry.js";
import { howRunFailed } from "./run-outcome.js";
import { endedSwarm, swarmBoard } from "./swarm-board.js";
import { swarmReport, swarmTotals } from "./swarm-report.js";
import {
  applyWorktreePatch, captureWorktreePatch, createSliceWorktree, keepPatch, removeSliceWorktree, repositoryRoot,
  type WorktreeApplyResult, type WorktreePatchResult,
} from "./swarm-worktree.js";

/** One task of a swarm. */
export interface SwarmTaskInput {
  id?: string;
  title: string;
  brief: string;
  provider?: ProviderId;
  model?: string;
  effort?: string;
  acceptanceCriteria?: string[];
}

/** A goal for a swarm. */
export interface SwarmRunRequest {
  threadId: string;
  goal: string;
  maxWorkers?: number;
  tasks?: SwarmTaskInput[];
  /** Effort for slices that do not set their own. Omitted, slices on the thread's model use the thread's effort. */
  effort?: string;
  permissionMode?: PermissionMode;
  useWorktrees?: boolean;
  /** Immutable turn-start snapshot so concurrent DB mutations cannot alter an in-flight swarm. */
  snapshot?: {
    provider?: ProviderId;
    model?: string;
    effort?: string | null;
    permissionMode?: PermissionMode;
    privacyTier?: ThreadRecord["privacyTier"];
  };
  signal?: AbortSignal;
  /** Goes on with the swarm of this id, which was stopped or failed: only the tasks that were not finished run again. */
  resume?: string;
  /** Replaces what the thread's agent is told when it answers by itself. See `sendMessage`. */
  systemPrompt?: string;
}

/** What to call while a swarm runs. */
export interface SwarmRunCallbacks {
  onSwarmUpdate?: (snapshot: SwarmSnapshot) => void;
  onWorkerDelta?: (info: { slot: number; taskId: string; text: string }) => void;
  onPermissionRequest?: ProviderTurnCallbacks["onPermissionRequest"];
  /** For the reply of the thread's own agent, when the goal does not split into tasks. */
  onAlone?: Omit<ProviderTurnCallbacks, "onPermissionRequest">;
}

/** How one task of a swarm ended. */
export interface SwarmWorkerOutcome {
  task: SwarmTaskInput;
  slot: number;
  ok: boolean;
  summary?: string;
  /** Why it failed, or which of its changes are not in the project and where they are kept. */
  error?: string;
  tokens: number;
  durationMs: number;
  /** Null when the provider gives no price for the model. */
  costUsd: number | null;
  savingsUsd: number | null;
  filesChanged?: string[];
  insertions?: number;
  deletions?: number;
  mergeStatus?: "applied" | "conflict" | "no_changes" | "skipped";
  /** The files that did not fit or were left out. */
  conflictFiles?: string[];
}

/** How a swarm ended. */
export interface SwarmRunResult {
  snapshot: SwarmSnapshot;
  results: SwarmWorkerOutcome[];
  synthesisText: string;
  totalTokens: number;
  /** Null as soon as one slice has an unknown cost. */
  totalCostUsd: number | null;
  totalSavingsUsd: number | null;
  /** Set when the goal did not split into tasks, and the thread's own agent answered it as a normal message. `snapshot` then has no tasks. */
  alone?: Awaited<ReturnType<TeamOrchestrator["sendMessage"]>>;
}

const MAX_WORKERS = 8;
const PlannedTask = z.object({
  title: z.string().trim().min(1).transform((s) => s.slice(0, 80)),
  brief: z.string().trim().min(1).transform((s) => s.slice(0, 8_000)),
});
const PlannedTasksReply = z.object({ tasks: z.array(z.unknown()) });

const planned = (items: unknown[], maxWorkers: number): SwarmTaskInput[] =>
  items
    .flatMap((item) => PlannedTask.safeParse(item).data ?? [])
    .slice(0, Math.max(2, maxWorkers))
    .map((task, idx) => ({ id: `slice_${idx + 1}`, ...task }));

function parsePlannedTasks(raw: string, maxWorkers: number): SwarmTaskInput[] | undefined {
  const reply = parseJsonWithSchema(raw, PlannedTasksReply);
  return reply && planned(reply.tasks, maxWorkers);
}

/** The tasks a plan has so far while a model still writes it, and the name of the one it is at. */
async function tasksSoFar(raw: string, maxWorkers: number): Promise<{ done: SwarmTaskInput[]; next?: string }> {
  // Loaded here, so an app that never starts a swarm does not load it.
  const { parsePartialJson } = await import("ai");
  const { value } = await parsePartialJson(raw.slice(Math.max(0, raw.indexOf("{"))));
  const items = PlannedTasksReply.safeParse(value).data?.tasks ?? [];
  const done = planned(items.slice(0, -1), maxWorkers);
  // Its name is complete once its description begins.
  const next = PlannedTask.safeParse(items.at(-1)).data?.title;
  return { done, ...(next && done.length < Math.max(2, maxWorkers) ? { next } : {}) };
}

/** The most that helpers' reports take together when they are summed up. */
const MAX_REPORT_CHARS = 120_000;

/** What it cost, in words. A subscription has no price per task. */
function costLabel(usedProviders: Set<ProviderId>, totalCostUsd: number | null): string {
  if (totalCostUsd === null) return "Cost unknown.";
  const kinds = new Set([...usedProviders].map(billingKindForProvider));
  if (totalCostUsd > 0 || kinds.has("api_metered")) return `Cost: ${moneyText(totalCostUsd)}.`;
  return kinds.has("subscription") ? "Covered by your subscription." : "It ran on this computer, for free.";
}

/** Why a task that was not allowed to do its work changed nothing. */
const REFUSED: Record<RefusedBy, string> = {
  person: "You said no to its work, so nothing was changed.",
  nobody: "Nobody answered its question, so nothing was changed.",
  rules: "The rules do not allow its work, so nothing was changed.",
};

/** What an agent changed, saved before its copy goes. The copy stays when a patch cannot hold all of it. */
interface SavedWork { file?: string; copy?: string }

const whereKept = ({ file, copy }: SavedWork): string =>
  `${file ? ` It is kept in ${file}.` : ""}${copy ? ` Its copy of the project is kept in ${copy}.` : ""}`;

/** Which files wait for a person, and why. */
function leftOutText(leftOut: WorktreeApplyResult["leftOut"] = []): string {
  const reasons = [...new Set(leftOut.map(({ why }) => why))].map((why) => {
    const files = leftOut.filter((one) => one.why === why).map((one) => one.path);
    return `${files.slice(0, 5).join(", ")}${files.length > 5 ? ` and ${files.length - 5} more` : ""} (${why})`;
  });
  return `Left for you to add: ${reasons.join("; ")}.`;
}

/** What a swarm needs from the orchestrator that runs it. */
export interface SwarmHost {
  store: DranzStore;
  registry: ProviderRegistry;
  workingFolder: (thread: ThreadRecord, project: ProjectRecord) => string;
  delegate: (req: DelegateRequest & { privacyTier?: ThreadRecord["privacyTier"] }, callbacks?: DelegateCallbacks) => Promise<DelegateResult>;
  runToolless: (adapter: ProviderAdapter, req: Omit<ProviderTurnRequest, "enableTools">, callbacks?: DelegateCallbacks) => Promise<ProviderTurnResult>;
  sendMessage: TeamOrchestrator["sendMessage"];
}

/** What the others finished before, for an agent that goes on with the rest. */
const finishedBefore = (tasks: SwarmTask[]): string =>
  tasks.length === 0 ? "" : `\n\nThese parts of the same job are finished already. Do not do them again:\n${tasks.map((task) => `- ${task.title}${task.changes?.files.length ? ` (changed ${task.changes.files.slice(0, 20).join(", ")})` : ""}: ${(task.summary ?? "Done.").slice(0, 2_000)}`).join("\n")}`;

/** Splits a goal into tasks, runs them side by side and joins the results. */
export async function runSwarmOrchestration(
  orchestrator: SwarmHost,
  req: SwarmRunRequest,
  callbacks: SwarmRunCallbacks = {},
): Promise<SwarmRunResult> {
  const rawThread = orchestrator.store.getThread(req.threadId);
  if (!rawThread) throw new Error(`Thread not found: ${req.threadId}`);
  const snap = req.snapshot;
  const thread: ThreadRecord = snap
    ? {
        ...rawThread,
        ...(snap.provider !== undefined ? { activeProvider: snap.provider } : {}),
        ...(snap.model !== undefined ? { activeModel: snap.model } : {}),
        ...(snap.effort !== undefined ? { activeEffort: snap.effort ?? undefined } : {}),
        ...(snap.permissionMode !== undefined ? { permissionMode: snap.permissionMode } : {}),
        ...(snap.privacyTier !== undefined ? { privacyTier: snap.privacyTier } : {}),
      }
    : rawThread;
  const project = orchestrator.store.getProject(thread.projectId);
  if (!project) throw new Error(`Project not found: ${thread.projectId}`);
  const folder = orchestrator.workingFolder(thread, project);
  const checkAllowed = (provider: ProviderId) =>
    assertProviderAllowed(thread.privacyTier, provider, orchestrator.registry.privacyContextFor(provider));
  checkAllowed(thread.activeProvider);

  const earlier = req.resume ? endedSwarm(orchestrator.store, thread.id, req.resume) : undefined;
  const goal = earlier?.goal ?? req.goal;
  const swarmId = earlier?.swarmId ?? `sw_${crypto.randomUUID().slice(0, 8)}`;
  const maxWorkers = Math.min(MAX_WORKERS, Math.max(1, Math.round(req.maxWorkers ?? earlier?.maxWorkers ?? 4)));
  const usedProviders = new Set<ProviderId>([thread.activeProvider]);
  const board = swarmBoard({ swarmId, threadId: thread.id, goal, maxWorkers }, callbacks.onSwarmUpdate);
  const { tasks, totals, emit } = board;
  if (earlier) board.spend("earlier", false)({ inputTokens: earlier.tokens, outputTokens: 0, estimatedCostUsd: earlier.costUsd, estimatedSavingsUsd: 0 });
  const ownPin = createModelPin(thread.activeProvider, thread.activeModel, req.effort ?? thread.activeEffort);
  const taskNamed = (id: string, title: string, { brief, provider, model }: Partial<SwarmTaskInput> = {}): SwarmTask => ({
    id, title, ...(brief ? { brief } : {}), provider: provider ?? thread.activeProvider, model: model ?? thread.activeModel,
    state: "waiting", activity: [], activityMs: 1_000,
  });
  const logEvent = (type: "swarm_started" | "swarm_completed" | "swarm_failed" | "swarm_skipped" | "assistant_message", payload: Record<string, unknown>) =>
    orchestrator.store.appendEvent({ threadId: thread.id, type, provider: thread.activeProvider, model: thread.activeModel, payload });
  const runOwnToolless = async (name: "plan" | "report", turn: { prompt: string; systemPrompt: string; maxTokens: number }, onDelta?: (text: string) => void) => {
    const adapter = orchestrator.registry.require(thread.activeProvider);
    const checkout = await inspectCheckout(folder, 0);
    return orchestrator.runToolless(adapter, {
      threadId: thread.id, projectId: project.id, projectPath: folder, policyRoot: project.path,
      branch: checkout.branch || "workspace", pin: ownPin, permissionMode: req.permissionMode ?? thread.permissionMode,
      privacyTier: thread.privacyTier, signal: req.signal, ...turn,
    }, { onSpent: board.spend(name), ...(onDelta ? { onDelta } : {}) });
  };

  const asked = earlier ? orchestrator.store.listRecentEvents(thread.id, 200, { types: ["user_message"] }).events.findLast(({ payload }) => payload.swarmId === swarmId) : orchestrator.store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: goal, artifactIds: [], swarmId } });
  emit();

  for (const { provider } of earlier?.tasks ?? req.tasks ?? []) {
    if (provider) checkAllowed(provider);
    usedProviders.add(provider ?? thread.activeProvider);
  }

  // The copies are made while the plan is still being written, so no agent has to wait for its own.
  const copyOf = req.useWorktrees === false ? undefined : await repositoryRoot(folder);
  const makeCopy = async (slot: number): Promise<string | undefined> => {
    try { return copyOf && (await createSliceWorktree(folder, swarmId, slot)); }
    catch (err) { console.warn("No separate copy of the project could be made, so an agent works in the project folder.", err); }
  };
  const copies = new Map(Array.from({ length: Math.min(maxWorkers, (earlier?.unplanned ? undefined : earlier?.tasks.filter((task) => task.state !== "done") ?? req.tasks)?.length || maxWorkers) }, (_, slot) => [slot, makeCopy(slot)]));

  const queue: Array<{ task: SwarmTaskInput; orderIndex: number }> = [];
  const running = new Set<Promise<void>>();
  const results: SwarmWorkerOutcome[] = [];
  const capturedPatches: Array<{ orderIndex: number; outcome: SwarmWorkerOutcome; captured: WorktreePatchResult; work: SavedWork }> = [];
  /** By task, what the person has to know about changes that are not in the project. */
  const notes = new Map<number, string>();
  const freeSlots = Array.from({ length: maxWorkers }, (_, i) => i);
  let aborted = Boolean(req.signal?.aborted);
  /** Why there is no more of a plan, in one sentence. */
  let planGap = "";
  const failedOutcome = (task: SwarmTaskInput, slot: number, error: string, durationMs = 0): SwarmWorkerOutcome => ({
    task, slot, ok: false, error, tokens: 0, durationMs, costUsd: 0, savingsUsd: 0,
  });

  /** Starts what waits, as long as an agent is free. */
  const startNext = () => {
    while (queue.length > 0 && freeSlots.length > 0 && !req.signal?.aborted) {
      const slot = freeSlots.shift()!, { task, orderIndex } = queue.shift()!;
      const job: Promise<void> = runOne(slot, task, orderIndex).finally(() => {
        running.delete(job);
        freeSlots.push(slot);
        startNext();
      });
      running.add(job);
    }
  };
  const startWorking = () => {
    if (board.phase !== "planning") return;
    logEvent("swarm_started", { swarmId, goal, maxWorkers });
    board.phase = "working";
  };
  const addTasks = (more: SwarmTaskInput[]) => {
    if (more.length === 0) return;
    startWorking();
    for (const task of more) {
      tasks.push(taskNamed(task.id!, task.title, task));
      queue.push({ task, orderIndex: tasks.length - 1 });
    }
    startNext();
    emit();
  };

  const runOne = async (slot: number, task: SwarmTaskInput, orderIndex: number) => {
    const mine = tasks[orderIndex]!;
    const workerStart = Date.now();
    if (req.signal?.aborted) {
      aborted = true;
      mine.state = "stopped";
      results.push(failedOutcome(task, slot, "Aborted"));
      return emit();
    }
    Object.assign(mine, { state: "working", startedAt: new Date(workerStart).toISOString() });
    emit();

    const ready = copies.get(slot);
    copies.delete(slot);
    const wtPath = await (ready ?? makeCopy(slot));
    if (!wtPath) mine.sharedFolder = true;
    const subRel = copyOf && wtPath ? path.relative(fs.realpathSync.native(copyOf), fs.realpathSync.native(folder)) : "";
    const workFolder = wtPath ? (subRel && !subRel.startsWith("..") ? path.join(wtPath, subRel) : wtPath) : folder;
    // A full path in the task would lead the helper out of its copy, into the folder the others are joined in.
    const here = (text: string) => (wtPath ? fromFolder(fromFolder(text, folder), fs.realpathSync.native(folder)) : text);
    let work: SavedWork = {};
    const saveWork = (copy: string): WorktreePatchResult => {
      work = { copy };
      const captured = captureWorktreePatch(copy);
      work = {
        file: captured.patch.length > 0 ? keepPatch(`${swarmId}-${orderIndex + 1}-${task.title}`, captured.patch) : undefined,
        copy: captured.nested.length > 0 ? copy : undefined,
      };
      return captured;
    };
    const delegateCopyOf = wtPath ? (subRel && !subRel.startsWith("..") ? folder : copyOf) : undefined;

    const watched = board.watch(mine, workFolder, callbacks.onPermissionRequest);
    try {
      const delegated = await orchestrator.delegate(
        {
          threadId: thread.id, swarmId, projectId: project.id, projectPath: workFolder, ...(delegateCopyOf ? { copyOf: delegateCopyOf } : {}),
          sourceProvider: thread.activeProvider, sourceModel: thread.activeModel,
          target: createModelPin(mine.provider, mine.model, task.effort ?? req.effort ?? (task.provider || task.model ? undefined : thread.activeEffort)),
          goal: here(`${task.title}\n\n${task.brief}`), acceptanceCriteria: task.acceptanceCriteria?.map(here),
          permissionMode: req.permissionMode ?? thread.permissionMode, privacyTier: thread.privacyTier, signal: req.signal,
        },
        {
          ...watched,
          onDelta: (chunk) => { watched.onDelta?.(chunk); callbacks.onWorkerDelta?.({ slot, taskId: mine.id, text: chunk }); },
        },
      );
      const sliceTokens = delegated.result.inputTokens + delegated.result.outputTokens;
      const sliceDuration = delegated.result.durationMs || Date.now() - workerStart;
      const { estimatedCostUsd: costUsd, estimatedSavingsUsd: savingsUsd } = delegated.usage;
      // The copy is gone when somebody reads this.
      const summary = fromFolder(delegated.result.text.trim(), workFolder);
      const outcome: SwarmWorkerOutcome = { task, slot, ok: true, summary, tokens: sliceTokens, durationMs: sliceDuration, costUsd, savingsUsd };
      if (wtPath) {
        try {
          const captured = saveWork(wtPath);
          Object.assign(outcome, { filesChanged: captured.filesChanged, insertions: captured.insertions, deletions: captured.deletions });
          mine.changes = { files: captured.filesChanged, insertions: captured.insertions, deletions: captured.deletions };
          capturedPatches.push({ orderIndex, outcome, captured, work });
        } catch (err) {
          throw new Error(`Its changes could not be read: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const { refusedBy } = delegated;
      if (refusedBy) Object.assign(outcome, { ok: false, error: REFUSED[refusedBy] });
      Object.assign(mine, { state: refusedBy ? "failed" : "done", tokens: sliceTokens, durationMs: sliceDuration, summary, ...(refusedBy ? { error: outcome.error } : {}) });
      results.push(outcome);
      emit();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const sliceDuration = Date.now() - workerStart;
      const stopped = howRunFailed(err, req.signal).result === "stopped";
      if (stopped) aborted = true;
      if (wtPath && fs.existsSync(wtPath)) {
        try { saveWork(wtPath); } catch { /* The copy stays. */ }
        if (work.file || work.copy) notes.set(orderIndex, `What it had changed is not in the project.${whereKept(work)}`);
      }
      const note = notes.get(orderIndex);
      const error = note ? `${msg} ${note}` : msg;
      Object.assign(mine, { state: stopped ? "stopped" : "failed", durationMs: sliceDuration, error: stopped ? note : error });
      results.push(failedOutcome(task, slot, error, sliceDuration));
      emit();
    } finally {
      if (wtPath && !work.copy) removeSliceWorktree(folder, wtPath);
    }
  };

  // Phase 1: Plan slices. Each one starts as soon as it is written, while the model goes on with the next.
  if (earlier) {
    const isFinished = ({ state, keptIn }: SwarmTask) => state === "done" && (!keptIn || fs.existsSync(keptIn));
    const finished = earlier.tasks.filter(isFinished);
    startWorking();
    for (const { startedAt: _from, error: _why, joined: _joined, ...task } of earlier.tasks) {
      const orderIndex = tasks.length;
      const { id, title, brief = title, provider, model } = task;
      if (isFinished(task)) {
        tasks.push({ ...task, activity: [] });
        // It was finished and not in the project yet. It goes in with the rest.
        if (task.keptIn) {
          const captured = { patch: fs.readFileSync(task.keptIn), filesChanged: task.changes?.files ?? [], insertions: task.changes?.insertions ?? 0, deletions: task.changes?.deletions ?? 0, nested: [] };
          const outcome: SwarmWorkerOutcome = { task: { id, title, brief }, slot: 0, ok: true, summary: task.summary, tokens: task.tokens ?? 0, durationMs: task.durationMs ?? 0, costUsd: 0, savingsUsd: 0 };
          capturedPatches.push({ orderIndex, outcome, captured, work: { file: task.keptIn } });
        }
      } else {
        tasks.push(taskNamed(id, title, { brief, provider, model }));
        queue.push({ task: { id, title, brief: `${brief}${finishedBefore(finished)}`, provider, model }, orderIndex });
      }
    }
    startNext();
    emit();
  }
  if (req.tasks?.length && !earlier) {
    addTasks(req.tasks.map((t, idx) => ({ ...t, id: t.id ?? `slice_${idx + 1}` })));
  } else if (!earlier || earlier.unplanned) {
    /** What was planned before it was stopped. A plan goes on after it. */
    const before = tasks.length, room = Math.max(2, maxWorkers) - before;
    const after = (all: SwarmTaskInput[]) => all.slice(0, room).map((task, idx) => ({ ...task, id: `slice_${before + idx + 1}` }));
    let raw = "", reading = Promise.resolve();
    const readPlan = async () => {
      const { done, next } = await tasksSoFar(raw, maxWorkers);
      const isNews = next !== board.next?.title;
      board.next = next && done.length < room ? taskNamed(`slice_${before + done.length + 1}`, next) : undefined;
      addTasks(after(done).slice(tasks.length - before));
      if (isNews) emit();
    };
    let plan: SwarmTaskInput[] | undefined;
    try {
      const planTurn = await runOwnToolless("plan", {
        prompt: [
          before === 0
            ? `Decompose this goal into 2 to ${Math.min(MAX_WORKERS, Math.max(2, maxWorkers))} disjoint, concrete worker slices.`
            : `Decompose what is left of this goal into at most ${room} disjoint, concrete worker slices. Other workers already have the parts marked Taken.`,
          "Assign disjoint files or modules to each slice so parallel git worktrees merge cleanly.",
          "A worker sees only its own brief, so each brief says everything that worker needs, including what the others will name or build when it depends on them.",
          "Each worker has a copy of the project in a folder of its own. Name files from the project's top folder, as in src/app.ts, and never by a full path.",
          'Respond with ONLY strict JSON: {"tasks":[{"title":"string","brief":"string"}]}',
          before === 0
            ? 'If the goal is one question, or one job that several workers would not do better or faster than one, respond {"tasks":[]}. Never make up work to fill slices.'
            : 'If those cover all of it, respond {"tasks":[]}. Never make up work to fill slices.',
          ...tasks.map(({ title, brief }) => `Taken: ${title}${brief ? `. ${brief}` : ""}`),
          `Goal: ${goal}`,
        ].join("\n"),
        systemPrompt: "You are a concise task-decomposition planner. Output strict valid JSON only.",
        maxTokens: 6_000,
      }, (text) => {
        raw += text;
        // Names and tasks end where a quote or the next task begins.
        if (/["{]/.test(text)) reading = reading.then(readPlan).catch(() => {});
      });
      plan = parsePlannedTasks(planTurn.text, maxWorkers);
      if (plan && before > 0) plan = after(plan);
    } catch { /* What it did not get to is told below. */ }
    await reading;
    board.next = undefined;
    if (req.signal?.aborted) {
      aborted = true;
      board.unplanned = tasks.length === 0 || (plan?.length !== tasks.length - before && tasks.length - before < room);
    } else if (tasks.length === 0) {
      if (!plan || plan.length < 2) {
        const { label } = orchestrator.registry.require(thread.activeProvider);
        planGap = plan ? `This is one job, so ${label} does it alone.` : `This could not be split into tasks, so ${label} does it alone.`;
      } else addTasks(plan);
    } else if (plan) addTasks(plan.slice(tasks.length - before));
    else planGap = `The plan broke off after ${tasks.length === 1 ? "one task" : `${tasks.length} tasks`}. Nobody has done the rest of the job yet.`;
  }
  while (running.size > 0) await Promise.all(running);
  for (const copy of copies.values()) {
    const unused = await copy;
    if (unused) removeSliceWorktree(folder, unused);
  }

  if (tasks.length === 0 && planGap && !req.signal?.aborted) {
    logEvent("swarm_skipped", { swarmId, goal, text: planGap });
    board.note = planGap;
    board.phase = "done";
    emit();
    const alone = await orchestrator.sendMessage(
      { threadId: thread.id, text: goal, savedSeq: asked!.seq, permissionMode: req.permissionMode ?? thread.permissionMode, ...(snap ? { snapshot: snap } : {}), ...(req.systemPrompt ? { systemPrompt: req.systemPrompt } : {}), signal: req.signal },
      { ...callbacks.onAlone, onPermissionRequest: callbacks.onPermissionRequest },
    );
    board.spend("alone", false)(alone.usage);
    return { snapshot: board.snapshot(), results, synthesisText: alone.result.text, ...totals(), alone };
  }

  // Phase 2b: Apply captured worktree patches sequentially onto main checkout
  if (req.signal?.aborted) aborted = true;
  for (const { orderIndex } of queue) tasks[orderIndex]!.state = "stopped";
  if (!aborted) board.phase = "joining";
  emit();
  let mergedCount = 0, conflictCount = 0;
  capturedPatches.sort((a, b) => a.orderIndex - b.orderIndex);
  for (const { orderIndex, outcome, captured, work } of capturedPatches) {
    const task = tasks[orderIndex]!;
    const root = copyOf ?? folder;
    const tell = (note: string) => { notes.set(orderIndex, note); outcome.error = task.error = note; };
    if (!work.file) { outcome.mergeStatus = task.joined = "no_changes"; continue; }
    if (aborted) {
      outcome.mergeStatus = task.joined = "skipped";
      task.keptIn = work.file;
      tell(`The swarm was stopped before its changes were added.${whereKept(work)}`);
      continue;
    }
    delete task.keptIn;
    const { applied, conflictFiles, leftOut, patch, error } = applyWorktreePatch(root, captured.patch);
    outcome.mergeStatus = task.joined = applied ? "applied" : error === undefined ? "skipped" : "conflict";
    if (applied) mergedCount++;
    if (error !== undefined) {
      conflictCount++;
      outcome.conflictFiles = task.conflictFiles = conflictFiles;
      tell(`Its changes do not fit in the project as it is now, so none of them were added.${whereKept(work)}${leftOut ? ` ${leftOutText(leftOut)}` : ""}`);
    } else if (leftOut) {
      outcome.conflictFiles = task.conflictFiles = leftOut.map((one) => one.path);
      fs.writeFileSync(work.file, patch);
      tell(`${leftOutText(leftOut)}${whereKept(work)}${work.copy ? "" : ` Look at it first, then add it with: git -C "${root}" apply "${work.file}"`}`);
    } else fs.rmSync(work.file, { force: true });
    emit();
  }

  // Phase 3: Synthesis & persistence
  const okCount = tasks.filter((task) => task.state === "done").length;
  const finalFailed = aborted || okCount === 0;
  const standing = () => [
    swarmTotals({ tasks, stopped: aborted, tokens: totals().totalTokens, cost: costLabel(usedProviders, totals().totalCostUsd) }),
    ...(planGap ? [planGap] : []),
    ...tasks.flatMap((task, i) => (notes.has(i) ? [`${task.title}: ${notes.get(i)}`] : [])),
  ].join("\n\n");
  let said = "";
  if (!aborted && !req.signal?.aborted) {
    try {
      const adapter = orchestrator.registry.require(thread.activeProvider);
      const model = findModel(orchestrator.registry.lastStatus(thread.activeProvider), ownPin.model);
      // Half the model's window at about 4 characters a token, as for a conversation.
      const room = Math.min(MAX_REPORT_CHARS, (model?.maxContextTokens ?? adapter.capabilities.maxContextTokens) * 2);
      const synthTurn = await runOwnToolless("report", {
        prompt: [
          "Agents have worked on this goal, each on the part named below. Say in a few plain sentences what is done now.",
          "Name the files that changed, what failed or did not fit together, and what is left to do.",
          "Their work is already in the project folder, not committed. Changed or new files you see there are what they made.",
          `Goal: ${goal}`, "", swarmReport(standing(), tasks, room),
        ].join("\n"),
        systemPrompt: "You report on finished work. Say only what the reports below say, and leave nothing out that went wrong.",
        maxTokens: 2_000,
      });
      if (!gaveNoAnswer(synthTurn)) said = synthTurn.text.trim();
    } catch {
      // The plain report says the same.
    }
  }

  const synthesisText = said ? `${standing()}\n\n${said}` : swarmReport(standing(), tasks);
  const { totalTokens, totalCostUsd, totalSavingsUsd } = totals();
  board.phase = aborted ? "stopped" : finalFailed ? "failed" : "done";
  if (planGap) board.note = planGap;
  else if (aborted && tasks.length === 0) board.note = "Stopped before the job was split into tasks.";
  emit();
  logEvent(finalFailed ? "swarm_failed" : "swarm_completed", {
    swarmId, goal, okCount, totalCount: tasks.length, totalTokens, totalCostUsd, totalSavingsUsd,
    aborted, useWorktrees: copyOf !== undefined, mergedCount, conflictCount,
    snapshot: board.snapshot(),
  });
  logEvent("assistant_message", { text: synthesisText, swarmId, totalTokens, totalCostUsd, totalSavingsUsd });
  return { snapshot: board.snapshot(), results, synthesisText, totalTokens, totalCostUsd, totalSavingsUsd };
}
