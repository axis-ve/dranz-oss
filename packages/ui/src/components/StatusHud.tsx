"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import type { LitTone } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";
import { POPOVER_SURFACE } from "../lib/surfaces.js";
import { Button } from "./Button.js";
import { FactList } from "./FactList.js";
import { Lamp, type LampMode } from "./Lamp.js";
import { Meter } from "./Meter.js";
import { Truncate } from "./Text.js";

export interface StatusHudItem {
  id: string;
  label: string;
  /** The fact itself, short. */
  value: string;
  tone?: LitTone;
  lampMode?: LampMode;
  /** Stands in for the label where there is no room for words. */
  icon?: ReactNode;
  /** From 0 to 1. Draws a bar in the details. */
  ratio?: number;
  /** One or two sentences in the details. */
  summary: string;
  facts?: Array<[string, string]>;
  action?: { label: string; onClick: () => void };
  /** Pushes this item and those after it to the right. */
  alignEnd?: boolean;
}

export interface StatusHudProps extends Omit<ComponentProps<"div">, "children"> {
  /** The first two also show on a phone. */
  items: StatusHudItem[];
}

const TONE_INK: Record<LitTone, string> = { wait: "text-wait-ink", ok: "text-card-foreground", stop: "text-stop-ink" };

/** Work in progress is not a warning, so a busy lamp keeps the neutral ink. */
const itemLamp = (item: StatusHudItem) => (item.lampMode ? <Lamp mode={item.lampMode} tone={item.lampMode === "busy" ? undefined : item.tone} /> : null);

/** One coloured mark per item: the lamp if it has one, otherwise the value. */
const valueInk = (item: StatusHudItem) => (item.tone && !item.lampMode ? TONE_INK[item.tone] : "text-card-foreground");

/** A row of live facts, made to stand under a Composer. Each one opens its details. */
export function StatusHud({ items, className, ...rest }: StatusHudProps) {
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <div data-slot="status-hud" role="group" aria-label="Status" className={cn("@container/hud w-full font-sans text-xs", className)} {...rest}>
      <div className="flex min-w-0 items-center px-2">
        {items.map((item) => (
          <Popover.Root key={item.id} open={openId === item.id} onOpenChange={(next) => setOpenId(next ? item.id : null)}>
            <Popover.Trigger asChild>
              <button
                type="button"
                className={cn(
                  "inline-flex h-(--control-compact) cursor-pointer items-center gap-2 whitespace-nowrap bg-transparent px-2 text-muted-foreground transition-colors rounded-md hover:bg-foreground/5 focus-visible:-outline-offset-2! data-[state=open]:bg-foreground/10",
                  // A phone keeps the two facts that change what a turn does; only long values give way.
                  "@max-lg/hud:nth-[n+3]:hidden",
                  item.value.length > 16 ? "min-w-0" : "shrink-0",
                  item.alignEnd && "@lg/hud:ml-auto",
                )}
                data-tone={item.lampMode === "busy" ? undefined : item.tone}
              >
                {item.icon ? <span className="flex shrink-0 @lg/hud:hidden">{item.icon}</span> : itemLamp(item)}
                <span className="shrink-0 @max-lg/hud:sr-only">{item.label}</span>
                <span className={cn("truncate tabular-nums", valueInk(item))}>{item.value}</span>
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                aria-label={item.label} side="top" align={item.alignEnd ? "end" : "start"} sideOffset={8} collisionPadding={12}
                className={cn(POPOVER_SURFACE, "flex w-80 max-w-[calc(100vw-24px)] flex-col gap-3 p-3 text-xs text-muted-foreground")}
              >
                {/* A bar says the name and the value itself. */}
                {item.ratio !== undefined ? (
                  <Meter label={item.label} valueText={`${Math.round(Math.min(1, item.ratio) * 100)}%`} ratio={item.ratio} tone={item.tone} />
                ) : (
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    {item.icon ? <span className="flex shrink-0">{item.icon}</span> : itemLamp(item)}
                    <Truncate>{item.value}</Truncate>
                  </div>
                )}
                <p className={cn("m-0", item.ratio === undefined && "-mt-2")}>{item.summary}</p>
                {item.facts && item.facts.length > 0 ? (
                  <FactList className="border-t border-border pt-3" items={item.facts.map(([label, value]) => ({ label, value }))} />
                ) : null}
                {item.action ? (
                  <Button variant="outline" size="dense" className="w-full" onClick={() => { setOpenId(null); item.action!.onClick(); }}>
                    {item.action.label}
                  </Button>
                ) : null}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        ))}
      </div>
    </div>
  );
}
