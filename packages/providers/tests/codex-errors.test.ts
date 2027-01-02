import { describe, expect, it } from "vitest";
import { codexTurnError } from "../src/adapters/codex-errors.js";

describe("a failed Codex turn", () => {
  it.each([
    ["usageLimitExceeded", "rate_limited", false],
    ["rateLimitExceeded", "rate_limited", true],
    ["unauthorized", "auth_failed", false],
    ["contextWindowExceeded", "context_overflow", false],
    ["modelNotFound", "model_unavailable", false],
    ["other", "provider_error", false],
    ["constructor", "provider_error", false],
  ] as const)("%s is %s", (codexErrorInfo, code, retryable) => {
    expect(codexTurnError("codex", { message: "No.", codexErrorInfo })).toMatchObject({ message: "No.", code, retryable, provider: "codex" });
  });

  it("keeps the HTTP status, and has words when Codex gives none", () => {
    expect(codexTurnError("codex", { message: "Lost.", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } } })).toMatchObject({ code: "network_error", status: 502, retryable: true });
    expect(codexTurnError("codex", { message: "Pay.", codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 402 } } })).toMatchObject({ code: "rate_limited", retryable: false });
    expect(codexTurnError("codex", undefined)).toMatchObject({ message: "Codex turn failed", code: "provider_error" });
  });
});
