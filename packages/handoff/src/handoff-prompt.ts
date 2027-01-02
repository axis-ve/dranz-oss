import type { HandoffPacketV1, VerificationEntry } from "@dranz-oss/protocol";
import { decisionLine, escapePromptMarkup, holdsText, LOOK_BACK, LOOK_BACK_FIRST, noteLine, NOTES_GUIDE, quoted, renderAboutRequest, renderEarlierMessages, renderTurns } from "./quote.js";

/** Wraps a fenced block with more backticks than any run inside `body` so diff content cannot break out. */
function fencedBlock(lang: string, body: string): string {
  let maxRun = 2;
  for (const m of body.matchAll(/`+/g)) if (m[0].length > maxRun) maxRun = m[0].length;
  const fence = "`".repeat(maxRun + 1);
  return `${fence}${lang}\n${body}\n${fence}`;
}

/** Sanitizes a single-line handoff bullet so control tags or newlines cannot inject new sections. */
const safeBullet = (raw: string) => quoted(raw.replace(/\s+/g, " ").trim());
/** Flattens newlines, backticks, and control tags for inline code/label slots without adding extra outer JSON quotes. */
const inlineSafe = (raw: string) => escapePromptMarkup(raw.replace(/[\r\n]+/g, " ").replace(/`/g, "'").trim());

function memoryLines(packet: HandoffPacketV1): string[] {
  const notes = packet.memoryContext?.memories ?? [];
  return notes.length > 0 ? [NOTES_GUIDE, "<saved_notes>", ...notes.map(noteLine), "</saved_notes>"] : [];
}

function verificationLine(v: VerificationEntry): string {
  const status = (v.status ?? (v.exitCode === 0 ? "passed" : "failed")).toUpperCase();
  const when = v.recordedAt ?? v.at;
  const line = `- [${status}] \`${inlineSafe(v.command)}\` → exit ${v.exitCode}: ${inlineSafe(v.summary)}${when ? ` (${when})` : ""}`;
  if (v.exitCode !== 0 && v.excerpt.trim()) {
    const snippet = v.excerpt.trim().split(/\r?\n/).slice(-4).join(" | ").slice(0, 240);
    return `${line}\n  Output: ${inlineSafe(snippet)}`;
  }
  return line;
}

const inFull = (packet: HandoffPacketV1) => packet.conversationDigest.recentTurns.some((t) => t.role === "user" && holdsText(t.content, packet.goal));
const POINT_TO_GOAL = "The message marked as the goal in the conversation below.";

/** What the next agent is asked when the person hands over without a word: what is going on now, and not what the thread began with. */
export const TAKE_OVER =
  "Take over from here. The newest messages above say what this is about now. Carry on with what the user asked for last and is still open. Do not start again on an older request. If nothing is open, say in two sentences where things stand, and wait.";

/** What the user asks for now, unless the goal already says it. */
const newRequest = ({ goal, request }: HandoffPacketV1) => (request && request !== goal ? request : undefined);

/**
 * What a handoff brings besides the conversation, for an agent that gets the conversation itself as messages.
 * `standing` adds the decisions, notes and Git state, for a turn whose standing instructions do not have them.
 * `alreadyInContext` avoids repeating rules or goals already verbatim in the system prompt or history.
 */
export function renderHandoffNote(
  packet: HandoffPacketV1,
  opts: { standing?: boolean; alreadyInContext?: string; goalEdited?: boolean; includeSetAside?: boolean } = {},
): string {
  const { source, target, checkout } = packet;
  const changed = checkout.dirtyFiles.length;
  const seen = opts.alreadyInContext ?? "";
  const extraRules = (packet.rules ?? []).filter((rule) => !seen || !seen.includes(rule));
  const acceptanceSet = new Set(packet.acceptanceCriteria.map((c) => c.trim().toLowerCase()));
  const extraOpenWork = (packet.openWork ?? []).filter((item) => !acceptanceSet.has(item.trim().toLowerCase()));
  const setAsideCount = opts.includeSetAside === false ? 0 : (packet.setAsideCount ?? 0);

  return [
    `[Note from the app: ${source.provider}/${source.model} worked on this until now and handed it to you, ${target.provider}/${target.model}.]`,
    ...(opts.goalEdited && packet.goal && (!seen || !seen.includes(packet.goal))
      ? [`Goal (reviewed by the user for this handoff):\n${escapePromptMarkup(packet.goal)}`]
      : []),
    ...(extraRules.length > 0 ? [`Rules & constraints to keep:\n${extraRules.map((r) => `- ${safeBullet(r)}`).join("\n")}`] : []),
    ...(opts.standing
      ? [
          ...(packet.decisions.length > 0 ? [`Decisions to keep to:\n${packet.decisions.map(decisionLine).join("\n")}`] : []),
          ...(packet.memoryContext?.memories.length ? [memoryLines(packet).join("\n")] : []),
          ...(checkout.isGitRepo ? [`Git: on \`${inlineSafe(checkout.branch)}\` at ${inlineSafe(checkout.headSha)}, ${changed === 0 ? "nothing uncommitted" : `not committed: ${dirtyPreview(packet)}`}`] : []),
        ]
      : []),
    ...(extraOpenWork.length > 0 ? [`Open work remaining:\n${extraOpenWork.map((w) => `- ${safeBullet(w)}`).join("\n")}`] : []),
    ...(packet.artifacts.length > 0 ? [`Files attached earlier:\n${packet.artifacts.map((a) => `- ${safeBullet(a.label)} (${a.mimeType})${a.captionSummary ? `: ${safeBullet(a.captionSummary)}` : ""}`).join("\n")}`] : []),
    ...(packet.verificationTrail.length > 0 ? [`Recorded test & verification runs (from real tool execution):\n${packet.verificationTrail.map(verificationLine).join("\n")}`] : []),
    ...(setAsideCount > 0 ? [`[Set-aside exclusion: ${setAsideCount} earlier wrong ${setAsideCount === 1 ? "turn was" : "turns were"} set aside and excluded from this handoff. Do not rely on or repeat those approaches.]`] : []),
  ].join("\n\n");
}

function dirtyPreview({ checkout: { dirtyFiles } }: HandoffPacketV1): string {
  const more = dirtyFiles.length > 5 ? ` +${dirtyFiles.length - 5} more` : "";
  return dirtyFiles.slice(0, 5).map((f) => `${f.status} ${inlineSafe(f.path)}`).join(", ") + more;
}

/** The packet as one prompt, conversation included. Short conversations get a shorter layout. Nothing is in it twice. */
export function renderHandoffPrompt(packet: HandoffPacketV1): string {
  const digest = packet.conversationDigest;
  const deadEnds = (packet.memoryContext?.deadEnds ?? []).map((d) => d.trim()).filter(Boolean);
  const shortMode =
    digest.omittedTurnCount === 0 &&
    digest.recentTurns.length <= 10 &&
    packet.verificationTrail.length === 0 &&
    !digest.summaryText &&
    !(packet.rules && packet.rules.length > 0) &&
    !(packet.openWork && packet.openWork.length > 0) &&
    !(packet.setAsideCount && packet.setAsideCount > 0) &&
    deadEnds.length === 0;
  const goal = inFull(packet) ? POINT_TO_GOAL : packet.goal;
  const request = newRequest(packet);

  const lines: string[] = [];
  if (shortMode) {
    const ck = packet.checkout.isGitRepo
      ? `${inlineSafe(packet.checkout.branch)}@${inlineSafe(packet.checkout.headSha)}`
      : "workspace";
    lines.push(
      `[Handoff v1 ${packet.mode}: ${inlineSafe(packet.source.provider)}/${inlineSafe(packet.source.model)} -> ${inlineSafe(packet.target.provider)}/${inlineSafe(packet.target.model)} (pinned) | ${packet.privacy.tier} | ${ck}]`,
    );
    lines.push(`${request ? "The thread began with" : "Goal"}: ${escapePromptMarkup(goal)}`);
    if (packet.acceptanceCriteria.length > 0) {
      lines.push(`Accept: ${packet.acceptanceCriteria.map(safeBullet).join("; ")}`);
    }
    if (packet.decisions.length > 0) {
      lines.push("Decisions:", ...packet.decisions.map(decisionLine));
    }
    lines.push(...memoryLines(packet));
    if (packet.artifacts.length > 0) {
      lines.push(
        `Artifacts: ${packet.artifacts.map((a) => `${inlineSafe(a.label)} (${a.mimeType}, ${a.deliveryMode})`).join(", ")}`,
      );
    }
    if (packet.checkout.dirtyFiles.length > 0) {
      const fileWord = packet.checkout.dirtyFiles.length === 1 ? "file" : "files";
      lines.push(`Dirty: ${packet.checkout.dirtyFiles.length} ${fileWord} (${dirtyPreview(packet)})`);
    } else if (packet.checkout.diffExcerpt) {
      const firstLine = packet.checkout.diffExcerpt
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      if (firstLine) {
        const safe = inlineSafe(firstLine);
        const compact = safe.length > 120 ? `${safe.slice(0, 117)}...` : safe;
        lines.push(`Diff: ${compact}`);
      }
    }
    if (digest.recentTurns.length > 0) lines.push(renderTurns(digest.recentTurns, packet.goal));
    if (request) lines.push(`The user asks now: ${escapePromptMarkup(request)}`);
    return lines.join("\n");
  }

  lines.push(`## Dranz HandoffPacket v1 (${packet.mode})`);
  lines.push(`- **From:** \`${inlineSafe(packet.source.provider)}\` (\`${inlineSafe(packet.source.model)}\`)`);
  lines.push(
    `- **Pinned Target:** \`${inlineSafe(packet.target.provider)}\` (\`${inlineSafe(packet.target.model)}\`) — \`allowFallback: false\``,
  );
  lines.push(`- **Privacy Tier:** \`${packet.privacy.tier}\``);
  if (packet.checkout.isGitRepo) {
    lines.push(
      `- **Checkout:** \`${inlineSafe(packet.checkout.projectPath)}\` (\`${inlineSafe(packet.checkout.branch)}\` @ \`${inlineSafe(packet.checkout.headSha)}\`, ${packet.checkout.dirtyFiles.length} dirty)`,
    );
  } else {
    lines.push(`- **Workspace:** \`${inlineSafe(packet.checkout.projectPath)}\``);
  }

  const section = (title: string, body: string[]) => {
    if (body.length > 0) lines.push("", `### ${title}`, ...body);
  };

  section(request ? "What the thread began with" : "Goal", [escapePromptMarkup(goal)]);
  section("Rules & Constraints", (packet.rules ?? []).map((r) => `- ${safeBullet(r)}`));
  section("Acceptance Criteria", packet.acceptanceCriteria.map((c) => `- ${safeBullet(c)}`));
  section("Active Decisions & Invariants", packet.decisions.map(decisionLine));
  section("Open Work", (packet.openWork ?? []).map((item) => `- ${safeBullet(item)}`));
  section("Recent Verification Trail", packet.verificationTrail.map(verificationLine));
  if (packet.setAsideCount && packet.setAsideCount > 0) {
    section("Set-Aside Turns Excluded", [
      `- ${packet.setAsideCount} earlier wrong ${packet.setAsideCount === 1 ? "turn was" : "turns were"} set aside and strictly excluded from this handoff.`,
    ]);
  }
  section("Saved notes", memoryLines(packet));
  section(
    "Dead ends to avoid",
    deadEnds.length > 0 ? ["<dead_ends>", ...deadEnds.map((d) => `- ${quoted(d)}`), "</dead_ends>"] : [],
  );
  section(
    "Attached Artifacts",
    packet.artifacts.map((a) => {
      const modeLabel = a.deliveryMode === "native_media" ? "native media" : "caption reference";
      return `- ${safeBullet(a.label)} (${a.mimeType}, ${modeLabel})${a.captionSummary ? `: ${safeBullet(a.captionSummary)}` : ""}`;
    }),
  );
  section("Git Working Tree", [
    ...(packet.checkout.diffStat ? [fencedBlock("text", packet.checkout.diffStat)] : []),
    ...(packet.checkout.diffExcerpt ? [fencedBlock("diff", packet.checkout.diffExcerpt)] : []),
  ]);
  section("Prior Summary", digest.summaryText ? [escapePromptMarkup(digest.summaryText)] : []);
  const earlier = renderEarlierMessages(digest.earlierUserMessages ?? [], digest.unfitUserMessages, digest.earlierAgentNotes);
  section(digest.earlierAgentNotes?.length ? "What was said before that: the user in full, the agent shortened" : "What the user wrote before that", earlier ? [earlier] : []);
  if (digest.omittedTurnCount > 0) lines.push("", LOOK_BACK);
  section(
    `Recent Context (${digest.omittedTurnCount} earlier turns omitted)`,
    digest.recentTurns.length > 0 ? [renderTurns(digest.recentTurns, packet.goal)] : [],
  );
  section("What was said before about what the user asks now", digest.aboutRequest?.length ? [renderAboutRequest(digest.aboutRequest)] : []);
  section("What the user asks now", request ? [escapePromptMarkup(request), ...(digest.omittedTurnCount > 0 ? ["", LOOK_BACK_FIRST] : [])] : []);

  return lines.join("\n");
}
