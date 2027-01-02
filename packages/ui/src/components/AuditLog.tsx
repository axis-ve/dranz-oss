"use client";

import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  columnFilteringFeature, createColumnHelper, createFilteredRowModel, createSortedRowModel,
  filterFn_equalsString, filterFn_includesString, globalFilteringFeature, rowSortingFeature,
  sortFn_basic, tableFeatures, useTable, type ColumnFiltersState, type SortingState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { cn } from "../lib/cn.js";
import { clockText, countText, dayClockText, dayText, intText } from "../lib/format.js";
import { ROW_STRETCH_BUTTON, TABLE_HEAD_ROW } from "../lib/surfaces.js";
import { useTimeZone } from "../lib/use-hydrated.js";
import { CommandLine } from "./CommandLine.js";
import { LAMP_PRESETS, LampStatus, type LampPreset } from "./Lamp.js";
import { Card, CardEmpty, type CardProps } from "./Card.js";
import { SelectMenu } from "./SelectMenu.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export interface AuditLogEntry {
  id: string;
  /** ISO time. */
  at: string;
  /** The person, agent or service that did it. */
  actor: string;
  /** What was done, in words: "Ran a command", "Revoked a grant". */
  action: string;
  /** What it was done to. */
  target?: string;
  /** How it was decided, when there was a decision. */
  outcome?: "allowed" | "asked" | "blocked";
  /** Name and value pairs shown when the entry is opened. */
  facts?: Array<[name: string, value: string]>;
  /** The exact command or record, shown as code when opened. */
  raw?: string;
  /** This entry's hash in the chain. */
  hash?: string;
}

export interface AuditChainState {
  /** Only say `intact` after your own check passed. `verifyChain` in dranz/handoff does that check. */
  state: "intact" | "broken" | "checking" | "unchecked";
  /** The first entry that does not fit. Pressing the state opens it. */
  brokenAt?: string;
}

export interface AuditLogProps extends Omit<CardProps, "children" | "note"> {
  entries: AuditLogEntry[];
  chain?: AuditChainState;
  onCheckChain?: () => void;
  timeZone?: string;
  /** The list is as tall as its rows, up to this many px. Then it scrolls, and only the rows on screen are drawn. */
  maxHeight?: number;
  /** Lets the list fill a parent of fixed height instead. */
  fill?: boolean;
  openId?: string | null;
  defaultOpenId?: string;
  onOpenIdChange?: (id: string | null) => void;
  /** Called when the last rows come into view, to load older ones. */
  onReachEnd?: () => void;
}

const CHAIN: Record<AuditChainState["state"], LampPreset & { word: string }> = {
  intact: { word: "Not altered", ...LAMP_PRESETS.ok },
  broken: { word: "Altered", ...LAMP_PRESETS.stop },
  checking: { word: "Checking…", ...LAMP_PRESETS.busy },
  unchecked: { word: "Check for changes", ...LAMP_PRESETS.off },
};

const OUTCOME_ITEMS = [
  { value: "", label: "Any outcome" },
  ...(["allowed", "asked", "blocked"] as const).map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) })),
];

const features = tableFeatures({
  columnFilteringFeature, globalFilteringFeature, rowSortingFeature,
  filteredRowModel: createFilteredRowModel(), sortedRowModel: createSortedRowModel(),
  filterFns: { equalsString: filterFn_equalsString, includesString: filterFn_includesString },
  sortFns: { basic: sortFn_basic },
});
const helper = createColumnHelper<typeof features, AuditLogEntry>();
const columns = helper.columns([
  helper.accessor((e) => Date.parse(e.at), { id: "at", sortFn: "basic", enableGlobalFilter: false }),
  helper.accessor("actor", { filterFn: "equalsString" }),
  helper.accessor((e) => e.outcome ?? "", { id: "outcome", filterFn: "equalsString" }),
  helper.accessor((e) => [e.action, e.target, e.raw, e.hash, ...(e.facts ?? []).flat()].join(" "), { id: "text" }),
]);

const ROW = 32;
const GRID =
  "grid w-full grid-cols-[88px_minmax(0,1fr)_56px_16px] items-center gap-3 px-3 @2xl/panel:grid-cols-[88px_128px_minmax(0,3fr)_minmax(0,4fr)_56px_16px]";
const WIDE = "@max-2xl/panel:hidden";

