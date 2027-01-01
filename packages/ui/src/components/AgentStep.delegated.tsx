"use client";

import type { ComponentProps, ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import type { ProviderId, RefusedBy, UsageRecord } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { countText, moneyText } from "../lib/format.js";
import { useKeptOpen } from "../lib/kept-open.js";
import { providerShortLabel } from "../lib/providers.js";
import { Lamp } from "./Lamp.js";
import { Markdown } from "./Markdown.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign } from "./Sign.js";
import { Thinking } from "./Thinking.js";
import { Truncate } from "./Text.js";
import { AgentStepList, type AgentStepData } from "./AgentStep.js";

export interface AgentStepDelegatedProps extends Omit<ComponentProps<typeof Collapsible.Root>, "children"> {
  provider: ProviderId;
  model: string;
  /** The provider's own name for the model. Falls back to the id. */
  modelLabel?: string;
  /** What it was asked to do. The row shows the first line, and all of it when open. */
  goal: string;
  /** What it did, oldest first. Shown when open. */
  steps?: AgentStepData[];
  /** Draws one of those steps your way. */
  renderStep?: (step: AgentStepData) => ReactNode;
  /** `refused` when it was not allowed to do its work, `stopped` when the user ended it. */
  status: "running" | "completed" | "failed" | "refused" | "stopped";
  /** Its answer, as Markdown. */
  summary?: string;
  artifactCount?: number;
  decisionCount?: number;
  usage?: UsageRecord;
  /** Why it failed. */
  error?: string;
  /** Who said no, for a refused one. */
  refusedBy?: RefusedBy;
}

const WORDS: Record<AgentStepDelegatedProps["status"], (name: string) => string> = {
  running: (name) => `Working with ${name}`, completed: (name) => `Asked ${name}`, failed: (name) => `Failed: ${name}`,
  refused: (name) => `${name} was not allowed`, stopped: (name) => `Stopped ${name}`,
};

const REFUSED: Record<RefusedBy, string> = {
  person: "You said no to its work, so nothing was changed.",
  nobody: "Nobody answered its question, so nothing was changed.",
  rules: "The rules do not allow its work, so nothing was changed.",
};

/** One line for work a model did for another one. It opens to show the question and the answer. */
export function AgentStepDelegated({
  provider, model, modelLabel, goal, steps = [], renderStep, status, summary,
  artifactCount = 0, decisionCount = 0, usage, error, refusedBy, open, defaultOpen = false, onOpenChange, className, ...rest
}: AgentStepDelegatedProps) {
  const [ownOpen, setOwnOpen] = useKeptOpen(`asked:${provider}:${goal}`, defaultOpen, onOpenChange);
  const undone = status === "failed" || status === "refused";
  const failed = status === "failed";
  const [firstLine = "", ...others] = goal.trim().split("\n");
  const brief = others.join(" ").trim();
  const why = status === "refused" && refusedBy ? REFUSED[refusedBy] : undone ? error : undefined;
  const costText = usage?.billingKind === "local_free" ? "free"
    : usage?.billingKind === "subscription" ? "in your plan"
    : usage ? (usage.estimatedCostUsd == null ? "cost unknown" : moneyText(usage.estimatedCostUsd)) : "";
  const metaParts = [modelLabel ?? model, artifactCount > 0 && countText(artifactCount, "file"), decisionCount > 0 && countText(decisionCount, "decision"), costText].filter(Boolean);

  return (
    <Collapsible.Root data-slot="step-row" open={open ?? ownOpen} onOpenChange={setOwnOpen} className={cn("@container/step w-full min-w-0 text-sm", className)} {...rest}>
      <Collapsible.Trigger className="group flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 text-left text-muted-foreground transition-colors hover:text-foreground">
        <span className="grid size-4 shrink-0 place-items-center">
          {status === "running" ? <Lamp mode="busy" /> : undone ? <Lamp mode="hollow" tone={failed ? "stop" : undefined} /> : <ProviderIcon provider={provider} size={16} />}
        </span>
        <Truncate className={cn("max-w-full shrink-0 font-medium", failed ? "text-stop-ink" : status === "stopped" ? "text-muted-foreground" : "text-foreground")}>{WORDS[status](providerShortLabel(provider))}</Truncate>
        <Truncate className={cn("ml-1 min-w-16 flex-1 text-xs", status !== "running" && "group-data-[state=open]:invisible")}>{firstLine}</Truncate>
        {metaParts.length > 0 ? <span className="ml-1 shrink-0 text-xs tabular-nums @max-lg/step:hidden">{metaParts.join(" · ")}</span> : null}
        <Sign name="open-row" className="group-data-[state=open]:rotate-90" />
      </Collapsible.Trigger>
      <Collapsible.Content className="flex flex-col gap-3 pb-2 pl-6 pt-1">
        {/* While it works, what it does has the room. The first line of what it was asked is above, the rest is short. */}
        {status !== "running" ? <p className="m-0 max-w-[68ch] leading-5 whitespace-pre-line text-muted-foreground wrap-break-word">{goal}</p>
          : brief ? <Truncate title={goal} className="max-w-[68ch] leading-5 text-muted-foreground">{brief}</Truncate> : null}
        <AgentStepList items={steps}>{renderStep}</AgentStepList>
        {status === "running" && !summary && !steps.some((step) => step.status === "running") ? <Thinking running name={`asked:${goal}`} /> : null}
        {summary ? <Markdown content={summary} /> : null}
        {why ? <p className={cn("m-0 leading-5 wrap-break-word", failed ? "text-stop-ink" : "text-foreground")}>{why}</p> : null}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
