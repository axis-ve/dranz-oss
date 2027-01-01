import { looksLikePath, type AgentLine } from "./agent-words.js";
import { cn } from "./cn.js";
import { Lamp, LAMP_PRESETS, type LampPreset } from "../components/Lamp.js";
import { PathText, Truncate } from "../components/Text.js";

export interface AgentStatusLineProps {
  line: AgentLine;
  /** Lamp override. When omitted, shows a wait or stop lamp only when `line.tone` is set. */
  lamp?: LampPreset | null;
  /** Replaces `line.target`, such as a folded branch summary. */
  detail?: string | null;
}

/** One-line status for an agent: optional lamp, action words, and target path or summary. */
export function AgentStatusLine({ line, lamp, detail }: AgentStatusLineProps) {
  const resolvedLamp = lamp === undefined ? (line.tone ? LAMP_PRESETS[line.tone] : null) : lamp;
  const tail = detail ?? line.target;
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {resolvedLamp ? <Lamp {...resolvedLamp} /> : null}
      <Truncate className={cn(tail && "max-w-full shrink-0", line.tone === "wait" && "text-wait-ink", line.tone === "stop" && "text-stop-ink")}>
        {line.words}
      </Truncate>
      {detail ? (
        <Truncate className="min-w-0">{detail}</Truncate>
      ) : line.target ? (
        looksLikePath(line.target) ? <PathText path={line.target} className="min-w-0" /> : <Truncate className="min-w-0">{line.target}</Truncate>
      ) : null}
    </span>
  );
}
