"use client";

import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Command } from "cmdk";
import type { ProviderId, ProviderStatus } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { useShortcutLabel } from "../lib/shortcut-keys.js";
import {
  emptyText, isGone, listFact, modelKey, modelsOf, priceOf, providerGroups, providerState, searchModels,
  setupText, type ModelRoute, type ModelRow, type ModelSection,
} from "../lib/model-catalog.js";
import { findModel } from "../lib/models.js";
import { endpointHostname, isGenuineVenice, providerDisplayName, providerShortLabel } from "../lib/providers.js";
import { CMDK_ROW, SEARCH_INPUT } from "../lib/surfaces.js";
import { Button } from "./Button.js";
import { CommandLine } from "./CommandLine.js";
import { ModelPickerEffort } from "./ModelPicker.effort.js";
import { Lamp } from "./Lamp.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { ModelPickerProviders } from "./ModelPicker.providers.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export type { ModelRoute } from "../lib/model-catalog.js";

export interface ModelPickerListProps extends Omit<ComponentProps<"div">, "children" | "defaultValue" | "value"> {
  /** The live lists. With one provider there is no list of providers beside it. */
  providers: ProviderStatus[];
  /** The model that answers now, or null before the first choice. */
  value: ModelRoute | null;
  /** A new model comes without `effort`, so it starts at its own default. */
  onValueChange: (route: ModelRoute) => void;
  /** A model was chosen, or the person left for the settings: time to close what this is in. */
  onDone?: () => void;
  /** Shows "Refresh". Read the lists again. */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Shows "Settings", and "Add key" where a key is missing. */
  onOpenSettings?: () => void;
  /** Shows "Hand off": give the work so far to another model. */
  onOpenHandoff?: () => void;
  /** The keys that open it in your app, shown in the search field. */
  shortcut?: string;
}

const OLDER = "older-models";
const ROW = `${CMDK_ROW} w-[calc(100%-2*var(--inset,0px))] text-left text-sm data-[disabled=true]:cursor-default data-[disabled=true]:text-muted-foreground`;
const GROUP =
  "pt-(--inset) pb-1 not-first:border-t not-first:border-border [&_[cmdk-group-heading]]:sticky [&_[cmdk-group-heading]]:top-0 [&_[cmdk-group-heading]]:z-10 [&_[cmdk-group-heading]]:bg-popover [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground";
/** One line that drops whole facts before it cuts the first one: whatever does not fit beside the name wraps to a second line outside the box. */
const NAME_FIRST = "flex h-5 min-w-0 flex-wrap overflow-hidden leading-5";

/** cmdk takes Enter and the arrows from everything inside it. On a button they belong to the button. */
const keepKeys = (event: KeyboardEvent) => { if (event.key !== "Tab") event.stopPropagation(); };

/**
 * cmdk scrolls the marked row into view as soon as the list is there, and with it every scrolling box around it: a page
 * with this list further down would open at the list. Its rows and headings scroll the list alone.
 */
function scrollListOnly(list: HTMLElement | null) {
  for (const row of list?.querySelectorAll<HTMLElement>("[cmdk-item], [cmdk-group-heading]") ?? []) {
    row.scrollIntoView = () => {
      const { top, bottom } = row.getBoundingClientRect();
      const frame = list!.getBoundingClientRect();
      if (top < frame.top) list!.scrollTop -= frame.top - top;
      else if (bottom > frame.bottom) list!.scrollTop += bottom - frame.bottom;
    };
  }
}

