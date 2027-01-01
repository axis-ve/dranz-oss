import { Window } from "happy-dom";
import { populateGlobal } from "vitest/environments";

/** The server under test can run in the same process, so these stay Node's own. */
const NATIVE = ["fetch", "Request", "Response", "Headers", "ReadableStream", "WritableStream", "TransformStream", "AbortController", "AbortSignal", "URL"];

/**
 * Turns a test file into a page that makes real requests. Import it first: React looks for a page
 * while it loads.
 */
export const page = new Window({ url: "http://127.0.0.1/" });

const kept = Object.fromEntries(NATIVE.map((name) => [name, Reflect.get(globalThis, name)]));
const nativeFetch = globalThis.fetch;
const absolute = (path: string | URL) => new URL(path, page.location.href);
populateGlobal(globalThis, page, { bindFunctions: true });
Object.assign(globalThis, kept, {
  fetch: (path: string | URL, init?: RequestInit) => nativeFetch(absolute(path), init),
});
