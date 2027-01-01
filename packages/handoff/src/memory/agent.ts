import { strictestTier, type MemoryRecord, type MemoryRetrievalHit, type MemoryScope, type MemoryWriteOutcome, type PrivacyTier } from "@dranz-oss/protocol";
import type { DranzStore } from "../store.js";
import { quoted } from "../quote.js";
import { askedByUser } from "./asked.js";
import type { EmbeddingProvider } from "./embeddings.js";
import { RULE_KINDS, TRUST_RANK } from "./rows.js";
import type { RememberMemoryInput } from "./write.js";

/** What an agent may say about a memory it saves. Who it is and how far it is trusted are not its choice. */
export type AgentMemoryInput = Pick<
  RememberMemoryInput,
  "scope" | "category" | "kind" | "key" | "value" | "tags" | "ttlHours" | "anchorPaths" | "relationHint" | "derivedFromIds"
>;

export interface AgentMemoryEvent {
  type: "memory_updated" | "memory_quarantined" | "memory_conflict";
  threadId: string;
  projectId?: string;
  outcome: MemoryWriteOutcome;
}

export interface AgentMemoryOptions {
  projectPath?: string;
  /** Whether the agent runs on this computer. What it notes then stays here too, until the user lets it go. */
  runsHere?: boolean;
  /** What this agent may read. Left out, everything of the project. */
  mayRead?: (memory: MemoryRecord) => boolean;
  onEvent?: (event: AgentMemoryEvent) => void;
}

interface RecallInput {
  query: string;
  scope?: "global" | "project";
  limit?: number;
  includeHistory?: boolean;
  touchOnHit?: boolean;
}

/** How many of the user's latest messages are looked through for a rule. */
const MESSAGES_TO_SEARCH = 200;

const SUGGESTION =
  "Saved as a suggestion, so it does not apply on every turn. A rule needs the user's yes, and they are asked when a sentence of their own in this conversation says it; quotations, pasted code, files and questions do not count. If they did ask for it, save it again with their sentence copied word for word. If not, they can confirm it in their saved notes.";

/** A rule an agent wants every later agent to follow. The user sees all of this before it counts. */
export interface RuleProposal {
  /** The agent's name for it. */
  key: string;
  /** A sentence of the user's from this conversation. Text they pasted can look the same, which is why they are asked. */
  words: string;
  scope: MemoryScope;
  /** Where it may go. A rule from a chat that stays on this computer is for the agents here. */
  privacyTier: PrivacyTier;
  /** When it ends, if the agent gave it an end. */
  until?: string;
  /** What is saved under this name now, and would go. */
  replaces?: string;
}

/** The question for a person, in the parts of an `ApprovalRequest`. */
export const ruleQuestion = ({ words, scope, privacyTier, until, replaces }: RuleProposal): { title: string; detail: string; reason: string; labels: { once: string; deny: string } } => ({
  title: "Make this a rule?",
  reason: `Every agent${{ strict_local: " on this computer", venice_plus_local: " here and on Venice", team_subscriptions: "" }[privacyTier]} follows it from now on, in ${scope === "global" ? "all your projects" : "this project"}.`,
  detail: JSON.stringify({ rule: words, ...(replaces ? { replaces } : {}), ...(until ? { until: until.slice(0, 16).replace("T", " ") } : {}) }, null, 2),
  labels: { once: "Save the rule", deny: "Don't save" },
});

/** What an agent is told about a rule it saved: whether it applies on every turn, and in which words. */
function ruleReply({ action, memory }: MemoryWriteOutcome): string | undefined {
  if (action === "quarantined" || action === "conflict" || !RULE_KINDS.has(memory.kind)) return undefined;
  return memory.trustTier === "user_verified" ? `Applies on every turn from now on, as the user put it: ${quoted(memory.value)}` : SUGGESTION;
}

/** Memory as an agent may use it in one thread: scoped to this project + global, never deleting user-verified rules. */
export class AgentMemory {
  constructor(
    private readonly store: DranzStore,
    private readonly threadId: string,
    private readonly opts: AgentMemoryOptions = {},
  ) {}

