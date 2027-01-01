import { describe, expect, it } from "vitest";
import {
  createModelPin,
  CustomAcpAgentSchema,
  estimateCostUsd,
  estimateSavingsUsd,
  exportHandoffPacketJsonSchema,
  HANDOFF_PACKET_SCHEMA_VERSION,
  HandoffPacketV1Schema,
  isProviderAllowed,
  memoryKindToCategory,
  MemoryKindSchema,
  ProviderError,
  ProviderIdSchema,
  type BuiltInProviderId,
  type PrivacyTier,
} from "@dranz-oss/protocol";

const ALL_PROVIDERS: BuiltInProviderId[] = [
  "venice",
  "claude",
  "codex",
  "agy",
  "ollama",
  "lmstudio",
];

const EXPECTED_PRIVACY_MATRIX: Record<PrivacyTier, Record<BuiltInProviderId, boolean>> = {
  strict_local: {
    venice: false,
    claude: false,
    codex: false,
    agy: false,
    ollama: true,
    lmstudio: true,
  },
  venice_plus_local: {
    venice: true,
    claude: false,
    codex: false,
    agy: false,
    ollama: true,
    lmstudio: true,
  },
  team_subscriptions: {
    venice: true,
    claude: true,
    codex: true,
    agy: true,
    ollama: true,
    lmstudio: true,
  },
};

