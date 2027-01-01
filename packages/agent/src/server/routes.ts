import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { AnswerError } from "./ask.js";
import { RequestError } from "./threads.js";

/** Adds addresses of your own. They sit behind the same key as the agent, and the page calls them with `api("/visits")`. */
export type OwnRoutes = (app: Hono) => void;

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** What went wrong, in the words it was thrown with: `throw new Error("That time is taken.")` is what the person reads. */
export function answerError(err: unknown, c: Context): Response | undefined {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  if (err instanceof AnswerError) return c.json({ error: err.message }, 502);
  if (err instanceof RequestError) return c.json({ error: err.message }, err.status);
  return undefined;
}

/** Your addresses, and after each one that may have changed something, word to every open page. */
export function mountRoutes(routes: OwnRoutes, changed: () => void): Hono {
  const own = new Hono();
  own.use(async (c, next) => {
    await next();
    if (!SAFE.has(c.req.method) && c.res.ok) changed();
  });
  own.onError((err, c) => {
    const known = answerError(err, c);
    if (known) return known;
    if (err.name === "ZodError") return c.json({ error: "The request was not understood." }, 400);
    // A mistake in the code is for the terminal. What was thrown on purpose is for the person.
    if (err.constructor !== Error) {
      console.error(err);
      return c.json({ error: "Something went wrong. The terminal says what." }, 500);
    }
    return c.json({ error: err.message }, 400);
  });
  routes(own);
  own.notFound((c) => c.json({ error: `The app has no address ${c.req.method} ${c.req.path}.` }, 404));
  return own;
}

/** Calls back when one of these files changes, whoever changed it. A program that saves by swapping the file is noticed too. */
export function watchFiles(files: string[], changed: () => void): () => void {
  const paths = files.map((file) => path.resolve(file));
  const listener = (now: fs.Stats, before: fs.Stats) => {
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size || now.ino !== before.ino) changed();
  };
  for (const file of paths) fs.watchFile(file, { interval: 700, persistent: false }, listener);
  return () => { for (const file of paths) fs.unwatchFile(file, listener); };
}

/**
 * Sends words to the page while they are being written: `app.post("/ask", (c) => streamText((write, signal) => agent.ask(q, { onText: write, signal })))`.
 * The page reads them with `api("/ask", { q }, { onText })`. The signal says that nobody is listening any more.
 */
export async function streamText(run: (write: (text: string) => void, signal: AbortSignal) => unknown): Promise<Response> {
  const gone = new AbortController();
  const words = new TransformStream<Uint8Array, Uint8Array>(undefined, undefined, { highWaterMark: 1_000 });
  const writer = words.writable.getWriter();
  const encoder = new TextEncoder();
  writer.closed.catch(() => gone.abort());
  let begun = () => {};
  const first = new Promise<void>((resolve) => (begun = resolve));
  const work = (async () => {
    await run((text) => { if (text) { begun(); writer.write(encoder.encode(text)).catch(() => gone.abort()); } }, gone.signal);
  })();
  // Until the first word there is still time to answer with what went wrong.
  await Promise.race([first, work]);
  work.then(() => writer.close(), (err) => writer.abort(err)).catch(() => undefined);
  return new Response(words.readable, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
