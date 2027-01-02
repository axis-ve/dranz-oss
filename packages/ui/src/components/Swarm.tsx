"use client";

import { useId, type ComponentProps, type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import type { SwarmPhase, SwarmSnapshot, SwarmTask } from "@dranz-oss/protocol";
import { AgentStatusLine } from "../lib/agent-status.js";
import { agentLine, clashes, stopwatch, type AgentLine } from "../lib/agent-words.js";
import { cn } from "../lib/cn.js";
import { countText, moneyText } from "../lib/format.js";
import { useKeptOpen } from "../lib/kept-open.js";
import { providerShortLabel } from "../lib/providers.js";
import { SHIMMER } from "../lib/shimmer.js";
import { CARD_SURFACE, DIVIDED_LIST } from "../lib/surfaces.js";
import { useNow } from "../lib/use-now.js";
import { ActivityTrace } from "./ActivityTrace.js";
import { Button } from "./Button.js";
import { Input } from "./Input.js";
import { Lamp, LAMP_PRESETS, type LampPreset } from "./Lamp.js";
import { Markdown } from "./Markdown.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign } from "./Sign.js";
import { plainModelLabel, SwarmModels, SwarmScore, SwarmStats, useGoingOn, type ModelLabel } from "./Swarm.bar.js";
import { AgentCount, MOST_AGENTS } from "./AgentCount.js";
import { PathText, Truncate } from "./Text.js";

export type { ModelLabel };

export interface SwarmProps extends Omit<ComponentProps<"section">, "children"> {
  /** Every task and the agent on it, or null before the first run. */
  snapshot: SwarmSnapshot | null;
  /** How many agents may work at once, up to 8. */
  maxWorkers: number;
  /** Shows the buttons that change `maxWorkers`. */
  onMaxWorkersChange?: (n: number) => void;
  /** The job in the text field. */
  goal?: string;
  onGoalChange?: (goal: string) => void;
  /** Shows the text field and Start. */
  onStart?: (goal: string, maxWorkers: number) => void;
  onStop?: () => void;
  /** Shows "Go on" once it has ended, to run what was not finished again. */
  onGoOn?: () => void;
  onClose?: () => void;
  /** Its name. Without one, the first sentence of the job. */
  title?: string;
  /** One bar: the models, what goes on right now, the run in small squares, and the numbers. */
  folded?: boolean;
  /** Lets it fold itself, and says how it starts. For one that stands in a conversation. */
  defaultFolded?: boolean;
  /** Shows a button that folds it while it runs. Without it, `onClose` has the only button. */
  onFoldedChange?: (folded: boolean) => void;
  /** The name people know a model by. Without it, the provider's name and the id. */
  modelLabel?: ModelLabel;
  /** The task that is open at first. */
  defaultOpenId?: string;
  /** A fixed time in ms, for tests and stills. Leave it out to let the clocks run. */
  now?: number;
}

const NO_TASKS: readonly SwarmTask[] = [];
const ACTIVE = new Set<SwarmPhase>(["planning", "working", "joining"]);
// The clock all traces share grows in steps, so they stand still between them.
const SPANS = [30, 60, 120, 300, 600, 1_200, 1_800, 3_600, 7_200, 14_400].map((s) => s * 1_000);

function Detail({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-xs text-muted-foreground">{name}</dt>
      <dd className="m-0 min-w-0">{children}</dd>
    </div>
  );
}

interface SwarmRowProps {
  task: SwarmTask; name: string; from: number; now: number; span: number; defaultOpen: boolean;
  /** One of a council: the name of its model. */
  memberOn?: string;
}

/** What one of a council does now. It answers, and then reads what the others said. */
function memberLine(task: SwarmTask): AgentLine {
  if (task.state === "waiting") return { words: "Starts in a moment" };
  if (task.state === "done") return task.error ? { words: "Answered, and did not compare" } : { words: task.reply ? "Answered and compared" : "Answered" };
  return task.state === "working" && task.summary && !task.step ? { words: "Reading the other answers" } : agentLine(task);
}

function SwarmRow({ task, name, from, now, span, defaultOpen, memberOn }: SwarmRowProps) {
  const [open, setOpen] = useKeptOpen(name, defaultOpen);
  const detailId = useId();
  const busy = task.state === "working" || task.state === "asking";
  const start = task.startedAt ? Date.parse(task.startedAt) : undefined;
  const took = start === undefined ? 0 : task.durationMs ?? Math.max(0, now - start);
  const conflicts = new Set(task.conflictFiles);

  return (
    <li className="min-w-0">
      <button
        type="button" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen(!open)}
        className="grid w-full min-w-0 cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-center min-h-12 gap-x-3 gap-y-2 px-3 py-1 text-left transition-colors outline-none hover:bg-foreground/5 focus-visible:outline-[1.5px] focus-visible:-outline-offset-2 focus-visible:outline-ring @2xl:grid-cols-[1rem_minmax(0,8fr)_minmax(0,5fr)_auto]"
      >
        <ProviderIcon provider={task.provider} size={16} className={cn(task.state === "waiting" && "opacity-50")} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <Truncate className={cn("font-medium", memberOn && "shrink-0", !busy && task.state !== "done" && task.state !== "failed" && "text-muted-foreground")}>{task.title}</Truncate>
            {memberOn ? <Truncate className="text-xs text-muted-foreground">{memberOn}</Truncate> : null}
          </span>
          <AgentStatusLine line={memberOn === undefined ? agentLine(task) : memberLine(task)} />
        </span>
        <ActivityTrace
          className="order-last col-start-2 col-end-4 @2xl:order-none @2xl:col-auto"
          activity={task.activity} activityMs={task.activityMs} provider={task.provider}
          offsetMs={start === undefined ? 0 : start - from} durationMs={took} spanMs={span}
          end={task.state === "working" ? "live" : task.state === "asking" ? "wait" : task.state === "failed" ? "stop" : undefined}
        />
        <span className="flex w-16 items-center justify-end gap-2 text-xs tabular-nums text-muted-foreground">
          {start === undefined ? "" : stopwatch(took)}
          <Sign name="open-menu" className={cn("size-3 shrink-0", open && "rotate-180")} />
        </span>
      </button>

      {/* The same columns as the row, so what opens stands under the name. */}
      <div id={detailId} hidden={!open} className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3 px-3 pt-2 pb-4 [&[hidden]]:hidden">
        <dl className="col-start-2 m-0 flex min-w-0 flex-col gap-4">
          {task.error ? <Detail name="What went wrong"><p className="m-0 text-stop-ink [overflow-wrap:anywhere]">{task.error}</p></Detail> : null}
          {task.brief ? <Detail name="Its task"><p className="m-0 max-w-prose">{task.brief}</p></Detail> : null}
          {task.summary ? <Detail name={memberOn === undefined ? "What it said" : "Its own answer"}><Markdown content={task.summary} /></Detail> : null}
          {task.reply ? <Detail name="After reading the others"><Markdown content={task.reply} /></Detail> : null}
          {task.changes?.files.length ? (
            <Detail name={`Changed files, ${task.changes.insertions} lines added and ${task.changes.deletions} removed`}>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {task.changes.files.map((file) => (
                  <li key={file} className="flex min-w-0 items-center gap-2">
                    <PathText path={file} className="min-w-0" />
                    {conflicts.has(file) ? <span className="shrink-0 text-xs text-stop-ink">Clashes</span> : null}
                  </li>
                ))}
              </ul>
            </Detail>
          ) : null}
          <Detail name="Done by">
            <Truncate>
              {[providerShortLabel(task.provider), task.model, task.tokens === undefined ? null : countText(task.tokens, "token"), task.sharedFolder && start !== undefined ? "in the project folder itself" : null].filter(Boolean).join(", ")}
            </Truncate>
          </Detail>
        </dl>
      </div>
    </li>
  );
}

