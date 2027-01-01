"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { agentClient } from "./client.js";

export interface ApiOptions {
  /** Gets each piece of an answer made with `streamText`, while it arrives. */
  onText?: (text: string) => void;
  signal?: AbortSignal;
  /** Left out: GET without a body and POST with one. */
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Where the agent server is mounted. Default `/api/agent`. */
  url?: string;
}

/**
 * Calls one of your own `routes`, with the key: `api("/visits")` reads, `api("/visits/undo", { id })` sends.
 * Rejects with the words your route threw.
 */
export async function api<T = unknown>(path: string, body?: unknown, { onText, signal, method, url }: ApiOptions = {}): Promise<T> {
  let res: Response;
  try {
    res = await agentClient(url).own(path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      ...(signal ? { signal } : {}),
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch (err) {
    if (err instanceof TypeError) throw new Error("The app's server cannot be reached.", { cause: err });
    throw err;
  }
  const json = res.headers.get("content-type")?.includes("json") ?? false;
  if (!res.ok) {
    const said = json ? ((await res.json().catch(() => ({}))) as { error?: string }).error : undefined;
    throw new Error(said ?? "The app's server did not answer.");
  }
  if (json) return (await res.json()) as T;
  if (!onText || !res.body) return (await res.text()) as T;
  let all = "";
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return all as T;
    all += value;
    onText(value);
  }
}

export interface Data<T> {
  /** The last answer. It stays while a newer one is on its way. Undefined until the first. */
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/**
 * What one of your own `routes` answers, kept up to date: it reads again after your tools and routes changed something,
 * when a file in the server's `watch` changes, and when the path does. `null` reads nothing.
 */
export function useData<T>(path: string | null, { url }: Pick<ApiOptions, "url"> = {}): Data<T> {
  const client = agentClient(url);
  // Keeps the page's one stream open, which is how it hears of changes.
  useSyncExternalStore(client.subscribe, client.getState, client.getState);
  const [state, setState] = useState<{ path: string | null; data?: T; error: string | null; loading: boolean }>({ path, error: null, loading: path !== null });
  const latest = useRef(0);
  const reload = useCallback(() => {
    if (path === null) return;
    const mine = ++latest.current;
    setState((was) => ({ ...(was.path === path ? was : { path, error: null }), loading: true }));
    api<T>(path, undefined, { url }).then(
      (data) => mine === latest.current && setState({ path, data, error: null, loading: false }),
      (err: Error) => mine === latest.current && setState((was) => ({ ...was, error: err.message, loading: false })),
    );
  }, [path, url]);
  useEffect(() => {
    reload();
    const leave = client.whenChanged(reload);
    return () => { leave(); latest.current++; };
  }, [client, reload]);
  // An answer for another path is not an answer for this one.
  const fits = state.path === path;
  return { data: fits ? state.data : undefined, error: fits ? state.error : null, loading: fits ? state.loading : path !== null, reload };
}

/** Saves a text as a file on the person's computer: `download("visits.csv", toCsv(rows), "text/csv")`. */
export function download(name: string, text: string, type = "text/plain"): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
