"use client";

import { cn } from "../lib/cn.js";
import { INK_FILL } from "../lib/surfaces.js";
import { Card, type CardProps } from "./Card.js";
import { Truncate } from "./Text.js";

export interface BoundaryZone {
  id: string;
  /** Short, because it heads a column: "This computer", "Your network", "Outside". */
  label: string;
}

export interface DataFlow {
  id: string;
  /** The kind of data: "Prompts and replies", "Files in the project". */
  data: string;
  /** The id of the furthest zone it gets to. For one that is not in `zones` the picture says that it does not know. */
  reaches: string;
  /** Set when it would go further and something stops it. */
  blocked?: boolean;
  /** Who gets it, or what stops it. */
  note?: string;
}

export interface DataBoundaryProps extends Omit<CardProps, "children"> {
  /** From nearest to furthest. */
  zones: BoundaryZone[];
  flows: DataFlow[];
  /** What this picture is based on. Say so when it comes from settings and not from watching the network. */
  basis?: string;
}

const CELL = `size-2 shrink-0 ${INK_FILL}`;

/** How far each kind of data travels. A line ends where the data does; a bar across it means it is held there. */
export function DataBoundary({ title = "Where data goes", zones, flows, basis, ref, ...frame }: DataBoundaryProps) {
  const columns = { gridTemplateColumns: `repeat(${zones.length}, minmax(0, 1fr))` };
  const half = 100 / zones.length / 2;

  return (
    <Card ref={ref} title={title} {...frame}>
      <div className="grid grid-cols-1 px-3 @lg/panel:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <span aria-hidden className="hidden h-8 items-center border-b border-border text-xs text-muted-foreground @lg/panel:flex">Data</span>
        <div aria-hidden className="grid h-8 items-center border-b border-border text-center text-xs text-muted-foreground @lg/panel:col-start-2" style={columns}>
          {zones.map((zone) => <Truncate key={zone.id} className="px-1">{zone.label}</Truncate>)}
        </div>
        <ul className="contents list-none">
          {flows.map((flow, row) => {
            const at = zones.findIndex((zone) => zone.id === flow.reaches);
            // Never drawn as staying put: that would be a promise nobody made.
            const known = at >= 0;
            const held = known && Boolean(flow.blocked) && at < zones.length - 1;
            // From the middle of the first zone to the middle of the last one it reaches, or to the edge that stops it.
            const end = held ? half * 2 * (at + 1) : half * (2 * at + 1);
            const spoken = known ? `${held ? "Stops at" : at === 0 ? "Stays on" : "Goes to"} ${zones[at]!.label}` : "Not known how far it goes";
            const shown = known ? flow.note ?? spoken : [spoken, flow.note].filter(Boolean).join(" · ");
            return (
              <li key={flow.id} className={cn("contents [&>*]:border-border", row > 0 && "[&>*:first-child]:border-t @lg/panel:[&>*]:border-t")}>
                <div className="flex min-w-0 flex-col gap-0.5 pt-3 @lg/panel:py-3 @lg/panel:pr-3">
                  <Truncate>{flow.data}</Truncate>
                  <Truncate className="text-xs text-muted-foreground">{shown}</Truncate>
                  {known && flow.note ? <span className="sr-only">{spoken}</span> : null}
                </div>
                <div aria-hidden className="relative grid h-8 @lg/panel:h-auto" style={columns}>
                  {zones.map((zone, i) => (
                    <span key={zone.id} className={cn("grid place-items-center border-border", i > 0 && "border-l")}>
                      {known && (i === 0 || i === at) ? <i className={cn(CELL, "relative")} /> : null}
                    </span>
                  ))}
                  {known ? <i className={cn("absolute top-1/2 h-px -translate-y-1/2", INK_FILL)} style={{ left: `${half}%`, width: `${end - half}%` }} /> : null}
                  {held ? <i className={cn("absolute top-1/2 h-6 w-1 -translate-1/2", INK_FILL)} style={{ left: `${end}%` }} /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {basis ? <p className="m-0 border-t border-border px-3 py-3 text-xs text-muted-foreground">{basis}</p> : null}
    </Card>
  );
}