/** How a run stands in words: "2 working, 1 needs you, 1 done". Short: "1 of 3 done, 1 needs you". */
function standing(snapshot: SwarmSnapshot, short = false): string {
  if (snapshot.phase === "planning") return "Splitting the job into tasks";
  if (snapshot.phase === "joining") return "Putting the work together";
  if (snapshot.tasks.length === 0 && snapshot.note) return snapshot.note;
  const n = { working: 0, asking: 0, waiting: 0, done: 0, clashing: 0, failed: 0, stopped: 0 };
  for (const task of snapshot.tasks) n[clashes(task) ? "clashing" : task.state]++;
  if (n.done > 1 && n.done === snapshot.tasks.length) return `All ${n.done} done`;
  if (short) n.working = n.waiting = 0;
  return [
    n.working && `${n.working} working`,
    n.asking && `${n.asking} ${n.asking === 1 ? "needs" : "need"} you`,
    n.waiting && `${n.waiting} waiting`,
    short ? `${n.done} of ${snapshot.tasks.length} done` : n.done && `${n.done} done`,
    n.clashing && `${n.clashing} ${n.clashing === 1 ? "clashes" : "clash"}`,
    n.failed && `${n.failed} failed`,
    n.stopped && `${n.stopped} stopped`,
  ].filter(Boolean).join(", ") || "Nothing to do";
}

