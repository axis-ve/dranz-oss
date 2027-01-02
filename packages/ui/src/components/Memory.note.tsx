"use client";

import { useEffect, type ComponentProps, type ReactNode } from "react";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import type { MemoryConflictPair, MemoryRecord, MemoryRelationType } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { dayOf, isOutOfDate, isPast, memoryBrief, memoryFacts, memoryLight, memoryStanding, READERS, RELATION_LABEL, staysHere, type MemoryAnchorStatus } from "../lib/memory-words.js";
import { providerShortLabel } from "../lib/providers.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { useAsyncAction } from "../lib/use-async-action.js";
import { Badge } from "./Badge.js";
import { Button } from "./Button.js";
import { ConfirmDialog } from "./Dialog.js";
import { FormError } from "./Field.js";
import { MemoryMark } from "./Memory.bank.js";
import { SettingsRow } from "./SettingsShell.js";
import { Facts as FactLine, PathText, Truncate } from "./Text.js";

function Facts({ memory, anchor, hideKey }: { memory: MemoryRecord; anchor?: MemoryAnchorStatus; hideKey?: boolean }) {
  const standing = memoryStanding(memory, anchor);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Badge variant={standing.variant}>{standing.label}</Badge>
      <Truncate className="flex-1 text-xs text-muted-foreground tabular-nums">{memoryFacts(memory, { hideKey })}</Truncate>
    </div>
  );
}

function Files({ word, paths, className }: { word: string; paths: string[]; className?: string }) {
  return paths.map((path) => (
    <span key={path} className="inline-flex max-w-full min-w-0 items-center gap-1">
      <span className={cn("shrink-0", className)}>{word}</span>
      <PathText path={path} className="text-foreground" />
    </span>
  ));
}

/** Who said it, and who stands behind it. */
function origin(memory: MemoryRecord): string {
  if (memory.trustTier === "user_verified") return memory.source === "user" ? "You wrote it" : "You confirmed it";
  if (memory.trustTier === "tool_verified") return "A tool confirmed it";
  if (memory.trustTier === "external_untrusted") return "Text from outside";
  return memory.sourceProvider ? `${providerShortLabel(memory.sourceProvider)} noted it` : "A model noted it";
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0 text-foreground wrap-anywhere">{children}</dd>
    </div>
  );
}

export interface MemoryNoteProps extends Omit<ComponentProps<"li">, "children"> {
  memory: MemoryRecord;
  /** How it compares with the files it is about. */
  anchor?: MemoryAnchorStatus;
  /** Its earlier versions. They load through `onLoadHistory` when left out. */
  history?: MemoryRecord[];
  /** Linked notes in the memory graph. */
  related?: Array<{ relation: MemoryRelationType; memory: MemoryRecord }>;
  /** Another note says something else, and a person has to choose. */
  disputed?: boolean;
  /** Shows the rest of it: where it came from, how often it was used, its files, links and earlier versions. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A person says it is right. Shown on notes that need it. */
  onApprove?: (id: string) => unknown;
  /** Keep it, but do not give it to models. */
  onBlock?: (id: string) => unknown;
  /** Asks first, then deletes it. */
  onRemove?: (id: string) => unknown;
  /** Lets every model read a note that stays on this computer. Asks first. */
  onRelease?: (id: string) => unknown;
  onLoadHistory?: (id: string) => unknown;
  /** Opens the thread a note came from. Shown on notes that have one. */
  onOpenSource?: (memory: MemoryRecord) => void;
}

