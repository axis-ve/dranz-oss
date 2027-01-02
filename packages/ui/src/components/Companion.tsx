"use client";

import { useEffect, useRef, useState, type ComponentProps, type PointerEvent, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import type { ProviderId } from "@dranz-oss/protocol";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { cn } from "../lib/cn.js";
import type { CloakyState } from "../lib/faces-data.js";
import { glassHues } from "../lib/provider-hues.js";
import { providerShortLabel } from "../lib/providers.js";
import { POPOVER_SURFACE, READING, READING_VALUE } from "../lib/surfaces.js";
import { CompanionPortrait } from "./CompanionPortrait.js";
import { CompanionPager } from "./Companion.pager.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign } from "./Sign.js";

export interface CompanionReading {
  label: string;
  /** One short word for the pager, where the label is too long. */
  short?: string;
  value: string;
  /** More about it, such as `CompanionUsage`. It opens when the pointer rests on the figure, or on a press. */
  details?: ReactNode;
}

export interface CompanionProps extends Omit<ComponentProps<"div">, "children" | "title"> {
  /** What is really happening. It picks the eyes and their colour. `useCompanionState` steadies it. */
  state: CloakyState;
  /** The same in two or three words. */
  title: string;
  /** One more line for the pager, such as what is waiting. */
  note?: string;
  /** One or two short figures. */
  readings?: CompanionReading[];
  /** The agent at work, or the helper while one works. The cloth takes its colour, and its mark and name show. */
  provider?: ProviderId;
  /** The portrait is open. Folded, only the pager stays. Keep what `onOpenChange` tells you, and it opens the same way next time. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** What a screen reader calls it. */
  label?: string;
}

/**
 * A companion in one piece of dark glass. Open, it is a portrait with its readings. Folded, the hood
 * ducks behind the lip and a pager stays, which turns through the same words. Press it to change.
 */
export function Companion({
  state, title, note, readings = [], provider, open, defaultOpen = true, onOpenChange, label = "Companion", className, ...rest
}: CompanionProps) {
  const [shown, setShown] = useControllableState({ prop: open, defaultProp: defaultOpen, onChange: onOpenChange });
  const [peek, setPeek] = useState(false);
  const hues = glassHues(provider, state);
  const agent = provider && providerShortLabel(provider);
  const said = [title, note].filter((line) => line !== undefined);
  const spoken = [label, ...said, ...(agent ? [`With ${agent}`] : []), ...readings.map((r) => `${r.label} ${r.value}`)].join(". ");
  const lines = [...said, ...(agent ? [agent] : []), ...(shown ? [] : readings.map((r) => `${r.short ?? r.label} ${r.value}`))];

  return (
    <div
      data-slot="perch" data-theme="night" className={cn("group relative w-full min-w-0 rounded-lg forced-color-adjust-none bg-(--hood) font-sans text-foreground", className)}
      onPointerEnter={() => setPeek(true)} onPointerLeave={() => setPeek(false)} {...rest}
    >
      {/* It lies under everything, so a figure with details can be a button of its own. */}
      <button
        type="button" aria-expanded={shown} title={shown ? "Fold down to the pager" : "Open the portrait"}
        className="absolute inset-0 cursor-pointer rounded-lg" onClick={() => setShown(!shown)}
      >
        <span className="sr-only">{spoken}</span>
      </button>
      <div className="pointer-events-none relative overflow-clip rounded-lg">
        {/* The bottom stays put and the top comes down, so the hood sinks behind the lip and is not squashed. */}
        <div
          className={cn("grid overflow-hidden transition-[grid-template-rows] duration-160 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none", shown ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}
        >
          <div className="min-h-0 min-w-0" inert={!shown}>
            <div aria-hidden className="relative h-33">
              <CompanionPortrait state={state} cols={48} live={shown} watch hues={hues} className="rounded-none" />
              {provider ? (
                <span className="absolute top-3 left-3 flex" style={hues.length === 1 ? { color: hues[0] } : undefined}>
                  <ProviderIcon provider={provider} size={20} />
                </span>
              ) : null}
              <Sign name="open-menu" className="absolute top-3 right-3 text-muted-foreground group-hover:text-foreground" />
            </div>
            {readings.length > 0 ? (
              <div className="grid auto-cols-[minmax(0,1fr)] grid-flow-col divide-x divide-border border-y border-border">
                {readings.map((r) => (r.details ? <ReadingButton key={r.label} reading={r} /> : <div key={r.label} aria-hidden className={READING}><Figures reading={r} /></div>))}
              </div>
            ) : null}
          </div>
        </div>
        <CompanionPager lines={lines} state={state} hood={!shown} peek={peek} hues={hues} className="rounded-none" />
      </div>
      <span role="status" className="sr-only">{said.join(". ")}</span>
    </div>
  );
}

function Figures({ reading: { label, value } }: { reading: CompanionReading }) {
  return (
    <>
      <span className="truncate">{label}</span>
      {/* A figure that changes comes on again. */}
      <span key={value} className={READING_VALUE}>{value}</span>
    </>
  );
}

/** Long enough to pass over it, and to cross the gap to what it opened. */
const REST_MS = 140;

function ReadingButton({ reading }: { reading: CompanionReading }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const byMouse = useRef(false);
  const byKey = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const soon = (next: boolean) => (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (next && !open) byKey.current = false;
      setOpen(next);
    }, REST_MS);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <button
          ref={button} type="button" aria-haspopup="dialog" aria-expanded={open}
          className={cn(READING, "pointer-events-auto cursor-pointer transition-colors hover:bg-foreground/5 focus-visible:-outline-offset-2", open && "bg-foreground/5")}
          onPointerEnter={soon(true)} onPointerLeave={soon(false)}
          onPointerDown={(event) => { byMouse.current = event.pointerType === "mouse"; }}
          onClick={(event) => {
            clearTimeout(timer.current);
            byKey.current = event.detail === 0;
            // The pointer has already opened it, so a click must not close it again.
            setOpen(event.detail > 0 && byMouse.current ? true : !open);
          }}
        >
          <Figures reading={reading} />
        </button>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          aria-label={reading.label} side="top" align="start" sideOffset={8} collisionPadding={12}
          className={cn(POPOVER_SURFACE, "max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-24px)] overflow-y-auto")}
          onPointerEnter={soon(true)} onPointerLeave={soon(false)}
          // Under a pointer the focus stays where it is. From the keyboard it goes in, or nothing in here could be reached, and back.
          onOpenAutoFocus={(event) => { if (!byKey.current) event.preventDefault(); }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (byKey.current && document.activeElement === document.body) button.current?.focus();
          }}
          onInteractOutside={(event) => { if (button.current?.contains(event.target as Node)) event.preventDefault(); }}
        >
          {reading.details}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