  private get thread() {
    const thread = this.store.getThread(this.threadId);
    if (!thread) throw new Error(`Thread not found: ${this.threadId}`);
    return thread;
  }

  private get folder() {
    return this.opts.projectPath ? { projectPath: this.opts.projectPath } : {};
  }

  private logEvent(type: AgentMemoryEvent["type"], payload: Record<string, unknown>) {
    const { thread } = this;
    this.store.appendEvent({ threadId: thread.id, type, provider: thread.activeProvider, model: thread.activeModel, payload });
  }

  /** Where a note of this agent may go: no further than its thread and project, and no further than what it was made of. */
  private tier(derivedFromIds: string[] = []): PrivacyTier {
    const { thread } = this;
    const from = derivedFromIds.flatMap((id) => this.store.getMemory(id) ?? []).map((m) => this.store.tierOfNote(m));
    return strictestTier(thread.privacyTier, this.store.getProject(thread.projectId)?.privacyTier, this.opts.runsHere ? "strict_local" : undefined, ...from);
  }

  /**
   * What to ask the user before `remember`, when a note would be a rule and a sentence of theirs in this thread says it.
   * Undefined for everything else, and when just that is a rule already.
   */
  proposeRule({ kind, category, scope, key, value, ttlHours }: AgentMemoryInput): RuleProposal | undefined {
    const { thread } = this;
    if (!RULE_KINDS.has(kind ?? category ?? "context")) return undefined;
    const words = askedByUser(this.store.listRecentEvents(thread.id, MESSAGES_TO_SEARCH, { types: ["user_message", "turn_quarantined"] }).events, value);
    if (!words) return undefined;
    const now = this.store.listMemoryNodes({ ...(scope === "project" ? { projectId: thread.projectId } : {}), scope, status: "active", limit: 10_000 }).find((m) => m.key === key.trim());
    // One from a chat that stays here is no rule yet for an agent elsewhere. The user is asked again, and then it is for both.
    if (now?.trustTier === "user_verified" && now.value === words && !ttlHours && (this.opts.mayRead?.(now) ?? true)) return undefined;
    return {
      key, words, scope, privacyTier: this.tier(),
      ...(ttlHours ? { until: new Date(Date.now() + ttlHours * 3_600_000).toISOString() } : {}),
      ...(now && now.value !== words ? { replaces: now.value } : {}),
    };
  }

  /**
   * The name a note is saved under. One that this agent may not read can have the name already: that one stays as it is, and
   * the agent is not told what it says.
   */
  private freeKey(scope: MemoryScope, key: string): string {
    const { mayRead } = this.opts;
    if (!mayRead) return key;
    const hidden = new Set(this.store.listMemoryNodes({ ...(scope === "project" ? { projectId: this.thread.projectId } : {}), scope, limit: 10_000 }).filter((m) => m.scope === scope && !mayRead(m)).map((m) => m.key));
    let free = key.trim();
    for (let n = 2; hidden.has(free); n++) free = `${key.trim()} (${n})`;
    return free;
  }

