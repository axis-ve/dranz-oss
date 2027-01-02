import crypto from "node:crypto";
import {
  assertProviderAllowed, createModelPin, type ModelPin, type ProviderId, type SwarmTask, type ThreadRecord,
} from "@dranz-oss/protocol";
import { inspectCheckout } from "@dranz-oss/handoff";
import { z } from "zod";
import { parseJsonWithSchema } from "./json-reply.js";
import { gaveNoAnswer } from "./reply-text.js";
import { howRunFailed } from "./run-outcome.js";
import type { SwarmHost, SwarmRunCallbacks, SwarmRunRequest, SwarmRunResult } from "./swarm.js";
import { endedSwarm, swarmBoard } from "./swarm-board.js";

/** One agent of a council. */
export interface CouncilMember {
  provider: ProviderId;
  /** Empty for one that can't answer. */
  model: string;
  effort?: string;
  /** What the result calls it. Without it, the adapter's own name. */
  label?: string;
  /** Why it can't answer now. It then only has a row that says so, and the result names it. */
  unavailable?: string;
}

/** A question for several agents, who answer on their own first and then look at each other's answers. */
export interface CouncilRunRequest {
  threadId: string;
  question: string;
  /** What the person wrote, tags and all. Without it, the question. */
  message?: string;
  members: CouncilMember[];
  artifactIds?: string[];
  /** How hard the thread's agent thinks when it writes the result, which only sums up. Without it, as hard as in the thread. */
  resultEffort?: string;
  snapshot?: SwarmRunRequest["snapshot"];
  /** Goes on with the council of this id, which was stopped or failed. Finished answers are kept, `question` and `members` are not read. */
  resume?: string;
  signal?: AbortSignal;
}

export type CouncilRunResult = Omit<SwarmRunResult, "results" | "alone">;

/** What a council can take, so no turn grows past what a model reads. */
const MAX_MEMBERS = 8;
const MAX_ANSWER_CHARS = 30_000;

const text = z.string().trim().min(1);
const letters = z.union([text, z.array(text)]).transform((who) => [who].flat());
const Verdict = z.object({
  agree: z.array(text).default([]),
  disagree: z.array(z.object({ point: text, sides: z.array(z.object({ who: letters, says: text })).default([]) })).default([]),
  only: z.array(z.object({ who: letters, says: text })).default([]),
});

const listed = (names: string[]): string => new Intl.ListFormat("en", { type: "conjunction" }).format(names);
const letterOf = (index: number): string => String.fromCharCode(65 + index);
const clipped = (answer: string): string => (answer.length > MAX_ANSWER_CHARS ? `${answer.slice(0, MAX_ANSWER_CHARS)}\n[…]` : answer);

/** Puts the names where a model wrote "Answer B" or "Answers A and C", as it only knew the letters. */
function withNames(said: string, names: ReadonlyMap<string, string>): string {
  const named = (part: string) => part.replace(/\b[A-H]\b/g, (letter) => names.get(letter) ?? letter);
  return said
    .replace(/\b(?:[Aa]nswer|[Aa]gent)s?\s+([A-H]\b(?:(?:\s*,\s*|\s*,?\s*(?:and|or|&)\s+)[A-H]\b)*)/g, (_all, marks: string) => named(marks))
    .replace(/(?<=\*\*)[A-H](?=:?\*\*)/g, named);
}

/** The result in its three parts, always in this order, so a person finds them in every council. */
function verdictText(raw: string, names: ReadonlyMap<string, string>): string {
  const verdict = parseJsonWithSchema(raw, Verdict as z.ZodType<z.infer<typeof Verdict>>);
  if (!verdict) return withNames(raw.trim(), names);
  const who = (marks: string[]) => listed(marks.flatMap((mark) => mark.toUpperCase().match(/\b[A-H]\b/g) ?? []).flatMap((letter) => names.get(letter) ?? []));
  const part = (title: string, lines: string[], none: string) => `**${title}**\n\n${lines.length > 0 ? lines.map((line) => `- ${withNames(line, names)}`).join("\n") : none}`;
  return [
    part("All agree", verdict.agree, "Nothing."),
    part("They disagree", verdict.disagree.map(({ point, sides }) => [point, ...sides.map(({ who: marks, says }) => `  - **${who(marks) || "One"}:** ${says}`)].join("\n")), "Nowhere."),
    part("Only some said", verdict.only.map(({ who: marks, says }) => `**${who(marks) || "One"}:** ${says}`), "Nothing."),
  ].join("\n\n");
}

