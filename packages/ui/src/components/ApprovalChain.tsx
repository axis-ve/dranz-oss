"use client";

import { useRef, useState } from "react";
import { cn } from "../lib/cn.js";
import { clockText, sinceText } from "../lib/format.js";
import { escapeHiddenText } from "../lib/hidden-text.js";
import { useFocusHeir } from "../lib/use-focus-heir.js";
import { useTimeZone } from "../lib/use-hydrated.js";
import { useNow } from "../lib/use-now.js";
import { Button } from "./Button.js";
import { Input } from "./Input.js";
import { Lamp, LAMP_PRESETS, LampStatus, type LampPreset } from "./Lamp.js";
import { Card, type CardFrameProps } from "./Card.js";
import { Truncate } from "./Text.js";

export interface ApprovalChainStep {
  id: string;
  label: string;
  /** `later` is a step that opens when the one before it is complete. */
  state: "approved" | "waiting" | "rejected" | "later";
  /** Different people needed. Defaults to 1. */
  needed?: number;
  /** Who has decided. On a rejected step, the last one is who rejected it. */
  decisions?: Array<{ name: string; at?: string; /** Where they answered: "Phone", "Chat". */ via?: string; note?: string }>;
  /** Who can still approve it. */
  approvers?: string[];
  /** When the step opened. Shown as a waiting time. */
  since?: string;
}

export interface ApprovalChainProps extends CardFrameProps {
  title?: string;
  /** What will happen once everyone has approved. */
  request: string;
  /** The exact command or address, shown in full. */
  command?: string;
  requestedBy?: string;
  steps: ApprovalChainStep[];
  /** The step the person looking at this may decide on. Without it there are no buttons. */
  yourStepId?: string;
  /** Said when they may not decide, for example because they asked for it themselves. */
  cannotDecide?: string;
  onDecide?: (decision: "approve" | "reject", detail: { stepId: string; note?: string }) => void;
  timeZone?: string;
  /** A fixed time in ms, for tests and stills. Leave it out to let waiting times count up. */
  now?: number;
}

const LOOK: Record<ApprovalChainStep["state"], LampPreset> = {
  approved: LAMP_PRESETS.ok, waiting: LAMP_PRESETS.wait, rejected: LAMP_PRESETS.stop, later: LAMP_PRESETS.todo,
};
const nameList = new Intl.ListFormat("en", { type: "disjunction" });

function overall(steps: ApprovalChainStep[]): LampPreset & { word: string } {
  if (steps.some((s) => s.state === "rejected")) return { word: "Rejected", ...LOOK.rejected };
  if (steps.length > 0 && steps.every((s) => s.state === "approved")) return { word: "Approved", ...LOOK.approved };
  const waiting = steps.find((s) => s.state === "waiting");
  return { word: waiting ? `Waiting for ${waiting.label}` : "Waiting", ...LOOK.waiting };
}

/**
 * Who has to approve something, who has, and who it is waiting for. It only shows the chain:
 * `evaluateApprovalChain` in dranz/types works out the states.
 */