/** Search, providers, models and effort, in place. `ModelPicker` is the same behind a button. */
export function ModelPickerList({
  providers, value, onValueChange, onDone, onRefresh, refreshing = false, onOpenSettings, onOpenHandoff,
  shortcut, className, ...rest
}: ModelPickerListProps) {
  const activeKey = value ? modelKey(value.provider, findModel(providers, value.provider, value.model)?.id ?? value.model) : "";
  const shortcutLabel = useShortcutLabel();
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => scrollListOnly(listRef.current));
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<ProviderId | undefined>(value?.provider);
  const [highlight, setHighlight] = useState(activeKey);
  // Null means "not touched": the older group is then open when the current model is in it.
  const [olderTouched, setOlderTouched] = useState<boolean | null>(null);

  const groups = useMemo(() => providerGroups(providers), [providers]);
  const ordered = useMemo(() => groups.flatMap((g) => g.providers), [groups]);
  const one = ordered.length === 1;
  const detail = ordered.find((p) => p.id === shown) ?? ordered.find((p) => p.id === value?.provider) ?? ordered[0];
  const state = detail ? providerState(detail, refreshing) : undefined;
  const searching = query.trim() !== "";

  const { sections, older } = useMemo<{ sections: ModelSection[]; older: ModelRow[] }>(() => {
    if (searching) return { sections: searchModels(ordered, query, value?.provider), older: [] };
    if (!detail || detail.models.length === 0) return { sections: [], older: [] };
    const list = modelsOf(detail);
    return { sections: [list.section], older: list.older };
  }, [searching, query, ordered, detail, value?.provider]);
  const olderOpen = olderTouched ?? older.some((row) => row.key === activeKey);
  const { maxRows, hasOlder } = useMemo(() => listMetrics(ordered, refreshing), [ordered, refreshing]);
  const rows = maxRows + (olderOpen ? older.length : 0);
  // The space around the rows: under a group, and the line and space above the older models.
  const around = hasOlder ? 13 : 4;
  // A heading over each group, and rows as high as any control here: taller under a finger.
  const rail = one ? "0px" : `calc(${groups.length * 2 + 0.25}rem + ${ordered.length} * var(--control-compact))`;

  const active = value ? findModel(providers, value.provider, value.model) : undefined;
  const gone = value ? isGone(providers, value, refreshing) : false;
  const valueProvider = value ? providers.find((item) => item.id === value.provider) : undefined;
  const settingsLabel = detail && isGenuineVenice(detail) ? "Add key" : "Open settings";

  const show = (id: ProviderId) => {
    const p = ordered.find((other) => other.id === id);
    setQuery(""); setShown(id); setOlderTouched(null);
    setHighlight(id === value?.provider ? activeKey : (p && modelsOf(p).section.rows[0]?.key) || "");
  };
  // Someone changed the model from outside: show where it is now.
  const [seen, setSeen] = useState(activeKey);
  if (seen !== activeKey) { setSeen(activeKey); if (value) show(value.provider); }

  const pick = (row: ModelRow) => {
    // Choosing the current model again keeps its effort.
    onValueChange({ provider: row.provider, model: row.model.id, ...(row.key === activeKey && value?.effort ? { effort: value.effort } : {}) });
    onDone?.();
  };
  const leave = (fn?: () => void) => fn && (() => { onDone?.(); fn(); });
  const goToSettings = leave(onOpenSettings);
  const goToHandoff = leave(onOpenHandoff);
  const settingsButton = goToSettings ? <Button variant="outline" size="dense" onClick={goToSettings}>{settingsLabel}</Button> : null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (searching || !(event.target instanceof HTMLInputElement)) return;
    if (event.key === "Enter" && sections.length === 0) {
      const act = state === "error" || state === "empty" ? onRefresh : state === "setup" ? goToSettings : undefined;
      if (!act) return;
      event.preventDefault();
      act();
    } else if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && !one && detail) {
      event.preventDefault();
      const at = ordered.indexOf(detail) + (event.key === "ArrowRight" ? 1 : -1);
      show(ordered[(at + ordered.length) % ordered.length]!.id);
    }
  };

  const options = (list: ModelRow[], icons: boolean) => list.map((row) => <ModelOption key={row.key} row={row} icon={icons} chosen={row.key === activeKey} onPick={pick} />);

  return (
    <Command
      data-slot="model-picker" label={one ? "Search models" : "Search all models"}
      shouldFilter={false} loop value={highlight} onValueChange={setHighlight} onKeyDown={onKeyDown}
      className={cn("@container/picker flex min-h-0 w-full flex-col overflow-hidden bg-popover font-sans text-sm text-popover-foreground", className)}
      {...rest}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-3 transition-colors focus-within:border-b-ring/60">
        <label className="flex h-full min-w-0 flex-1 items-center gap-2 text-muted-foreground focus-within:text-foreground">
          <Sign name="search" />
          <Command.Input data-zoom="off" className={SEARCH_INPUT} placeholder={one ? "Search models" : "Search all models"} value={query} onValueChange={setQuery} />
        </label>
        {shortcut ? <kbd className="px-2 font-sans text-xs text-muted-foreground @max-xl/picker:hidden">{shortcutLabel(shortcut)}</kbd> : null}
        {onRefresh ? (
          <Button
            variant="ghost" size="dense" iconOnly flush="end" sign="again" className="focus-visible:-outline-offset-2"
            aria-label="Read the lists again" title="Read the lists again" disabled={refreshing} onKeyDown={keepKeys} onClick={onRefresh}
          />
        ) : null}
      </div>

      {gone && value ? (
        <div role="status" className="flex shrink-0 gap-2 border-b border-border px-3 py-2">
          <span className="flex h-5 shrink-0 items-center"><Lamp mode="on" tone="wait" /></span>
          <p className="m-0 min-w-0 text-pretty wrap-anywhere">
            {valueProvider ? providerDisplayName(valueProvider) : providerShortLabel(value.provider)} no longer offers {value.model}. Choose another model for the next turn.
          </p>
        </div>
      ) : null}

      {/* As tall as the longest list, up to ten rows: no empty space under a short one, and no jump between providers. */}
      <div
        style={{ "--rows": rows, "--rail": rail, "--around": `${around}px` } as CSSProperties}
        className="flex min-h-0 flex-auto [--list:calc(var(--rows)*2rem+var(--around)+var(--inset,0px))] pointer-coarse:[--list:calc(var(--rows)*2.5rem+var(--around)+var(--inset,0px))] @max-xl/picker:flex-col @xl/picker:h-[min(20rem,max(var(--list),var(--rail)))]"
      >
        {one || ordered.length === 0 ? null : (
          <ModelPickerProviders items={ordered} value={searching ? undefined : detail?.id} onValueChange={show} inUse={value?.provider} refreshing={refreshing} onKeyDown={keepKeys} />
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col @max-xl/picker:h-[min(18rem,var(--list))] @max-xl/picker:flex-initial">
          {sections.length === 0 ? (
            <PaneNote
              {...paneNote(detail, state, searching, refreshing)}
              action={
                searching ? null : state === "error" || state === "empty" ? (
                  onRefresh ? <Button variant="outline" size="dense" sign="again" onClick={onRefresh}>Refresh</Button> : null
                ) : state !== "loading" && !(refreshing && !detail) ? settingsButton : null
              }
            />
          ) : !searching && state === "preview" && detail ? (
            <div onKeyDown={keepKeys} className="flex h-10 shrink-0 items-center justify-between gap-4 border-b border-border px-3">
              <Truncate className="text-muted-foreground">{setupText(detail).body}</Truncate>
              {settingsButton}
            </div>
          ) : null}
          <Command.List
            ref={listRef} label="Models"
            // The mark goes back to the model in use, so a row does not stay marked behind the pointer.
            onPointerLeave={() => !searching && detail?.id === value?.provider && setHighlight(activeKey)}
            className={cn("min-h-0 overflow-y-auto", sections.length > 0 && "flex-1")}
          >
            {sections.map((section) => (
              <Command.Group
                key={section.id}
                className={cn(GROUP, !searching && !section.detail && "[&_[cmdk-group-heading]]:sr-only")}
                heading={
                  <span className="flex h-8 items-center justify-between gap-4">
                    <span className="shrink-0 tabular-nums">{section.title}</span>
                    {/* Ends where the prices end: the tick keeps its own column. */}
                    {section.detail ? <Truncate className={cn(!searching && "mr-6")}>{section.detail}</Truncate> : null}
                  </span>
                }
              >
                {options(section.rows, section.icons)}
              </Command.Group>
            ))}
            {older.length > 0 ? (
              <Command.Group className={cn(GROUP, "pt-1")}>
                <Command.Item value={OLDER} className={cn(ROW, "text-muted-foreground data-[selected=true]:text-foreground")} onSelect={() => setOlderTouched(!olderOpen)}>
                  <span className="flex-1">{olderOpen ? "Hide older models" : "Older models"}</span>
                  <span className="text-xs tabular-nums">{older.length}</span>
                  <Sign name={olderOpen ? "open-menu" : "open-row"} />
                </Command.Item>
                {olderOpen ? options(older, sections[0]?.icons ?? false) : null}
              </Command.Group>
            ) : null}
          </Command.List>
        </div>
      </div>

      {value && active?.efforts?.length ? (
        <div onKeyDown={keepKeys} className="flex h-10 shrink-0 items-center gap-2 border-t border-border px-3">
          <span className={cn(NAME_FIRST, "flex-1 gap-x-2 whitespace-nowrap")}>
            <span>Effort</span>
            <span className="text-muted-foreground">for {active.label}</span>
          </span>
          <ModelPickerEffort
            model={active} value={value.effort} side="top" align="end" flush className="shrink-0 text-foreground focus-visible:-outline-offset-2"
            onValueChange={(effort) => onValueChange({ provider: value.provider, model: value.model, ...(effort ? { effort } : {}) })}
          />
        </div>
      ) : null}

      {goToSettings || onOpenHandoff || (!searching && detail && detail.models.length > 0) ? (
        <div onKeyDown={keepKeys} className={cn("flex shrink-0 items-center gap-1 border-t border-border px-3", goToSettings || onOpenHandoff ? "h-10" : "h-8")}>
          <Truncate className="flex-1 text-xs text-muted-foreground">
            {refreshing ? "Reading the live lists…" : !searching && detail && detail.models.length > 0 ? listFact(detail) : ""}
          </Truncate>
          {goToSettings ? <Button variant="ghost" size="dense" flush={onOpenHandoff ? undefined : "end"} className="focus-visible:-outline-offset-2" onClick={goToSettings}>Settings</Button> : null}
          {goToHandoff ? <Button variant="ghost" size="dense" flush="end" className="text-foreground focus-visible:-outline-offset-2" onClick={goToHandoff}>Hand off</Button> : null}
        </div>
      ) : null}
    </Command>
  );
}

/** How many rows the longest list needs, and whether any provider has older models. A provider with something to explain needs about five. */
function listMetrics(providers: ProviderStatus[], refreshing: boolean) {
  let maxRows = 3;
  let hasOlder = false;
  for (const p of providers) {
    const olderCount = p.models.filter((m) => !m.isDefault && m.older).length;
    hasOlder ||= olderCount > 0;
    const needed = providerState(p, refreshing) !== "ready"
      ? 5
      : p.models.length - olderCount + Number(p.models.some((m) => m.inputPricePerMillionUsd !== undefined)) + Number(olderCount > 0);
    maxRows = Math.max(maxRows, needed);
  }
  return { maxRows, hasOlder };
}

function ModelOption({ row, icon, chosen, onPick }: { row: ModelRow; icon: boolean; chosen: boolean; onPick: (row: ModelRow) => void }) {
  const { model } = row;
  const price = priceOf(model);
  return (
    <Command.Item
      value={row.key} disabled={!row.ready} aria-current={chosen || undefined}
      // Rows off screen are skipped until they scroll in, which keeps a list of hundreds light.
      className={cn(ROW, "[contain-intrinsic-size:auto_32px] [content-visibility:auto]")}
      onSelect={() => onPick(row)}
    >
      {icon ? <ProviderIcon provider={row.provider} model={model.id} custom={row.custom} size={16} className="text-muted-foreground" /> : null}
      <span className={cn(NAME_FIRST, "flex-1 gap-x-3")}>
        {/* Descriptions start on one edge; prices end on one. */}
        <span className={cn(NAME_FIRST, "max-w-full gap-x-2", !price && model.description && "@xl/picker:min-w-44")}>
          <Truncate className={cn("max-w-full", chosen && "font-medium")}>{model.label}</Truncate>
          {model.remoteHost ? (
            <span className="text-xs leading-5 text-muted-foreground">
              Remote ({endpointHostname(model.remoteHost) ?? model.remoteHost})
            </span>
          ) : null}
          {model.isDefault ? <span className="text-xs leading-5 text-muted-foreground">Default</span> : null}
        </span>
        {price ? (
          <span className="flex h-5 min-w-24 flex-1 basis-24 flex-row-reverse flex-wrap gap-x-3 overflow-hidden text-right text-xs leading-5 text-muted-foreground">
            <span className="min-w-24 tabular-nums">{price}</span>
            {model.note ? <span className="@max-xl/picker:hidden">{model.note}</span> : null}
          </span>
        ) : model.description ? (
          <Truncate className="min-w-32 flex-1 basis-32 text-xs leading-5 text-muted-foreground @max-xl/picker:hidden">{model.description}</Truncate>
        ) : null}
      </span>
      <span className="flex size-4 shrink-0 items-center">{chosen ? <Sign name="tick" /> : null}</span>
    </Command.Item>
  );
}

interface PaneText { title: string; body?: string; command?: string; error?: string; busy?: boolean; }

function paneNote(p: ProviderStatus | undefined, state: ReturnType<typeof providerState> | undefined, searching: boolean, refreshing: boolean): PaneText {
  if (searching) return { title: "No model matches", body: "Search by model, id, maker or provider." };
  if (!p) return refreshing ? { title: "Looking for providers", busy: true } : { title: "No providers found", body: "Connect one to choose a model." };
  const name = providerDisplayName(p);
  if (state === "loading") return { title: `Reading models from ${name}`, busy: true };
  if (state === "error") return { title: `Could not read ${name}'s models`, error: p.modelsError };
  if (state === "empty") return { title: "No models yet", ...emptyText(p) };
  return { title: `${name} is not connected`, ...setupText(p) };
}

/** A pane with no list: what happened, then the one thing to do about it. */
function PaneNote({ title, busy, body, command, error, action }: PaneText & { action: ReactNode }) {
  return (
    <div onKeyDown={keepKeys} className="flex min-h-0 flex-col items-start gap-3 overflow-y-auto p-3" role="status">
      <div className="flex max-w-full flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2 font-medium">
          {busy ? <Lamp mode="busy" /> : null}
          <Truncate>{title}</Truncate>
        </div>
        {body ? <p className="m-0 text-pretty text-muted-foreground">{body}</p> : null}
      </div>
      {error ? <p className="m-0 w-full bg-secondary px-3 py-2 text-xs wrap-anywhere">{error}</p> : null}
      {command ? <CommandLine command={command} className="w-full bg-secondary px-3" /> : null}
      {action}
    </div>
  );
}
