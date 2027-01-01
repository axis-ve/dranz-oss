"use client";

import { type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import type { ProviderId } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { clockText, dayText } from "../lib/format.js";
import { providerShortLabel } from "../lib/providers.js";
import { useTimeZone } from "../lib/use-hydrated.js";
import { isOtherSite, isSafeLink } from "../lib/urls.js";
import { Lamp, LAMP_PRESETS, type LampPreset } from "./Lamp.js";
import { Card, CardEmpty, type CardProps } from "./Card.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign, type SignName } from "./Sign.js";
import { Truncate } from "./Text.js";

export type TimelineEventKind = "alert" | "note" | "run" | "handoff" | "approval" | "change" | "resolved";

export interface TimelineEvent {
  id: string;
  /** ISO time. */
  at: string;
  kind: TimelineEventKind;
  title: string;
  /** Who or what did it: a person, a tool, a monitor. */
  by?: string;
  /** The model's provider for a run. For a handoff, who had the work before. */
  provider?: ProviderId;
  /** Who a handoff went to. */
  toProvider?: ProviderId;
  /** Only while something is live: working, waiting for a person, failed or finished. */
  state?: "working" | "waiting" | "failed" | "done";
  link?: { label: string; href: string };
  /** Shown when the event is opened. */
  detail?: ReactNode;
  defaultOpen?: boolean;
}

export interface IncidentTimelineProps extends Omit<CardProps, "children"> {
  /** Oldest first. */
  events: TimelineEvent[];
  timeZone?: string;
  /** Said when there are no events. */
  emptyMessage?: string;
}

const SIGNS: Record<TimelineEventKind, SignName> = {
  alert: "warning", note: "talk", run: "terminal", handoff: "right", approval: "security", change: "commit", resolved: "tick",
};
const STATE: Record<NonNullable<TimelineEvent["state"]>, LampPreset & { word: string }> = {
  working: { word: "Working", ...LAMP_PRESETS.busy }, waiting: { word: "Waiting", ...LAMP_PRESETS.wait },
  failed: { word: "Failed", ...LAMP_PRESETS.stop }, done: { word: "Done", ...LAMP_PRESETS.ok },
};

function Heading({ event }: { event: TimelineEvent }) {
  const state = event.state ? STATE[event.state] : undefined;
  const route = event.kind === "handoff" && event.provider && event.toProvider ? `${providerShortLabel(event.provider)} to ${providerShortLabel(event.toProvider)}` : undefined;
  const by = [route, event.by].filter(Boolean).join(" · ");
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <Truncate className="font-medium text-foreground">{event.title}</Truncate>
        {state ? <Lamp mode={state.mode} tone={state.tone} label={state.word} /> : null}
        {event.detail ? <Sign name="open-row" className="text-muted-foreground group-data-[state=open]:rotate-90" /> : null}
      </span>
      {by ? <Truncate className="text-xs text-muted-foreground">{by}</Truncate> : null}
    </>
  );
}

/** What happened during an incident, in order: alerts, notes, model runs, handoffs, approvals and changes. */
export function IncidentTimeline({ title = "Timeline", events, timeZone: askedZone, emptyMessage = "Nothing has happened yet.", ref, ...frame }: IncidentTimelineProps) {
  const timeZone = useTimeZone(askedZone);
  const days = events.map((e) => dayText(e.at, timeZone));
  const manyDays = new Set(days).size > 1;

  return (
    <Card ref={ref} title={title} {...frame}>
      {events.length === 0 ? <CardEmpty>{emptyMessage}</CardEmpty> : null}
      <ol className="m-0 list-none px-3 py-3">
        {events.map((event, i) => {
          const newDay = manyDays && days[i] !== days[i - 1];
          const last = i === events.length - 1;
          return (
            <li key={event.id}>
              {newDay ? <div className={cn("pb-2 text-xs text-muted-foreground", i > 0 && "pt-2")}>{days[i]}</div> : null}
              <Collapsible.Root defaultOpen={event.defaultOpen} disabled={!event.detail} className="grid grid-cols-[40px_16px_minmax(0,1fr)] gap-x-3">
                <time dateTime={event.at} className="text-xs leading-5 tabular-nums text-muted-foreground">{clockText(event.at, { timeZone })}</time>
                <span className="flex flex-col items-center gap-1 pt-0.5">
                  {event.kind === "run" && event.provider ? <ProviderIcon provider={event.provider} size={16} /> : <Sign name={SIGNS[event.kind]} className={event.kind === "alert" ? undefined : "text-muted-foreground"} />}
                  {last ? null : <span className="w-px flex-1 bg-border" />}
                </span>
                <div className={cn("flex min-w-0 flex-col gap-1", !last && "pb-4")}>
                  {event.detail ? (
                    <Collapsible.Trigger className="group flex min-w-0 cursor-pointer flex-col gap-0.5 bg-transparent text-left"><Heading event={event} /></Collapsible.Trigger>
                  ) : (
                    <div className="flex min-w-0 flex-col gap-0.5"><Heading event={event} /></div>
                  )}
                  {event.detail ? <Collapsible.Content className="pt-1 leading-5 text-card-foreground wrap-break-word data-[state=closed]:hidden">{event.detail}</Collapsible.Content> : null}
                  {event.link && isSafeLink(event.link.href) ? (
                    <a
                      href={event.link.href}
                      target={isOtherSite(event.link.href) ? "_blank" : undefined}
                      rel={isOtherSite(event.link.href) ? "noreferrer" : undefined}
                      className="flex w-fit max-w-full min-w-0 items-center gap-1 text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
                    >
                      <Truncate>{event.link.label}</Truncate>
                    </a>
                  ) : null}
                </div>
              </Collapsible.Root>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
