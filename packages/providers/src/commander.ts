import { compileTurnContext } from "@dranz-oss/handoff/context";
import type { Decision, MemoryProfile, PromptRefinementResult, ProviderAdapter, ProviderTurnRequest } from "@dranz-oss/protocol";
import { z } from "zod";
import { runToollessTurn, shouldRedactForCloud } from "./prompt.js";
import { parseJsonWithSchema } from "./json-reply.js";

/** The instructions `TeamOrchestrator` gives an agent. The same on every turn of a thread. */
export function agentInstructions(input: { projectName: string; projectPath: string; otherProviders: string[]; extra?: string }): string {
  return [
    "You are working for the user in the project below. See the task through to the end.",
    [
      "- Change only what the task needs, and do not invent dependencies.",
      "- Check your work with the project's own tests, type check or build before you say it is done. Say plainly what you did not check.",
      "- When a way of doing something has failed, change it instead of trying the same again.",
      "- When you can save notes, save what the user tells you to keep in mind. Do not save secrets.",
    ].join("\n"),
    [
      `Project: ${input.projectName}`,
      `Folder: ${input.projectPath}`,
      ...(input.otherProviders.length > 0 ? [`Other agents the user has set up: ${input.otherProviders.join(", ")}`] : []),
    ].join("\n"),
    ...(input.extra ? [input.extra] : []),
  ].join("\n\n");
}

/** The prompt to rewrite, and which model rewrites it. */
export interface RefinePromptOptions extends Pick<ProviderTurnRequest, "pin" | "projectPath" | "policyRoot" | "branch" | "privacyTier" | "permissionMode" | "signal"> {
  adapter: ProviderAdapter;
  draft: string;
  intent?: string;
  decisions?: Decision[];
  memoryProfile?: MemoryProfile;
  /** Runs the turn. `TeamOrchestrator` gives one that also counts what it costs. */
  runTurn?: typeof runToollessTurn;
}

const Task = z.object({ title: z.string().trim().min(1).transform((s) => s.slice(0, 80)), brief: z.string().trim().min(1).transform((s) => s.slice(0, 500)) });
const Refinement = z.object({
  refined: z.string().trim().min(1).optional().catch(undefined),
  summary: z.string().trim().min(1).optional().catch(undefined),
  suggestedWorkers: z.coerce.number().transform((n) => Math.min(8, Math.max(1, Math.round(n)))).optional().catch(undefined),
  suggestedTasks: z.array(z.unknown()).catch([]).default([]),
});

/** Rewrites a rough request as a clear brief, with the parts it could be split into. */
export async function refinePromptWithProvider(opts: RefinePromptOptions): Promise<PromptRefinementResult> {
  const { adapter, pin, intent, decisions, memoryProfile, projectPath, policyRoot, branch, privacyTier, permissionMode, signal } = opts;
  const draft = opts.draft.trim();
  const redact = shouldRedactForCloud(adapter.capabilities);
  const context = compileTurnContext({
    instructions: "You rewrite a rough request as a clear brief for a coding agent. Answer with JSON only.",
    decisions,
    memory: memoryProfile,
    redactSecrets: redact,
  });
  const turn = await (opts.runTurn ?? runToollessTurn)(adapter, {
    threadId: "refine",
    projectId: "refine",
    projectPath,
    policyRoot,
    branch,
    pin,
    privacyTier,
    permissionMode,
    signal,
    systemPrompt: context.systemPrompt,
    turnContext: context.turnContext,
    prompt: [
      "Rewrite the draft below as a brief that can be carried out. Keep what the user wants. Do not add wishes of your own.",
      'Answer with this JSON and nothing else: {"refined":"string","summary":"string","suggestedWorkers":2,"suggestedTasks":[{"title":"string","brief":"string"}]}',
      "- `suggestedTasks`: 2 to 6 parts that do not touch the same files, or none when the work does not split.",
      "- `suggestedWorkers`: how many of them to run at once, 2 to 8.",
      `- Folder: ${projectPath}, on branch ${branch}`,
      ...(intent?.trim() ? [`- What it is for: ${intent.trim()}`] : []),
      "",
      "Draft:",
      draft,
    ].join("\n"),
    maxTokens: 900,
  });

  const text = turn.text.trim();
  const reply = parseJsonWithSchema(text, Refinement);
  const suggestedTasks = (reply?.suggestedTasks ?? []).flatMap((t) => Task.safeParse(t).data ?? []).slice(0, 8);
  const refined = reply?.refined ?? (reply ? draft : text || draft);
  return {
    original: opts.draft,
    refined,
    summary: reply?.summary ?? (reply ? "Rewritten as a clearer brief." : refined.split("\n")[0]!.slice(0, 180)),
    suggestedWorkers: reply?.suggestedWorkers ?? Math.max(2, suggestedTasks.length),
    suggestedTasks,
    provider: pin.provider,
    model: pin.model,
  };
}
