import crypto from "node:crypto";
import {
  allowedProvidersForTier, assertProviderAllowed, createModelPin, HandoffPacketV1Schema, roughTokenEstimate,
  type ArtifactRef, type ConversationTurn, type Decision, type DeliveredArtifact, type HandoffBriefEdits,
  type HandoffPacketV1, type MemoryProfile, type PrivacyTier, type ProviderCapabilities, type ProviderId, type VerificationEntry,
} from "@dranz-oss/protocol";
import { redactSecrets } from "./dlp.js";
import { filterCheckoutSnapshot, inspectCheckout } from "./git.js";
import { buildHandoffBrief } from "./handoff-brief.js";
import { renderHandoffPrompt } from "./handoff-prompt.js";
import { fitHistory, packetHistoryChars } from "./history.js";
import { decisionLine, noteLine, toNote } from "./quote.js";
import { normalizeVerificationEntry } from "./verification.js";

export interface CompileHandoffInput {
  mode: "handoff" | "delegate";
  source: { provider: ProviderId; model: string; threadId: string; turnId?: string };
  targetProvider: ProviderId;
  targetModel: string;
  targetCapabilities: ProviderCapabilities;
  privacyTier: PrivacyTier;
  projectPath: string;
  goal: string;
  request?: string;
  acceptanceCriteria?: string[];
  rules?: string[];
  openWork?: string[];
  decisions?: Decision[];
  artifacts?: ArtifactRef[];
  verificationTrail?: VerificationEntry[];
  turns?: ConversationTurn[];
  summaryText?: string;
  userEdits?: HandoffBriefEdits;
  setAsideCount?: number;
  maxPromptChars?: number;
  redactionApplied?: boolean;
  redactSecrets?: boolean;
  memoryProfile?: MemoryProfile;
  deadEnds?: string[];
}

/**
 * About 12,000 tokens, a small part of what today's models read. A packet with half of this answered far fewer
 * questions about the work so far: see benchmarks/handoff-recall/RESULTS.md.
 */
const DEFAULT_PACKET_CHARS = 48_000;