function Details({ entry, timeZone }: { entry: AuditLogEntry; timeZone?: string }) {
  const facts: Array<[string, string]> = [
    ["Time", `${dayText(entry.at, timeZone)}, ${clockText(entry.at, { timeZone, seconds: true })}`],
    ["By", entry.actor],
    ...(entry.target ? [["On", entry.target] as [string, string]] : []),
    ...(entry.facts ?? []),
  ];
  return (
    <div className="flex flex-col gap-3 px-3 pt-1 pb-4 @2xl/panel:pl-28" /* scale-ok: lines up under the second column */>
      <dl className="m-0 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        {facts.map(([name, value], i) => (
          <div key={i} className="contents">
            <dt className="truncate text-muted-foreground">{name}</dt>
            <dd className="m-0 min-w-0 text-card-foreground wrap-break-word">{value}</dd>
          </div>
        ))}
      </dl>
      {entry.raw ? (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-secondary px-3 py-2 font-mono text-xs! leading-5 wrap-anywhere">{/* mono-ok: the exact record */}{entry.raw}</pre>
      ) : null}
      {entry.hash ? (
        <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 text-xs text-muted-foreground">
          Hash<CommandLine command={entry.hash} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * A long record of who did what. Search it, filter it, open an entry. It draws only the rows on
 * screen, so tens of thousands are fine. Up and Down move between entries, Enter opens one.
 */
export function AuditLog({
  title = "Audit log", entries, chain, onCheckChain, timeZone: askedZone, maxHeight = 420, fill = false,
  openId, defaultOpenId, onOpenIdChange, onReachEnd, actions, className, ref, ...frame
}: AuditLogProps) {
  const timeZone = useTimeZone(askedZone);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<ColumnFiltersState>([]);
  const [sorting, setSorting] = useState<SortingState>([{ id: "at", desc: true }]);
  const [open, setOpen] = useControllableState<string | null>({ prop: openId, defaultProp: defaultOpenId ?? null, onChange: onOpenIdChange });
  const [focused, setFocused] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);

  const table = useTable({
    features, columns, data: entries, getRowId: (entry) => entry.id, globalFilterFn: "includesString",
    state: { globalFilter: query.trim(), columnFilters: filters, sorting },
    onColumnFiltersChange: setFilters, onSortingChange: setSorting,
  });
  const rows = table.getRowModel().rows;
  const newestFirst = sorting[0]?.desc !== false;
  const virtualizer = useVirtualizer({
    count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW,
    getItemKey: (index) => rows[index]!.id, overscan: 8, initialRect: { width: 0, height: maxHeight },
    onChange: (instance) => {
      const last = instance.getVirtualItems().at(-1);
      if (onReachEnd && last && last.index >= rows.length - 1) onReachEnd();
    },
  });

  // The one row that Tab reaches: the last one used, or the nearest to it that is in sight. One that has been scrolled
  // away is not drawn, and then the keyboard could reach no row at all.
  const drawn = virtualizer.getVirtualItems();
  const { startIndex = 0, endIndex = rows.length - 1 } = virtualizer.range ?? {};
  const tabStop = Math.max(startIndex, Math.min(endIndex, focused));

  // A scrollbar that takes room narrows the rows. The headings then leave the same room, or they stand beside their columns.
  const scrolls = virtualizer.getTotalSize() > (virtualizer.scrollRect?.height || maxHeight);

  const actors = useMemo(() => [...new Set(entries.map((e) => e.actor))].sort((a, b) => a.localeCompare(b)), [entries]);
  const filterOf = (id: string) => (filters.find((f) => f.id === id)?.value as string | undefined) ?? "";
  const setFilter = (id: string, value: string) => setFilters((all) => [...all.filter((f) => f.id !== id), ...(value ? [{ id, value }] : [])]);

  const goTo = (index: number) => {
    // Read from the table, since a filter may have been cleared since this was drawn.
    const next = Math.max(0, Math.min(table.getRowModel().rows.length - 1, index));
    setFocused(next);
    virtualizer.scrollToIndex(next);
    // The row may not be drawn yet.
    requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(`[data-index="${next}"] button[aria-expanded]`)?.focus({ preventScroll: true }));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.target as HTMLElement).matches("button[aria-expanded]")) return;
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? maxHeight) / ROW) - 1);
    const next = { ArrowDown: focused + 1, ArrowUp: focused - 1, PageDown: focused + page, PageUp: focused - page, Home: 0, End: rows.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    goTo(next);
  };
  const showBroken = () => {
    const id = chain?.brokenAt;
    if (!id) return;
    setQuery(""); setFilters([]); setOpen(id);
    // The filters have to be gone before the row has its place.
    requestAnimationFrame(() => {
      const index = table.getRowModel().rows.findIndex((row) => row.id === id);
      if (index >= 0) goTo(index);
    });
  };

  const look = chain ? CHAIN[chain.state] : undefined;
  const chainStatus = look ? <LampStatus mode={look.mode} tone={look.tone}>{look.word}</LampStatus> : null;
  const chainAction = chain?.state === "broken" && chain.brokenAt ? showBroken : chain?.state === "unchecked" ? onCheckChain : undefined;
  const entryCount = countText(entries.length, "entry", "entries");

  return (
    <Card
      ref={ref}
      title={title}
      note={<Truncate className="tabular-nums">{rows.length === entries.length ? entryCount : `${intText(rows.length)} of ${entryCount}`}</Truncate>}
      actions={
        chainStatus || actions ? (
          <>
            {chainAction ? (
              <button type="button" className="flex h-(--control-compact) cursor-pointer items-center rounded-md bg-transparent px-2 last:-mr-2 transition-colors hover:bg-foreground/5" onClick={chainAction}>
                {chainStatus}
              </button>
            ) : chainStatus ? <span className="px-2 last:pr-0">{chainStatus}</span> : null}
            {actions}
          </>
        ) : undefined
      }
      className={cn(fill && "min-h-0 flex-1", className)}
      {...frame}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <Sign name="search" className="text-muted-foreground" />
        <input
          type="search" data-zoom="off" aria-label="Search the log" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)}
          className="h-8 min-w-0 flex-1 appearance-none bg-transparent px-1 font-sans text-sm text-foreground placeholder:text-muted-foreground focus-visible:-outline-offset-2! [&::-webkit-search-cancel-button]:hidden"
        />
        <div className="max-w-36 min-w-0 shrink-0">
          <SelectMenu size="lg"
            aria-label="By" variant="ghost" align="end"
            value={filterOf("actor")} onValueChange={(value) => setFilter("actor", value)}
            items={[{ value: "", label: "Anyone" }, ...actors.map((name) => ({ value: name, label: name }))]}
          />
        </div>
        <SelectMenu size="lg"
          aria-label="Outcome" variant="ghost" flush align="end"
          value={filterOf("outcome")} onValueChange={(value) => setFilter("outcome", value)} items={OUTCOME_ITEMS}
        />
      </div>

      <div role="table" aria-label={title} aria-rowcount={rows.length + 1} className="flex min-h-0 flex-1 flex-col">
        <div role="row" aria-rowindex={1} className={cn(GRID, TABLE_HEAD_ROW, "shrink-0", scrolls && "overflow-hidden [scrollbar-gutter:stable]")}>
          <span role="columnheader" aria-sort={newestFirst ? "descending" : "ascending"}>
            <button
              type="button" title={newestFirst ? "Newest first" : "Oldest first"}
              className="inline-flex cursor-pointer items-center gap-1 bg-transparent transition-colors hover:text-foreground"
              onClick={() => setSorting([{ id: "at", desc: !newestFirst }])}
            >
              Time<Sign name="arrow-down" className={cn("size-3", !newestFirst && "rotate-180")} />
            </button>
          </span>
          <span role="columnheader" className={WIDE}>By</span>
          <span role="columnheader">Action</span>
          <span role="columnheader" className={WIDE}>On</span>
          <span role="columnheader">Outcome</span>
        </div>

        <div
          ref={scroller}
          role={rows.length > 0 ? "rowgroup" : undefined}
          className={cn("overflow-y-auto overscroll-contain", fill && "min-h-0 flex-1")}
          style={fill ? undefined : { maxHeight }}
          onKeyDown={onKeyDown}
        >
          {rows.length === 0 ? <CardEmpty>{entries.length === 0 ? "Nothing has been recorded yet." : "No entry matches."}</CardEmpty> : null}
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {drawn.map((item) => {
              const entry = rows[item.index]!.original;
              const isOpen = open === entry.id;
              const broken = chain?.state === "broken" && chain.brokenAt === entry.id;
              return (
                <div
                  key={item.key} ref={virtualizer.measureElement} data-index={item.index}
                  role="row" aria-rowindex={item.index + 2}
                  className={cn("absolute top-0 left-0 w-full border-b border-border", isOpen && "bg-foreground/5")}
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <div className={cn(GRID, "relative h-8 transition-colors", !isOpen && "hover:bg-foreground/5")}>
                    <span role="cell" className="truncate text-xs tabular-nums text-muted-foreground">{dayClockText(entry.at, timeZone)}</span>
                    <span role="cell" className={cn("min-w-0 text-muted-foreground", WIDE)}><Truncate>{entry.actor}</Truncate></span>
                    <span role="cell" className="min-w-0">
                      <button
                        type="button" aria-expanded={isOpen} tabIndex={item.index === tabStop ? 0 : -1}
                        onFocus={() => setFocused(item.index)}
                        onClick={() => {
                          setOpen(isOpen ? null : entry.id);
                          // Once it has its new height, bring all of it into view.
                          if (!isOpen) requestAnimationFrame(() => virtualizer.scrollToIndex(item.index));
                        }}
                        className={cn("flex w-full", ROW_STRETCH_BUTTON)}
                      >
                        <Truncate className={cn(broken && "text-stop-ink")}>{broken ? `Chain breaks here: ${entry.action}` : entry.action}</Truncate>
                      </button>
                    </span>
                    <span role="cell" className={cn("min-w-0 text-muted-foreground", WIDE)}><Truncate>{entry.target ?? ""}</Truncate></span>
                    <span role="cell" className={cn("text-xs first-letter:uppercase", entry.outcome === "blocked" ? "font-medium text-foreground" : "text-muted-foreground")}>
                      {entry.outcome ?? ""}
                    </span>
                    <Sign name="open-row" className={cn("text-muted-foreground", isOpen && "rotate-90")} />
                  </div>
                  {isOpen ? <div role="cell"><Details entry={entry} timeZone={timeZone} /></div> : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Card>
  );
}
