"use client";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { remoteHostOf, type ApprovalRequest, type GrantRecord, type HybridRoutingMode, type PermissionMode, type ProviderId, type ProviderStatus } from "@dranz-oss/protocol";
import type {
  AgentMessage,
  AgentStatus,
  AgentStep,
  AgentThread,
  ApprovalChoice,
  ChangedFile,
  ThreadRow,
} from "../shared.js";
import { downloadMarkdown } from "./markdown.js";
import { agentClient, type AgentClient, type AgentState } from "./client.js";

export interface AgentHookOptions {
  /** Where the agent server is mounted. Default `/api/agent`. */
  url?: string;
}

function useClient({ url }: AgentHookOptions): [AgentClient, AgentState] {
  const client = agentClient(url);
  return [client, useSyncExternalStore(client.subscribe, client.getState, client.getState)];
}

/** Where the next message goes. Before anything is known this is a guess that the first answer corrects. */
function currentRoute({ thread, next, models, defaults }: AgentState): ModelRoute {
  if (thread) {
    const model = thread.model || (models?.route.provider === thread.provider ? models.route.model : "");
    return { provider: thread.provider, model, ...(thread.effort ? { effort: thread.effort } : {}) };
  }
  return next.route ?? models?.route ?? { provider: defaults?.provider ?? "claude", model: "" };
}

/** Where this thread may run, and the questions around it. The server decides, this only shows it. */
export interface AgentRouting {
  mode: HybridRoutingMode;
  onModeChange: (mode: HybridRoutingMode) => void;
  /** Where the next message goes: "On this computer", or who receives it. */
  place: string;
  /** True when a model has to be chosen before anything can be sent, because it costs money. */
  needsModel: boolean;
  /** Why Venice could help now. Null when there is nothing to offer. */
  offer: string | null;
  onAcceptOffer: () => void;
  /** Who would receive the message that is waiting for a yes. Null when none is. */
  leavingTo: string | null;
  onAnswerLeaving: (yes: boolean) => void;
}

export interface Agent {
  messages: AgentMessage[];
  /** What the agent has done since the last message you sent. */
  steps: AgentStep[];
  /** What the last turn that changed files changed. */
  changes: ChangedFile[];
  status: AgentStatus;
  /** The state in words, for the kit's MessageList to tell a screen reader. */
  announcement: string;
  /** True while a turn runs or waits for an answer. */
  busy: boolean;
  /** Open questions, oldest first. */
  approvals: ApprovalRequest[];
  /** Answers the oldest open question. `branch` also remembers the answer for this branch. */
  answer: (choice: ApprovalChoice) => void;
  /** Says yes to a tool of the app's own with other input than the model gave: `allowWith({ ...approvals[0].input, time })`. The model is told. */
  allowWith: (input: Record<string, unknown>) => void;
  /** Starts a thread when none is open. Resolves to false when the message could not be sent. */
  send: (text: string, options?: { agents?: number }) => Promise<boolean>;
  /** How many agents the server lets share one job. */
  maxAgents: number;
  stop: () => void;
  /** Why the last request failed. A turn that fails says so on its own message. */
  error: string | null;
  /** The name of the folder the agent works in. Null for a chat without tools. */
  project: string | null;
  /** Null before the first message of a new thread. */
  thread: AgentThread | null;
  /** Saves the open conversation as a Markdown file. */
  download: () => void;
  /** Only when the server was given `routing`. */
  routing: AgentRouting | null;
  /** Spread onto the kit's Composer. */
  composer: {
    value: string;
    onValueChange: (value: string) => void;
    onSubmit: (text: string) => void;
    onStop: () => void;
    busy: boolean;
    activeProvider: ProviderId;
    activeModel: string;
    /** Left out, with its menu, for a chat without tools. The menu needs a server with `maxPermissionMode`. */
    permissionMode?: PermissionMode;
    onPermissionModeChange?: (mode: PermissionMode) => void;
    /** The most the server allows. The menu offers nothing above it. */
    maxPermissionMode?: PermissionMode;
    /** Only when the server has `speech`. */
    onTranscribe?: (recording: Blob, signal: AbortSignal) => Promise<string>;
    /** What is missing before anyone can listen. */
    voiceSetup?: string;
  };
}

const VOICE_SETUP = {
  program: "To speak, install whisper.cpp on the computer that runs this app, then reload.",
  model: "To speak, put a whisper.cpp model in ~/.cache/whisper.cpp, then reload. You find them at huggingface.co/ggerganov/whisper.cpp.",
  key: "To speak, add the key of the service that listens, then start the app again.",
};

function routingOf(client: AgentClient, state: AgentState): AgentRouting | null {
  const { thread, next, defaults, models, messages, leaving } = state;
  const mode = thread ? thread.routing?.mode : (next.routing ?? defaults?.routing);
  if (!mode) return null;
  const { provider, model } = currentRoute(state);
  const status = models?.providers.find((p) => p.id === provider);
  // Ollama also lists models that run on its own servers.
  const elsewhere = remoteHostOf(provider, status?.models, model);
  const here = !elsewhere && (models?.local?.providers.includes(provider) ?? mode !== "venice_only");
  return {
    mode,
    onModeChange: client.setRouting,
    place: here ? "On this computer" : `Goes to ${elsewhere ?? status?.label ?? provider}`,
    needsModel: !here && !model && Boolean(status?.available && status.models.length > 0),
    offer: thread?.routing?.offer ?? null,
    onAcceptOffer: () => client.setRoute({ provider: "venice", model: messages.findLast((m) => m.provider === "venice")?.model ?? "" }),
    leavingTo: leaving?.to ?? null,
    onAnswerLeaving: client.answerLeaving,
  };
}

