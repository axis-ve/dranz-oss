"use client";

import type { ProviderId } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { sinceText } from "../lib/format.js";
import { DIVIDED_LIST, ROW_STRETCH_BUTTON } from "../lib/surfaces.js";
import { useNow } from "../lib/use-now.js";
import { Button } from "./Button.js";
import { Lamp, LAMP_PRESETS, type LampPreset } from "./Lamp.js";
import { Card, CardEmpty, type CardFrameProps } from "./Card.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Truncate } from "./Text.js";

export type QueueRunState = "running" | "queued" | "held" | "done" | "failed";

export interface QueueRun {
  id: string;
  title: string;
  /** `held` needs something from a person before it can start. Say what in `note`. */
  state: QueueRunState;
  provider?: ProviderId;
  /** Who or what started it. */
  owner?: string;
  /** Where it runs, or why it is held or failed. */
  note?: string;
  /** When it entered this state. Shown as how long ago. */
  since?: string;
}

export interface RunQueueProps extends CardFrameProps {
  title?: string;
  /** In the order they will run. */
  runs: QueueRun[];
  /** How many run at once. */
  slots?: number;
  /** Moves a queued run to the front. */
  onRunNext?: (id: string) => void;
  /** Stops a running run or takes a waiting one out. */
  onCancel?: (id: string) => void;
  onOpen?: (id: string) => void;
  /** A fixed time in ms, for tests and stills. Leave it out to let times count up. */
  now?: number;
}

const LOOK: Record<QueueRunState, LampPreset & { word: string }> = {
  running: { word: "Running", ...LAMP_PRESETS.busy }, queued: { word: "Queued", ...LAMP_PRESETS.todo },
  held: { word: "Held", ...LAMP_PRESETS.wait }, done: { word: "Done", ...LAMP_PRESETS.ok }, failed: { word: "Failed", ...LAMP_PRESETS.stop },
};

/** Agent runs on shared machines: what runs now, what is next, and what a person is holding up. */
export function RunQueue({ title = "Runs", runs, slots, onRunNext, onCancel, onOpen, now: fixedNow, ref, ...frame }: RunQueueProps) {
  const now = useNow(1_000, fixedNow);
  const running = runs.filter((r) => r.state === "running").length;
  const queued = runs.filter((r) => r.state === "queued");
  const waiting = queued.length + runs.filter((r) => r.state === "held").length;
  const count = `${slots ? `${running} of ${slots} running` : `${running} running`}${waiting ? `, ${waiting} waiting` : ""}`;

  return (
    <Card ref={ref} title={title} note={count} {...frame}>
      {runs.length === 0 ? <CardEmpty>Nothing is running or waiting.</CardEmpty> : null}
      <ul className={DIVIDED_LIST}>
        {runs.map((run) => {
          const look = LOOK[run.state];
          const place = run.state === "queued" ? queued.indexOf(run) + 1 : 0;
          const active = run.state === "running" || run.state === "queued" || run.state === "held";
          const meta = [run.note, run.owner].filter(Boolean).join(" · ");
          return (
            <li key={run.id} className={cn("relative flex h-12 items-center gap-3 px-3", onOpen && "transition-colors hover:bg-foreground/5")}>
              <Lamp mode={look.mode} tone={look.tone} label={look.word} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  {run.provider ? <ProviderIcon provider={run.provider} size={14} /> : null}
                  {onOpen ? (
                    // The name is the button, and its target covers the row.
                    <button type="button" className={ROW_STRETCH_BUTTON} onClick={() => onOpen(run.id)}><Truncate>{run.title}</Truncate></button>
                  ) : <Truncate>{run.title}</Truncate>}
                </div>
                <Truncate className={cn("text-xs", run.state === "failed" ? "text-stop-ink" : "text-muted-foreground")}>{meta || look.word}</Truncate>
              </div>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {place ? (place === 1 ? "Next" : `No. ${place}`) : sinceText(run.since, now) ?? look.word}
              </span>
              {onRunNext || onCancel ? (
                <div className={cn("relative flex shrink-0 justify-end", onRunNext && onCancel ? "w-16" : "w-8")}>
                  {onRunNext && place > 1 ? (
                    <Button variant="ghost" size="dense" iconOnly sign="arrow-up" flush={onCancel ? undefined : "end"} aria-label={`Run ${run.title} next`} title="Run next" onClick={() => onRunNext(run.id)} />
                  ) : null}
                  {onCancel && active ? (
                    <Button
                      variant="ghost" size="dense" iconOnly flush="end" sign={run.state === "running" ? "stop" : "close"}
                      aria-label={run.state === "running" ? `Stop ${run.title}` : `Remove ${run.title}`}
                      title={run.state === "running" ? "Stop" : "Remove"} onClick={() => onCancel(run.id)}
                    />
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
