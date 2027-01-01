"use client";

import { useState, type ReactNode } from "react";
import { ApprovalChain, type ApprovalChainProps } from "../components/ApprovalChain.js";
import { Button } from "../components/Button.js";
import { ConnectionList, type Connection } from "../components/ConnectionList.js";
import { DiffView } from "../components/DiffView.js";
import { IncidentTimeline, type TimelineEvent } from "../components/IncidentTimeline.js";
import { Input } from "../components/Input.js";
import { LampStatus } from "../components/Lamp.js";
import { Card, CardEmpty } from "../components/Card.js";
import { RunQueue, type QueueRun } from "../components/RunQueue.js";
import { Truncate } from "../components/Text.js";
import { cn } from "../lib/cn.js";
import type { DiffFile } from "../lib/diff.js";
import { dayClockText, sinceText } from "../lib/format.js";
import { SCREEN_FRAME } from "../lib/surfaces.js";
import { useTimeZone } from "../lib/use-hydrated.js";
import { useNow } from "../lib/use-now.js";

export interface IncidentRoomProps {
  title: string;
  /** Your own word for how bad it is: "Severity 2". */
  severity: string;
  state: "open" | "resolved";
  openedAt: string;
  resolvedAt?: string;
  lead: string;
  timeline: TimelineEvent[];
  runs: QueueRun[];
  slots?: number;
  /** The change that is meant to fix it. */
  change?: { title: string; summary?: string; files: DiffFile[] };
  approval?: Pick<ApprovalChainProps, "request" | "command" | "requestedBy" | "steps" | "yourStepId" | "cannotDecide">;
  /** Where alerts and changes come from. */
  connections?: Connection[];
  /** Buttons at the end of the title row. */
  actions?: ReactNode;
  onNote?: (text: string) => void;
  onDecide?: ApprovalChainProps["onDecide"];
  onRunNext?: (id: string) => void;
  onCancelRun?: (id: string) => void;
  onConnectionAction?: (id: string) => void;
  timeZone?: string;
  /** A fixed time in ms, for tests and stills. */
  now?: number;
  className?: string;
}

/** One screen for one incident: what happened, the fix, who has to approve it, and what is running. */
export function IncidentRoom({
  title, severity, state, openedAt, resolvedAt, lead, timeline, runs, slots, change, approval,
  connections, actions, onNote, onDecide, onRunNext, onCancelRun, onConnectionAction, timeZone: askedZone, now: fixedNow, className,
}: IncidentRoomProps) {
  const now = useNow(30_000, fixedNow);
  const timeZone = useTimeZone(askedZone);
  const [note, setNote] = useState("");
  const age = sinceText(openedAt, resolvedAt ? Date.parse(resolvedAt) : now);
  const stands = state === "open" ? (age ? `Open for ${age}` : "Open") : age ? `Resolved in ${age}` : "Resolved";

  return (
    <div className={cn(SCREEN_FRAME, "lg:h-dvh", className)}>
      <header className="flex shrink-0 items-center gap-x-4 gap-y-3 border-b border-border px-3 py-3 max-sm:flex-wrap">
        <div className="flex min-w-0 flex-1 flex-col gap-1 max-sm:basis-full">
          <h1 className="m-0 text-xl leading-6 font-medium"><Truncate>{title}</Truncate></h1>
          <div className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
            <LampStatus tone={state === "open" ? "wait" : "ok"}>{stands}</LampStatus>
            <Truncate>{`${severity} · ${lead} leads · since ${dayClockText(openedAt, timeZone)}`}</Truncate>
          </div>
        </div>
        {actions ? <div className="flex shrink-0 gap-2">{actions}</div> : null}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 divide-border max-lg:divide-y lg:grid-cols-[minmax(0,4fr)_minmax(0,5fr)_minmax(0,3fr)] lg:divide-x">
        <div className="flex min-h-0 min-w-0 flex-col">
          <IncidentTimeline flush events={timeline} timeZone={timeZone} className="min-h-0 flex-1 lg:overflow-y-auto" />
          {onNote ? (
            <form
              className="flex gap-2 border-t border-border px-3 py-3"
              onSubmit={(e) => { e.preventDefault(); if (!note.trim()) return; onNote(note.trim()); setNote(""); }}
            >
              <Input aria-label="Note" placeholder="Add a note for the others" value={note} onChange={(e) => setNote(e.target.value)} />
              <Button type="submit" variant="outline" size="lg" disabled={!note.trim()}>Add</Button>
            </form>
          ) : null}
        </div>

        <div className="min-h-0 min-w-0 lg:overflow-y-auto">
          {change ? (
            <DiffView flush title={change.title} summary={change.summary} files={change.files} />
          ) : (
            <Card flush title="Proposed fix"><CardEmpty>No change has been proposed yet.</CardEmpty></Card>
          )}
        </div>

        <div className="min-h-0 min-w-0 divide-y divide-border lg:overflow-y-auto">
          {approval ? <ApprovalChain flush {...approval} onDecide={onDecide} timeZone={timeZone} now={fixedNow} /> : null}
          <RunQueue flush runs={runs} slots={slots} onRunNext={onRunNext} onCancel={onCancelRun} now={fixedNow} />
          {connections ? <ConnectionList flush title="Sources" connections={connections} onAction={onConnectionAction} now={fixedNow} /> : null}
        </div>
      </div>
    </div>
  );
}
