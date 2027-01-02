"use client";

import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Virtuoso, type Components, type VirtuosoHandle } from "react-virtuoso";
import { cn } from "../lib/cn.js";
import { KeptMessageContext, type KeptMessage } from "../lib/kept-open.js";
import { PAGE_COLUMN } from "../lib/surfaces.js";
import { Button } from "./Button.js";
import { markdownBody } from "./Markdown.js";
import { Message, type MessageData } from "./Message.js";

export interface MessageListHandle {
  /** Goes to the newest message and follows from there. */
  scrollToEnd: (behavior?: "auto" | "smooth") => void;
  /** Puts one message at the top and keeps it there until the reader scrolls. False when it is not in `items`. */
  scrollToItem: (id: string) => boolean;
}

interface BaseProps<T> {
  items: T[];
  /** Above the first message. It scrolls with the list. */
  header?: ReactNode;
  /** Below the last message. It scrolls with the list. */
  footer?: ReactNode;
  /** In place of the list when there are no messages. */
  empty?: ReactNode;
  /**
   * Opens at this message instead of at the end, for a link or a search result, and stays there until
   * the reader scrolls. A new id goes to that message. To go to the same one again, use `scrollToItem`.
   */
  anchorId?: string;
  /**
   * What a screen reader hears when it changes: "Claude is working", then "Claude replied".
   * The text itself is not read out as it streams, because every new word would start it again.
   */
  announcement?: string;
  /** Tells which items the reader wrote. Sending one brings the list to its end. Defaults to `role === "user"`. */
  isOwn?: (item: T) => boolean;
  /** Accessible name of the list. */
  "aria-label"?: string;
  className?: string;
  /** The column inside the scroller. Set its width and side padding here. */
  columnClassName?: string;
  ref?: Ref<MessageListHandle>;
}

export type MessageListProps<T extends { id: string } = MessageData> = BaseProps<T> & {
  /** Draws one item. Leave it out when the items are `MessageData`. */
  children?: (item: T, index: number) => ReactNode;
};

interface Slots {
  header?: ReactNode;
  /** The newest message. See `newest` below for why it is not in the list itself. */
  newest: ReactNode;
  footer?: ReactNode;
  column: string;
  tail: Ref<HTMLDivElement>;
}

// Kept outside the component: a new component type on every render would remount the slots.
const SLOTS: Components<unknown, Slots> = {
  Header: ({ context }) => <div className={cn(context?.column, "pt-6 pb-0")}>{context?.header}</div>,
  Footer: ({ context }) => (
    <div ref={context?.tail}>
      {context?.newest}
      <div className={cn(context?.column, "pt-0 pb-8")}>{context?.footer}</div>
    </div>
  ),
};

/** Holds what a message must not lose when it leaves the page: what was opened in it, and its place in the reply. */
function Kept({ id, memory, replyText, children }: { id: string; memory: Map<string, Map<string, boolean>>; replyText: (id: string) => string; children: ReactNode }) {
  const kept = useMemo<KeptMessage>(() => {
    const open = memory.get(id) ?? new Map<string, boolean>();
    memory.set(id, open);
    return { id, open, replyText: () => replyText(id) };
  }, [id, memory, replyText]);
  return <KeptMessageContext value={kept}>{children}</KeptMessageContext>;
}

/** Parts of one reply stand closer together than two messages do. */
const PART_GAP = { first: "pb-1", middle: "py-1", last: "pt-1" };

const NEAR_END = 48;
const writtenByUser = (item: object) => (item as Partial<MessageData>).role === "user";

/**
 * A conversation that stays quick with thousands of messages: only those near the screen exist in
 * the page. It opens at the end, follows new text while the reader is at the bottom, and leaves
 * them alone when they scroll up. It fills its parent, which needs a height. Give it a `key` per
 * conversation, so each one opens at its own end.
 */
