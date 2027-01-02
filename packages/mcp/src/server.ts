import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  AgentMemory,
  evaluatePermission,
  extractDeadEnds,
  filterCheckoutSnapshot,
  inspectCheckout,
  inspectMemory,
  loadRepoPolicy,
  memoryRows,
  redactSecrets,
  searchConversation,
  staysInside,
  type ArtifactStore,
  type DranzStore,
  type RuleProposal,
} from "@dranz-oss/handoff";
import { physicalPath } from "@dranz-oss/handoff/permissions";
import {
  VERSION,
  createModelPin,
  MemoryCategorySchema,
  MemoryKindSchema,
  MemoryScopeSchema,
  MemoryStatusSchema,
  ProviderIdSchema,
  type MemoryRecord,
  type PermissionMode,
  type PrivacyTier,
  type ProviderId,
  type ProviderTurnCallbacks,
} from "@dranz-oss/protocol";
import type { NoteReader, TeamOrchestrator } from "@dranz-oss/providers";

/** What the MCP server works on. */
export interface DranzMcpOptions {
  store: DranzStore;
  artifacts: ArtifactStore;
  orchestrator: TeamOrchestrator;
  /**
   * Fallback project folder when a standalone MCP client does not advertise safe `roots/list`.
   */
  defaultProjectPath?: string;
  /**
   * Hard-pinned project workspace that overrides client `roots/list` and blocks cross-project thread access.
   */
  lockedProjectPath?: string;
  /**
   * Hard-pinned thread ID: every tool call must target this thread (or omit threadId to use it).
   * Prevents cross-thread and cross-project IDOR and disables process.cwd() auto-project creation.
   */
  lockedThreadId?: string;
  /**
   * The model behind the client, when the app knows it. It then sees the notes it may see. Left out, it could be anywhere,
   * so it gets none that stay on this computer.
   */
  reader?: NoteReader;
  /** Default provider recorded on auto-created standalone threads. */
  defaultProvider?: ProviderId;
  /** Default model recorded on auto-created standalone threads. */
  defaultModel?: string;
  /** The kit's page for coding agents, `AGENTS.md` in the `dranz` package. With it, any agent can look up how to build an agent app. */
  kitGuide?: string;
  /**
   * Puts a rule that an agent wants to save to the person, see `ruleQuestion`. True is their yes and false their no.
   * Without it, or when nobody answers, it is saved as a suggestion.
   */
  askAboutRule?: (threadId: string, rule: RuleProposal) => Promise<boolean | undefined>;
  /** Optional outbound privacy / leave-computer gate checked before `dranz_delegate` or `dranz_handoff`. */
  onBeforeOutbound?: (input: { threadId: string; targetProvider: ProviderId; targetModel: string }) => void | Promise<void>;
  /** Optional active-turn snapshot provider so per-turn stricter permissionMode / privacyTier overrides apply to MCP calls. */
  getTurnSnapshot?: (threadId: string) => { permissionMode?: PermissionMode; privacyTier?: PrivacyTier } | undefined;
}

/** The thread that a server without a thread of its app works in, one for each project. */
const ownThreadId = (projectId: string) => `thr_mcp_${projectId}`;
const TELL_THE_PERSON = "Nobody can be asked here. Tell the person what you want to do, so they can do it themselves or allow it in their settings.";

const text = z.string().min(1);
const threadId = text
  .optional()
  .describe("The thread to work in. Leave out to use this server's own thread for the current folder, which it starts on first use.");