/** Turns a thread into a budgeted, redacted, schema-validated `HandoffPacketV1`. */
export class HandoffCompiler {
  async compile(input: CompileHandoffInput): Promise<HandoffPacketV1> {
    assertProviderAllowed(input.privacyTier, input.targetProvider, { localOnly: input.targetCapabilities.zeroNetwork });
    const targetPin = createModelPin(input.targetProvider, input.targetModel);
    const defaultBudget = Math.min(DEFAULT_PACKET_CHARS, Math.max(2_000, Math.floor(input.targetCapabilities.maxContextTokens * 0.25 * 4)));
    const charBudget = input.maxPromptChars ? Math.max(512, input.maxPromptChars) : defaultBudget;
    const shouldRedact = input.redactSecrets ?? !input.targetCapabilities.zeroNetwork;

    let totalRedactions = 0;
    const scrub = (s: string): string => {
      if (!shouldRedact || !s) return s;
      const r = redactSecrets(s);
      totalRedactions += r.redactionCount;
      return r.text;
    };

    const rawCheckout = filterCheckoutSnapshot(input.projectPath, await inspectCheckout(input.projectPath, Math.min(4_000, Math.floor(charBudget * 0.25))));
    const checkout = shouldRedact
      ? {
          ...rawCheckout,
          ...(rawCheckout.diffStat ? { diffStat: scrub(rawCheckout.diffStat) } : {}),
          ...(rawCheckout.diffExcerpt ? { diffExcerpt: scrub(rawCheckout.diffExcerpt) } : {}),
          dirtyFiles: rawCheckout.dirtyFiles.map((f) => ({ ...f, path: scrub(f.path) })),
        }
      : rawCheckout;

    const deliveredArtifacts: DeliveredArtifact[] = (input.artifacts ?? []).map((art) => {
      const isMedia = art.mimeType.startsWith("image/") || art.mimeType === "application/pdf";
      const deliveryMode: DeliveredArtifact["deliveryMode"] = isMedia && input.targetCapabilities.vision ? "native_media" : "caption_reference";
      const caption = deliveryMode === "caption_reference"
        ? art.captionSummary ?? `${art.kind} "${art.label}" (${art.mimeType}, ${art.byteSize} bytes${art.width && art.height ? `, ${art.width}×${art.height}` : ""})${shouldRedact ? "" : ` — path: ${art.localPath}`}`
        : art.captionSummary;
      return { ...art, label: scrub(art.label), ...(caption ? { captionSummary: scrub(caption) } : {}), deliveryMode };
    });

    const activeDecisions = (input.decisions ?? [])
      .filter((d) => d.status === "active")
      .map((d) => ({ ...d, statement: scrub(d.statement), ...(d.rationale ? { rationale: scrub(d.rationale) } : {}) }));

    const scrubbedGoal = scrub(input.userEdits?.goal?.trim() || input.goal);
    const rawRequest = input.userEdits?.request !== undefined ? input.userEdits.request.trim() : input.request?.trim();
    const rawSummary = input.userEdits?.summary !== undefined ? input.userEdits.summary.trim() : input.summaryText?.trim();
    const scrubbedRequest = rawRequest ? scrub(rawRequest) : undefined;
    const scrubbedSummary = rawSummary ? scrub(rawSummary) : undefined;
    const scrubbedRules = (input.userEdits?.rules ?? input.rules)?.map((r) => scrub(r).trim()).filter(Boolean);
    const scrubbedOpenWork = (input.userEdits?.openWork ?? input.openWork)?.map((item) => scrub(item).trim()).filter(Boolean);

    const turns = (input.turns ?? []).map((t) => ({ ...t, content: scrub(t.content) }));

    let memoryChars = Math.floor(charBudget * 0.2);
    const memories = [
      ...(input.memoryProfile?.staticMemories ?? []).map((m) => toNote(m)),
      ...(input.memoryProfile?.dynamicMemories ?? []).map((h) => toNote(h.memory, h)),
    ].map((n) => ({ ...n, key: scrub(n.key), value: scrub(n.value) })).filter((n) => (memoryChars -= noteLine(n).length + 1) >= 0);

    const deadEnds = (input.deadEnds ?? []).map((d) => scrub(d).trim()).filter(Boolean);
    const cut = (s: string) => (s.length > 600 ? `${s.slice(0, 600)}\n…` : s);
    const verificationTrail = (input.verificationTrail ?? []).slice(-8).map((v) => {
      const n = normalizeVerificationEntry(v);
      return { ...n, command: scrub(n.command), summary: scrub(n.summary), excerpt: cut(scrub(n.excerpt)) };
    });

    // The conversation gets all the room that the rest of the packet does not need.
    const others = [
      scrubbedGoal, scrubbedRequest, scrubbedSummary, checkout.diffStat, checkout.diffExcerpt, ...(scrubbedRules ?? []), ...(scrubbedOpenWork ?? []), ...deadEnds,
      ...activeDecisions.map(decisionLine), ...memories.map(noteLine), ...verificationTrail.map((v) => `${v.command}${v.summary}${v.excerpt.slice(0, 240)}`),
    ].reduce((sum, part) => sum + (part ? part.length + 8 : 0), 900);
    const history = fitHistory(turns, Math.max(packetHistoryChars(turns, charBudget), charBudget - others), { goal: scrubbedGoal, ...(scrubbedRequest ? { request: scrubbedRequest } : {}) });

    const compiledGoal = history.goal ?? scrubbedGoal;
    const scrubbedAcceptance = (input.acceptanceCriteria ?? []).map(scrub);
    const briefRules =
      scrubbedRules ??
      memories
        .filter((m) => m.trustTier === "user_verified" && (m.kind === "standard" || m.kind === "preference"))
        .map((m) => `${m.key}: ${m.value}`);
    const builtBrief = buildHandoffBrief({
      goal: compiledGoal, rules: briefRules, decisions: activeDecisions,
      openWork: scrubbedOpenWork ?? scrubbedAcceptance, verificationTrail, summary: scrubbedSummary, redactSecrets: false,
    });

    const setAsideCount = input.setAsideCount && input.setAsideCount > 0 ? input.setAsideCount : undefined;
    const packetDraft: HandoffPacketV1 = {
      version: "1.0",
      packetId: `pkt_${crypto.randomUUID().slice(0, 12)}`,
      createdAt: new Date().toISOString(),
      mode: input.mode,
      source: input.source,
      target: targetPin,
      privacy: { tier: input.privacyTier, allowedProviders: allowedProvidersForTier(input.privacyTier), redactionApplied: Boolean(input.redactionApplied || totalRedactions > 0) },
      checkout,
      goal: compiledGoal,
      ...(scrubbedRequest ? { request: scrubbedRequest } : {}),
      acceptanceCriteria: scrubbedAcceptance,
      ...(scrubbedRules?.length ? { rules: scrubbedRules } : {}),
      ...(scrubbedOpenWork?.length ? { openWork: scrubbedOpenWork } : {}),
      decisions: activeDecisions,
      artifacts: deliveredArtifacts,
      verificationTrail,
      ...(verificationTrail.length > 0 ? { testRuns: verificationTrail } : {}),
      brief: builtBrief.brief,
      ...(setAsideCount !== undefined ? { setAsideCount } : {}),
      conversationDigest: {
        recentTurns: history.turns,
        omittedTurnCount: history.omittedTurnCount,
        ...(history.earlierUserMessages.length > 0 ? { earlierUserMessages: history.earlierUserMessages } : {}),
        ...(history.earlierAgentNotes?.length ? { earlierAgentNotes: history.earlierAgentNotes } : {}),
        ...(history.aboutRequest?.length ? { aboutRequest: history.aboutRequest } : {}),
        ...(history.unfitUserMessages > 0 ? { unfitUserMessages: history.unfitUserMessages } : {}),
        ...(scrubbedSummary ? { summaryText: scrubbedSummary } : {}),
        charBudget,
      },
      ...(memories.length > 0 || deadEnds.length > 0 ? { memoryContext: { memories, ...(deadEnds.length > 0 ? { deadEnds } : {}) } } : {}),
      tokenEstimate: 0,
    };

    packetDraft.tokenEstimate = roughTokenEstimate(renderHandoffPrompt(packetDraft));
    return HandoffPacketV1Schema.parse(packetDraft);
  }
}