export function MessageList<T extends { id: string }>(
  props: MessageListProps<T> & { children: (item: T, index: number) => ReactNode },
): ReactNode;
export function MessageList(props: MessageListProps<MessageData> & { children?: never }): ReactNode;
export function MessageList<T extends { id: string }>({
  items,
  children,
  header,
  footer,
  empty,
  anchorId,
  announcement,
  isOwn = writtenByUser,
  "aria-label": label = "Conversation",
  className,
  columnClassName,
  ref,
}: MessageListProps<T>) {
  const anchorAt = anchorId === undefined ? -1 : items.findIndex((item) => item.id === anchorId);
  // Null until the list has settled at its end once, so opening shows neither its top nor the button.
  const [atEnd, setAtEnd] = useState<boolean | null>(anchorAt < 0 ? null : false);
  // Out of sight until the message it opens at is in its place, or a reader sees others flash by.
  const [opening, setOpening] = useState(anchorAt >= 0);
  const inSight = useRef(false);
  inSight.current = !opening && atEnd !== null;
  const column = cn(PAGE_COLUMN, "py-3", columnClassName);

  // Following is done here and not by the list library. Its followOutput asks where the reader is
  // only after the text has grown, and its scrollToIndex repeats itself for as long as items keep
  // changing, so either one drags a reader back down while a reply streams.
  const scroller = useRef<HTMLElement | null>(null);
  const latest = useRef(items);
  latest.current = items;
  const list = useRef<VirtuosoHandle | null>(null);
  const following = useRef(anchorAt < 0);
  /** The message to keep at the top while the ones around it are measured. The reader's first move lets go of it. */
  const held = useRef<string | null>(anchorAt < 0 ? null : anchorId!);
  const lastTop = useRef(0);
  const touchedAt = useRef(-Infinity);
  const touched = () => {
    touchedAt.current = performance.now();
    held.current = null;
  };

  /** Reads where the list is now, and whether its reader has left the end or come back to it. */
  const look = (at: HTMLElement) => {
    if (held.current !== null) {
      lastTop.current = at.scrollTop;
      return;
    }
    const moved = at.scrollTop - lastTop.current;
    lastTop.current = at.scrollTop;
    const left = at.scrollHeight - at.clientHeight - at.scrollTop;
    // Coming back, near is enough: a line or two may have arrived since the last frame.
    if (left <= 1 || (moved > 0 && left <= NEAR_END)) following.current = true;
    // The list also moves itself up a little while it measures items. Only a person ends the following.
    else if (moved < 0 && performance.now() - touchedAt.current < 1000) following.current = false;
  };
  /** Brings the held message to the top, or as near as the end of the list allows. */
  const holdItem = (): "away" | "moved" | "there" => {
    const at = scroller.current;
    const drawn = held.current === null ? null : at?.querySelector(`[data-item="${CSS.escape(held.current)}"]`);
    // The library keeps its items out of sight until it has done its own jump to the first one.
    if (!at || !drawn || at.querySelector('[data-testid="virtuoso-item-list"][style*="visibility: hidden"]')) return "away";
    const before = at.scrollTop;
    const off = drawn.getBoundingClientRect().top - at.getBoundingClientRect().top;
    if (Math.abs(off) >= 1) at.scrollTop += off;
    return at.scrollTop === before ? "there" : "moved";
  };
  const stay = () => {
    const at = scroller.current;
    if (!at) return;
    if (held.current !== null) return void holdItem();
    look(at);
    if (!following.current) return;
    at.scrollTop = at.scrollHeight;
    lastTop.current = at.scrollTop;
  };
  const scrollToEnd = (behavior: "auto" | "smooth" = "auto") => {
    held.current = null;
    following.current = true;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior });
  };
  /**
   * Looks after every frame until the held message has stayed in its place. The library guesses the
   * height of what it has not drawn, so a far jump can land short. It needs 150 ms for one, and
   * asking again before that starts it over.
   */
  const settle = (id: string, askedAt = -Infinity) => {
    const start = performance.now();
    let asked = askedAt;
    let there = Infinity;
    const step = () => {
      const now = performance.now();
      if (held.current !== id || now - start > 3000) return setOpening(false);
      const place = holdItem();
      if (place === "there") {
        there = Math.min(there, now);
        if (now - there > 50) setOpening(false);
        if (now - there > 300) return;
      } else {
        there = Infinity;
        if (place === "away" && now - asked > 200) {
          asked = now;
          list.current?.scrollToIndex({ index: latest.current.findIndex((item) => item.id === id) - waiting.current, align: "start" });
        }
      }
      requestAnimationFrame(() => window.setTimeout(step));
    };
    step();
  };
  const scrollToItem = (id: string) => {
    if (!latest.current.some((item) => item.id === id)) return false;
    following.current = false;
    held.current = id;
    // It may never have been at its end, which is when it shows itself. Now it does so here.
    setAtEnd((was) => was ?? false);
    if (!inSight.current) setOpening(true);
    settle(id);
    return true;
  };
  useImperativeHandle(ref, () => ({ scrollToEnd, scrollToItem }), []);

  /** A browser glides to the top, and every item measured on the way stops it. So these keys jump. */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    touched();
    const at = scroller.current;
    if (!at || event.defaultPrevented || (event.target as HTMLElement).closest("input, textarea, select, pre, [contenteditable]")) return;
    const { key, metaKey, ctrlKey, altKey, shiftKey } = event;
    if (altKey || shiftKey) return;
    const top = key === "Home" || (metaKey && key === "ArrowUp");
    const end = key === "End" || (metaKey && key === "ArrowDown");
    if ((!top && !end) || (ctrlKey && metaKey)) return;
    event.preventDefault();
    if (end) return scrollToEnd();
    following.current = false;
    at.scrollTop = 0;
  };

  const before = useRef(items);
  useLayoutEffect(() => {
    const known = before.current;
    before.current = items;
    if (items.at(-1)?.id === known.at(-1)?.id) return;
    const ids = new Set(known.map((item) => item.id));
    // Only what came after the ones that were here. Older messages may have been put in front.
    let from = items.length;
    while (from > 0 && !ids.has(items[from - 1]!.id)) from--;
    const added = items.slice(from);
    if (added.length > 0 && (following.current || added.some(isOwn))) scrollToEnd();
  }, [items]);

  // Two things move the end without a new message: the reply grows, or the list itself gets shorter,
  // as when a phone's keyboard opens.
  const tail = useRef<HTMLDivElement | null>(null);
  const filled = items.length > 0;
  // Ready before the first reply needs it, and after the page itself has been drawn.
  useEffect(() => void markdownBody.start(), []);
  useEffect(() => {
    if (!filled || !scroller.current) return;
    const size = new ResizeObserver(stay);
    size.observe(scroller.current);
    if (tail.current) size.observe(tail.current);
    // The library tells of a new height before it has drawn it. This is after.
    const drawn = scroller.current.querySelector('[data-testid="virtuoso-item-list"]');
    if (drawn) size.observe(drawn, { box: "border-box" });
    return () => size.disconnect();
  }, [filled]);

  // The list opens at the first one by itself, and gets a second for it before it is asked again.
  // Later this is for a new id, or for a message that arrives after its id.
  const [opensAt] = useState(anchorAt);
  const anchored = anchorAt >= 0;
  useEffect(() => {
    if (!anchored) return;
    if (held.current === anchorId) settle(anchorId!, opensAt > 0 ? performance.now() + 800 : undefined);
    else scrollToItem(anchorId!);
  }, [anchorId, anchored]);

  const [memory] = useState(() => new Map<string, Map<string, boolean>>());
  // One function for the life of the list, so a message does not redraw because another one grew.
  const [replyText] = useState(() => (id: string) => {
    const all = latest.current as Array<Partial<MessageData>>;
    const parts: string[] = [];
    for (let i = all.findIndex((item) => item.id === id); i >= 0 && all[i]!.role === "assistant"; i--) {
      const { text, part } = all[i]!;
      if (text) parts.unshift(text);
      if (part !== "middle" && part !== "last") break;
    }
    return parts.join("\n\n");
  });

  const draw = (item: T, index: number) => {
    const { part } = item as Partial<MessageData>;
    return (
      <div key={item.id} data-item={item.id} className={cn(column, part && PART_GAP[part])}>
        <Kept id={item.id} memory={memory} replyText={replyText}>
          {children ? children(item, index) : <Message message={item as unknown as MessageData} />}
        </Kept>
      </div>
    );
  };
  // While a reader scrolls up, the list library takes any growth for something above them and pushes
  // them down by as much. A reply grows below them, so it stays out of the list until the next message.
  const newest = items.at(-1);
  // The same array until a message in it changes. A new one makes the library start a jump over, and
  // while a reply grows that is every few milliseconds.
  const older = useRef<T[]>([]);
  // Its own number for the first item. It goes down by as many as are put in front, and the library
  // then keeps the reader where they are.
  const front = useRef(1_000_000);
  // It does that over two frames, and a second lot in between makes it lose the place. That lot waits.
  const placing = useRef(0);
  const waiting = useRef(0);
  const [, redraw] = useState(0);
  const same = older.current.length + waiting.current === items.length - 1 && older.current.every((item, i) => item === items[i + waiting.current]);
  if (!same || (waiting.current > 0 && !placing.current)) {
    const last = older.current;
    const was = last[0]?.id;
    const added = was === undefined ? 0 : Math.max(0, items.findIndex((item) => item.id === was));
    waiting.current = placing.current ? added : 0;
    older.current = items.slice(waiting.current, -1);
    const now = older.current[0]?.id;
    if (was !== undefined && now !== undefined && was !== now) {
      const gone = last.findIndex((item) => item.id === now);
      front.current += added > 0 ? -added : Math.max(0, gone);
    }
  }
  const placed = useRef(front.current);
  useLayoutEffect(() => {
    if (front.current >= placed.current) return void (placed.current = front.current);
    placed.current = front.current;
    const next = (then: () => void) => {
      placing.current = requestAnimationFrame(then);
    };
    next(() =>
      next(() => {
        placing.current = 0;
        if (waiting.current > 0) redraw((n) => n + 1);
      }),
    );
  });
  useEffect(
    () => () => {
      cancelAnimationFrame(placing.current);
      placing.current = 0;
    },
    [],
  );

  return (
    <section data-slot="message-list" aria-label={label} className={cn("@container relative h-full min-h-0 w-full min-w-0", className)}>
      {items.length === 0 ? (
        <div className="h-full overflow-y-auto">
          <div className={cn(column, "py-6")}>
            {header}
            {empty}
            {footer}
          </div>
        </div>
      ) : (
        <Virtuoso<T, Slots>
          ref={list}
          {...(opensAt > 0 && { initialTopMostItemIndex: { index: Math.min(opensAt, items.length - 2), align: "start" } })}
          data={older.current}
          firstItemIndex={front.current}
          context={{ header, newest: newest ? draw(newest, items.length - 1) : null, footer, column, tail }}
          components={SLOTS as Components<T, Slots>}
          computeItemKey={(_, item) => item.id}
          itemContent={(index, item) => draw(item, index - front.current + waiting.current)}
          scrollerRef={(element) => {
            scroller.current = element instanceof HTMLElement ? element : null;
          }}
          onScroll={(event) => look(event.currentTarget)}
          onWheel={touched}
          onTouchStart={touched}
          onTouchMove={touched}
          onPointerDown={touched}
          onKeyDown={onKeyDown}
          totalListHeightChanged={stay}
          atBottomThreshold={NEAR_END}
          atBottomStateChange={(now) => setAtEnd((was) => (was === null && !now ? null : now))}
          increaseViewportBy={600}
          // Without overflow-anchor the browser holds on to the footer and moves the reader as a reply grows.
          // Room for the scrollbar on both sides only where the column stands free in the middle. In a narrow list it stands in the margin on the right.
          className={cn("[overflow-anchor:none] [--scrollbar:calc(100cqi-100%)] [scrollbar-gutter:stable] @min-[50rem]:[scrollbar-gutter:stable_both-edges]", !inSight.current && "invisible")}
        />
      )}
      {items.length > 0 && atEnd === false && !opening ? (
        <Button
          variant="outline"
          size="dense"
          sign="arrow-down"
          className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-background hover:bg-muted"
          onClick={() => scrollToEnd()}
        >
          Latest
        </Button>
      ) : null}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}