describe("@dranz-oss/protocol", () => {
  it("validates HandoffPacketV1 round-trip and rejects invalid fields", () => {
    const packet = {
      version: HANDOFF_PACKET_SCHEMA_VERSION,
      packetId: "pkt_1",
      createdAt: "2026-12-27T00:00:00.000Z",
      mode: "handoff" as const,
      source: {
        provider: "claude" as const,
        model: "claude-opus-4-6",
        threadId: "thr_1",
      },
      target: createModelPin("venice", "llama-3.3-70b"),
      privacy: {
        tier: "team_subscriptions" as const,
        allowedProviders: [...ALL_PROVIDERS],
        redactionApplied: true,
      },
      checkout: {
        projectPath: "/tmp/repo",
        isGitRepo: true,
        branch: "main",
        headSha: "abc1234",
        dirtyFiles: [{ path: "src/index.ts", status: "M" }],
        diffStat: "1 file changed",
        diffExcerpt: "+console.log('ok')",
        truncated: false,
      },
      goal: "Verify error handling",
      acceptanceCriteria: ["All tests pass"],
      decisions: [],
      artifacts: [],
      verificationTrail: [],
      conversationDigest: {
        recentTurns: [{ role: "user" as const, content: "Check this." }],
        omittedTurnCount: 0,
        charBudget: 8000,
      },
      tokenEstimate: 128,
    };

    const parsed = HandoffPacketV1Schema.parse(packet);
    expect(parsed.version).toBe("1.0");
    expect(parsed.target.allowFallback).toBe(false);

    expect(() =>
      HandoffPacketV1Schema.parse({ ...packet, version: "2.0" }),
    ).toThrow();
    expect(() =>
      HandoffPacketV1Schema.parse({
        ...packet,
        target: { ...packet.target, allowFallback: true },
      }),
    ).toThrow();
    expect(() =>
      HandoffPacketV1Schema.parse({ ...packet, tokenEstimate: -5 }),
    ).toThrow();
  });

  it("enforces the complete PrivacyTier × ProviderId matrix", () => {
    for (const [tier, row] of Object.entries(EXPECTED_PRIVACY_MATRIX) as Array<
      [PrivacyTier, Record<BuiltInProviderId, boolean>]
    >) {
      for (const provider of ALL_PROVIDERS) {
        expect(
          isProviderAllowed(tier, provider),
          `${tier} × ${provider}`,
        ).toBe(row[provider]);
      }
    }

    // Custom provider/ACP ids are accepted by schema and fail closed under strict_local unless explicitly local.
    expect(ProviderIdSchema.parse("goose")).toBe("goose");
    expect(ProviderIdSchema.parse("my-custom-acp")).toBe("my-custom-acp");
    expect(() => ProviderIdSchema.parse("Bad Name")).toThrow();
    expect(isProviderAllowed("team_subscriptions", "goose")).toBe(true);
    expect(isProviderAllowed("strict_local", "goose")).toBe(false);
    expect(isProviderAllowed("strict_local", "goose", { localOnly: true })).toBe(true);
    expect(isProviderAllowed("venice_plus_local", "goose")).toBe(false);
    expect(isProviderAllowed("venice_plus_local", "goose", { privacyTier: "venice_plus_local" })).toBe(true);

    expect(
      CustomAcpAgentSchema.parse({ id: "goose", label: "Goose", command: "goose", args: ["acp"] }),
    ).toMatchObject({ id: "goose", label: "Goose", command: "goose", args: ["acp"], privacyTier: "team_subscriptions", enabled: true });
    expect(() =>
      CustomAcpAgentSchema.parse({ id: "claude", label: "Fake", command: "claude" }),
    ).toThrow(/Built-in/);
  });

  it("prices a turn from the model's live row, including caching and clamping", () => {
    const model = {
      id: "m",
      label: "M",
      inputPricePerMillionUsd: 0.7,
      cachedInputPricePerMillionUsd: 0.18,
      outputPricePerMillionUsd: 2.8,
      priceAppliesUpToTokens: 2_000_000,
    };
    expect(estimateCostUsd("api_metered", model, 1_000_000, 1_000_000, 500_000)).toBeCloseTo(0.35 + 0.09 + 2.8, 5);
    // More cached than input tokens must not turn into a negative cost.
    expect(estimateCostUsd("api_metered", model, 100, 0, 500)).toBeGreaterThanOrEqual(0);
    // No cached price means no discount on cached tokens.
    const { cachedInputPricePerMillionUsd: _, ...noDiscount } = model;
    expect(estimateCostUsd("api_metered", noDiscount, 1_000_000, 0, 1_000_000)).toBeCloseTo(0.7, 5);

    expect(estimateSavingsUsd("local_free", undefined, 1_000_000, 0)).toBe(5);
    expect(estimateSavingsUsd("subscription", undefined, 1_000_000, 0)).toBe(0);
  });

  it("calls a metered cost unknown instead of guessing or reporting zero", () => {
    const model = { id: "m", label: "M", inputPricePerMillionUsd: 1, outputPricePerMillionUsd: 2, priceAppliesUpToTokens: 1_000 };
    expect(estimateCostUsd("api_metered", undefined, 100, 10)).toBeNull();
    expect(estimateCostUsd("api_metered", { id: "m", label: "M", inputPricePerMillionUsd: 1 }, 100, 10)).toBeNull();
    expect(estimateCostUsd("api_metered", model, 0, 0)).toBeNull();
    expect(estimateCostUsd("api_metered", model, 1_001, 10)).toBeNull();
    expect(estimateSavingsUsd("api_metered", undefined, 100, 10)).toBeNull();
    // A free model really is free.
    expect(estimateCostUsd("api_metered", { id: "f", label: "F", inputPricePerMillionUsd: 0, outputPricePerMillionUsd: 0 }, 100, 10)).toBe(0);
  });

  it("exports typed ProviderError and JSON Schema for HandoffPacketV1", () => {
    const err = new ProviderError("Rate limited", {
      code: "rate_limited",
      provider: "venice",
      status: 429,
      retryAfterMs: 1200,
    });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe("rate_limited");
    expect(err.provider).toBe("venice");
    expect(err.status).toBe(429);
    expect(err.retryable).toBe(true);
    expect(err.retryAfterMs).toBe(1200);

    const nonRetryable = new ProviderError("Bad key", {
      code: "auth_failed",
      provider: "venice",
      status: 401,
    });
    expect(nonRetryable.retryable).toBe(false);

    const schema = exportHandoffPacketJsonSchema();
    expect(schema).toBeTypeOf("object");
    expect(schema.properties).toBeTypeOf("object");
    const props = schema.properties as Record<string, unknown>;
    expect(props.version).toBeDefined();
    expect(props.packetId).toBeDefined();
    expect(props.target).toBeDefined();
    expect(props.privacy).toBeDefined();
    expect(props.checkout).toBeDefined();
  });

  it("groups every kind of memory under a category", () => {
    expect(MemoryKindSchema.options.map((k) => [k, memoryKindToCategory(k)])).toEqual([
      ["preference", "preference"],
      ["workflow", "workflow"],
      ["standard", "standard"],
      ["fact", "context"],
      ["episode", "context"],
      ["procedure", "workflow"],
      ["errand", "errand"],
      ["context", "context"],
    ]);
  });
});