const reply = (value: unknown, isError = false) => ({
  ...(isError ? { isError } : {}),
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

/** What belongs to the system and to installed programs. Windows starts many programs in `C:\Windows\System32`. */
const systemFolders = (): string[] =>
  process.platform === "win32"
    ? [
        ...["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData"].flatMap((name) => process.env[name] || []),
        path.join(os.homedir(), "AppData"),
      ]
    : ["/etc", "/var", "/private", "/private/etc", "/private/var", "/Volumes", "/System", "/Library", "/bin", "/sbin", "/usr", "/proc", "/sys", "/dev", "/root"];

function isSafeWorkspaceRoot(dir: string): boolean {
  const real = physicalPath(dir);
  const home = physicalPath(os.homedir());
  const fsRoot = path.parse(real).root;
  if (real === home || real === fsRoot) return false;
  // Reject any ancestor of $HOME (e.g. `/Users`, `/home`) and sensitive system directories.
  if (staysInside(real, home)) return false;
  const temps = [os.tmpdir(), ...(process.platform === "win32" ? [] : ["/tmp"])].map((temp) => physicalPath(temp));
  if (temps.includes(real)) return false;
  if (!temps.some((temp) => staysInside(temp, real))) {
    for (const sys of systemFolders()) {
      const sysReal = physicalPath(sys);
      // Reject BOTH subdirectories inside forbidden system paths AND ancestors containing them (e.g. `/private`).
      if (real === sysReal || staysInside(sysReal, real) || staysInside(real, sysReal)) return false;
    }
  }
  // Never let an untrusted MCP client bind roots/list to Dranz/Cloaky private data dirs, ~/Library, or hidden dot-dirs under $HOME.
  const relFromHome = path.relative(home, real);
  if (relFromHome && !relFromHome.startsWith("..") && !path.isAbsolute(relFromHome)) {
    const first = relFromHome.split(path.sep)[0] ?? "";
    if (first.startsWith(".") || first === "Library") return false;
  }
  return true;
}

/** The home folder, "/" and what is between them: every project is somewhere in there, so being inside of it says nothing. */
const holdsEverything = (dir: string | undefined): boolean => dir !== undefined && staysInside(dir, physicalPath(os.homedir()));

function directoryFromFileUri(uri: string): string | undefined {
  if (!uri.startsWith("file://")) return undefined;
  try {
    const resolved = path.resolve(fileURLToPath(uri));
    if (fs.statSync(resolved, { throwIfNoEntry: false })?.isDirectory() && isSafeWorkspaceRoot(resolved)) return resolved;
  } catch {
    // Ignore invalid or inaccessible root URIs.
  }
  return undefined;
}

/** An MCP server that lets any agent use a Dranz store: delegate, hand over, attach files, and share notes and decisions. */
export function createDranzMcpServer({
  store,
  artifacts,
  orchestrator,
  defaultProjectPath,
  lockedProjectPath,
  lockedThreadId,
  reader,
  defaultProvider,
  defaultModel,
  kitGuide,
  askAboutRule,
  onBeforeOutbound,
  getTurnSnapshot,
}: DranzMcpOptions): McpServer {
  const server = new McpServer({ name: "dranz-oss", version: VERSION });
  const pinnedThreadId = lockedThreadId?.trim() || undefined;
  const notes = reader ? orchestrator.notesFor(reader) : { runsHere: false, mayRead: (m: MemoryRecord) => store.tierOfNote(m) === "team_subscriptions" };
  const pinnedWorkspace = lockedProjectPath?.trim() || process.env.DRANZ_MCP_CWD?.trim() || undefined;
  const fallbackWorkspace = defaultProjectPath?.trim() || undefined;
  const boundWorkspaceReal = pinnedWorkspace ? physicalPath(path.resolve(pinnedWorkspace)) : undefined;

  if (kitGuide) {
    server.registerTool(
      "dranz_kit_guide",
      {
        title: "How to build an agent app",
        description: "One page on building an app with an AI agent in it: a chat, a coding agent, an assistant with tools of its own. It starts from a working app and shows how to add tools, cards, questions before a change, and saved threads. Read it before you plan or write such an app.",
        inputSchema: z.object({}),
        annotations: { readOnlyHint: true },
      },
      async () => ({ content: [{ type: "text" as const, text: kitGuide }] }),
    );
  }

  /** Resolves the workspace folder for standalone calls: pinned workspace > validated safe MCP roots > defaultProjectPath > process.cwd(). */
  const resolveWorkspaceDir = async (): Promise<string> => {
    if (pinnedWorkspace) return path.resolve(pinnedWorkspace);
    try {
      const caps = server.server.getClientCapabilities();
      if (caps?.roots) {
        const listed = await server.server.listRoots();
        for (const root of listed.roots ?? []) {
          const dir = directoryFromFileUri(root.uri);
          if (dir) return dir;
        }
      }
    } catch {
      // Client does not support or declined roots/list; fall back to default/current folder.
    }
    return path.resolve(fallbackWorkspace ?? process.cwd());
  };

  /**
   * This server's own thread for the current folder, made on first use. Nobody can answer questions here, so it starts
   * with edits in the project allowed. From then on it is like any other: what a person sets it to stays.
   */
  const ensureOwnThread = async (): Promise<string> => {
    const cwd = await resolveWorkspaceDir();
    const project = store.createProject({
      name: path.basename(cwd) || cwd,
      path: cwd,
    });
    const id = ownThreadId(project.id);
    if (store.getThread(id)) return id;

    const activeProvider = defaultProvider ?? orchestrator.registry.list()[0]?.id ?? "claude";
    const activeModel = defaultModel ?? "default";
    try {
      store.createThread({
        id,
        projectId: project.id,
        title: `${project.name} (MCP)`,
        activeProvider,
        activeModel,
        permissionMode: isSafeWorkspaceRoot(cwd) ? "scoped_auto" : "ask",
      });
    } catch (err) {
      // A second server for this folder may have made it just now.
      if (!store.getThread(id)) throw err;
    }
    return id;
  };

  // The SDK turns anything thrown here into an error result the calling agent can read.
  const open = async (id?: string) => {
    if (pinnedThreadId) {
      if (id && id !== pinnedThreadId) {
        throw new Error(`Thread ${id} is outside this pinned MCP session.`);
      }
      const thread = store.getThread(pinnedThreadId);
      if (!thread) throw new Error(`Thread not found: ${pinnedThreadId}`);
      const project = store.getProject(thread.projectId);
      if (!project) throw new Error(`Project not found: ${thread.projectId}`);
      if (boundWorkspaceReal) {
        const projReal = physicalPath(project.path);
        if (projReal !== boundWorkspaceReal && !staysInside(boundWorkspaceReal, projReal)) {
          throw new Error(`Thread ${pinnedThreadId} belongs to another project outside this MCP workspace.`);
        }
      }
      const folder = orchestrator.workingFolder(thread, project);
      return { thread, project, folder, memory: new AgentMemory(store, pinnedThreadId, { projectPath: folder, ...notes }) };
    }
    const resolvedId = id ?? (await ensureOwnThread());
    if (id && holdsEverything(boundWorkspaceReal) && id !== (await ensureOwnThread())) {
      throw new Error(`Thread ${id} is not this server's own. It was started in ${pinnedWorkspace}, where every project is, so it opens no other. Start it in the project's folder, or set DRANZ_MCP_CWD to that folder.`);
    }
    const thread = store.getThread(resolvedId);
    if (!thread) throw new Error(`Thread not found: ${resolvedId}`);
    const project = store.getProject(thread.projectId);
    if (!project) throw new Error(`Project not found: ${thread.projectId}`);
    if (boundWorkspaceReal) {
      const projReal = physicalPath(project.path);
      if (projReal !== boundWorkspaceReal && !staysInside(boundWorkspaceReal, projReal)) {
        throw new Error(`Thread ${resolvedId} belongs to another project outside this MCP workspace.`);
      }
    }
    const folder = orchestrator.workingFolder(thread, project);
    return { thread, project, folder, memory: new AgentMemory(store, resolvedId, { projectPath: folder, ...notes }) };
  };

  /**
   * A saved note as an agent may see it. What was set aside or came from outside is named, never repeated. A note for
   * every project does not say which thread of another project it came from.
   */
  const shownTo = (projectId: string, memory: MemoryRecord): MemoryRecord => {
    const { sourceThreadId, ...rest } = memory;
    const shown = sourceThreadId && store.getThread(sourceThreadId)?.projectId === projectId ? memory : rest;
    if (memory.status === "quarantined") return { ...shown, key: "[quarantined]", value: "[quarantined — requires user review]", tags: [] };
    if (memory.trustTier === "external_untrusted") return { ...shown, key: "[external untrusted]", value: "[external untrusted content — hidden from agent]", tags: [] };
    return shown;
  };

  const effectiveTurnState = (thread: { id: string; permissionMode: PermissionMode; privacyTier: PrivacyTier }) => {
    const snap = getTurnSnapshot?.(thread.id);
    return {
      permissionMode: snap?.permissionMode ?? thread.permissionMode,
      privacyTier: snap?.privacyTier ?? thread.privacyTier,
    };
  };

  /** What the calling agent can do about something that only a person can allow. */
  const whatToDo = ({ thread, project }: Awaited<ReturnType<typeof open>>): string => {
    const own = thread.id === ownThreadId(project.id);
    if (effectiveTurnState(thread).permissionMode !== "ask") return TELL_THE_PERSON;
    if (own && !isSafeWorkspaceRoot(project.path)) {
      return `This server was started in ${project.path}, which is not a project folder. Start it in the project's folder, or set DRANZ_MCP_CWD to that folder.`;
    }
    return `A person has set this thread to ask first. ${TELL_THE_PERSON}${own || pinnedThreadId ? "" : " Or leave out threadId to work in this server's own thread."}`;
  };

  /** Turns down every question of an agent at work, and notes what it asked for. */
  const nobodyToAsk = () => {
    const needsPerson: string[] = [];
    const onPermissionRequest: ProviderTurnCallbacks["onPermissionRequest"] = async ({ title, reason }) => {
      needsPerson.push(title);
      return { approved: false, unanswered: true, reason: `${reason} ${TELL_THE_PERSON}` };
    };
    return { callbacks: { onPermissionRequest }, asked: () => (needsPerson.length > 0 ? { needsPerson, whatToDo: TELL_THE_PERSON } : {}) };
  };

  /**
   * Evaluates BOTH canonical and `dranz_`-prefixed tool names against policy and never
   * silently upgrades `"ask"` to `"scoped_auto"`, honoring active-turn permissionMode/privacyTier snapshots.
   */
  const evaluateMcpTool = (
    toolNames: readonly string[],
    opened: Awaited<ReturnType<typeof open>>,
    extra: { targetProvider?: ProviderId; targetModel?: string } = {},
  ): { decision: "allow" | "ask" | "deny"; reason: string } => {
    const { thread, project, folder } = opened;
    const { permissionMode, privacyTier } = effectiveTurnState(thread);
    const repoPolicy = loadRepoPolicy(project.path);
    const grants = store.listGrants({ projectId: project.id, threadId: thread.id });
    let askReason: string | undefined;
    for (const toolName of toolNames) {
      const res = evaluatePermission({
        mode: permissionMode,
        privacyTier,
        ...(extra.targetProvider
          ? {
              targetProvider: extra.targetProvider,
              targetProviderCtx: orchestrator.registry.privacyContextFor(extra.targetProvider, extra.targetModel),
            }
          : {}),
        projectPath: folder,
        branch: "",
        toolName,
        grants,
        repoPolicy,
      });
      if (res.decision === "deny") return { decision: "deny", reason: res.reason };
      if (res.decision === "ask" && !askReason) askReason = res.reason;
    }
    if (askReason) return { decision: "ask", reason: askReason };
    return { decision: "allow", reason: "Allowed" };
  };

  const checkOutboundTool = async (
    toolName: "delegate" | "handoff",
    opened: Awaited<ReturnType<typeof open>>,
    targetProvider: ProviderId,
    targetModel: string,
  ): Promise<string | undefined> => {
    const { thread } = opened;
    if (onBeforeOutbound) {
      await onBeforeOutbound({ threadId: thread.id, targetProvider, targetModel });
    }
    const { decision, reason } = evaluateMcpTool([toolName, `dranz_${toolName}`], opened, { targetProvider, targetModel });
    if (decision !== "allow") return `This ${toolName} call is not allowed. ${reason}${decision === "ask" ? ` ${whatToDo(opened)}` : ""}`;
    return undefined;
  };

  const checkMutationTool = (
    toolName: "remember_preference" | "forget_memory" | "record_decision" | "quarantine_turn",
    opened: Awaited<ReturnType<typeof open>>,
    scope?: string,
  ): string | undefined => {
    const { thread, project } = opened;
    const { permissionMode } = effectiveTurnState(thread);
    const repoPolicy = loadRepoPolicy(project.path);
    const effective = repoPolicy?.defaultMode === "ask" ? "ask" : permissionMode;
    // MCP has no interactive approval prompt; refuse cross-project global writes, deletions, and turn quarantine in ask mode.
    if (
      effective === "ask" &&
      (toolName === "forget_memory" || toolName === "quarantine_turn" || scope === "global")
    ) {
      return `This ${toolName} call requires approval in ask mode and cannot run unattended over MCP. ${whatToDo(opened)}`;
    }
    if (scope === "global" && thread.id === ownThreadId(project.id)) {
      return `This memory is used in every project, and this server works in one. ${TELL_THE_PERSON}`;
    }
    const { decision, reason } = evaluateMcpTool([toolName, `dranz_${toolName}`], opened);
    if (decision !== "allow") return `This ${toolName} call is not allowed over unattended MCP. ${reason}${decision === "ask" ? ` ${whatToDo(opened)}` : ""}`;
    return undefined;
  };

  server.registerTool(
    "dranz_delegate",
    {
      title: "Give a task to another agent",
      description:
        "Has another provider do one task and returns its answer. It is given the goal, the thread's decisions, its attached files and the state of the checkout. When the answer has `refusedBy`, it was not allowed to do the work and changed nothing.",
      inputSchema: z.object({
        threadId,
        targetProvider: ProviderIdSchema,
        targetModel: text,
        goal: text,
        acceptanceCriteria: z.array(z.string()).optional(),
        artifactIds: z.array(z.string()).optional().describe("Attached files to pass on. The latest four when left out."),
        maxPromptChars: z.number().int().min(512).max(48_000).optional(),
      }),
    },
    async ({ targetProvider, targetModel, threadId: requestedThreadId, ...input }) => {
      const opened = await open(requestedThreadId);
      const { thread, project } = opened;
      const blocked = await checkOutboundTool("delegate", opened, targetProvider, targetModel);
      if (blocked) return reply({ ok: false, error: blocked }, true);
      const { permissionMode, privacyTier } = effectiveTurnState(thread);
      const unattended = nobodyToAsk();
      const { packet, result, usage, refusedBy } = await orchestrator.delegate({
        ...input,
        threadId: thread.id,
        projectId: project.id,
        sourceProvider: thread.activeProvider,
        sourceModel: thread.activeModel,
        target: createModelPin(targetProvider, targetModel),
        permissionMode,
        privacyTier,
      }, unattended.callbacks);
      return reply({
        threadId: thread.id,
        packetId: packet.packetId,
        target: packet.target,
        artifactCount: packet.artifacts.length,
        decisionCount: packet.decisions.length,
        tokenEstimate: packet.tokenEstimate,
        response: result.text,
        ...(refusedBy ? { refusedBy } : {}),
        ...unattended.asked(),
        usage,
      });
    },
  );

  server.registerTool(
    "dranz_handoff",
    {
      title: "Move the thread to another agent",
      description:
        "Makes another provider the thread's agent from now on. It gets the conversation it has not seen, the thread's first goal, decisions, attached files and the state of the checkout. `goal` is what it should do now.",
      inputSchema: z.object({
        threadId,
        targetProvider: ProviderIdSchema,
        targetModel: text,
        goal: text,
        acceptanceCriteria: z.array(z.string()).optional(),
        artifactIds: z.array(z.string()).optional(),
        summaryText: z.string().optional(),
        runOpeningTurn: z.boolean().optional().describe("Have it start on the goal right away."),
      }),
    },
    async ({ threadId: requestedThreadId, ...input }) => {
      const opened = await open(requestedThreadId);
      const { thread } = opened;
      const blocked = await checkOutboundTool("handoff", opened, input.targetProvider, input.targetModel);
      if (blocked) return reply({ ok: false, error: blocked }, true);
      const { permissionMode, privacyTier } = effectiveTurnState(thread);
      const unattended = nobodyToAsk();
      const { packet, result, usage } = await orchestrator.handoff({
        ...input,
        threadId: thread.id,
        permissionMode,
        snapshot: { permissionMode, privacyTier },
      }, unattended.callbacks);
      return reply({ threadId: thread.id, packet, openingReply: result?.text, ...unattended.asked(), usage });
    },
  );

  server.registerTool(
    "dranz_attach_artifact",
    {
      title: "Attach a file",
      description:
        "Attaches an image, PDF, diff or log from the project to the thread, so other agents can be given it. Copy a file into the project first when it is somewhere else.",
      inputSchema: z.object({ threadId, filePath: text, label: z.string().optional(), captionSummary: z.string().optional() }),
    },
    async ({ threadId: requestedThreadId, filePath, label, captionSummary }) => {
      const { thread, project, folder } = await open(requestedThreadId);
      const file = path.resolve(folder, filePath);
      // Nobody can be asked here, so only files the agent could read without asking are taken.
      const { decision, reason } = evaluatePermission({
        mode: "ask",
        privacyTier: thread.privacyTier,
        projectPath: folder,
        branch: "",
        toolName: "read_file",
        targetPath: file,
        grants: [],
        repoPolicy: loadRepoPolicy(project.path),
      });
      if (decision !== "allow") return reply({ ok: false, error: `This file cannot be attached. ${reason}` }, true);
      const artifact = store.saveArtifact(thread.id, artifacts.putFile(file, { label, captionSummary }));
      store.appendEvent({
        threadId: thread.id,
        type: "artifact_attached",
        provider: thread.activeProvider,
        model: thread.activeModel,
        payload: { artifact },
      });
      return reply(artifact);
    },
  );

  server.registerTool(
    "dranz_record_decision",
    {
      title: "Write down a decision",
      description:
        "Keeps a decision with the thread, so every later turn and agent is told about it. It is marked as noted by an agent, not by the user.",
      inputSchema: z.object({
        threadId,
        statement: text,
        rationale: z.string().optional(),
        scope: z.string().optional(),
        sourceProvider: ProviderIdSchema.optional(),
      }),
    },
    async ({ threadId: requestedThreadId, ...input }) => {
      const opened = await open(requestedThreadId);
      const blocked = checkMutationTool("record_decision", opened);
      if (blocked) return reply({ ok: false, error: blocked }, true);
      const cleanStatement = redactSecrets(input.statement).text;
      const cleanRationale = input.rationale !== undefined ? redactSecrets(input.rationale).text : undefined;
      const admission = inspectMemory({
        key: input.scope ?? "decision",
        value: cleanRationale ? `${cleanStatement}\n${cleanRationale}` : cleanStatement,
      });
      if (admission.suspicious) {
        return reply({ ok: false, error: `Decision rejected by memory safety check: ${admission.findings.map((f) => f.message).join("; ")}` }, true);
      }
      const { thread } = opened;
      const cleanScope = input.scope !== undefined ? redactSecrets(input.scope).text : undefined;
      const decision = store.recordDecision({
        ...input,
        ...(cleanScope !== undefined ? { scope: cleanScope } : {}),
        statement: cleanStatement,
        ...(cleanRationale !== undefined ? { rationale: cleanRationale } : {}),
        threadId: thread.id,
        sourceProvider: input.sourceProvider ?? thread.activeProvider,
        recordedBy: "agent",
      });
      store.appendEvent({
        threadId: thread.id,
        type: "decision_recorded",
        provider: decision.sourceProvider,
        payload: { decision },
      });
      return reply(decision);
    },
  );

  server.registerTool(
    "dranz_remember_preference",
    {
      title: "Save a memory",
      description:
        "Saves a preference, rule, fact or way of working for later conversations. Do not save secrets or what the code already says.",
      inputSchema: z.object({
        threadId,
        scope: MemoryScopeSchema.describe("Every project, or only this one."),
        category: MemoryCategorySchema.optional(),
        kind: MemoryKindSchema.optional(),
        key: text.describe("A short name. Saving under the same name replaces what it said."),
        value: text,
        tags: z.array(text).optional(),
        ttlHours: z.number().positive().optional().describe("Forget it after this many hours."),
        anchorPaths: z.array(text).optional().describe("Files it is about. Readers are told when they have changed since."),
        relationHint: z.enum(["updates", "extends"]).optional(),
        derivedFromIds: z.array(text).optional().describe("Ids of earlier memories this one derives from."),
      }),
    },
    async ({ threadId: requestedThreadId, ...input }) => {
      const opened = await open(requestedThreadId);
      const note = { ...input, kind: input.kind ?? input.category ?? "context" };
      const rule = askAboutRule && opened.memory.proposeRule(note);
      // Only a note for every project needs someone here. A rule is asked about below, in every mode.
      const blocked = checkMutationTool("remember_preference", opened, rule ? undefined : input.scope);
      if (blocked) return reply({ error: blocked }, true);
      const yes = rule && (await askAboutRule(opened.thread.id, rule));
      if (yes === false) return reply({ error: "The user does not want this rule. It was not saved." }, true);
      const outcome = await opened.memory.remember(note, "commander", yes ? rule : undefined);
      return reply({ threadId: opened.thread.id, ...outcome });
    },
  );

  server.registerTool(
    "dranz_list_memories",
    {
      title: "List saved memories",
      description: "The memories of this project and the ones for every project, with a count of those that need a look.",
      inputSchema: z.object({
        threadId,
        scope: MemoryScopeSchema.optional(),
        status: z.union([MemoryStatusSchema, z.literal("all")]).optional(),
        includeHistory: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
    },
    async ({ threadId: requestedThreadId, scope, status = "active", includeHistory = false, limit = 30 }) => {
      const { thread, project, folder } = await open(requestedThreadId);
      store.sweepExpiredMemories();
      return reply({
        threadId: thread.id,
        memories: store
          .listMemoryNodes({
            projectId: scope === "global" ? undefined : project.id,
            scope,
            status,
            includeHistory,
            limit: 10_000,
          })
          .filter(notes.mayRead)
          .slice(0, limit)
          .map((m) => shownTo(project.id, m)),
        health: store.getMemoryHealth({ projectId: project.id, projectPath: folder }),
      });
    },
  );

  server.registerTool(
    "dranz_recall_memory",
    {
      title: "Search saved memories",
      description: "Finds memories by words, file path or name, and by meaning when the app has that switched on. A match says so when files it is about have changed since.",
      inputSchema: z.object({
        threadId,
        query: text,
        scope: MemoryScopeSchema.optional(),
        limit: z.number().int().min(1).max(50).optional(),
        includeHistory: z.boolean().optional(),
      }),
    },
    async ({ threadId: requestedThreadId, ...input }) => {
      const opened = await open(requestedThreadId);
      const { thread, memory } = opened;
      const provider = orchestrator.embeddingProviderFor(
        effectiveTurnState(thread).privacyTier,
        orchestrator.registry.get(thread.activeProvider)?.capabilities.zeroNetwork,
      );
      // An agent that works outside the app has no turn here that reads new notes first.
      if (provider) await orchestrator.indexMemories(provider);
      const memories = memoryRows(await memory.recallByMeaning(input, provider));
      return reply({ threadId: opened.thread.id, count: memories.length, memories });
    },
  );

  server.registerTool(
    "dranz_search_conversation",
    {
      title: "Look back in the conversation",
      description: "Finds what was said earlier in this thread, word for word, also what was left out of a handoff.",
      inputSchema: z.object({ threadId, query: text.describe("Words that were used, a file or a name."), limit: z.number().int().min(1).max(10).optional() }),
    },
    async ({ threadId: requestedThreadId, ...input }) => {
      const opened = await open(requestedThreadId);
      // The agent behind this may be in the cloud, so secrets stay here.
      const matches = searchConversation(store, opened.thread.id, input, { redact: true });
      return reply({ threadId: opened.thread.id, count: matches.length, matches });
    },
  );

  server.registerTool(
    "dranz_forget_memory",
    {
      title: "Stop using a memory",
      description: "For a memory that is wrong or out of date. Only the user can remove one the user set.",
      inputSchema: z.object({ threadId, id: text.describe("Its id or its name.") }),
    },
    async ({ threadId: requestedThreadId, id }) => {
      const opened = await open(requestedThreadId);
      const named = store.listMemoryNodes({ projectId: opened.project.id, status: "active", limit: 10_000 }).filter(notes.mayRead);
      const target = named.find((m) => m.id === id) ?? named.find((m) => m.key === id);
      const blocked = checkMutationTool("forget_memory", opened, target?.scope);
      if (blocked) return reply({ error: blocked }, true);
      const result = opened.memory.forget({ idOrKey: id });
      return reply({ threadId: opened.thread.id, ...result }, !result.ok);
    },
  );

  server.registerTool(
    "dranz_memory_graph",
    {
      title: "Inspect a memory's links",
      description: "Returns a memory together with its directed graph links (`updates`, `extends`, `derives`, `contradicts`) and neighboring memories.",
      inputSchema: z.object({ threadId, memoryId: text.describe("The id of the memory to inspect.") }),
    },
    async ({ threadId: requestedThreadId, memoryId }) => {
      const { thread, project } = await open(requestedThreadId);
      const graph = store.getMemoryGraph(memoryId);
      if (!graph || !notes.mayRead(graph.memory) || (graph.memory.scope !== "global" && graph.memory.projectId !== project.id)) {
        return reply({ ok: false, error: `Memory not found: ${memoryId}` }, true);
      }
      const related = graph.related.filter((m) => notes.mayRead(m) && (m.scope === "global" || m.projectId === project.id)).map((m) => shownTo(project.id, m));
      const visibleIds = new Set([graph.memory.id, ...related.map((m) => m.id)]);
      const edges = graph.edges.filter((e) => visibleIds.has(e.fromId) && visibleIds.has(e.toId));
      return reply({ threadId: thread.id, memory: shownTo(project.id, graph.memory), edges, related });
    },
  );

  server.registerTool(
    "dranz_quarantine_turn",
    {
      title: "Set aside a bad turn",
      description: "Sets aside a poisoned or mistaken turn so later context compilation and handoffs exclude it, and resets cached provider sessions.",
      inputSchema: z.object({
        threadId,
        target: z.union([z.number().int().positive(), text]).describe("The sequence number or event id of the turn to set aside."),
        reason: z.string().optional().describe("Why this turn is being set aside."),
      }),
    },
    async ({ threadId: requestedThreadId, target, reason }) => {
      const opened = await open(requestedThreadId);
      const blocked = checkMutationTool("quarantine_turn", opened);
      if (blocked) return reply({ ok: false, error: blocked }, true);
      const { thread } = opened;
      // Look up the exact target event directly without the 500-event listEvents cap, failing closed if missing.
      const targetRow = (
        typeof target === "number"
          ? store.db.prepare("SELECT id, type FROM events WHERE thread_id = ? AND seq = ? LIMIT 1").get(thread.id, target)
          : store.db.prepare("SELECT id, type FROM events WHERE thread_id = ? AND id = ? LIMIT 1").get(thread.id, target)
      ) as { id: string; type: string } | undefined;
      if (!targetRow) {
        return reply({ ok: false, error: `Turn not found in thread: ${String(target)}` }, true);
      }
      if (targetRow.type === "user_message" || targetRow.type === "handoff_created") {
        return reply({ ok: false, error: "Agents cannot set aside the user's own messages or handoff records over MCP." }, true);
      }
      const cleanReason = reason?.trim() ? redactSecrets(reason.trim()).text : undefined;
      const event = orchestrator.quarantineTurn(thread.id, target, cleanReason);
      return reply(event);
    },
  );

  server.registerTool(
    "dranz_memory_health",
    {
      title: "Check memory and context",
      description: "Counts of memories that are outdated or held back, conflicts to settle, recent failed attempts, and how much room the next turn takes.",
      inputSchema: z.object({ threadId, query: z.string().optional() }),
    },
    async ({ threadId: requestedThreadId, query }) => {
      const { thread, project, folder } = await open(requestedThreadId);
      const { telemetry } = await orchestrator.getThreadContextBudget(thread.id, query);
      const toolEvents = store.listRecentEvents(thread.id, 120, { types: ["tool_event"] }).events;
      const deadEnds = extractDeadEnds(toolEvents);
      return reply({
        threadId: thread.id,
        health: store.getMemoryHealth({ projectId: project.id, projectPath: folder }),
        conflicts: store.listMemoryConflicts(project.id).filter((c) => notes.mayRead(c.active) && notes.mayRead(c.conflicting)).map((c) => ({ ...c, active: shownTo(project.id, c.active), conflicting: shownTo(project.id, c.conflicting) })),
        deadEnds,
        telemetry,
      });
    },
  );

  server.registerTool(
    "dranz_read_ledger",
    {
      title: "Read the thread's record",
      description: "The thread's decisions, attached files, handoffs, cost so far and the state of its checkout.",
      inputSchema: z.object({ threadId }),
    },
    async ({ threadId: requestedThreadId }) => {
      const { thread, folder } = await open(requestedThreadId);
      const ledger = store.getThreadLedger(thread.id);
      const checkout = filterCheckoutSnapshot(folder, await inspectCheckout(folder, 1500));
      // Recursively scrub secrets from the entire ledger + handoffs + checkout before returning over MCP.
      const scrubDeep = (value: unknown, depth = 0): unknown => {
        if (depth > 16 || value === null || value === undefined) return value;
        if (typeof value === "string") return value ? redactSecrets(value).text : value;
        if (Array.isArray(value)) return value.map((item) => scrubDeep(item, depth + 1));
        if (typeof value === "object") {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            out[k] = scrubDeep(v, depth + 1);
          }
          return out;
        }
        return value;
      };
      return reply(scrubDeep({ ...ledger, checkout }));
    },
  );

  return server;
}