export function ApprovalChain({
  title = "Approval", request, command, requestedBy, steps, yourStepId, cannotDecide, onDecide, timeZone: askedZone, now: fixedNow, ref, ...frame
}: ApprovalChainProps) {
  const now = useNow(30_000, fixedNow);
  const timeZone = useTimeZone(askedZone);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const formLeaves = useFocusHeir(() => rejectButton.current);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const state = overall(steps);
  const canDecide = Boolean(onDecide && yourStepId);

  const decide = (decision: "approve" | "reject") => {
    onDecide?.(decision, { stepId: yourStepId!, ...(decision === "reject" && note.trim() ? { note: note.trim() } : {}) });
    setRejecting(false);
    setNote("");
  };

  return (
    <Card
      ref={ref} title={title}
      note={<LampStatus mode={state.mode} tone={state.tone} className="flex min-w-0 justify-end [&>span:last-child]:truncate">{state.word}</LampStatus>}
      {...frame}
    >
      <div className="flex flex-col gap-3 border-b border-border px-3 py-3">
        <div className="flex flex-col gap-1">
          <p className="m-0 leading-5 wrap-break-word">{escapeHiddenText(request)}</p>
          {requestedBy ? <Truncate className="text-xs text-muted-foreground">{`Asked for by ${escapeHiddenText(requestedBy)}`}</Truncate> : null}
        </div>
        {command ? (
          /* It has to be read before it is approved, so it is never cut. */
          <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-md bg-secondary px-3 py-2 font-mono text-xs! leading-5 wrap-anywhere">{/* mono-ok: the command itself */}{escapeHiddenText(command)}</pre>
        ) : null}
      </div>

      <ol className="m-0 flex list-none flex-col px-3 py-3">
        {steps.map((step, i) => {
          const needed = step.needed ?? 1;
          const decisions = step.decisions ?? [];
          const hasNext = i < steps.length - 1;
          const waited = step.state === "waiting" ? sinceText(step.since, now) : undefined;
          return (
            <li key={step.id} className="flex min-w-0 gap-3">
              <div className="flex shrink-0 flex-col items-center gap-2 pt-1.5" /* scale-ok: centres an 8px lamp on a 20px line */>
                <Lamp {...LOOK[step.state]} />
                {hasNext ? <span className="-mb-0.5 w-px flex-1 bg-border" /> : null}
              </div>
              <div className={cn("flex min-w-0 flex-1 flex-col gap-1", hasNext && "pb-4")}>
                <div className="flex items-baseline gap-3">
                  <Truncate className={cn("flex-1", step.state === "later" ? "text-muted-foreground" : "font-medium")}>{escapeHiddenText(step.label)}</Truncate>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {step.state === "later" ? `Needs ${needed}` : step.state === "rejected" ? "Rejected" : `${decisions.length} of ${needed}`}
                  </span>
                </div>
                {decisions.map((d) => (
                  <div key={d.name} className="flex min-w-0 flex-col text-xs text-muted-foreground">
                    <div className="flex items-baseline gap-3">
                      <Truncate className="flex-1">{d.via ? `${escapeHiddenText(d.name)}, from ${escapeHiddenText(d.via)}` : escapeHiddenText(d.name)}</Truncate>
                      {d.at ? <span className="shrink-0 tabular-nums">{clockText(d.at, { timeZone })}</span> : null}
                    </div>
                    {d.note ? <p className="m-0 text-card-foreground wrap-break-word">{escapeHiddenText(d.note)}</p> : null}
                  </div>
                ))}
                {(step.state === "waiting" || step.state === "later") && step.approvers?.length ? (
                  <div className="flex items-baseline gap-3 text-xs text-muted-foreground">
                    <Truncate className="flex-1">{escapeHiddenText(nameList.format(step.approvers))}</Truncate>
                    {waited ? <span className="shrink-0 tabular-nums">{`waiting ${waited}`}</span> : null}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>

      {canDecide ? (
        rejecting ? (
          <form
            ref={formLeaves} className="flex items-center gap-2 border-t border-border px-3 py-3"
            onSubmit={(e) => { e.preventDefault(); decide("reject"); }}
            onKeyDown={(e) => { if (e.key === "Escape") setRejecting(false); }}
          >
            <Input autoFocus aria-label="Why you reject it" placeholder="Why? (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button type="submit" variant="destructive" size="lg">Reject</Button>
            <Button variant="ghost" size="lg" onClick={() => setRejecting(false)}>Back</Button>
          </form>
        ) : (
          <div className="flex gap-2 border-t border-border px-3 py-3">
            <Button onClick={() => decide("approve")}>Approve</Button>
            <Button ref={rejectButton} variant="outline" onClick={() => setRejecting(true)}>Reject</Button>
          </div>
        )
      ) : cannotDecide ? (
        <p className="m-0 border-t border-border px-3 py-3 text-xs text-muted-foreground">{cannotDecide}</p>
      ) : null}
    </Card>
  );
}