/** The same for a council: "2 of 4 answered". */
function councilStanding({ phase, tasks, note }: SwarmSnapshot): string {
  if (phase === "joining") return "Writing the result";
  if (phase === "failed" && note) return note;
  const answered = tasks.filter((task) => task.summary).length;
  const failed = tasks.filter((task) => task.state === "failed").length;
  const open = tasks.some((task) => !task.summary && task.state !== "failed");
  if (phase === "working" && answered > 0 && !open) return "Reading each other's answers";
  const stopped = tasks.filter((task) => task.state === "stopped").length;
  return [
    answered === tasks.length ? `All ${answered} answered` : `${answered} of ${tasks.length} answered`,
    failed && `${failed} missing`, stopped && `${stopped} stopped`, phase === "stopped" && !stopped && "stopped before the result",
  ].filter(Boolean).join(", ");
}

/** The first sentence of a job. The rest is in the conversation. */
const nameOf = (goal: string): string => {
  const line = goal.trim().split("\n")[0]!;
  return /^(.{12,}?)(?<!\b\w\.\w)[.!?]\s+(?![a-z])/.exec(line)?.[1] ?? line;
};

/** Several agents on one job: what each one does right now, when it needs you, and what came of it. With a `max-h-…` class only the tasks scroll. */
export function Swarm({
  snapshot, maxWorkers, onMaxWorkersChange, goal, onGoalChange, onStart, onStop, onGoOn, onClose, title, folded: foldedFromOutside, defaultFolded, onFoldedChange: tellFolded, modelLabel = plainModelLabel, defaultOpenId, now: fixedNow, className, ...rest
}: SwarmProps) {
  const [text, setText] = useControllableState({ prop: goal, defaultProp: "", onChange: onGoalChange });
  const council = snapshot?.kind === "council";
  const [open, setOpen] = useKeptOpen(`swarm:${snapshot?.swarmId}`, !defaultFolded);
  const folded = foldedFromOutside ?? !open;
  const onFoldedChange = tellFolded ?? (defaultFolded === undefined ? undefined : (next: boolean) => setOpen(!next));
  const active = snapshot !== null && ACTIVE.has(snapshot.phase);
  // Only a run that goes on needs a clock. Until the page has one, the last message is the time.
  const clock = useNow(1_000, fixedNow ?? (active ? undefined : 0)) ?? 0;
  const from = snapshot ? Date.parse(snapshot.startedAt) : 0;
  // A finished run stops its clock. A message can also be newer than the last tick.
  const now = snapshot ? (active ? Math.max(clock, Date.parse(snapshot.updatedAt)) : Date.parse(snapshot.updatedAt)) : clock;
  const elapsed = now - from;
  const span = (active && SPANS.find((s) => s >= elapsed)) || elapsed;
  const most = Math.min(MOST_AGENTS, Math.max(1, maxWorkers));
  const goingOn = useGoingOn(snapshot?.tasks ?? NO_TASKS);
  const oneLine = text.replace(/\s*[\r\n]+\s*/g, " ");
  const attention = snapshot?.tasks.some((task) => task.state === "asking" || clashes(task)) ?? false;
  const lamp: LampPreset = attention ? LAMP_PRESETS.wait
    : active ? LAMP_PRESETS.busy
    : snapshot?.phase === "failed" ? LAMP_PRESETS.stop
    : snapshot?.phase === "done" ? (snapshot.tasks.some((task) => task.state === "failed") ? { mode: "on" } : LAMP_PRESETS.ok)
    : LAMP_PRESETS.off;

  // On a phone, what was finished and the button need the room.
  const goesOn = Boolean(!active && snapshot && onGoOn);
  const folds = Boolean(onFoldedChange && snapshot?.tasks.length);

  return (
    <Collapsible.Root asChild open={!folded}>
      <section
        data-slot="swarm" aria-label={council ? "Council" : "Swarm"}
        className={cn("@container flex w-full min-w-0 flex-col divide-border font-sans text-sm text-foreground", (!folded || (!active && onStart)) && "divide-y", CARD_SURFACE, className)}
        {...rest}
      >
        {/* The whole bar opens it, for a mouse. From the keyboard it is the button at its end. */}
        <header
          className={cn("group/bar flex min-h-14 shrink-0 items-center gap-2 px-3 py-2", folds && "cursor-pointer transition-colors duration-150 hover:bg-foreground/4")}
          onClick={folds ? (event) => { if (!(event.target as Element).closest("button")) onFoldedChange!(!folded); } : undefined}
        >
          {snapshot?.tasks.length && folded ? <span className={cn("flex", goesOn && "@max-md:hidden")}><SwarmModels tasks={snapshot.tasks} modelLabel={modelLabel} /></span> : null}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <Truncate className="font-medium">{title ?? (council ? "Council" : (snapshot && nameOf(snapshot.goal)) || "Swarm")}</Truncate>
            <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              {snapshot ? <Lamp {...lamp} /> : null}
              <Truncate role="status" className={cn(folded && "@md:shrink-0")}>{snapshot ? (council ? councilStanding(snapshot) : standing(snapshot, folded && active)) : "Split one job between several agents"}</Truncate>
              {snapshot && folded && active && goingOn ? (
                <span key={goingOn} className="flex min-w-0 pl-1 motion-safe:animate-[lit-on_140ms_ease-out] @max-md:hidden">
                  <Truncate className={cn(attention ? "text-wait-ink" : SHIMMER)}>{goingOn}</Truncate>
                </span>
              ) : null}
              {snapshot?.tasks.length && folded && !active && !council ? <SwarmStats snapshot={snapshot} modelLabel={modelLabel} /> : null}
            </span>
          </div>
          {snapshot?.tasks.length && folded ? (
            <>
              <SwarmScore tasks={snapshot.tasks} from={from} now={now} span={span} active={active} />
              <span className={cn("min-w-10 shrink-0 text-right tabular-nums", goesOn && "@max-md:hidden")}>{stopwatch(elapsed)}</span>
            </>
          ) : null}
          {/* The key gives Stop its own button, so focus left on Start can't land on it. */}
          {active && onStop ? <Button key="stop" variant="outline" size="dense" onClick={onStop}>Stop</Button> : null}
          {goesOn ? <Button key="go-on" variant="outline" size="dense" onClick={onGoOn}>Go on</Button> : null}
          {/* Work that goes on cannot be closed, only made small. */}
          {folds ? (
            <Button
              variant="ghost" size="dense" iconOnly flush={active || !onClose ? "end" : undefined} sign="open-menu" className={cn("group-hover/bar:text-foreground *:transition-transform *:duration-150 *:ease-out", folded ? "motion-safe:group-hover/bar:*:translate-y-0.5" : "*:rotate-180")}
              aria-expanded={!folded} aria-label={folded ? "Show each agent" : "Make it small"} title={folded ? "Show each agent" : "Make it small"} onClick={() => onFoldedChange!(!folded)}
            />
          ) : null}
          {onClose && !(active && onFoldedChange) ? <Button variant="ghost" size="dense" iconOnly flush="end" sign="close" aria-label="Close swarm" onClick={onClose} /> : null}
        </header>

        {snapshot ? (
          <Collapsible.Content className="flex min-h-0 flex-auto flex-col divide-y divide-border overflow-hidden motion-safe:data-[state=closed]:animate-[lit-fold_110ms_ease-out] motion-safe:data-[state=open]:animate-[lit-unfold_160ms_cubic-bezier(0.16,1,0.3,1)]">
            {snapshot.tasks.length ? (
              <ul className={cn(DIVIDED_LIST, "min-h-0 flex-auto overflow-y-auto")}>
                {snapshot.tasks.map((task) => (
                  <SwarmRow key={`${snapshot.swarmId} ${task.id}`} name={`${snapshot.swarmId} ${task.id}`} memberOn={council ? (task.model ? modelLabel(task.provider, task.model) : "") : undefined} task={task} from={from} now={now} span={span} defaultOpen={task.id === defaultOpenId} />
                ))}
              </ul>
            ) : null}
            <p className="m-0 flex h-8 shrink-0 items-center gap-4 px-3 text-xs tabular-nums text-muted-foreground">
              <span>{active ? `${stopwatch(elapsed)} so far` : `Took ${stopwatch(elapsed)}`}</span>
              {snapshot.tokens ? <span className="truncate">{countText(snapshot.tokens, "token")}</span> : null}
              {snapshot.costUsd ? <span>{moneyText(snapshot.costUsd)}</span> : null}
            </p>
          </Collapsible.Content>
        ) : null}

        {!active && onStart ? (
          <form
            className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-3"
            onSubmit={(event) => { event.preventDefault(); if (oneLine.trim()) onStart(oneLine.trim(), most); }}
          >
            <Input aria-label="Job for the agents" placeholder="What should they do?" className="min-w-0 flex-[1_1_16rem]" value={oneLine} onChange={(event) => setText(event.target.value)} />
            <div className="flex flex-1 items-center justify-between gap-3 @2xl:flex-none">
              {onMaxWorkersChange ? (
                <AgentCount value={most} onValueChange={onMaxWorkersChange} />
              ) : null}
              <Button type="submit" size="lg" disabled={!oneLine.trim()}>Start</Button>
            </div>
          </form>
        ) : null}
      </section>
    </Collapsible.Root>
  );
}
