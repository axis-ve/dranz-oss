import { ProviderError, type ProviderErrorCode, type ProviderId } from "@dranz-oss/protocol";

/** What Codex says when a turn fails. `codexErrorInfo` is one of its own names, or that name with an HTTP status. */
export interface CodexTurnError {
  message?: string;
  codexErrorInfo?: string | Record<string, unknown> | null;
}

const CODES: Record<string, ProviderErrorCode> = {
  unauthorized: "auth_failed",
  usageLimitExceeded: "rate_limited", rateLimitExceeded: "rate_limited", sessionBudgetExceeded: "rate_limited", serverOverloaded: "rate_limited",
  apiKeySpendLimitExceeded: "rate_limited", projectSpendLimitExceeded: "rate_limited", organizationSpendLimitExceeded: "rate_limited", gatewaySpendLimitExceeded: "rate_limited",
  contextWindowExceeded: "context_overflow",
  modelNotFound: "model_unavailable",
  httpConnectionFailed: "network_error", responseStreamConnectionFailed: "network_error", responseStreamDisconnected: "network_error", responseTooManyFailedAttempts: "network_error",
};
/** The plan or the budget is used up: the same message again a moment later cannot help. */
const USED_UP = /^(?:usageLimit|sessionBudget|\w*SpendLimit)Exceeded$/;

/** A failed Codex turn as an error with a code, told from Codex's own name for it and never from its words. */
export function codexTurnError(provider: ProviderId, error?: CodexTurnError): ProviderError {
  const info = error?.codexErrorInfo;
  const name = typeof info === "string" ? info : info ? Object.keys(info)[0] : undefined;
  const status = name && info && typeof info === "object" ? (info[name] as { httpStatusCode?: unknown } | null)?.httpStatusCode : undefined;
  const code = (status === 402 || status === 429) ? "rate_limited" : (name && Object.hasOwn(CODES, name) && CODES[name]) || "provider_error";
  return new ProviderError(error?.message ?? "Codex turn failed", {
    code, provider,
    ...(typeof status === "number" ? { status } : {}),
    ...(status === 402 || (name && USED_UP.test(name)) ? { retryable: false } : {}),
  });
}
