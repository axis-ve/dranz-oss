import type { ComponentProps } from "react";
import type { ContextBudgetTelemetry } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { countText, intText } from "../lib/format.js";

export interface ContextSavingsStripProps extends Omit<ComponentProps<"dl">, "children"> {
  telemetry: ContextBudgetTelemetry;
}

/** What the last turn did not have to send again, and which notes went along. Says nothing when there is nothing to say. */
export function ContextSavingsStrip({ telemetry, className, ...rest }: ContextSavingsStripProps) {
  const reasons = [
    [telemetry.excludedStale + telemetry.excludedMissing, "about files that changed"],
    [telemetry.excludedQuarantined, "blocked"],
    [telemetry.excludedExpired, "expired"],
    [telemetry.excludedSuperseded, "replaced by a newer one"],
    [telemetry.excludedOverBudget, "for lack of room"],
  ] as const;
  const leftOut = reasons.reduce((sum, [count]) => sum + count, 0);
  const deadEnds = telemetry.deadEndGuardrails ?? 0;
  const facts: Array<{ name: string; value: string; title?: string; none?: boolean }> = [
    {
      name: "Tokens saved",
      none: telemetry.tokensSaved <= 0,
      value: `${intText(telemetry.tokensSaved)} (${Math.round(telemetry.savingsPct)}%)`,
      title: `${intText(telemetry.rawHistoryTokens)} tokens of conversation sent as ${intText(telemetry.compiledHistoryTokens)}`,
    },
    { name: "Notes used", none: telemetry.memoriesInjected === 0, value: intText(telemetry.memoriesInjected), title: `${intText(telemetry.memoryTokens)} tokens` },
    {
      name: "Left out",
      none: leftOut === 0,
      value: intText(leftOut),
      title: reasons.filter(([count]) => count > 0).map(([count, why]) => `${count} ${why}`).join(", ") || undefined,
    },
    {
      name: "Set aside",
      none: telemetry.quarantinedTurns <= 0,
      value: countText(telemetry.quarantinedTurns, "reply", "replies"),
      title: "Reverted or set-aside replies left out of the prompt",
    },
    {
      name: "Dead ends",
      none: deadEnds <= 0,
      value: `${intText(deadEnds)} avoided`,
      title: "Failed attempts kept as short guardrails so models do not repeat them",
    },
  ];
  const shown = facts.filter((fact) => !fact.none);
  if (shown.length === 0) return null;
  return (
    <dl
      data-slot="context-savings-strip"
      aria-label="The last turn"
      className={cn("m-0 flex w-full min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums", className)}
      {...rest}
    >
      <span aria-hidden="true">Last turn</span>
      {shown.map((fact) => (
        <div key={fact.name} className="flex gap-2" title={fact.title}>
          <dt>{fact.name}</dt>
          <dd className="m-0 font-medium text-foreground">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}
