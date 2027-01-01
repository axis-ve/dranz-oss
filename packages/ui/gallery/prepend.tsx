import { useState } from "react";
import { flushSync } from "react-dom";
import { MessageList, type MessageData } from "../src/index.js";

/**
 * `?view=prepend`, then `await checkPrepend()` in the console. Older messages are put in front of a
 * long list of very uneven ones, and every painted frame is read: the first message in view must not
 * move by more than 1 px. A layout made up in a test cannot show this, so it runs in the browser.
 */
const make = (from: number, count: number): MessageData[] =>
  Array.from({ length: count }, (_, i) => {
    const n = from + i;
    return { id: `m${n}`, role: n % 2 ? "assistant" : "user", text: `Message ${n}. ${"Some words. ".repeat((n * 7) % 40)}` };
  });

const FIRST = 2000;
let page: { setItems: (change: (prev: MessageData[]) => MessageData[]) => void; open: (anchor?: string) => void };

export function Prepend() {
  const [items, setItems] = useState(() => make(FIRST, 2000));
  const [shown, setShown] = useState<{ key: number; anchor?: string }>({ key: 0 });
  page = {
    setItems,
    open: (anchor) => {
      setItems(make(FIRST, 2000));
      setShown((prev) => ({ key: prev.key + 1, anchor }));
    },
  };
  return (
    <div style={{ height: 700, width: 700 }}>
      <MessageList key={shown.key} items={items} anchorId={shown.anchor} />
    </div>
  );
}

const wait = (ms: number) => new Promise((done) => window.setTimeout(done, ms));
const scroller = () => document.querySelector<HTMLElement>('[data-testid="virtuoso-scroller"]')!;
const topOf = (el: Element) => el.getBoundingClientRect().top - scroller().getBoundingClientRect().top;
const inView = () => [...document.querySelectorAll<HTMLElement>("[data-item]")].find((el) => topOf(el) + el.offsetHeight > 0);
const left = () => Math.round(scroller().scrollHeight - scroller().clientHeight - scroller().scrollTop);

interface Case {
  name: string;
  anchor?: string;
  /** How far the reader scrolls up first. */
  up?: number;
  counts: number[];
  gapMs?: number;
  streaming?: boolean;
  atEnd?: boolean;
}

const CASES: Case[] = [50, 500].flatMap((n): Case[] => [
  { name: `anchored, ${n} in front`, anchor: "m2300", counts: [n] },
  { name: `scrolled, ${n} in front`, anchor: "m2300", up: 180, counts: [n] },
  { name: `scrolled up from the end, ${n} in front`, up: 900, counts: [n] },
  { name: `at the end, ${n} in front`, counts: [n], atEnd: true },
  { name: `twice at once, ${n} each`, anchor: "m2300", up: 180, counts: [n, n], gapMs: 0 },
  { name: `twice, 120 ms apart, ${n} each`, anchor: "m2300", up: 180, counts: [n, n], gapMs: 120 },
  { name: `while a reply streams, ${n} in front`, anchor: "m2300", up: 180, counts: [n], streaming: true },
  { name: `at the end while a reply streams, ${n} in front`, counts: [n], streaming: true, atEnd: true },
]);

async function run({ name, anchor, up, counts, gapMs = 0, streaming, atEnd }: Case) {
  page.open(anchor);
  await wait(1800);
  // As a wheel does: an event, then the move, in steps.
  for (let done = 0; up && done < up; done += 60) {
    scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -60, bubbles: true }));
    scroller().scrollTop -= 60;
    await wait(30);
  }
  await wait(300);
  let stream = 0;
  if (streaming) {
    stream = window.setInterval(() => page.setItems((prev) => [...prev.slice(0, -1), { ...prev.at(-1)!, text: `${prev.at(-1)!.text} More.` }]), 40);
    await wait(200);
  }
  const seen = inView();
  const id = seen?.dataset.item;
  const at = seen ? topOf(seen) : 0;
  const frames: string[] = [];
  let worst = 0;
  let going = true;
  const start = performance.now();
  // A message channel runs after the frame's own work, so this reads what was painted.
  const read = () => {
    const now = inView();
    const same = id && document.querySelector(`[data-item="${id}"]`);
    const off = atEnd ? left() : same ? Math.abs(topOf(same) - at) : Infinity;
    worst = Math.max(worst, off);
    const line = `${now?.dataset.item ?? "nothing"} ${now ? Math.round(topOf(now)) : ""}, ${left()} left`;
    if (!frames.at(-1)?.endsWith(line)) frames.push(`${Math.round(performance.now() - start)} ms: ${line}`);
  };
  const tick = () => {
    if (!going) return;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = read;
    port2.postMessage(0);
    requestAnimationFrame(tick);
  };
  let from = FIRST;
  for (const [i, count] of counts.entries()) {
    if (i > 0 && gapMs) await wait(gapMs);
    from -= count;
    const older = make(from, count);
    flushSync(() => page.setItems((prev) => [...older, ...prev]));
    if (i === 0) requestAnimationFrame(tick);
  }
  await wait(1500);
  going = false;
  window.clearInterval(stream);
  return { name, ok: worst <= 1, worst: Math.round(worst * 10) / 10, before: `${id} ${Math.round(at)}`, frames: streaming ? frames.slice(0, 6) : frames.slice(0, 12) };
}

export async function checkPrepend(only?: string) {
  const results = [];
  for (const one of CASES) if (!only || one.name.includes(only)) results.push(await run(one));
  return results;
}
