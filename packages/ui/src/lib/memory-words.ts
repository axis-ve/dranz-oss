import type { MemoryAnchorState, MemoryKind, MemoryRecord, MemoryRelationType, PrivacyTier } from "@dranz-oss/protocol";
import { dayText } from "./format.js";

/** How a note compares with the files it is about. */
export interface MemoryAnchorStatus {
  state: MemoryAnchorState;
  changedFiles?: string[];
  missingFiles?: string[];
}

/** A note linked to another in the memory graph, and how they relate. */
export interface MemoryRelatedNote {
  relation: MemoryRelationType;
  memory: MemoryRecord;
}

export const KIND_LABEL: Record<MemoryKind, string> = {
  preference: "Preference",
  workflow: "Way of working",
  standard: "Rule",
  fact: "Fact",
  episode: "What happened",
  procedure: "How to",
  errand: "To do",
  context: "Background",
};

export const RELATION_LABEL: Record<MemoryRelationType, string> = {
  updates: "Updated",
  extends: "Extends",
  derives: "Derived from",
  contradicts: "Conflicts with",
};

/** Which models may read a note, in words. */
export const READERS: Record<PrivacyTier, string> = {
  strict_local: "Models on this computer",
  venice_plus_local: "Venice and models here",
  team_subscriptions: "All models",
};

/** Some models may not read it, because it comes from a chat or a project that stays on this computer. */
export const staysHere = (memory: MemoryRecord) => memory.privacyTier !== undefined && memory.privacyTier !== "team_subscriptions";

export const dayOf = (iso: string) => dayText(iso, "UTC", { year: true });

export const isPast = (memory: MemoryRecord) => memory.status === "superseded" || memory.status === "expired";

export function isOutOfDate(memory: MemoryRecord, anchor?: MemoryAnchorStatus): boolean {
  if (isPast(memory) || memory.status === "quarantined") return false;
  return memory.status === "stale" || anchor?.state === "stale" || anchor?.state === "missing";
}

/** One or two words for how far a note can be relied on. */
export function memoryStanding(memory: MemoryRecord, anchor?: MemoryAnchorStatus): { label: string; variant: "ok" | "wait" | "destructive" | "outline" } {
  if (memory.status === "quarantined") return { label: "Blocked", variant: "destructive" };
  if (memory.status === "superseded") return { label: "Replaced", variant: "outline" };
  if (memory.status === "expired") return { label: "Expired", variant: "outline" };
  if (isOutOfDate(memory, anchor)) return { label: "May be out of date", variant: "wait" };
  if (memory.trustTier === "user_verified" || memory.trustTier === "tool_verified") return { label: "Verified", variant: "ok" };
  return memory.trustTier === "agent_inferred" ? { label: "From a model", variant: "outline" } : { label: "From outside", variant: "wait" };
}

export function memoryFacts(memory: MemoryRecord, opts?: { hideKey?: boolean }): string {
  return [
    !opts?.hideKey && memory.key,
    KIND_LABEL[memory.kind],
    memory.scope === "global" ? "All projects" : "This project",
    memory.version > 1 && `Version ${memory.version}`,
    memory.forgetAfter && `Until ${dayOf(memory.forgetAfter)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** How a note's lamps burn: bright when confirmed, half when a model wrote it, amber when it needs a look, red when blocked. */
export type MemoryLight = "on" | "half" | "wait" | "stop" | "past";

export function memoryLight(memory: MemoryRecord, anchor?: MemoryAnchorStatus, disputed = false): MemoryLight {
  if (isPast(memory)) return "past";
  if (memory.status === "quarantined") return "stop";
  if (disputed) return "wait";
  return ({ ok: "on", outline: "half", wait: "wait", destructive: "stop" } as const)[memoryStanding(memory, anchor).variant];
}

/** Which of a note's sixteen lamps are lit: six to ten of them, always the same ones for the same id. */
export function memoryBits(id: string): number[] {
  // FNV-1a, stirred once more so that ids that differ in one letter look nothing alike.
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  const next = () => {
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    hash ^= hash >>> 12;
    return hash >>> 0;
  };
  const lamps = Array.from({ length: 16 }, (_, i) => ({ i, at: next() }));
  return lamps.sort((a, b) => a.at - b.at).slice(0, 6 + (next() % 5)).map(({ i }) => i).sort((a, b) => a - b);
}

/** What a note is, in the few words that fit under it. */
export function memoryBrief(memory: MemoryRecord): string[] {
  const used = memory.accessCount ?? 0;
  return [
    KIND_LABEL[memory.kind],
    memory.scope === "global" && "All projects",
    used > 0 && `Used ${used === 1 ? "once" : `${used} times`}`,
    memory.forgetAfter && `Until ${dayOf(memory.forgetAfter)}`,
    staysHere(memory) && (memory.privacyTier === "strict_local" ? "Stays on this computer" : "Stays here and on Venice"),
  ].filter((word): word is string => Boolean(word));
}
