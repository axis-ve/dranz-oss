"use client";

import { useState, type KeyboardEvent } from "react";
import type { ProviderId } from "@dranz-oss/protocol";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import type { LitTone } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";
import { countText, dayText, intText, moneyText, moneyTick } from "../lib/format.js";
import { INK_FILL, ROW_STRETCH_BUTTON, TABLE_HEAD_ROW, TONE_FILL } from "../lib/surfaces.js";
import { Lamp, LAMP_PRESETS } from "./Lamp.js";
import { Meter } from "./Meter.js";
import { Card, CardEmpty, type CardFrameProps, type CardProps } from "./Card.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { SelectMenu } from "./SelectMenu.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export interface SpendPanelRow {
  id: string;
  label: string;
  /** Shows the provider's mark. */
  provider?: ProviderId;
  /** `plan` is a flat subscription and `local` runs on your own machine. Neither has a cost per turn. */
  billing: "metered" | "plan" | "local";
  /** Metered cost with a known price. */
  spentUsd: number;
  turns: number;
  /** Metered turns with no known price. They are not in `spentUsd`, and the panel says so. */
  unknownCostTurns?: number;
  capUsd?: number;
}

export interface SpendPanelProps extends CardFrameProps {
  title?: string;
  /** The period, said once: "April", "Last 30 days". */
  period?: string;
  /** Ways to split the same total: by provider, by model, by team. */
  groups: Array<{ id: string; label: string; rows: SpendPanelRow[] }>;
  /** Cap on the whole. */
  capUsd?: number;
  /** Share of a cap from which it is marked as close. Defaults to 0.8. */
  warnAt?: number;
  groupId?: string;
  onGroupChange?: (id: string) => void;
  /** Makes rows selectable, for example to show one row's share in a chart. */
  selectedRowId?: string;
  onSelectRow?: (id: string | undefined) => void;
}

type SortKey = "label" | "share" | "spentUsd" | "turns";

const COLUMNS: ReadonlyArray<{ id: SortKey; label: string; className: string }> = [
  { id: "label", label: "Name", className: "pl-3 pr-2 text-left" },
  { id: "share", label: "Of its cap", className: "w-[42%] px-2 text-left @max-xl/panel:hidden" },
  { id: "spentUsd", label: "Spent", className: "w-28 px-2 text-right" },
  { id: "turns", label: "Turns", className: "w-20 pl-2 pr-3 text-right" },
];

const sum = <T,>(items: readonly T[], pick: (item: T) => number) => items.reduce((total, item) => total + pick(item), 0);
const shareOfCap = (row: SpendPanelRow) => (row.capUsd ? row.spentUsd / row.capUsd : undefined);
const capTone = (share: number, warnAt: number): LitTone | undefined => (share >= 1 ? "stop" : share >= warnAt ? "wait" : undefined);
/** The part of a day that is not the one asked about. */
const OTHERS = "bg-foreground/25 forced-colors:border";
const NO_ROWS: SpendPanelRow[] = [];

function compareRows(a: SpendPanelRow, b: SpendPanelRow, key: SortKey, desc: boolean): number {
  if (key === "share") {
    const [sa, sb] = [shareOfCap(a), shareOfCap(b)];
    if (sa === undefined || sb === undefined) return sa === sb ? 0 : sa === undefined ? 1 : -1;
    return desc ? sb - sa : sa - sb;
  }
  const diff = key === "label" ? a.label.localeCompare(b.label) : a[key] - b[key];
  return desc ? -diff : diff;
}

const costText = (row: SpendPanelRow): string =>
  row.billing === "plan" ? "In your plan"
  : row.billing === "local" ? "Free"
  : row.spentUsd === 0 && row.unknownCostTurns ? "Unknown" : moneyText(row.spentUsd);

/** The bar and what is left, or why there is no bar. */
function CapCell({ row, warnAt }: { row: SpendPanelRow; warnAt: number }) {
  const share = shareOfCap(row);
  if (share === undefined || !row.capUsd) return <span className="text-xs text-muted-foreground">{row.billing === "metered" ? "No cap" : ""}</span>;
  const tone = capTone(share, warnAt);
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span aria-hidden className="h-1 min-w-0 flex-1 bg-foreground/12 forced-colors:outline">
        <i className={cn("block h-full", TONE_FILL[tone ?? "none"])} style={{ width: `${Math.min(1, share) * 100}%` }} />
      </span>
      <span className="w-26 shrink-0 text-xs tabular-nums text-muted-foreground">{`${Math.round(share * 100)}% of ${moneyTick(row.capUsd)}`}</span>
    </span>
  );
}

