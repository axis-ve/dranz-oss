import {
  stepTarget, type ApprovalRequest, type ProviderTurnCallbacks, type SwarmPhase, type SwarmSnapshot, type SwarmTask, type UsageRecord,
} from "@dranz-oss/protocol";
import type { DranzStore } from "@dranz-oss/handoff";
import { commandFromFolder } from "./copy-paths.js";
import type { DelegateCallbacks } from "./orchestrator.js";

const MAX_STRETCHES = 60;
/** Text can arrive hundreds of times a second. A screen needs to hear of it only this often. */
const UPDATE_EVERY_MS = 200;

type Spent = Pick<UsageRecord, "inputTokens" | "outputTokens" | "estimatedCostUsd" | "estimatedSavingsUsd">;

const addKnown = (total: number | null, part: number | null) => (total === null || part === null ? null : total + part);

/** What a tool was used on, short enough for one line. A command loses the copy's folder too. */
function targetInCopy(input: unknown, folder: string): string | undefined {
  const target = stepTarget(input, folder);
  return target && (input as { command?: unknown }).command ? commandFromFolder(target, folder).slice(0, 200) : target?.slice(0, 200);
}

/** What a question is about. A provider that does not say so gives the tool's input, or plain words. */
function askTarget({ target, detail }: ApprovalRequest, folder: string): string | undefined {
  if (target) return target.slice(0, 200);
  try {
    return targetInCopy(JSON.parse(detail), folder);
  } catch {
    return detail.trim().slice(0, 200) || undefined;
  }
}

/** How a swarm or a council stood when it was stopped or failed. */
export function endedSwarm(store: DranzStore, threadId: string, swarmId: string): SwarmSnapshot {
  const last = store.listRecentEvents(threadId, 50, { types: ["swarm_started", "swarm_completed", "swarm_failed"] }).events.findLast((event) => event.payload.swarmId === swarmId);
  const snapshot = last?.type === "swarm_failed" ? (last.payload.snapshot as SwarmSnapshot | undefined) : undefined;
  if (!snapshot || (snapshot.tasks.length === 0 && !snapshot.unplanned)) throw new Error("There is nothing left to go on with here.");
  return snapshot;
}

/** What a screen shows of several agents at work: each task, how far it is and what all of it costs. */
export function swarmBoard(
  about: Omit<SwarmSnapshot, "phase" | "tasks" | "tokens" | "costUsd" | "startedAt" | "updatedAt">,
  onUpdate?: (snapshot: SwarmSnapshot) => void,
) {
  const startedAt = new Date().toISOString();
  const tasks: SwarmTask[] = [];
  /** By turn: the plan, each task and the report. A turn that goes on is in it with what it has used so far. */
  const spent = new Map<string, Spent>();
  let updatedMs = 0;
  let later: NodeJS.Timeout | undefined;
  const board = {
    tasks,
    phase: "planning" as SwarmPhase,
    note: undefined as string | undefined,
    unplanned: false,
    /** A task that the plan is at. It has a name and cannot start yet. */
    next: undefined as SwarmTask | undefined,
    totals: () => {
      const all = [...spent.values()];
      return {
        totalTokens: all.reduce((sum, one) => sum + one.inputTokens + one.outputTokens, 0),
        totalCostUsd: all.reduce<number | null>((sum, one) => addKnown(sum, one.estimatedCostUsd), 0),
        totalSavingsUsd: all.reduce<number | null>((sum, one) => addKnown(sum, one.estimatedSavingsUsd), 0),
      };
    },
    snapshot: (): SwarmSnapshot => {
      const { totalTokens: tokens, totalCostUsd: costUsd } = board.totals();
      return structuredClone({
        ...about, phase: board.phase, tasks: board.next ? [...tasks, board.next] : tasks, tokens, costUsd,
        ...(board.note ? { note: board.note } : {}), ...(board.unplanned ? { unplanned: true } : {}), startedAt, updatedAt: new Date().toISOString(),
      });
    },
    emit: () => {
      clearTimeout(later);
      later = undefined;
      updatedMs = Date.now();
      onUpdate?.(board.snapshot());
    },
    emitSoon: () => { later ??= setTimeout(board.emit, Math.max(0, updatedMs + UPDATE_EVERY_MS - Date.now())); },
    spend: (turn: string, tell = true) => (usage: Spent) => { spent.set(turn, usage); if (tell) board.emitSoon(); },
    /** Puts what an agent does on its task, for as long as its turn in `folder` goes on. */
    watch: (mine: SwarmTask, folder: string, onPermissionRequest?: ProviderTurnCallbacks["onPermissionRequest"]): DelegateCallbacks => {
      const from = mine.startedAt ? Date.parse(mine.startedAt) : Date.now();
      // How much it sends in each stretch of time, quiet ones too
      const sent = (text: string) => {
        let now = Math.floor((Date.now() - from) / mine.activityMs);
        while (now >= MAX_STRETCHES) {
          mine.activity = Array.from({ length: Math.ceil(mine.activity.length / 2) }, (_, i) => mine.activity[i * 2]! + (mine.activity[i * 2 + 1] ?? 0));
          mine.activityMs *= 2;
          now = Math.floor(now / 2);
        }
        while (mine.activity.length <= now) mine.activity.push(0);
        mine.activity[now]! += Math.ceil(text.length / 4);
        board.emitSoon();
      };
      let asking = 0;
      return {
        onPermissionRequest: onPermissionRequest && (async (request, opts) => {
          const before = mine.step;
          asking++;
          Object.assign(mine, { state: "asking", step: { tool: request.toolName, target: askTarget(request, folder) } });
          board.emit();
          try { return await onPermissionRequest({ ...request, task: mine.title }, opts); }
          finally {
            asking--;
            if (asking === 0 && mine.state === "asking") Object.assign(mine, { state: "working", step: before });
            board.emit();
          }
        }),
        onSpent: (usage) => {
          mine.tokens = usage.inputTokens + usage.outputTokens;
          board.spend(mine.id)(usage);
        },
        onThinking: (words) => {
          if (mine.state === "working" && (!mine.step || mine.step.finished)) mine.step = { tool: "thinking" };
          sent(words);
        },
        onToolCall: (call) => { const target = targetInCopy(call.input, folder); mine.step = { tool: call.name, target }; sent(target ?? call.name); },
        onToolResult: () => { if (mine.step && mine.state === "working") mine.step.finished = true; board.emitSoon(); },
        onDelta: (chunk) => {
          if (mine.state === "working" && (!mine.step || mine.step.finished || mine.step.tool === "thinking")) mine.step = { tool: "writing" };
          sent(chunk);
        },
      };
    },
  };
  return board;
}
