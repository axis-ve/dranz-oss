"use client";

import { useRef, type ComponentProps, type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { cn } from "../lib/cn.js";
import { useKeptOpen } from "../lib/kept-open.js";
import { stepsInWords, toolWords } from "../lib/tool-words.js";
import { CodeBlock } from "./CodeBlock.js";
import { Lamp } from "./Lamp.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";
import { Thinking } from "./Thinking.js";

/** One thing an agent did while it worked: a command, a file it read, a search. */
export interface AgentStepData {
  id: string;
  /** The tool's own name, for example "Bash" or "read_file". Shown in plain words when the kit knows it. */
  name: string;
  /** `refused` when it did not run because it was not allowed. */
  status: "running" | "completed" | "failed" | "refused";
  /** What it worked on, on one line: the command, the path, the query. */
  detail?: string;
  /** Where this step ran (e.g. "On this computer · Ollama", "Sent to Venice"). */
  locationLabel?: string;
  /** What came back. Opens under the row. */
  output?: string;
  /** What it returned, for a card of your own. */
  data?: unknown;
  /** Not a tool but a stretch of thinking: its words are the `output`. `ms` is how long it took, once it is over. */
  thought?: { ms?: number };
}

/** Your own drawing of what a tool returned, by the tool's name. */
export type StepCards = Record<string, (data: any, step: AgentStepData) => ReactNode>;

export interface AgentStepProps extends Omit<ComponentProps<"div">, "children"> {
  step: AgentStepData;
  /** Replaces the words made from the tool's name. */
  label?: string;
  open?: boolean;
  /** Opens by itself when the step failed, unless you say otherwise. */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shown when opened, in place of the plain output. A `DiffView`, for example. */
  children?: ReactNode;
}

/** Past this, output is cut: a log of megabytes would freeze the page. */
const OUTPUT_LIMIT = 20_000;
const ROW = "flex h-8 w-full min-w-0 items-center gap-2 text-left text-sm text-muted-foreground";

/** One quiet row for one tool call. It opens when there is output to read. */
export function AgentStep({ step, label, open, defaultOpen, onOpenChange, children, className, ...rest }: AgentStepProps) {
  const { status, detail, output } = step;
  const words = toolWords(step.name);
  const [ownOpen, setOwnOpen] = useKeptOpen(`step:${step.id}`, defaultOpen ?? status === "failed", onOpenChange);
  const undone = status === "failed" || status === "refused";
  const head = (
    <>
      <span className="grid size-4 shrink-0 place-items-center">
        {status === "running" ? <Lamp mode="busy" /> : undone ? <Lamp mode="hollow" tone={status === "failed" ? "stop" : undefined} /> : <Sign name={words.sign} />}
      </span>
      <span className={cn("truncate", detail ? "max-w-3/4 shrink-0" : "min-w-0")} title={!label && step.name.startsWith("mcp__") ? step.name : undefined}>
        {label ?? (status === "running" ? words.doing : undone ? words.act : words.done)}
      </span>
      {undone ? <span className={cn("shrink-0", status === "failed" ? "text-stop-ink" : "text-foreground")}>{status === "failed" ? "Failed" : "Not allowed"}</span> : null}
      {detail ? <Truncate className="text-xs">{detail}</Truncate> : null}
      {step.locationLabel ? <span data-slot="step-location" className="ml-auto shrink-0 text-xs text-muted-foreground">{step.locationLabel}</span> : null}
    </>
  );

  if (!children && !output) {
    return <div data-slot="tool-step" data-status={status} className={cn(ROW, className)} {...rest}>{head}</div>;
  }
  return (
    <Collapsible.Root data-slot="tool-step" data-status={status} open={open ?? ownOpen} onOpenChange={setOwnOpen} className={cn("w-full min-w-0", className)} {...rest}>
      <Collapsible.Trigger className={cn(ROW, "group cursor-pointer transition-colors hover:text-foreground")}>
        {head}
        <Sign name="open-row" className="group-data-[state=open]:rotate-90" />
      </Collapsible.Trigger>
      <Collapsible.Content className="pt-1 pb-2">
        {children ?? (
          <CodeBlock bare className="max-h-72 rounded-md border border-border" code={output!.length > OUTPUT_LIMIT ? `${output!.slice(0, OUTPUT_LIMIT)}\n… the rest is not shown` : output!} />
        )}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

export interface AgentStepListProps extends Omit<ComponentProps<"div">, "children"> {
  items: AgentStepData[];
  /** Draws one step your way. Return an `AgentStep`, or anything else. */
  children?: (step: AgentStepData) => ReactNode;
  /** `{ lookup_order: (order) => <OrderCard {...order} /> }`. A step with a card stands alone, with the card under it. */
  cards?: StepCards;
}

/** Finished steps in a row stand together. One that runs, failed or was not allowed always stands alone. */
function inGroups(items: AgentStepData[], apart: (step: AgentStepData) => boolean): AgentStepData[][] {
  const groups: AgentStepData[][] = [];
  for (const step of items) {
    const last = groups.at(-1);
    if (step.status === "completed" && last?.[0]!.status === "completed" && !apart(step) && !apart(last[0]!)) last.push(step);
    else groups.push([step]);
  }
  return groups;
}

/**
 * The steps of one reply. A run of finished steps is one line, "Read 12 files, ran 3 commands", that opens to
 * show each of them. What runs now and what went wrong is never folded away.
 */
export function AgentStepList({ items, children, cards, className, ...rest }: AgentStepListProps) {
  if (items.length === 0) return null;
  const hasCard = (step: AgentStepData) => step.status === "completed" && step.data !== undefined && cards?.[step.name] !== undefined;
  const draw = (step: AgentStepData) => (step.thought ? (
    <Thinking key={step.id} name={step.id} text={step.output} running={step.status === "running"} ms={step.thought.ms} />
  ) : hasCard(step) ? (
    <div key={step.id} data-slot="step-card" className="flex w-full min-w-0 flex-col gap-1 pb-2">
      <AgentStep step={{ ...step, output: undefined }} />
      {cards![step.name]!(step.data, step)}
    </div>
  ) : children ? <div key={step.id}>{children(step)}</div> : <AgentStep key={step.id} step={step} />);
  return (
    <div data-slot="agent-step-list" className={cn("flex w-full min-w-0 flex-col", className)} {...rest}>
      {inGroups(items, hasCard).map((group) => <StepGroup key={group[0]!.id} steps={group} draw={draw} />)}
    </div>
  );
}

/** What was done, or how long it only thought. */
function groupInWords(steps: AgentStepData[]): string {
  const done = steps.filter((step) => !step.thought);
  if (done.length > 0) return stepsInWords(done);
  return `Thought for ${Math.max(1, Math.round(steps.reduce((sum, step) => sum + (step.thought?.ms ?? 0), 0) / 1_000))} s`;
}

/**
 * One step stands here alone, as it is. When others join it, they fold into a line, unless somebody has opened it or
 * stands on it: then the line comes above, and what they read stays where it is.
 */
function StepGroup({ steps, draw }: { steps: AgentStepData[]; draw: (step: AgentStepData) => ReactNode }) {
  const many = steps.length > 1;
  const content = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const alone = useRef(true);
  const inUse = useRef(false);
  // Read while rendering: once the line is there, the step is folded away and the focus with it.
  if (many && alone.current) {
    alone.current = false;
    const at = content.current;
    inUse.current = at !== null && (at.contains(document.activeElement) || (pressed.current && at.querySelector("[data-state=open]") !== null));
  }
  const [open, setOpen] = useKeptOpen(`steps:${steps[0]!.id}`, inUse.current);
  const places = [...new Set(steps.filter((step) => !step.thought).map((step) => step.locationLabel))];
  return (
    <Collapsible.Root data-slot={many ? "agent-step-group" : undefined} open={open || !many} onOpenChange={setOpen} className="w-full min-w-0">
      {many ? (
        <Collapsible.Trigger className={cn(ROW, "group cursor-pointer transition-colors hover:text-foreground")}>
          <Truncate>{groupInWords(steps)}</Truncate>
          <Sign name="open-row" className="group-data-[state=open]:rotate-90" />
          {places.length === 1 && places[0] ? <span data-slot="step-location" className="ml-auto shrink-0 text-xs text-muted-foreground">{places[0]}</span> : null}
        </Collapsible.Trigger>
      ) : null}
      <Collapsible.Content ref={content} onClick={() => { pressed.current = true; }} className={many ? "pb-1" : undefined}>{steps.map(draw)}</Collapsible.Content>
    </Collapsible.Root>
  );
}
