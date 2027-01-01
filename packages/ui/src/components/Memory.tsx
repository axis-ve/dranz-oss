"use client";

import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import type { MemoryConflictPair, MemoryRecord, MemoryRelationType, MemoryRetrievalHit } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { countText } from "../lib/format.js";
import { isOutOfDate, isPast, type MemoryAnchorStatus } from "../lib/memory-words.js";
import { CARD_SURFACE, DIVIDED_LIST } from "../lib/surfaces.js";
import { useAsyncAction } from "../lib/use-async-action.js";
import { useBothRefs } from "../lib/use-both-refs.js";
import { Button } from "./Button.js";
import { FormError } from "./Field.js";
import { Input } from "./Input.js";
import { MemoryBank } from "./Memory.bank.js";
import { MemoryConflict, MemoryNote } from "./Memory.note.js";
import { EmptyState } from "./Notice.js";
import { Picks } from "./Picks.js";
import { SettingsRow } from "./SettingsShell.js";
import { Sign } from "./Sign.js";

export type { MemoryAnchorStatus, MemoryRelatedNote } from "../lib/memory-words.js";
export type MemoryFilter = "active" | "attention" | "history" | "all";

export interface MemoryProps extends Omit<ComponentProps<"section">, "children"> {
  items: MemoryRecord[];
  /** Pairs of notes that say different things. */
  conflicts?: MemoryConflictPair[];
  /** By note id: how each one compares with the files it is about. */
  staleById?: Record<string, MemoryAnchorStatus>;
  /** By note id: earlier versions. Missing ones load through `onLoadHistory`. */
  historyById?: Record<string, MemoryRecord[]>;
  /** By note id: linked notes in the memory graph. */
  relatedById?: Record<string, Array<{ relation: MemoryRelationType; memory: MemoryRecord }>>;
  /** Finds the notes a question brings up, best first. With it, the wall of lamps can be asked. */
  onSearch?: (query: string) => Promise<MemoryRetrievalHit[]>;
  /** Asks while someone types. Turn it off when a search leaves the computer: then it waits for Enter. */
  searchAsYouType?: boolean;
  /** Each button shows only when its callback is there. Return a promise and it waits. */
  onApprove?: (id: string) => unknown;
  onBlock?: (id: string) => unknown;
  /** Asks first. */
  onRemove?: (id: string) => unknown;
  /** Lets every model read a note that stays on this computer. Asks first. */
  onRelease?: (id: string) => unknown;
  onResolveConflict?: (keepId: string, replaceId: string) => unknown;
  onLoadHistory?: (id: string) => unknown;
  /** Opens the thread a note came from. Shown on notes that have one. */
  onOpenSource?: (memory: MemoryRecord) => void;
  /** Compares every note with its files again. */
  onCheck?: () => unknown;
  checking?: boolean;
  defaultFilter?: MemoryFilter;
  emptyMessage?: string;
  /** Leaves out its own box, to stand edge to edge in a panel. */
  flush?: boolean;
}

// The same ones for every render, so the wall is not drawn again without a reason.
const NO_CONFLICTS: MemoryConflictPair[] = [];
const NO_ANCHORS: Record<string, MemoryAnchorStatus> = {};