  /** Saves a memory as the agent's own. `agreed` is a rule from `proposeRule` that the user said yes to: it is saved as theirs. */
  async remember(input: AgentMemoryInput, source: "commander" | "reflector" = "commander", agreed?: RuleProposal): Promise<MemoryWriteOutcome> {
    const { thread } = this;
    const { category, kind, tags, ttlHours, anchorPaths, relationHint, derivedFromIds } = input;
    const { scope } = agreed ?? input;
    // The user saw what a rule replaces, also when the agent may not.
    const key = agreed ? agreed.key : this.freeKey(scope, input.key);
    const outcome = await this.store.rememberMemoryAsync({
      ...this.folder, ...(scope === "project" ? { projectId: thread.projectId } : {}),
      scope, category, kind, key, tags, anchorPaths, derivedFromIds, source, sourceThreadId: thread.id, sourceProvider: thread.activeProvider,
      privacyTier: agreed?.privacyTier ?? this.tier(derivedFromIds),
      // Exactly what they saw, so it takes the place of what they saw it replace.
      ...(agreed ? { agreed: true, value: agreed.words, ...(agreed.until ? { forgetAfter: agreed.until } : {}) } : { value: input.value, ttlHours, relationHint }),
    });
    const type: AgentMemoryEvent["type"] =
      outcome.action === "quarantined" ? "memory_quarantined"
      : outcome.action === "conflict" || (outcome.contradictions?.length ?? 0) > 0 ? "memory_conflict"
      : "memory_updated";
    this.logEvent(type, {
      action: outcome.action, memory: outcome.memory,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      ...(outcome.findings.length > 0 ? { findings: outcome.findings } : {}),
      ...(outcome.contradictions?.length ? { contradictions: outcome.contradictions } : {}),
    });
    this.opts.onEvent?.({ type, threadId: thread.id, projectId: thread.projectId, outcome });
    const reason = outcome.reason ?? ruleReply(outcome);
    const { previousMemory, ...answer } = outcome;
    const mayTell = previousMemory && (this.opts.mayRead?.(previousMemory) ?? true);
    return { ...answer, ...(mayTell ? { previousMemory } : {}), ...(reason ? { reason } : {}) };
  }

  private searchFor(input: RecallInput) {
    return {
      ...this.folder, query: input.query, ...(input.scope === "global" ? {} : { projectId: this.thread.projectId }),
      scope: input.scope, limit: input.limit ?? 8, includeHistory: input.includeHistory, touchOnHit: input.touchOnHit,
      ...(this.opts.mayRead ? { mayRead: this.opts.mayRead } : {}),
    };
  }

  recall(input: RecallInput): MemoryRetrievalHit[] {
    return this.store.retrieveMemories(this.searchFor(input));
  }

  /** `recall`, by meaning too. By words alone without a provider, or when it does not answer. */
  async recallByMeaning(input: RecallInput, embeddingProvider: EmbeddingProvider | undefined): Promise<MemoryRetrievalHit[]> {
    if (!embeddingProvider) return this.recall(input);
    return this.store.retrieveMemoriesAsync({ ...this.searchFor(input), embeddingProvider }).catch(() => this.recall(input));
  }

  forget(input: { idOrKey: string; scope?: "global" | "project" }): { ok: boolean; reason?: string } {
    const { thread } = this;
    const visible = this.store
      .listMemoryNodes({ projectId: thread.projectId, scope: input.scope, status: "active", limit: 10_000 })
      .filter((m) => (m.scope === "global" || m.projectId === thread.projectId) && (this.opts.mayRead?.(m) ?? true));
    const target = visible.find((m) => m.id === input.idOrKey) ?? visible.find((m) => m.key === input.idOrKey);
    if (!target) return { ok: false, reason: `No memory in use is called "${input.idOrKey}".` };
    // A lower-trust agent can never delete user_verified or tool_verified memories.
    if (TRUST_RANK[target.trustTier] > TRUST_RANK.agent_inferred) {
      return {
        ok: false,
        reason: target.trustTier === "user_verified"
          ? "The user set this one, so only the user can remove it."
          : "This memory was verified by a tool and cannot be removed by an agent.",
      };
    }
    this.store.forgetMemory(target.id);
    this.logEvent("memory_updated", { action: "forgotten", memoryId: target.id, key: target.key });
    return { ok: true };
  }
}

/** Search results as short rows for a model to read. */
export function memoryRows(hits: MemoryRetrievalHit[]): Array<Record<string, unknown>> {
  return hits.map(({ memory, anchorState, changedFiles, missingFiles }) => ({
    id: memory.id, scope: memory.scope, kind: memory.kind, key: memory.key, value: memory.value,
    trust: memory.trustTier, ...(memory.status === "active" ? {} : { status: memory.status }), updatedAt: memory.updatedAt,
    ...(anchorState === "stale" || anchorState === "missing"
      ? { warning: "Files this is about have changed since. Check it against the code.", changedFiles: [...(changedFiles ?? []), ...(missingFiles ?? [])] }
      : {}),
  }));
}