/** One saved note. It says what it is in one line. Press it for where it came from, its files and what to do with it. */
export function MemoryNote({
  memory, anchor, history, related = [], disputed = false, open, defaultOpen = false, onOpenChange, onApprove, onBlock, onRemove, onRelease, onLoadHistory, onOpenSource, className, ...rest
}: MemoryNoteProps) {
  const { busy, error, run } = useAsyncAction();
  const [shown, setShown] = useControllableState({ prop: open, defaultProp: defaultOpen, onChange: onOpenChange });
  const blocked = memory.status === "quarantined";
  const past = isPast(memory);
  const standing = memoryStanding(memory, anchor);
  const verified = memory.trustTier === "user_verified" || memory.trustTier === "tool_verified";
  const canApprove = onApprove && !past && (blocked || !verified || isOutOfDate(memory, anchor));
  const canRelease = onRelease && !past && !blocked && staysHere(memory);
  const short = memory.value.length > 200 ? `${memory.value.slice(0, 200)}…` : memory.value;
  const earlier = history?.filter((version) => version.id !== memory.id);
  const hasHistory = memory.version > 1 && Boolean(onLoadHistory || history);
  const missing = anchor?.missingFiles ?? [];
  const changed = anchor?.changedFiles ?? [];
  const about = memory.anchorFiles.map((file) => file.path).filter((path) => !missing.includes(path) && !changed.includes(path));
  const used = memory.accessCount ?? 0;

  // However it was opened, its earlier versions are read once.
  const reading = shown && hasHistory && !history;
  useEffect(() => {
    if (reading) void onLoadHistory?.(memory.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new callback is no reason to read again
  }, [reading, memory.id]);

  const tone = { on: "", half: "", past: "", wait: "text-wait-ink", stop: "text-stop-ink" }[memoryLight(memory, anchor, disputed)];
  const warned = blocked || missing.length + changed.length > 0;

  return (
    <li data-slot="memory-row" data-memory-id={memory.id} data-status={memory.status} className={cn("w-full min-w-0 list-none font-sans", className)} {...rest}>
      <SettingsRow
        wrap title={memory.value} icon={<MemoryMark memory={memory} anchor={anchor} disputed={disputed} />} open={shown} onOpenChange={setShown}
        description={
          <span className="flex min-w-0 flex-wrap gap-x-2 tabular-nums">
            {tone ? <span className={tone}>{disputed && !blocked ? "In conflict" : standing.label}</span> : null}
            <FactLine items={standing.variant === "outline" ? [standing.label, ...memoryBrief(memory)] : memoryBrief(memory)} />
          </span>
        }
        control={canApprove ? <Button variant="outline" size="dense" disabled={busy} onClick={() => void run(() => onApprove(memory.id))}>{blocked ? "Allow" : "Verify"}</Button> : undefined}
        details={
          <div className="flex flex-col gap-3 pt-1 pb-1 @max-md/row:pl-6">{/* With room for it, the row sets it in. */}
            <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-3 @lg:grid-cols-4">
              <Detail label="From">{origin(memory)}</Detail>
              <Detail label="Used"><span className="tabular-nums">{used === 0 ? "Not yet" : `${used === 1 ? "Once" : `${used} times`}${memory.lastAccessedAt ? `, ${used === 1 ? "" : "last "}on ${dayOf(memory.lastAccessedAt)}` : ""}`}</span></Detail>
              <Detail label="Works in">{memory.scope === "global" ? "All projects" : "This project"}</Detail>
              {memory.privacyTier ? <Detail label="Read by">{READERS[memory.privacyTier]}</Detail> : null}
              <Detail label="Name"><Truncate>{memory.key}</Truncate></Detail>
              {about.length > 0 ? <Detail label="About">{about.map((path) => <PathText key={path} path={path} />)}</Detail> : null}
              {related.map((link) => <Detail key={`${link.relation}:${link.memory.id}`} label={RELATION_LABEL[link.relation]}><Truncate>{link.memory.key}</Truncate></Detail>)}
            </dl>
            {hasHistory ? (
              !history ? <p role="status" className="m-0">Reading earlier versions…</p>
                : earlier!.length === 0 ? <p className="m-0">No earlier versions are kept.</p> : (
                  <ol aria-label="Earlier versions" className="m-0 flex list-none flex-col gap-2 p-0">
                    {earlier!.map((version) => (
                      <li key={version.id} className="flex flex-col gap-1">
                        <span className="tabular-nums">Version {version.version}{version.validUntil ? `, until ${dayOf(version.validUntil)}` : ""}</span>
                        <span className="max-w-[68ch] text-foreground wrap-anywhere">{version.value}</span>
                      </li>
                    ))}
                  </ol>
                )
            ) : null}
            {(onOpenSource && memory.sourceThreadId) || (onBlock && !past && !blocked) || canRelease || onRemove ? (
              <div className="flex flex-wrap items-center gap-2">
                {onOpenSource && memory.sourceThreadId ? <Button variant="outline" size="dense" onClick={() => onOpenSource(memory)}>Open thread</Button> : null}
                {onBlock && !past && !blocked ? <Button variant="outline" size="dense" disabled={busy} onClick={() => void run(() => onBlock(memory.id))}>Block</Button> : null}
                {canRelease ? (
                  <ConfirmDialog
                    trigger={<Button variant="outline" size="dense" disabled={busy}>Let all models read it</Button>}
                    title="Let all models read this note?" description={short}
                    confirmLabel="Let them read it" onConfirm={() => onRelease(memory.id)}
                  />
                ) : null}
                {onRemove ? (
                  <ConfirmDialog
                    trigger={<Button variant="outline" size="dense" disabled={busy}>Remove</Button>}
                    title="Remove this note?" description={short}
                    confirmLabel="Remove note" destructive onConfirm={() => onRemove(memory.id)}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        }
      >
        {warned ? (
          <div className="flex min-w-0 flex-col gap-1 pl-6 text-xs text-muted-foreground">
            {blocked && memory.quarantineReason ? <p className="m-0 max-w-[68ch] text-stop-ink wrap-anywhere">{memory.quarantineReason}</p> : null}
            {blocked && memory.quarantineFindings.length > 0 ? (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {memory.quarantineFindings.map((finding, i) => (
                  <li key={i} className="flex min-w-0 items-baseline gap-2">
                    <span className={cn("shrink-0 font-medium", finding.severity === "high" ? "text-stop-ink" : "text-wait-ink")}>
                      {finding.severity === "high" ? "High risk" : "Warning"}
                    </span>
                    <span className="min-w-0 wrap-anywhere">{finding.message}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <Files word="Missing" paths={missing} className="text-stop-ink" />
            <Files word="Changed" paths={changed} className="text-wait-ink" />
          </div>
        ) : null}
        {error ? <FormError className="pl-6">{error}</FormError> : null}
      </SettingsRow>
    </li>
  );
}

export interface MemoryConflictProps extends Omit<ComponentProps<"article">, "children"> {
  conflict: MemoryConflictPair;
  /** Keep the first, replace the second. */
  onResolve?: (keepId: string, replaceId: string) => unknown;
}

/** Two notes that say different things, side by side, to choose from. */
export function MemoryConflict({ conflict, onResolve, className, ...rest }: MemoryConflictProps) {
  const { busy, error, run } = useAsyncAction();
  const { active, conflicting } = conflict;
  const crossKey = active.key !== conflicting.key;
  const sides = [
    { name: "In use", act: "Keep this one", memory: active, other: conflicting },
    { name: crossKey ? "Other note" : "Other version", act: "Use this instead", memory: conflicting, other: active },
  ];
  return (
    <article data-slot="memory-conflict" data-conflict-id={conflict.edgeId} className={cn("@container w-full min-w-0 font-sans", CARD_SURFACE, className)} {...rest}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2 text-xs">
        <Badge variant="wait">{crossKey ? "Conflict" : "Two versions"}</Badge>
        <Truncate className="flex-1 font-medium text-foreground">{crossKey ? `${active.key} · ${conflicting.key}` : active.key}</Truncate>
        {conflict.reason ? <p className="m-0 w-full text-muted-foreground wrap-anywhere">{conflict.reason}</p> : null}
      </div>
      <div className="grid min-w-0 grid-cols-1 divide-y divide-border @xl:grid-cols-2 @xl:divide-x @xl:divide-y-0">
        {sides.map((side) => (
          <div key={side.name} role="group" aria-label={side.name} className="flex min-w-0 flex-col justify-between gap-3 p-3">
            <div className="flex min-w-0 flex-col gap-2">
              {crossKey ? (
                <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  <span className="shrink-0">{side.name}</span>
                  <Truncate className="font-medium text-foreground">{side.memory.key}</Truncate>
                </div>
              ) : <span className="text-xs text-muted-foreground">{side.name}</span>}
              <div className="flex min-w-0 items-start gap-2">
                <MemoryMark memory={side.memory} disputed className="mt-0.5" />
                <p className="m-0 max-w-[68ch] min-w-0 text-sm text-foreground wrap-anywhere">{side.memory.value}</p>
              </div>
              <Facts memory={side.memory} hideKey />
            </div>
            {onResolve ? (
              <Button variant="outline" size="dense" disabled={busy} className="self-start" onClick={() => void run(() => onResolve(side.memory.id, side.other.id))}>
                {side.act}
              </Button>
            ) : null}
          </div>
        ))}
      </div>
      {error ? <FormError className="border-t border-border p-3">{error}</FormError> : null}
    </article>
  );
}