/**
 * Asks several agents the same question side by side, has each look at the others' answers once, and lets the thread's own
 * agent write what came of it. They work in the project folder itself, so they see what is not committed yet, and can only read.
 */
export async function runCouncilOrchestration(host: SwarmHost, req: CouncilRunRequest, callbacks: SwarmRunCallbacks = {}): Promise<CouncilRunResult> {
  const saved = host.store.getThread(req.threadId);
  if (!saved) throw new Error(`Thread not found: ${req.threadId}`);
  const { provider, model, effort, ...limits } = req.snapshot ?? {};
  const thread: ThreadRecord = {
    ...saved, ...limits, activeProvider: provider ?? saved.activeProvider, activeModel: model ?? saved.activeModel,
    activeEffort: (effort === undefined ? saved.activeEffort : effort) ?? undefined,
  };
  const project = host.store.getProject(thread.projectId);
  if (!project) throw new Error(`Project not found: ${thread.projectId}`);
  const folder = host.workingFolder(thread, project);

  const earlier = req.resume ? endedSwarm(host.store, thread.id, req.resume) : undefined;
  const members: CouncilMember[] = earlier?.tasks.map((task) => ({ provider: task.provider, model: task.model, label: task.title })) ?? req.members;
  if (members.length > MAX_MEMBERS) throw new Error(`A council has at most ${MAX_MEMBERS} agents.`);
  if (new Set(members.map((member) => member.provider)).size < members.length) throw new Error("Each agent can be in a council once.");
  const ready = members.filter((member) => member.model && !member.unavailable);
  if (ready.length < 2) throw new Error("A council needs at least two agents that are ready.");
  for (const one of [...ready, { provider: thread.activeProvider, model: thread.activeModel }]) assertProviderAllowed(thread.privacyTier, one.provider, host.registry.privacyContextFor(one.provider, one.model));

  const question = earlier?.goal ?? req.question;
  const swarmId = earlier?.swarmId ?? `co_${crypto.randomUUID().slice(0, 8)}`;
  const board = swarmBoard({ swarmId, threadId: thread.id, goal: question, kind: "council", maxWorkers: members.length }, callbacks.onSwarmUpdate);
  const { tasks, emit } = board;
  if (earlier) board.spend("earlier", false)({ inputTokens: earlier.tokens, outputTokens: 0, estimatedCostUsd: earlier.costUsd, estimatedSavingsUsd: 0 });
  members.forEach((member, i) => {
    const before = earlier?.tasks[i];
    const unready = !member.model || member.unavailable;
    tasks.push(before?.summary ? { ...before, state: "done", error: undefined, startedAt: undefined, activity: [] } : {
      id: `member_${i + 1}`, title: member.label ?? host.registry.get(member.provider)?.label ?? member.provider, provider: member.provider, model: member.model,
      state: unready ? "failed" : "waiting", activity: [], activityMs: 1_000, ...(unready ? { error: member.unavailable ?? before?.error ?? "Not ready." } : {}),
    });
  });
  board.phase = "working";

  const pinOf = (task: SwarmTask) => { const { provider: by, model: name, effort: much } = members[tasks.indexOf(task)]!; return createModelPin(by, name, much); };
  const ownPin = createModelPin(thread.activeProvider, thread.activeModel, req.resultEffort ?? thread.activeEffort);
  const logEvent = (type: "swarm_started" | "swarm_completed" | "swarm_failed" | "assistant_message", payload: Record<string, unknown>) =>
    host.store.appendEvent({ threadId: thread.id, type, provider: thread.activeProvider, model: thread.activeModel, payload: { swarmId, ...payload } });
  if (!earlier) host.store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: req.message ?? question, artifactIds: req.artifactIds ?? [], swarmId } });
  logEvent("swarm_started", { goal: question, kind: "council", maxWorkers: members.length });
  emit();

  const stopped = () => Boolean(req.signal?.aborted);
  const branch = (await inspectCheckout(folder, 0)).branch || "workspace";
  /** A turn that only writes. It can't run anything, see `runToolless`. */
  const write = (pin: ModelPin, turn: { prompt: string; maxTokens: number }, on: Parameters<SwarmHost["runToolless"]>[2]) =>
    host.runToolless(host.registry.require(pin.provider), {
      threadId: thread.id, projectId: project.id, projectPath: folder, policyRoot: project.path, branch, pin, permissionMode: "ask",
      privacyTier: thread.privacyTier, signal: req.signal, systemPrompt: "You review work with other agents. Write in the language of the question. Be brief and concrete.", ...turn,
    }, on);
  const end = (phase: "done" | "failed" | "stopped", said = "", note?: string): CouncilRunResult => {
    for (const task of tasks) if (task.state === "waiting" || task.state === "working") task.state = task.summary ? "done" : "stopped";
    board.phase = phase;
    board.note = note;
    emit();
    const totals = board.totals();
    logEvent(phase === "done" ? "swarm_completed" : "swarm_failed", { goal: question, kind: "council", aborted: phase === "stopped", ...totals, snapshot: board.snapshot() });
    if (said) logEvent("assistant_message", { text: said, ...totals });
    return { snapshot: board.snapshot(), synthesisText: said, ...totals };
  };

  /** What one member does in its turn, put on its row. */
  const turnOf = async (task: SwarmTask, work: (watched: ReturnType<typeof board.watch>) => Promise<void>, failed: (why: string) => void) => {
    Object.assign(task, { state: "working", step: undefined, startedAt: task.startedAt ?? new Date().toISOString() });
    emit();
    try {
      await work(board.watch(task, folder));
      task.state = "done";
    } catch (err) {
      const byPerson = howRunFailed(err, req.signal).result === "stopped";
      task.state = task.summary ? "done" : byPerson ? "stopped" : "failed";
      if (!byPerson) failed(err instanceof Error ? err.message : String(err));
    }
    task.durationMs = Date.now() - Date.parse(task.startedAt!);
    emit();
  };

  // First: each on its own, at the same time.
  await Promise.all(tasks.map((task) => task.state !== "waiting" ? undefined : turnOf(task, async (watched) => {
    // Some agents end their turn at the first thing that is refused, with only what they said before it. That is no answer.
    let cutShort = false;
    const on: typeof watched = {
      ...watched,
      onDelta: (words) => { if (words.trim()) cutShort = false; watched.onDelta?.(words); },
      onToolResult: (info) => { cutShort = Boolean(info.refusedBy); watched.onToolResult?.(info); },
    };
    const answer = async (again: boolean) => (await host.delegate({
      threadId: thread.id, projectId: project.id, swarmId, readOnly: true, sourceProvider: thread.activeProvider, sourceModel: thread.activeModel,
      target: pinOf(task), privacyTier: thread.privacyTier, signal: req.signal, artifactIds: req.artifactIds,
      goal: [
        question, "",
        "Several agents answer this, each on its own. Look at the files you need, also at changes that are not committed yet.",
        "You can only read here. Edits and anything that changes something are refused, and nobody is there to ask. Say what you would change instead.",
        again
          ? "You tried this before, and it ended without an answer because a command was refused. Run no commands now. Read the files with your own tools and answer."
          : "Read with your own tools, or with one plain command at a time such as `git diff`: nothing chained, no echo, no scripts. If something is refused, go on without it.",
        "Answer in at most 300 words. Lead with what matters most, and name the file and line for what you found.",
      ].join("\n"),
    }, on)).result;
    let result = await answer(false);
    if (cutShort || gaveNoAnswer(result)) { cutShort = false; result = await answer(true); }
    if (cutShort || gaveNoAnswer(result)) throw new Error("It gave no answer.");
    Object.assign(task, { summary: result.text.trim(), model: result.model || task.model });
  }, (why) => { task.error = why; })));
  if (stopped()) return end("stopped");

  const answered = tasks.filter((task) => task.summary);
  if (answered.length < 2) return end("failed", "", answered.length === 1 ? `Only ${answered[0]!.title} answered, so there is nothing to compare.` : "Nobody answered.");
  const names = new Map(answered.map((task, i) => [letterOf(i), task.title]));
  const answers = (own?: SwarmTask) => answered.map((task, i) => `## Answer ${letterOf(i)}${task === own ? " (yours)" : ""}\n\n${clipped(task.summary!)}`).join("\n\n");

  // Then each looks at the others' once. Who wrote what stays out of it, so nobody agrees with a name.
  if (!earlier || answered.some((task) => !task.reply)) {
    for (const task of answered) { delete task.reply; delete task.error; }
    await Promise.all(answered.map((task) => turnOf(task, async (watched) => {
      const before = task.tokens ?? 0;
      const spend = board.spend(`${task.id} reply`);
      const second = await write(pinOf(task), {
        prompt: [
          "You and other agents have answered this question on your own. Read the other answers and say where you stand now.",
          "Say which of their points you accept, also those you had missed, and which you dispute and why. Take back what you got wrong yourself. Call the answers by their letters, always written as \"Answer B\", whatever the language.",
          "At most 120 words. Keep to the question: how long or well written an answer is does not matter. Work only with what is written here, and don't repeat your own answer.",
          "", `# Question\n\n${question}`, "", answers(task),
        ].join("\n"),
        maxTokens: 1_500,
      }, { ...watched, onSpent: (usage) => { task.tokens = before + usage.inputTokens + usage.outputTokens; spend(usage); } });
      if (gaveNoAnswer(second)) throw new Error("It said nothing.");
      task.reply = withNames(second.text.trim(), names);
    }, (why) => { task.error = `It did not look at the other answers: ${why}`; })));
    if (stopped()) return end("stopped");
  }

  board.phase = "joining";
  emit();
  const missing = tasks.filter((task) => !task.summary).map((task) => `${task.title} is missing: ${(task.error ?? "it did not answer").split("\n")[0]!.replace(/[.\s]+$/, "").replace(/^[A-Z](?=[a-z ])/, (first) => first.toLowerCase())}.`);
  const letterAt = (task: SwarmTask) => letterOf(answered.indexOf(task));
  try {
    const verdict = await write(ownPin, {
      prompt: [
        "Several agents have answered a question and then read each other's answers. Write down what came of it. Judge by what they say, and do not add a view of your own.",
        'Respond with ONLY strict JSON: {"agree":["string"],"disagree":[{"point":"string","sides":[{"who":["A"],"says":"string"}]}],"only":[{"who":["B"],"says":"string"}]}',
        `"agree" is what all ${answered.length} hold after reading each other. "disagree" is only where one contradicts another: both sides say something about the same point, and it does not fit together. Not mentioning a point is no side. "only" is what some said and nobody disputed, with all who said it. Every point is in one list only, and nothing that matters is left out.`,
        "Only what answers the question. Leave out what they say about each other's answers as texts, and how they worked. What all of them took back is no point any more.",
        "One sentence or two for each point, with the file and line where they name one. The letters stand only in \"who\": never write one in a sentence.",
        "", `# Question\n\n${question}`, "", answers(), "",
        ...answered.flatMap((task) => (task.reply ? [`## What ${letterAt(task)} says after reading the others\n\n${clipped(lettered(task.reply, names))}`, ""] : [])),
      ].join("\n"),
      maxTokens: 4_000,
    }, { onSpent: board.spend("result") });
    if (stopped()) return end("stopped");
    if (gaveNoAnswer(verdict)) throw new Error("It gave no answer.");
    return end("done", [verdictText(verdict.text, names), ...missing].join("\n\n"));
  } catch (err) {
    if (stopped()) return end("stopped");
    return end("failed", "", `The answers are here, but the result could not be written: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The letters again, for a model that must not know who is who. */
function lettered(said: string, names: ReadonlyMap<string, string>): string {
  return [...names].reduce((all, [letter, name]) => all.replaceAll(name, `Answer ${letter}`), said);
}