/** The open thread: what was said and done, and everything you can do with it. */
export function useAgent(options: AgentHookOptions = {}): Agent {
  const [client, state] = useClient(options);
  return useMemo(() => {
    const { messages, approvals, status, thread, next, defaults } = state;
    const busy = status === "working" || status === "waiting";
    const route = currentRoute(state);
    const asked = approvals[0];
    return {
      messages,
      steps: messages.slice(messages.findLastIndex((m) => m.role === "user") + 1).flatMap((m) => m.steps ?? []),
      changes: messages.findLast((m) => m.changes)?.changes ?? [],
      status: state.connected ? status : "connecting",
      announcement: status === "waiting" ? "Waiting for your answer" : status === "working" ? "Working" : "Ready",
      busy,
      approvals,
      // Tied to the question on screen, so a late click can never answer the one after it.
      answer: (choice) => asked && client.answer(asked.id, choice),
      allowWith: (input) => asked && client.answer(asked.id, "once", input),
      send: client.send,
      maxAgents: defaults?.maxAgents ?? 1,
      stop: client.stop,
      error: state.error,
      project: state.project,
      thread,
      routing: routingOf(client, state),
      download: () => downloadMarkdown(state.messages),
      composer: {
        value: state.draft,
        onValueChange: client.setDraft,
        onSubmit: (text) => void client.send(text),
        onStop: client.stop,
        busy,
        activeProvider: route.provider,
        activeModel: route.model,
        ...(state.models?.speech ? { onTranscribe: client.transcribe, ...(state.models.speech.missing ? { voiceSetup: VOICE_SETUP[state.models.speech.missing] } : {}) } : {}),
        ...(state.project === null
          ? {}
          : {
              permissionMode: thread?.permissionMode ?? next.permissionMode ?? defaults?.permissionMode ?? "ask",
              // With one mode to choose from there is nothing to choose.
              ...(defaults && defaults.maxPermissionMode !== "ask"
                ? { maxPermissionMode: defaults.maxPermissionMode, onPermissionModeChange: client.setPermissionMode }
                : {}),
            }),
      },
    };
  }, [client, state]);
}

export interface ModelRoute {
  provider: ProviderId;
  model: string;
  effort?: string;
}

export interface Models {
  /** What each provider offers right now. Empty until the first answer. */
  providers: ProviderStatus[];
  /** Who answers the next message. The model is empty until the lists have arrived. */
  value: ModelRoute;
  /** Choosing another provider hands the thread over with the next message. */
  onValueChange: (route: ModelRoute) => void;
  onRefresh: () => void;
  refreshing: boolean;
}

const NO_PROVIDERS: ProviderStatus[] = [];

/** The live model lists and the choice for this thread. Spread onto the kit's ModelPicker. */
export function useModels(options: AgentHookOptions = {}): Models {
  const [client, state] = useClient(options);
  return useMemo(() => {
    const all = state.models?.providers ?? NO_PROVIDERS;
    const here = state.models?.local?.providers;
    const mode = routingOf(client, state)?.mode;
    return {
      providers: mode === "local_only" && here ? all.filter((p) => here.includes(p.id)).map((p) => ({ ...p, models: p.models.filter((m) => !m.remoteHost) })) : mode === "venice_only" ? all.filter((p) => p.id === "venice") : all,
      value: currentRoute(state),
      onValueChange: client.setRoute,
      onRefresh: () => void client.loadModels(true),
      refreshing: state.modelsLoading,
    };
  }, [client, state]);
}

const NEW_THREAD = "new";

export interface ThreadList {
  /** Newest first. A thread with nothing in it yet is listed as `new`. */
  items: ThreadRow[];
  /** The open thread's id. */
  value: string;
  onValueChange: (id: string) => void;
  onNewThread: () => void;
}

/** Every thread in the project. Spread onto the kit's ThreadSwitcher. */
export function useThreads(options: AgentHookOptions = {}): ThreadList {
  const [client, state] = useClient(options);
  return useMemo(() => {
    const { threads, thread } = state;
    const unsent: ThreadRow = {
      id: NEW_THREAD,
      title: "New thread",
      stateLabel: "",
      costLabel: "",
      lampMode: "off",
      provider: currentRoute(state).provider,
    };
    return {
      items: thread ? threads : [unsent, ...threads],
      value: thread?.id ?? NEW_THREAD,
      onValueChange: (id) => client.openThread(id === NEW_THREAD ? null : id),
      onNewThread: () => client.openThread(null),
    };
  }, [client, state]);
}

export interface Grants {
  /** What was allowed for a whole branch. */
  grants: GrantRecord[];
  revoke: (id: string) => void;
}

/** Permissions that were remembered, so they can be taken back. */
export function useGrants(options: AgentHookOptions = {}): Grants {
  const [client, state] = useClient(options);
  useEffect(() => void client.loadGrants(), [client]);
  return { grants: state.grants, revoke: client.revokeGrant };
}
