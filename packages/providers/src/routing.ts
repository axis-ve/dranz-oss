import {
  PrivacyViolationError, ProviderError, remoteHostOf, resolveExecutionLocation, type EscalationAssessment, type EscalationReason,
  type ExecutionLocationMeta, type HybridRoutingMode, type ProviderId, type ProviderModelInfo, type ProviderStatus,
} from "@dranz-oss/protocol";

const LOCAL_PROVIDER_IDS = new Set<ProviderId>(["ollama", "lmstudio"]);
type StatusHint = Pick<ProviderStatus, "id" | "label" | "endpoint" | "isCustomEndpoint" | "capabilities"> & Partial<Pick<ProviderStatus, "models">>;

/** Comfort thresholds before `local_first` offers to hand off to Venice. */
export interface EscalationThresholds {
  maxLocalContextChars?: number;
  maxLocalContextFraction?: number;
  maxLocalDiffLines?: number;
  maxLocalFiles?: number;
  maxConsecutiveFailures?: number;
}

/** Observed signals for a `local_first` turn or thread. */
export interface EscalationSignals {
  contextChars?: number;
  estimatedTokens?: number;
  diffLines?: number;
  touchedFiles?: number;
  hasImageAttachments?: boolean;
  requiresTools?: boolean;
  requiresDeepRefactor?: boolean;
  promptText?: string;
  consecutiveFailures?: number;
  localModel?: Pick<ProviderModelInfo, "vision" | "tools" | "reasoning" | "maxContextTokens">;
  thresholds?: EscalationThresholds;
}

const DEEP_REFACTOR_RE = /\b(refactor|rewrite|migrate|across\s+(?:the\s+)?(?:whole|entire|all)\s+(?:repo|codebase|project|packages)|architecture|multi[- ]file)\b/i;

/** Give the model too: Ollama lists models that run on its own servers beside the ones that run here. */
const locationFor = (provider: ProviderId, status?: StatusHint, zeroNetwork?: boolean, model?: string): ExecutionLocationMeta =>
  resolveExecutionLocation(provider, {
    label: status?.label,
    endpoint: status?.endpoint,
    zeroNetwork: zeroNetwork ?? status?.capabilities?.zeroNetwork,
    isCustomEndpoint: status?.isCustomEndpoint,
    remoteHost: remoteHostOf(provider, status?.models, model),
  });

/**
 * Evaluates whether a `local_first` thread should offer escalating from the local model to Venice.
 * Never silently switches; returns a structured assessment the app can surface as an opt-in offer.
 */
export function evaluateEscalation(signals: EscalationSignals): EscalationAssessment {
  const { maxLocalContextChars = 24_000, maxLocalContextFraction = 0.65, maxLocalDiffLines = 250, maxLocalFiles = 6, maxConsecutiveFailures = 2 } = signals.thresholds ?? {};
  const reasons: EscalationReason[] = [], details: string[] = [];
  const flag = (reason: EscalationReason, detail: string) => { reasons.push(reason); details.push(detail); };

  const contextChars = signals.contextChars ?? 0;
  const estTokens = signals.estimatedTokens ?? Math.ceil(contextChars / 4);
  const modelLimit = signals.localModel?.maxContextTokens;
  const exceedsWindow = Boolean(modelLimit && modelLimit > 0 && estTokens >= Math.floor(modelLimit * maxLocalContextFraction));
  const exceedsDiff = (signals.diffLines ?? 0) >= maxLocalDiffLines;
  if (exceedsWindow || contextChars >= maxLocalContextChars || exceedsDiff) {
    flag(
      "context_size",
      exceedsDiff ? `the diff is ${signals.diffLines} lines`
        : exceedsWindow && modelLimit ? `the thread is nearing this local model's ${modelLimit.toLocaleString()}-token window`
        : `the context (${Math.round(contextChars / 1000)}k chars) is larger than local comfort size`,
    );
  }

  const missingVision = Boolean(signals.hasImageAttachments && signals.localModel?.vision === false);
  const missingTools = Boolean(signals.requiresTools && signals.localModel?.tools === false);
  const deepMultiFile = Boolean(
    signals.requiresDeepRefactor || (signals.touchedFiles ?? 0) >= maxLocalFiles ||
    (signals.promptText && DEEP_REFACTOR_RE.test(signals.promptText) && (signals.touchedFiles ?? 0) >= 3),
  );
  if (missingVision || missingTools || deepMultiFile) {
    flag(
      "missing_capability",
      missingVision ? "this local model does not support images"
        : missingTools ? "this local model does not support tool calls"
        : "this looks like a multi-file refactor",
    );
  }

  const failures = signals.consecutiveFailures ?? 0;
  if (failures >= maxConsecutiveFailures) flag("repeated_failures", `the local model hit ${failures} failed attempts in a row`);

  const shouldEscalate = reasons.length > 0;
  return {
    shouldEscalate, reasons, recommendedTarget: "venice",
    summary: shouldEscalate ? `Offer Venice: ${details.join(", ")}. Your full thread context will carry over.` : "Local model is within its comfort zone.",
  };
}

