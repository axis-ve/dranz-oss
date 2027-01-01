"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { canSettle, needsAttention, partitionInbox, type ThreadListItem } from "./threads.js";

interface StoredInbox {
  pinned: Record<string, true>;
  /** Thread id -> updatedAt (or ISO clock time) when it was settled. Newer updatedAt wakes it automatically. */
  settled: Record<string, string>;
  active: Record<string, true>;
  unread: Record<string, true>;
}

const EMPTY_STORED: StoredInbox = { pinned: {}, settled: {}, active: {}, unread: {} };

function readBoolMap(value: unknown): Record<string, true> {
  if (typeof value !== "object" || value === null) return {};
  const out: Record<string, true> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === true) out[k] = true;
  }
  return out;
}

function readStringMap(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function readStored(key: string): StoredInbox {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    if (typeof raw !== "object" || raw === null) return EMPTY_STORED;
    const rec = raw as Record<string, unknown>;
    return {
      pinned: readBoolMap(rec.pinned),
      settled: readStringMap(rec.settled),
      active: readBoolMap(rec.active),
      unread: readBoolMap(rec.unread),
    };
  } catch {
    return EMPTY_STORED;
  }
}

function withoutKey<T>(map: Record<string, T>, id: string): Record<string, T> {
  if (!(id in map)) return map;
  const next = { ...map };
  delete next[id];
  return next;
}

export interface ThreadInboxOptions {
  items: readonly ThreadListItem[];
  /** Currently open thread id. Opening a manually-unread thread clears its unread mark while keeping it active. */
  activeId?: string | null;
  /** Keeps pinned, settled and unread states in this browser under this name. */
  storageKey?: string;
  /**
   * When true (default), quiet historical threads start tucked in the collapsed Settled shelf so the sidebar stays
   * empty until a thread runs, needs you, is pinned or is reopened. Set to false to keep threads active until settled.
   */
  defaultSettled?: boolean;
  /** When `defaultSettled` is false, automatically settles quiet threads older than this many milliseconds. */
  autoSettleAfterMs?: number;
  /** Called when a thread is settled (for example to clear unseen completion flags and dismiss its toast). */
  onDismissUnseen?: (id: string) => void;
}

export interface ThreadInboxBind {
  items: ThreadListItem[];
  onSettle: (id: string) => void;
  onReopen: (id: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onMarkUnread: (id: string) => void;
  onSettleAll: (ids: string[]) => void;
}

export interface ThreadInboxState extends ThreadInboxBind {
  /** Ready to spread onto `<ThreadInbox {...inbox.props} value={...} onValueChange={...} />` with no extra DOM props. */
  props: ThreadInboxBind;
  inboxCount: number;
  settledCount: number;
  isSettled: (id: string) => boolean;
  isPinned: (id: string) => boolean;
}

/**
 * Manages T3-style inbox state for a list of threads: keeps the sidebar clear to what needs you or is in flight,
 * lets people settle, reopen, pin or mark threads unread, and wakes settled threads whenever new activity happens.
 */
export function useThreadInbox({
  items,
  activeId = null,
  storageKey,
  defaultSettled = true,
  autoSettleAfterMs,
  onDismissUnseen,
}: ThreadInboxOptions): ThreadInboxState {
  const [stored, setStored] = useState<StoredInbox>(EMPTY_STORED);
  const loaded = useRef(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const dismissRef = useRef(onDismissUnseen);
  dismissRef.current = onDismissUnseen;

  useLayoutEffect(() => {
    if (!storageKey) return;
    setStored(readStored(storageKey));
  }, [storageKey]);

  useEffect(() => {
    if (!loaded.current) return void (loaded.current = true);
    if (!storageKey) return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(stored));
    } catch {
      // Private windows may refuse storage; state still holds until the page closes.
    }
  }, [storageKey, stored]);

  // Auto-wake any thread that becomes busy/urgent or receives newer activity than when it was settled,
  // and clear manual unread once the user opens that thread.
  useEffect(() => {
    if (items.length === 0) return;
    setStored((prev) => {
      let pinned = prev.pinned;
      let settled = prev.settled;
      let active = prev.active;
      let unread = prev.unread;
      let changed = false;

      const present = new Set(items.map((item) => item.id));
      for (const item of items) {
        const live = needsAttention(item);
        const settledAt = settled[item.id];
        const wokeByTime = Boolean(settledAt && item.updatedAt && item.updatedAt > settledAt);
        if (live || wokeByTime) {
          if (item.id in settled) { settled = withoutKey(settled, item.id); changed = true; }
          if (!active[item.id]) { active = { ...active, [item.id]: true }; changed = true; }
          if (live && item.id in unread) { unread = withoutKey(unread, item.id); changed = true; }
        }
        if (activeId === item.id && unread[item.id]) {
          unread = withoutKey(unread, item.id);
          if (!active[item.id]) active = { ...active, [item.id]: true };
          changed = true;
        }
      }

      // Drop ids of deleted threads once the thread list is populated.
      for (const mapName of ["pinned", "settled", "active", "unread"] as const) {
        const map = mapName === "pinned" ? pinned : mapName === "settled" ? settled : mapName === "active" ? active : unread;
        for (const id of Object.keys(map)) {
          if (present.has(id)) continue;
          if (mapName === "pinned") pinned = withoutKey(pinned, id);
          else if (mapName === "settled") settled = withoutKey(settled, id);
          else if (mapName === "active") active = withoutKey(active, id);
          else unread = withoutKey(unread, id);
          changed = true;
        }
      }

      return changed ? { pinned, settled, active, unread } : prev;
    });
  }, [items, activeId]);