/** Spend against caps, split the way you ask. A turn with no known price is counted and named, never shown as $0. */
export function SpendPanel({
  title = "Spend", period, groups, capUsd, warnAt = 0.8, groupId, onGroupChange, selectedRowId, onSelectRow, ref, ...frame
}: SpendPanelProps) {
  const [current, setCurrent] = useControllableState({ prop: groupId, defaultProp: groups[0]?.id ?? "", onChange: onGroupChange });
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "spentUsd", desc: true });
  const group = groups.find((g) => g.id === current) ?? groups[0];
  const rows = group?.rows ?? NO_ROWS;
  const sorted = [...rows].sort((a, b) => compareRows(a, b, sort.key, sort.desc));

  const spent = sum(rows, (r) => r.spentUsd);
  const unknown = sum(rows, (r) => r.unknownCostTurns ?? 0);
  const share = capUsd ? spent / capUsd : 0;
  const marks = rows.some((r) => r.provider);
  const capped = rows.some((r) => r.capUsd);
  const toggleSort = (key: SortKey) => setSort((cur) => (cur.key === key ? { key, desc: !cur.desc } : { key, desc: key !== "label" }));

  return (
    <Card
      ref={ref} title={title} note={period}
      actions={
        groups.length > 1 && group ? (
          <SelectMenu
            aria-label="Split by" variant="ghost" size="dense" flush align="end"
            value={group.id} onValueChange={setCurrent} items={groups.map((g) => ({ value: g.id, label: g.label }))}
          />
        ) : null
      }
      {...frame}
    >
      <div className="flex flex-col gap-3 border-b border-border px-3 py-4">
        <p className="m-0 flex min-w-0 items-baseline gap-2">
          <span className="text-xl font-medium">{moneyText(spent)}</span>
          <span className="truncate text-muted-foreground">
            {unknown > 0 ? `and ${countText(unknown, "turn")} with no known price` : `from ${countText(sum(rows, (r) => (r.billing === "metered" ? r.turns : 0)), "metered turn")}`}
          </span>
        </p>
        {capUsd ? (
          <Meter
            label={`${unknown > 0 ? "At least " : ""}${Math.round(share * 100)}% of the ${moneyTick(capUsd)} cap`}
            valueText={share > 1 ? `${moneyText(spent - capUsd)} over` : `${moneyText(capUsd - spent)} left`}
            ratio={share} cells={40} tone={capTone(share, warnAt)}
          />
        ) : null}
      </div>

      <table className="w-full table-fixed border-collapse">
        <thead>
          <tr className={TABLE_HEAD_ROW}>
            {COLUMNS.filter(({ id }) => capped || id !== "share").map((col) => {
              const active = sort.key === col.id;
              return (
                <th key={col.id} scope="col" aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined} className={cn("font-normal", col.className)}>
                  <button
                    type="button" onClick={() => toggleSort(col.id)}
                    className={cn("inline-flex max-w-full cursor-pointer items-center gap-1 bg-transparent transition-colors hover:text-foreground", active && "text-foreground")}
                  >
                    {col.id === "label" ? group?.label : col.label}
                    {active ? <Sign name="arrow-down" className={cn("size-3", !sort.desc && "rotate-180")} /> : null}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sorted.map((row) => {
            const rowShare = shareOfCap(row);
            const tone = rowShare === undefined ? undefined : capTone(rowShare, warnAt);
            const selected = row.id === selectedRowId;
            const name = (
              <>
                {marks ? <span className="flex size-4 shrink-0 items-center justify-center">{row.provider ? <ProviderIcon provider={row.provider} size={16} /> : null}</span> : null}
                <Truncate>{row.label}</Truncate>
                {tone ? <Lamp {...LAMP_PRESETS[tone]} label={tone === "stop" ? "Over its cap" : "Close to its cap"} /> : null}
                {rowShare === undefined ? null : <span className="shrink-0 text-xs tabular-nums text-muted-foreground @xl/panel:hidden">{Math.round(rowShare * 100)}%</span>}
              </>
            );
            return (
              <tr key={row.id} className={cn("relative h-8 transition-colors", selected ? "bg-foreground/10" : onSelectRow && "hover:bg-foreground/5")}>
                <td className={COLUMNS[0]!.className}>
                  {onSelectRow ? (
                    <button type="button" aria-pressed={selected} onClick={() => onSelectRow(selected ? undefined : row.id)} className={cn("flex w-full items-center gap-2", ROW_STRETCH_BUTTON)}>
                      {name}
                    </button>
                  ) : <span className="flex min-w-0 items-center gap-2">{name}</span>}
                </td>
                {capped ? <td className={COLUMNS[1]!.className}><CapCell row={row} warnAt={warnAt} /></td> : null}
                <td className={cn(COLUMNS[2]!.className, "tabular-nums", row.billing === "metered" ? "text-foreground" : "text-muted-foreground")}><Truncate>{costText(row)}</Truncate></td>
                <td className={cn(COLUMNS[3]!.className, "tabular-nums text-muted-foreground")}>{intText(row.turns)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 ? <CardEmpty>{period ? "Nothing was used in this period." : "Nothing was used yet."}</CardEmpty> : null}
    </Card>
  );
}

export interface SpendByDayPoint {
  /** "2030-04-09" */
  date: string;
  spentUsd: number;
  /** The part of `spentUsd` to pick out, for example one provider's. */
  partUsd?: number;
  /** Turns that day with no known price. */
  unknownCostTurns?: number;
}

export interface SpendByDayProps extends Omit<CardProps, "children" | "note"> {
  /** One entry per day, in order. */
  days: SpendByDayPoint[];
  /** What `partUsd` is: "Venice". Without it every bar is drawn whole. */
  partLabel?: string;
}

/** The next 1, 2, 2.5 or 5 times a power of ten, so the axis has round figures. */
function roundUp(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 2.5, 5, 10].find((step) => step * power >= value) ?? 10) * power;
}

/** Metered spend per day as columns. Point at a day, or use the arrow keys, to read it. */
export function SpendByDay({ title = "Spend by day", days, partLabel, ref, ...frame }: SpendByDayProps) {
  const [at, setAt] = useState<number | null>(null);
  const day = at === null ? undefined : days[at];
  const top = roundUp(Math.max(0, ...days.map((d) => d.spentUsd)));
  const total = sum(days, (d) => d.spentUsd);
  const part = sum(days, (d) => d.partUsd ?? 0);
  const legend = [
    ...(partLabel ? [[`size-2 ${INK_FILL}`, partLabel], [`size-2 ${OTHERS}`, "Everything else"]] : []),
    ...(days.some((d) => d.unknownCostTurns) ? [["size-1.5 border border-foreground", "Also used something with no known price"]] : []),
  ];

  const read = (d: SpendByDayPoint) =>
    [dayText(d.date), moneyText(d.spentUsd), partLabel && `${partLabel} ${moneyText(d.partUsd ?? 0)}`, d.unknownCostTurns && `${countText(d.unknownCostTurns, "turn")} with no known price`]
      .filter(Boolean).join(" · ");

  const onKeyDown = (e: KeyboardEvent) => {
    const from = at ?? days.length;
    const next = { ArrowLeft: from - 1, ArrowRight: at === null ? 0 : from + 1, Home: 0, End: days.length - 1 }[e.key];
    if (e.key === "Escape") setAt(null);
    if (next === undefined) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(days.length - 1, next)));
  };

  return (
    <Card
      ref={ref} title={title}
      note={day ? read(day) : `${countText(days.length, "day")} · ${moneyText(total)}${partLabel ? ` · ${partLabel} ${moneyText(part)}` : ""}`}
      {...frame}
    >
      <div className="flex gap-3 px-3 pt-4 pb-3 text-xs tabular-nums text-muted-foreground">
        {/* Each figure is centred on its line. */}
        <div aria-hidden className="flex h-36 shrink-0 flex-col justify-between">
          {[top, top / 2, 0].map((value) => <span key={value} className="flex h-0 items-center">{moneyTick(value)}</span>)}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div
            role="slider" tabIndex={0} aria-label={`${title}. Use the arrow keys to read a day.`} aria-orientation="horizontal"
            aria-valuemin={1} aria-valuemax={days.length} aria-valuenow={(at ?? days.length - 1) + 1}
            aria-valuetext={day ? read(day) : `${days.length} days, ${moneyText(total)}`}
            onKeyDown={onKeyDown} onBlur={() => setAt(null)} onPointerLeave={() => setAt(null)}
            className="relative flex h-36 border-b border-input"
          >
            <span className="absolute inset-x-0 top-0 h-px bg-border" />
            <span className="absolute inset-x-0 top-1/2 h-px bg-border" />
            {days.map((d, i) => {
              const rest = partLabel ? d.spentUsd - (d.partUsd ?? 0) : 0;
              const barH = (usd: number) => ({ height: `${(usd / top) * 100}%` });
              return (
                <span
                  key={d.date} onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)}
                  className={cn("relative flex h-full min-w-0 flex-1 flex-col items-center justify-end px-px", i === at && "bg-foreground/10")}
                >
                  {/* Hollow: something was used that day whose price is not known. */}
                  {d.unknownCostTurns ? <i className="mb-1 size-1.5 shrink-0 border border-foreground" /> : null}
                  {rest > 0 ? <i className={cn("w-3/5 max-w-3 shrink-0", OTHERS)} style={barH(rest)} /> : null}
                  <i className={cn("w-3/5 max-w-3 shrink-0", INK_FILL)} style={barH(d.spentUsd - rest)} />
                </span>
              );
            })}
          </div>
          <div aria-hidden className="flex justify-between">
            {[days[0], days[Math.floor((days.length - 1) / 2)], days.at(-1)].map((d, i) => (d ? <span key={i}>{dayText(d.date)}</span> : null))}
          </div>
        </div>
      </div>
      {legend.length > 0 ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 pb-3 text-xs text-muted-foreground">
          {legend.map(([swatch, label]) => <span key={label} className="flex items-center gap-2"><i className={swatch} />{label}</span>)}
        </div>
      ) : null}
      {/* A table ignores the 1px width of sr-only, so the box around it holds it in. */}
      <div className="sr-only">
        <table>
          <caption>{title}</caption>
          <tbody>
            {days.map((d) => <tr key={d.date}><th scope="row">{dayText(d.date)}</th><td>{read(d)}</td></tr>)}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