/** True when it runs strictly on this computer. Give the model too: a local server can pass one on to its own cloud. */
export const isLocalTarget = (provider: ProviderId, status?: StatusHint, model?: string): boolean =>
  locationFor(provider, status, undefined, model).executionLocation === "local";

/** True when sending this turn will transmit data off this computer for the first time on this thread. */
export function needsLeaveComputerConfirmation(input: { provider: ProviderId; status?: StatusHint; model?: string; cloudApproved: boolean }): { required: boolean; location: ExecutionLocationMeta } {
  const location = locationFor(input.provider, input.status, undefined, input.model);
  return { required: location.executionLocation !== "local" && !input.cloudApproved, location };
}

export interface ResolveHybridRouteInput {
  mode: HybridRoutingMode; activeProvider: ProviderId; activeModel?: string; chosenVeniceModel?: string;
  cloudApproved: boolean; providers?: ProviderStatus[]; escalationSignals?: EscalationSignals; escalateApproved?: boolean;
}

export interface HybridRouteDecision {
  mode: HybridRoutingMode; targetProvider: ProviderId; targetModel?: string; location: ExecutionLocationMeta;
  needsLeaveComputerConfirmation: boolean; requiresVeniceModelChoice: boolean; escalation?: EscalationAssessment;
}

/**
 * Resolves where a thread's next turn should run under `local_only`, `local_first`, or `venice_only`.
 * Throws `PrivacyViolationError` if `local_only` is asked to use a remote provider, and never
 * silently picks a guessed Venice model on first use.
 */
export function resolveHybridRoute(input: ResolveHybridRouteInput): HybridRouteDecision {
  const statusOf = (id: ProviderId) => input.providers?.find((p) => p.id === id);
  const localDecision = (mode: HybridRoutingMode, targetProvider: ProviderId, status?: StatusHint, escalation?: EscalationAssessment): HybridRouteDecision => {
    const location = locationFor(targetProvider, status, undefined, input.activeModel);
    return {
      mode, targetProvider, ...(input.activeModel ? { targetModel: input.activeModel } : {}), location,
      needsLeaveComputerConfirmation: location.executionLocation !== "local" && !input.cloudApproved, requiresVeniceModelChoice: false,
      ...(escalation ? { escalation } : {}),
    };
  };
  const veniceDecision = (mode: HybridRoutingMode, escalation?: EscalationAssessment): HybridRouteDecision => {
    const chosenModel = input.chosenVeniceModel?.trim() || (input.activeProvider === "venice" ? input.activeModel?.trim() : "") || undefined;
    const leave = needsLeaveComputerConfirmation({ provider: "venice", status: statusOf("venice"), cloudApproved: input.cloudApproved });
    return {
      mode, targetProvider: "venice", ...(chosenModel ? { targetModel: chosenModel } : {}),
      location: leave.location, needsLeaveComputerConfirmation: leave.required, requiresVeniceModelChoice: !chosenModel,
      ...(escalation ? { escalation } : {}),
    };
  };

  if (input.mode === "local_only") {
    const activeStatus = statusOf(input.activeProvider);
    if (!LOCAL_PROVIDER_IDS.has(input.activeProvider) || !isLocalTarget(input.activeProvider, activeStatus, input.activeModel)) {
      throw new PrivacyViolationError("strict_local", input.activeProvider);
    }
    return localDecision("local_only", input.activeProvider, activeStatus);
  }
  if (input.mode === "venice_only") return veniceDecision("venice_only");

  const localProvider: ProviderId = LOCAL_PROVIDER_IDS.has(input.activeProvider)
    ? input.activeProvider
    : statusOf("ollama")?.available ? "ollama" : statusOf("lmstudio")?.available ? "lmstudio" : "ollama";
  const localStatus = statusOf(localProvider);
  const escalation = evaluateEscalation({
    ...input.escalationSignals,
    localModel: input.escalationSignals?.localModel ?? localStatus?.models.find((m) => m.id === input.activeModel),
  });
  return input.escalateApproved || input.activeProvider === "venice"
    ? veniceDecision("local_first", escalation)
    : localDecision("local_first", localProvider, localStatus, escalation);
}

/** Ensures a `local_only` thread cannot execute against a non-local adapter or cloud-proxied model. */
export function assertHybridModeAllows(mode: HybridRoutingMode, provider: ProviderId, status?: StatusHint, model?: string): void {
  if (mode === "local_only" && !isLocalTarget(provider, status, model)) {
    throw new ProviderError(`This thread is set to Local only and cannot send requests to "${status?.label || provider}".`, {
      code: "network_error", provider, retryable: false,
    });
  }
}