  const onSettle = useCallback((id: string) => {
    const target = itemsRef.current.find((item) => item.id === id);
    if (target && !canSettle(target)) return;
    dismissRef.current?.(id);
    const stamp = target?.updatedAt ?? new Date().toISOString();
    setStored((prev) => ({
      pinned: withoutKey(prev.pinned, id),
      settled: { ...prev.settled, [id]: stamp },
      active: withoutKey(prev.active, id),
      unread: withoutKey(prev.unread, id),
    }));
  }, []);

  const onSettleAll = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const byId = new Map(itemsRef.current.map((item) => [item.id, item]));
    const now = new Date().toISOString();
    const valid = ids.filter((id) => {
      const target = byId.get(id);
      return !target || canSettle(target);
    });
    if (valid.length === 0) return;
    for (const id of valid) dismissRef.current?.(id);
    setStored((prev) => {
      let settled = prev.settled;
      let active = prev.active;
      let unread = prev.unread;
      for (const id of valid) {
        if (prev.pinned[id]) continue;
        settled = { ...settled, [id]: byId.get(id)?.updatedAt ?? now };
        active = withoutKey(active, id);
        unread = withoutKey(unread, id);
      }
      return { ...prev, settled, active, unread };
    });
  }, []);

  const onReopen = useCallback((id: string) => {
    setStored((prev) => ({
      ...prev,
      settled: withoutKey(prev.settled, id),
      active: { ...prev.active, [id]: true },
    }));
  }, []);

  const onTogglePin = useCallback((id: string, pinned: boolean) => {
    setStored((prev) => ({
      ...prev,
      pinned: pinned ? { ...prev.pinned, [id]: true } : withoutKey(prev.pinned, id),
      settled: pinned ? withoutKey(prev.settled, id) : prev.settled,
      active: pinned ? { ...prev.active, [id]: true } : prev.active,
    }));
  }, []);

  const onMarkUnread = useCallback((id: string) => {
    setStored((prev) => ({
      ...prev,
      settled: withoutKey(prev.settled, id),
      active: { ...prev.active, [id]: true },
      unread: { ...prev.unread, [id]: true },
    }));
  }, []);

  const enriched = useMemo(() => {
    const now = autoSettleAfterMs !== undefined ? Date.now() : 0;
    return items.map((item): ThreadListItem => {
      const pinned = Boolean(item.pinned || stored.pinned[item.id]);
      const live = needsAttention(item);
      const settledAt = stored.settled[item.id];
      const wokeByTime = Boolean(settledAt && item.updatedAt && item.updatedAt > settledAt);
      const manualUnread = Boolean(stored.unread[item.id]) && !live;
      const agedOut =
        !defaultSettled &&
        autoSettleAfterMs !== undefined &&
        Boolean(item.updatedAt) &&
        Number.isFinite(Date.parse(item.updatedAt!)) &&
        now - Date.parse(item.updatedAt!) >= autoSettleAfterMs;

      const settled =
        pinned || live || wokeByTime || manualUnread
          ? false
          : settledAt !== undefined
            ? true
            : stored.active[item.id]
              ? false
              : defaultSettled || agedOut || Boolean(item.settled);

      return {
        ...item,
        pinned,
        settled,
        ...(manualUnread
          ? { tone: "ok" as const, lampMode: "on" as const, stateLabel: "Unread" }
          : {}),
      };
    });
  }, [items, stored, defaultSettled, autoSettleAfterMs]);

  const { inbox, settled } = useMemo(() => partitionInbox(enriched), [enriched]);
  const settledIds = useMemo(() => new Set(settled.map((item) => item.id)), [settled]);
  const pinnedIds = useMemo(() => new Set(enriched.filter((item) => item.pinned).map((item) => item.id)), [enriched]);

  const props: ThreadInboxBind = useMemo(
    () => ({ items: enriched, onSettle, onReopen, onTogglePin, onMarkUnread, onSettleAll }),
    [enriched, onSettle, onReopen, onTogglePin, onMarkUnread, onSettleAll],
  );

  return {
    ...props,
    props,
    inboxCount: inbox.length,
    settledCount: settled.length,
    isSettled: useCallback((id: string) => settledIds.has(id), [settledIds]),
    isPinned: useCallback((id: string) => pinnedIds.has(id), [pinnedIds]),
  };
}
