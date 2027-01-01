import { describe, expect, it } from "vitest";
import {
  createModelPin,
  roughTokenEstimate,
  type HandoffPacketV1,
} from "@dranz-oss/protocol";
import { renderHandoffPrompt } from "@dranz-oss/handoff";

function makePacket(overrides: Partial<HandoffPacketV1> = {}): HandoffPacketV1 {
  return {
    version: "1.0",
    packetId: "pkt_short",
    createdAt: "2026-12-29T00:00:00.000Z",
    mode: "handoff",
    source: { provider: "claude", model: "claude-opus-4-6", threadId: "thr_1" },
    target: createModelPin("venice", "llama-3.3-70b"),
    privacy: {
      tier: "team_subscriptions",
      allowedProviders: ["venice", "claude", "codex", "agy", "ollama", "lmstudio"],
      redactionApplied: false,
    },
    checkout: {
      projectPath: "/tmp/repo",
      isGitRepo: true,
      branch: "main",
      headSha: "abc123def456",
      dirtyFiles: [{ path: "src/index.ts", status: "M" }],
      diffStat: " src/index.ts | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)",
      diffExcerpt: [
        "diff --git a/src/index.ts b/src/index.ts",
        "--- a/src/index.ts",
        "+++ b/src/index.ts",
        "@@ -1 +1 @@",
        "-export const version = '0.2.0';",
        "+export const version = '0.2.6';",
      ].join("\n"),
      truncated: false,
    },
    goal: "Continue review and patch backoff cap without losing decisions.",
    acceptanceCriteria: ["All unit tests pass", "Zero branch escape regressions"],
    decisions: [
      {
        id: "dec_1",
        threadId: "thr_1",
        statement: "Keep SQLite WAL mode enabled.",
        scope: "handoff",
        status: "active",
        sourceProvider: "claude",
        createdAt: "2026-12-29T00:00:00.000Z",
      },
    ],
    artifacts: [
      {
        id: "art_1",
        sha256: "a".repeat(64),
        kind: "screenshot",
        mimeType: "image/png",
        byteSize: 40_000,
        localPath: "/tmp/repo/layout.png",
        label: "layout-1440.png",
        captionSummary: "Desktop capture.",
        deliveryMode: "native_media",
        createdAt: "2026-12-29T00:00:00.000Z",
      },
    ],
    verificationTrail: [],
    conversationDigest: {
      recentTurns: Array.from({ length: 10 }, (_, i) => ({
        role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
        provider: i % 2 === 0 ? undefined : ("claude" as const),
        content: `Turn ${i + 1}: checking retry backoff behavior and transaction safety.`,
      })),
      omittedTurnCount: 0,
      charBudget: 8000,
    },
    tokenEstimate: 0,
    ...overrides,
  };
}

describe("renderHandoffPrompt shortMode with non-empty diffExcerpt", () => {
  it("uses compact shortMode even when diffExcerpt is non-empty", () => {
    const packet = makePacket();
    const rendered = renderHandoffPrompt(packet);

    expect(rendered).toContain("[Handoff v1 handoff:");
    expect(rendered).toContain("Dirty: 1 file (M src/index.ts)");
    expect(rendered).toContain("Goal: Continue review and patch backoff cap without losing decisions.");
    expect(rendered).toContain('- "Keep SQLite WAL mode enabled." ("handoff")');
    expect(rendered).toContain("Artifacts: layout-1440.png (image/png, native_media)");

    // No verbose markdown headers or full diff block in shortMode
    expect(rendered).not.toContain("## Dranz HandoffPacket v1");
    expect(rendered).not.toContain("### Goal");
    expect(rendered).not.toContain("### Git Working Tree");
    expect(rendered).not.toContain("```diff");

    // Token estimate stays compact compared to verbose multi-section format
    const verbosePacket = makePacket({
      verificationTrail: [
        {
          command: "pnpm test",
          exitCode: 0,
          summary: "ok",
          excerpt: "passed",
          at: "2026-12-29T00:00:00.000Z",
        },
      ],
    });
    const verboseRendered = renderHandoffPrompt(verbosePacket);
    expect(roughTokenEstimate(rendered)).toBeLessThan(roughTokenEstimate(verboseRendered));
  });

  it("caps dirty file list at 5 and falls back to compact Diff line when dirtyFiles is empty", () => {
    const manyDirty = makePacket({
      checkout: {
        ...makePacket().checkout,
        dirtyFiles: Array.from({ length: 7 }, (_, i) => ({
          path: `src/f${i}.ts`,
          status: "M",
        })),
      },
    });
    expect(renderHandoffPrompt(manyDirty)).toContain(
      "Dirty: 7 files (M src/f0.ts, M src/f1.ts, M src/f2.ts, M src/f3.ts, M src/f4.ts +2 more)",
    );

    const diffOnly = makePacket({
      checkout: {
        ...makePacket().checkout,
        dirtyFiles: [],
        diffExcerpt: "+export const ok = true;\n+export const count = 2;",
      },
    });
    expect(renderHandoffPrompt(diffOnly)).toContain("Diff: +export const ok = true;");
    expect(renderHandoffPrompt(diffOnly)).not.toContain("### Git Working Tree");
  });

  it("uses full markdown rendering when turns are omitted, >10 turns, summaryText, or verificationTrail is present", () => {
    const omitted = makePacket({
      conversationDigest: {
        ...makePacket().conversationDigest,
        omittedTurnCount: 2,
      },
    });
    expect(renderHandoffPrompt(omitted)).toContain("## Dranz HandoffPacket v1");
    expect(renderHandoffPrompt(omitted)).toContain("### Git Working Tree");

    const withSummary = makePacket({
      conversationDigest: {
        ...makePacket().conversationDigest,
        summaryText: "Earlier summary of investigation.",
      },
    });
    expect(renderHandoffPrompt(withSummary)).toContain("## Dranz HandoffPacket v1");
    expect(renderHandoffPrompt(withSummary)).toContain("### Prior Summary");
  });
});
