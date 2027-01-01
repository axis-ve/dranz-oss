"use client";

import { useState } from "react";
import { ApprovalChain, type ApprovalChainProps } from "../components/ApprovalChain.js";
import { RunQueue, type QueueRun } from "../components/RunQueue.js";
import { SelectMenu } from "../components/SelectMenu.js";
import { SpendByDay, SpendPanel, type SpendByDayPoint, type SpendPanelProps } from "../components/SpendPanel.js";
import { Truncate } from "../components/Text.js";
import { cn } from "../lib/cn.js";
import { SCREEN_FRAME } from "../lib/surfaces.js";

export interface SpendAndUsageProps {
  title: string;
  /** Whose spend it is. */
  subject: string;
  periods: Array<{ id: string; label: string }>;
  periodId: string;
  onPeriodChange?: (id: string) => void;
  days: SpendByDayPoint[];
  groups: SpendPanelProps["groups"];
  capUsd?: number;
  /** Spend per day of one row, so that picking the row shows its share in the chart. */
  daysFor?: (groupId: string, rowId: string) => number[] | undefined;
  /** A request to raise a cap. */
  capRequest?: Pick<ApprovalChainProps, "title" | "request" | "requestedBy" | "steps" | "yourStepId" | "cannotDecide">;
  onDecide?: ApprovalChainProps["onDecide"];
  /** Runs, with the ones a cap is holding. */
  runs?: QueueRun[];
  slots?: number;
  onRunNext?: (id: string) => void;
  onCancelRun?: (id: string) => void;
  timeZone?: string;
  /** A fixed time in ms, for tests and stills. */
  now?: number;
  className?: string;
}

/** One screen for whoever pays: spend per day, who and what it went to, caps, and what a cap is holding up. */
export function SpendAndUsage({
  title, subject, periods, periodId, onPeriodChange, days, groups, capUsd, daysFor,
  capRequest, onDecide, runs, slots, onRunNext, onCancelRun, timeZone, now, className,
}: SpendAndUsageProps) {
  const [groupId, setGroupId] = useState(groups[0]?.id ?? "");
  const [rowId, setRowId] = useState<string>();
  const activeGroupId = groups.some((g) => g.id === groupId) ? groupId : (groups[0]?.id ?? "");
  const row = groups.find((g) => g.id === activeGroupId)?.rows.find((r) => r.id === rowId);
  const part = row ? daysFor?.(activeGroupId, row.id) : undefined;
  const side = Boolean(capRequest || runs);

  return (
    <div className={cn(SCREEN_FRAME, className)}>
      <header className="flex items-center gap-4 border-b border-border px-3 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0 text-xl leading-6 font-medium"><Truncate>{title}</Truncate></h1>
          <Truncate className="text-xs text-muted-foreground">{subject}</Truncate>
        </div>
        <SelectMenu
          aria-label="Period" align="end" value={periodId} onValueChange={(id) => onPeriodChange?.(id)}
          items={periods.map((p) => ({ value: p.id, label: p.label }))}
        />
      </header>

      <div className={cn("grid flex-1 grid-cols-1 divide-border max-lg:divide-y lg:divide-x", side && "lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]")}>
        <div className="min-w-0 divide-y divide-border">
          <SpendByDay flush days={part ? days.map((d, i) => ({ ...d, partUsd: part[i] ?? 0 })) : days} partLabel={part ? row?.label : undefined} />
          <SpendPanel
            flush title="Where it went" period={periods.find((p) => p.id === periodId)?.label ?? ""}
            groups={groups} capUsd={capUsd} groupId={activeGroupId}
            onGroupChange={(id) => { setGroupId(id); setRowId(undefined); }}
            {...(daysFor ? { selectedRowId: row?.id, onSelectRow: setRowId } : {})}
          />
        </div>
        {side ? (
          <div className="min-w-0 divide-y divide-border">
            {capRequest ? <ApprovalChain flush {...capRequest} onDecide={onDecide} timeZone={timeZone} now={now} /> : null}
            {runs ? <RunQueue flush runs={runs} slots={slots} onRunNext={onRunNext} onCancel={onCancelRun} now={now} /> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