/** What models remember: every note on a wall of lamps, and the list under it, with what needs a person's eye kept apart. */
export function Memory({
  items, conflicts = NO_CONFLICTS, staleById = NO_ANCHORS, historyById = {}, relatedById = {}, onSearch, searchAsYouType = true, onApprove, onBlock, onRemove, onRelease,
  onResolveConflict, onLoadHistory, onOpenSource, onCheck, checking = false, defaultFilter = "active",
  emptyMessage = "No notes yet.", flush = false, className, ref, ...rest
}: MemoryProps) {
  const [filter, setFilter] = useState<MemoryFilter>(defaultFilter);
  const [openId, setOpenId] = useState<string | null>(null);
  const [hits, setHits] = useState<MemoryRetrievalHit[] | null>(null);
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const turn = useRef(0);
  const { busy: asking, run } = useAsyncAction();

  const lists: Record<MemoryFilter, MemoryRecord[]> = {
    active: items.filter((memory) => !isPast(memory) && memory.status !== "quarantined"),
    attention: items.filter((memory) => memory.status === "quarantined" || isOutOfDate(memory, staleById[memory.id])),
    history: items.filter(isPast),
    all: items,
  };
  const toCheck = lists.attention.length + conflicts.length;
  const secrets = items.reduce((sum, memory) => sum + memory.redactionCount, 0);
  // A note may have changed or gone since it was found, so what is shown is the note as it is now.
  const found = hits?.flatMap((hit) => items.find((memory) => memory.id === hit.memory.id) ?? []);
  const shown = found ?? lists[filter];
  const withConflicts = conflicts.length > 0 && filter !== "history" && !found;
  const nothing = { active: "No notes in use.", attention: "Nothing to check.", history: "No replaced or expired notes.", all: emptyMessage };
  const disputed = useMemo(() => new Set(conflicts.flatMap((pair) => [pair.active.id, pair.conflicting.id])), [conflicts]);
  const banked = useMemo(() => items.filter((memory) => !isPast(memory)), [items]);

  const scores = useMemo(() => (hits ? Object.fromEntries(hits.map((hit) => [hit.memory.id, hit.score])) : undefined), [hits]);

  const ask = (words: string) => {
    const mine = ++turn.current;
    void run(async () => {
      try {
        const next = await onSearch!(words);
        if (mine === turn.current) { setHits(next); setFailed(null); setOpenId(null); }
      } catch (error) {
        if (mine === turn.current) { setHits(null); setFailed(error instanceof Error ? error.message : "That did not work. Try again."); }
      }
    });
  };
  const waiting = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(waiting.current), []);
  const type = (words: string) => {
    setQuery(words);
    window.clearTimeout(waiting.current);
    if (!words.trim()) { turn.current += 1; setHits(null); setFailed(null); }
    else if (searchAsYouType) waiting.current = window.setTimeout(() => ask(words.trim()), 200);
  };

  /** From its lamps to its row, wherever that is. */
  const show = (id: string | null) => {
    if (id && !shown.some((memory) => memory.id === id)) {
      type("");
      setFilter(lists.active.some((memory) => memory.id === id) ? "active" : "attention");
    }
    setOpenId(id);
    if (id) requestAnimationFrame(() => root.current?.querySelector(`[data-memory-id="${CSS.escape(id)}"]`)?.scrollIntoView?.({ block: "nearest" }));
  };

  return (
    <section ref={useBothRefs(root, ref)} data-slot="memory-ledger" aria-label="Notes" className={cn("@container/memory flex w-full min-w-0 flex-col", flush ? "divide-y divide-border" : "gap-3", className)} {...rest}>
      <MemoryBank
        className={flush ? undefined : "rounded-lg border border-border"}
        items={banked} staleById={staleById} disputedIds={disputed} selectedId={openId} onSelect={show} scoreById={scores}
      />
      {items.length + conflicts.length === 0 ? (
        emptyMessage ? <EmptyState className={flush ? undefined : "p-0"}>{emptyMessage}</EmptyState> : null
      ) : (
        <>
          <div className={cn("flex min-w-0 flex-wrap items-center gap-2", flush && "p-3")}>
            {found ? (
              <p role="status" className="m-0 flex h-(--control-compact) flex-1 items-center text-sm whitespace-nowrap text-muted-foreground tabular-nums">
                {found.length === 0 ? "No note fits" : `${countText(found.length, "note")}, best first`}
              </p>
            ) : (
              <div className="min-w-0 flex-1">
                <Picks<MemoryFilter>
                  aria-label="Which notes" value={filter} onValueChange={setFilter}
                  items={[
                    { value: "active", label: "In use" },
                    { value: "attention", label: toCheck > 0 ? `To check (${toCheck})` : "To check" },
                    { value: "history", label: "Past" },
                    { value: "all", label: "All" },
                  ]}
                />
              </div>
            )}
            {onSearch ? (
              <Input
                type="search" aria-label="Ask your notes" placeholder="Ask your notes" value={query} aria-busy={asking}
                className="h-(--control-compact) px-2 @lg/memory:w-60 @max-lg/memory:order-1"
                onChange={(event) => type(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query) { event.stopPropagation(); type(""); }
                  if (event.key !== "Enter" || !query.trim()) return;
                  event.preventDefault();
                  window.clearTimeout(waiting.current);
                  ask(query.trim());
                }}
              />
            ) : null}
            {onCheck ? (
              <Button
                variant="outline" iconOnly sign="again" signLive={checking} disabled={checking} aria-label={checking ? "Checking…" : "Check notes"}
                title="Compare every note with the files it is about" onClick={() => void onCheck()}
              />
            ) : null}
          </div>
          {failed ? <FormError className={flush ? "p-3" : undefined}>{failed}</FormError> : null}
          {/* Among the notes in use one line says it. The choice itself has its own place, so the notes stay in reach. */}
          {withConflicts && filter === "active" ? (
            <SettingsRow
              className={flush ? undefined : CARD_SURFACE} icon={<Sign name="warning" className="text-wait" />}
              title={conflicts.length === 1 ? "Two notes disagree" : `Notes disagree in ${conflicts.length} places`} description="Choose which one models should follow."
              control={<Button variant="outline" size="dense" onClick={() => setFilter("attention")}>Choose</Button>}
            />
          ) : withConflicts ? (
            conflicts.map((conflict) => (
              <div key={conflict.edgeId} className="min-w-0">
                <MemoryConflict className={flush ? "rounded-none border-0" : undefined} conflict={conflict} onResolve={onResolveConflict} />
              </div>
            ))
          ) : null}
          {shown.length > 0 ? (
            <ul className={cn(DIVIDED_LIST, "min-w-0", !flush && CARD_SURFACE)}>
              {shown.map((memory) => (
                <MemoryNote
                  key={memory.id} memory={memory} anchor={staleById[memory.id]} history={historyById[memory.id]} related={relatedById[memory.id]} disputed={disputed.has(memory.id)}
                  open={memory.id === openId} onOpenChange={(open) => setOpenId(open ? memory.id : null)}
                  onApprove={onApprove} onBlock={onBlock} onRemove={onRemove} onRelease={onRelease} onLoadHistory={onLoadHistory} onOpenSource={onOpenSource}
                />
              ))}
            </ul>
          ) : withConflicts || found ? null : (
            <EmptyState className={flush ? undefined : "rounded-lg border border-border"}>{nothing[filter]}</EmptyState>
          )}
          {secrets > 0 ? (
            <p className={cn("m-0 text-xs text-muted-foreground tabular-nums", flush && "px-3 py-2")}>
              {countText(secrets, "secret")} {secrets === 1 ? "was" : "were"} removed before saving.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
