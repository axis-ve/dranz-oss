import {
  type GrantRecord,
  type PolicyApprovalCheck,
  type ProviderTurnRequest,
  createModelPin, ProviderError, resolveExecutionLocation, type ExecutionLocationMeta, type HybridPairMode,
  type PermissionMode, type ProviderAdapter, type ProviderTurnCallbacks, type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { mergeLocation, scrubTurnRequestForCloud } from "./prompt.js";
import { runSpokenTurn } from "./run-outcome.js";

/** One completed stage inside a Local ↔ Venice paired run. */
export interface HybridPairStageResult {
  stage: "plan" | "build" | "execute" | "check";
  role: "local" | "venice";
  location: ExecutionLocationMeta;
  result: ProviderTurnResult;
}

/** Info passed to `onBeforeLeaveComputer` before sending data to Venice. */
export interface LeaveComputerPrompt {
  destination: string;
  endpointHost?: string;
  model: string;
  /** Redacted preview of what will leave this computer. */
  scrubbedPromptPreview: string;
}

export interface HybridPairOptions {
  mode: HybridPairMode;
  threadId: string;
  projectId: string;
  projectPath: string;
  policyRoot?: string;
  policyApprovals?: PolicyApprovalCheck;
  grants?: GrantRecord[];
  branch: string;
  prompt: string;
  localAdapter: ProviderAdapter;
  localModel: string;
  localEffort?: string;
  veniceAdapter: ProviderAdapter;
  /** Must be explicitly chosen by the user (never silently guessed). */
  veniceModel: string;
  veniceEffort?: string;
  localEndpoint?: string;
  veniceEndpoint?: string;
  permissionMode: PermissionMode;
  /** Where both models' commands run. Left out, on this computer itself. */
  computer?: ProviderTurnRequest["computer"];
  /** Set true if the user already confirmed leaving this computer for this thread. */
  cloudApproved?: boolean;
  /** Called before the first outbound Venice stage when `cloudApproved` is false. Return false to cancel cleanly. */
  onBeforeLeaveComputer?: (info: LeaveComputerPrompt) => Promise<boolean> | boolean;
  /** Optional diff/summary provider run between build and local check. */
  collectDiffForCheck?: () => Promise<string> | string;
  onStageStart?: (info: { stage: HybridPairStageResult["stage"]; role: "local" | "venice"; location: ExecutionLocationMeta }) => void;
  onStageComplete?: (stage: HybridPairStageResult) => void;
  callbacks?: ProviderTurnCallbacks;
  signal?: AbortSignal;
}

export interface HybridPairResult {
  mode: HybridPairMode;
  cancelledBeforeCloud?: boolean;
  stages: HybridPairStageResult[];
  finalText: string;
  totalDurationMs: number;
}

/**
 * Coordinates a local model and Venice as a pair on one task:
 * - `local_plan_venice_build_local_check`: Local drafts a brief -> (leave-computer gate) -> Venice executes -> Local verifies offline.
 * - `venice_plan_local_execute`: (leave-computer gate) -> Venice drafts a focused spec -> Local applies & tests offline.
 */
export async function runHybridPair(opts: HybridPairOptions): Promise<HybridPairResult> {
  const start = Date.now();
  const veniceModel = opts.veniceModel.trim();
  if (!veniceModel) {
    throw new ProviderError("Choose a Venice model before running a Local + Venice pair.", {
      code: "model_unavailable", provider: opts.veniceAdapter.id, retryable: false,
    });
  }

  const loc = {
    local: resolveExecutionLocation(opts.localAdapter.id, { label: opts.localAdapter.label, endpoint: opts.localEndpoint, zeroNetwork: opts.localAdapter.capabilities.zeroNetwork ?? true }),
    venice: resolveExecutionLocation(opts.veniceAdapter.id, { label: opts.veniceAdapter.label, endpoint: opts.veniceEndpoint, zeroNetwork: false }),
  };
  const baseReq = {
    threadId: opts.threadId,
    projectId: opts.projectId,
    projectPath: opts.projectPath,
    ...(opts.policyRoot ? { policyRoot: opts.policyRoot } : {}),
    ...(opts.policyApprovals ? { policyApprovals: opts.policyApprovals } : {}),
    ...(opts.grants ? { grants: opts.grants } : {}),
    branch: opts.branch,
    permissionMode: opts.permissionMode,
    ...(opts.computer ? { computer: opts.computer } : {}),
    signal: opts.signal,
  };
  const stages: HybridPairStageResult[] = [];
  const finish = (finalText: string, cancelledBeforeCloud?: boolean): HybridPairResult => ({
    mode: opts.mode, ...(cancelledBeforeCloud ? { cancelledBeforeCloud } : {}), stages, finalText, totalDurationMs: Date.now() - start,
  });

  const runStage = async (
    stage: HybridPairStageResult["stage"],
    role: "local" | "venice",
    turn: { prompt: string; enableTools: boolean; systemPrompt?: string },
  ): Promise<HybridPairStageResult> => {
    const isLocal = role === "local";
    const adapter = isLocal ? opts.localAdapter : opts.veniceAdapter;
    const pin = createModelPin(adapter.id, isLocal ? opts.localModel : veniceModel, isLocal ? opts.localEffort : opts.veniceEffort);
    opts.onStageStart?.({ stage, role, location: loc[role] });
    const stageReq = scrubTurnRequestForCloud(
      { ...baseReq, pin, privacyTier: isLocal ? "strict_local" : "venice_plus_local", ...turn },
      !isLocal,
    );
    const result = await runSpokenTurn(adapter, stageReq, opts.callbacks ?? {});
    const completed: HybridPairStageResult = { stage, role, location: mergeLocation(result, loc[role]), result };
    stages.push(completed);
    opts.onStageComplete?.(completed);
    return completed;
  };

  const confirmLeave = async (outboundText: string): Promise<boolean> => {
    if (opts.cloudApproved) return true;
    if (!opts.onBeforeLeaveComputer) return false;
    const scrubbed = scrubTurnRequestForCloud({ ...baseReq, pin: createModelPin(opts.veniceAdapter.id, veniceModel, opts.veniceEffort), prompt: outboundText }, true);
    return Boolean(await opts.onBeforeLeaveComputer({
      destination: loc.venice.providerLabel, endpointHost: loc.venice.endpointHost, model: veniceModel,
      scrubbedPromptPreview: scrubbed.prompt.slice(0, 600),
    }));
  };

  if (opts.mode === "local_plan_venice_build_local_check") {
    const plan = await runStage("plan", "local", {
      enableTools: false,
      systemPrompt: "You are the local planning companion running on this computer. Draft a concise, actionable implementation plan (files to touch, constraints, and verification steps) without making edits.",
      prompt: opts.prompt,
    });
    const venicePrompt = `Original user request:\n${opts.prompt}\n\nLocal planning brief:\n${plan.result.text}\n\nImplement the changes cleanly and run relevant checks.`;
    if (!(await confirmLeave(venicePrompt))) return finish(plan.result.text, true);

    const build = await runStage("build", "venice", { enableTools: true, prompt: venicePrompt });
    const diffText = (await opts.collectDiffForCheck?.())?.trim();
    const check = await runStage("check", "local", {
      enableTools: false,
      systemPrompt: "You are the offline local reviewer running strictly on this computer. Verify the implementation against the user's request and report a concise pass/issues verdict.",
      prompt: [
        `Original user request:\n${opts.prompt}`,
        `Implementation summary from Venice:\n${build.result.text}`,
        ...(diffText ? [`Workspace diff:\n${diffText}`] : []),
        "Review the result offline on this computer. Verify requirements, edge cases, and call out any remaining issues clearly.",
      ].join("\n\n"),
    });
    return finish([
      `### Local Plan (${plan.location.providerLabel})\n${plan.result.text}`,
      `### Venice Build (${build.location.providerLabel})\n${build.result.text}`,
      `### Local Check (${check.location.providerLabel})\n${check.result.text}`,
    ].join("\n\n"));
  }

  if (!(await confirmLeave(opts.prompt))) return finish("", true);
  const spec = await runStage("plan", "venice", {
    enableTools: false,
    systemPrompt: "Draft a focused, step-by-step technical specification (exact file edits and tests to run) for a local coding model to apply offline. Do not execute tools.",
    prompt: opts.prompt,
  });
  const exec = await runStage("execute", "local", {
    enableTools: true,
    prompt: `Original user request:\n${opts.prompt}\n\nFocused specification from Venice:\n${spec.result.text}\n\nApply the changes and verify them locally on this computer.`,
  });
  return finish([
    `### Venice Spec (${spec.location.providerLabel})\n${spec.result.text}`,
    `### Local Execution (${exec.location.providerLabel})\n${exec.result.text}`,
  ].join("\n\n"));
}
