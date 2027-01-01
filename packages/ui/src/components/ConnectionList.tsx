"use client";

import { type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { cn } from "../lib/cn.js";
import { sinceText } from "../lib/format.js";
import { DIVIDED_LIST, ROW_STRETCH_BUTTON } from "../lib/surfaces.js";
import { useNow } from "../lib/use-now.js";
import { Button } from "./Button.js";
import { LAMP_PRESETS, LampStatus, type LampPreset } from "./Lamp.js";
import { Card, CardEmpty, type CardProps } from "./Card.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export type ConnectionState = "connected" | "syncing" | "attention" | "failed" | "off";

export interface ConnectionScope {
  /** What it covers, in words: "Pull requests". */
  label: string;
  access: "read" | "write";
}

export interface Connection {
  id: string;
  name: string;
  state: ConnectionState;
  /** The account, workspace or address it is connected as. */
  account?: string;
  icon?: ReactNode;
  scopes?: ConnectionScope[];
  /** ISO time of the last successful sync. */
  lastSync?: string;
  /** Why it needs attention or failed, and what fixes it. */
  problem?: string;
  /** The one thing to do with it now: "Reconnect", "Connect". */
  actionLabel?: string;
}

export interface ConnectionListProps extends Omit<CardProps, "children"> {
  connections: Connection[];
  onAction?: (id: string) => void;
  onDisconnect?: (id: string) => void;
  /** A fixed time in ms, for tests and stills. Leave it out to let sync times count up. */
  now?: number;
}

const LOOK: Record<ConnectionState, LampPreset & { word: string }> = {
  connected: { word: "Connected", ...LAMP_PRESETS.ok }, syncing: { word: "Syncing", ...LAMP_PRESETS.busy },
  attention: { word: "Needs you", ...LAMP_PRESETS.wait }, failed: { word: "Failed", ...LAMP_PRESETS.stop },
  off: { word: "Not connected", ...LAMP_PRESETS.off },
};

function scopeSummary(scopes: ConnectionScope[]): string {
  const writes = scopes.filter((s) => s.access === "write").length;
  return writes === 0 ? "read only" : writes === scopes.length ? "can write" : `writes ${writes} of ${scopes.length}`;
}

/** Outside tools an agent can reach: as whom, with which rights, and when each last answered. */
export function ConnectionList({ title = "Connections", connections, onAction, onDisconnect, now: fixedNow, ref, ...frame }: ConnectionListProps) {
  const now = useNow(30_000, fixedNow);
  const live = connections.filter((c) => c.state === "connected" || c.state === "syncing").length;

  return (
    <Card ref={ref} title={title} note={connections.length > 0 ? `${live} of ${connections.length} connected` : undefined} {...frame}>
      {connections.length === 0 ? <CardEmpty>Nothing is connected yet.</CardEmpty> : null}
      <ul className={DIVIDED_LIST}>
        {connections.map((c) => {
          const look = LOOK[c.state];
          const synced = c.state === "off" ? undefined : sinceText(c.lastSync, now);
          const scopes = c.scopes ?? [];
          const facts = [c.account, scopes.length > 0 ? scopeSummary(scopes) : undefined].filter(Boolean).join(" · ");
          const opens = scopes.length > 0 || Boolean(c.problem) || Boolean(onDisconnect && c.state !== "off");
          return (
            <li key={c.id}>
              <Collapsible.Root disabled={!opens}>
                <div className="group/row relative flex h-12 items-center gap-3 px-3 transition-colors has-[button[data-row]:hover]:bg-foreground/5">
                  {c.icon ? <span className="flex size-4 shrink-0 items-center justify-center">{c.icon}</span> : null}
                  <Collapsible.Trigger data-row className={cn("flex flex-1 items-center gap-2", ROW_STRETCH_BUTTON, !opens && "cursor-auto after:hidden")}>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <Truncate className={cn("font-medium", c.state === "off" && "text-muted-foreground")}>{c.name}</Truncate>
                      {facts ? <Truncate className="text-xs text-muted-foreground">{facts}</Truncate> : null}
                    </span>
                  </Collapsible.Trigger>
                  {synced ? (
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground @max-md/panel:hidden">{`${synced} ago`}</span>
                  ) : null}
                  <LampStatus mode={look.mode} tone={look.tone} className={cn(c.actionLabel && onAction && "@max-sm/panel:[&>span:last-child]:sr-only")}>{look.word}</LampStatus>
                  {c.actionLabel && onAction ? <Button variant="outline" size="dense" className="relative" onClick={() => onAction(c.id)}>{c.actionLabel}</Button> : null}
                  <Sign name="open-row" className={cn("text-muted-foreground group-has-[button[data-state=open]]/row:rotate-90", !opens && "invisible")} />
                </div>
                <Collapsible.Content className={cn("flex flex-col gap-3 px-3 pb-4 data-[state=closed]:hidden", c.icon && "pl-10" /* scale-ok: lines up under the name, past the icon */)}>
                  {c.problem ? <p className={cn("m-0 leading-5 wrap-break-word", c.state === "failed" ? "text-stop-ink" : "text-card-foreground")}>{c.problem}</p> : null}
                  {scopes.length > 0 ? (
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs">
                      {scopes.map((scope) => (
                        <li key={scope.label} className="flex max-w-xs items-baseline gap-3">
                          <Truncate className="flex-1 text-card-foreground">{scope.label}</Truncate>
                          <span className="shrink-0 text-muted-foreground">{scope.access === "write" ? "Read and write" : "Read"}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {onDisconnect && c.state !== "off" ? <Button variant="outline" size="dense" className="self-start" onClick={() => onDisconnect(c.id)}>Disconnect</Button> : null}
                </Collapsible.Content>
              </Collapsible.Root>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
