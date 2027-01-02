import type {
  ApprovalRequest,
  GrantRecord,
  HandoffPacketV1,
  HybridRoutingMode,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  RefusedBy,
  SwarmSnapshot,
} from "@dranz-oss/protocol";

/** `waiting` means the agent has asked for permission and stands still until someone answers. */
export type AgentStatus = "connecting" | "ready" | "working" | "waiting";

/** One thing the agent did: a command, an edit, a search. Fits the kit's AgentStep. */
export interface AgentStep {
  id: string;
  /** The tool's own name, for example `Bash`. */
  name: string;
  /** `refused` when it did not run because it was not allowed. */
  status: "running" | "completed" | "failed" | "refused";
  /** Who refused it: the person, the rules, or nobody, because no answer came. */
  refusedBy?: RefusedBy;
  /** What it worked on, on one line: the command, the path, the query. */
  detail?: string;
  /** What came back. */
  output?: string;
  /** What a tool of your own returned. Draw it with the `cards` of the kit's Message. */
  data?: unknown;
}

/** A changed file, ready for the kit's DiffView. */
export interface ChangedFile {
  path: string;
  status: string;
  diffText: string;
  added: number;
  removed: number;
}

/**
 * One block of the conversation. Fits the kit's Message. A reply that goes back and forth between
 * work and words becomes several messages, so steps always come before the text that followed them.
 */
export interface AgentMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Which part of a longer reply this is. Left out when the message is the whole reply. */
  part?: "first" | "middle" | "last";
  /** Left out when the message is finished and all is well. */
  status?: "running" | "failed" | "stopped";
  provider?: ProviderId;
  model?: string;
  /** The provider's own name for `model`. */
  modelLabel?: string;
  /** The name of a server of your own, in place of the provider's. */
  providerLabel?: string;
  customProvider?: boolean;
  /** Where it was answered, for example "On this computer · Ollama". Only with `routing`. */
  locationLabel?: string;
  steps?: AgentStep[];
  /** Why the turn failed, in words for the person reading. */
  error?: string;
  /** What the new provider was told, on its first message after a switch. */
  handoff?: HandoffPacketV1;
  /** What the turn changed in the project, on its last message. With or without Git. */
  changes?: ChangedFile[];
  /** The agents that worked on it side by side, when you asked for several. Fits the kit's Swarm and MergeStream. */
  swarm?: SwarmSnapshot;
}

export interface AgentThread {
  id: string;
  provider: ProviderId;
  /** Empty until a model is chosen or the provider's list has been read. */
  model: string;
  effort?: string;
  permissionMode: PermissionMode;
  /** Only with the server's `routing`. */
  routing?: ThreadRouting;
}

/** Where a thread may run. The server keeps it with the thread and refuses anything it does not allow. */
export interface ThreadRouting {
  mode: HybridRoutingMode;
  /** Someone agreed that this thread may leave this computer. */
  mayLeave: boolean;
  /** Why a bigger model could help now, in words to show. */
  offer?: string;
}

/** A row for the kit's ThreadSwitcher. */
export interface ThreadRow {
  id: string;
  title: string;
  stateLabel: string;
  costLabel: string;
  lampMode: "on" | "off" | "busy";
  provider: ProviderId;
}

export type ApprovalChoice = "once" | "branch" | "deny";

/** Everything the screen needs. Sent whole on every connection, so nothing is lost or repeated. */
export interface AgentSnapshot {
  /** The name of the folder the agent works in. Null for a chat without tools. */
  project: string | null;
  threads: ThreadRow[];
  thread: AgentThread | null;
  messages: AgentMessage[];
  approvals: ApprovalRequest[];
  status: Exclude<AgentStatus, "connecting">;
  /** What a new thread starts with. */
  defaults: { provider: ProviderId; permissionMode: PermissionMode; maxPermissionMode: PermissionMode; maxAgents: number; routing?: HybridRoutingMode };
}

export type AgentEvent =
  | ({ type: "snapshot" } & AgentSnapshot)
  | { type: "message"; message: AgentMessage }
  | { type: "delta"; id: string; text: string }
  | { type: "thread"; thread: AgentThread }
  | { type: "threads"; threads: ThreadRow[] }
  | { type: "status"; status: AgentSnapshot["status"]; approvals: ApprovalRequest[] }
  /** Data of the app's own may be different now. */
  | { type: "changed" }
  | { type: "ping" };

export interface ModelsAnswer {
  providers: ProviderStatus[];
  /** What a new thread uses when nobody chooses. */
  route: { provider: ProviderId; model: string };
  /** Only with the server's `routing`: who runs on this computer, and what a thread that stays here uses. */
  local?: { providers: ProviderId[]; route?: Route };
  /** Only when the server listens: who does, and what it still needs. */
  speech?: { label: string; missing?: "program" | "model" | "key" };
}

export interface Route {
  provider: ProviderId;
  model: string;
  effort?: string;
}

export interface SendBody {
  text: string;
  /** Left out for a new thread. */
  threadId?: string;
  route?: Route;
  permissionMode?: PermissionMode;
  /** How many agents share the job. Each works in its own copy of the project, and their work is joined at the end. */
  agents?: number;
  /** Where a new thread may run. */
  routing?: HybridRoutingMode;
  /** The answer to "send this off this computer?". Kept for the thread. */
  leave?: boolean;
}

/** Comes with a refusal when the message would leave this computer and nobody has agreed to that yet. */
export interface LeavingAnswer {
  error: string;
  /** Who would receive it. */
  leaving: string;
}

export interface GrantsAnswer {
  grants: GrantRecord[];
}

export const DEFAULT_PATH = "/api/agent";
export const PING_MS = 15_000;
