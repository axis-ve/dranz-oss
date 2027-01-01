import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AskDock, Button, MessageList, type MessageData } from "../src/index.js";
import { CATALOG, SCREENS, Shell } from "./catalog.js";
import { APPROVALS } from "./fixtures-approvals.js";
import { MESSAGES, manyMessages } from "./fixtures-messages.js";
import { Terminal, type TerminalTransport } from "../src/components/Terminal.js";
import { CompanionScreen } from "./companion.js";
import { Prepend, checkPrepend } from "./prepend.js";
import "./gallery.css";

const view = new URLSearchParams(location.search);

function Long() {
  const [items, setItems] = useState<MessageData[]>(() => manyMessages(2000));
  const [streaming, setStreaming] = useState(view.has("streaming"));
  const [anchor, setAnchor] = useState(view.get("anchor") ?? undefined);
  useEffect(() => {
    if (!streaming) return;
    const id = window.setInterval(() => {
      setItems((prev) => {
        const last = prev.at(-1)!;
        return [...prev.slice(0, -1), { ...last, text: `${last.text} more words arrive here\n\n` }];
      });
    }, 40);
    return () => window.clearInterval(id);
  }, [streaming]);
  // As a search result does that arrives just after the list.
  useEffect(() => {
    if (view.has("late")) setAnchor(view.get("late")!);
  }, []);
  return (
    <div className="flex h-dvh flex-col">
      <div className="flex gap-2 p-2">
        <Button
          onClick={() => {
            setItems((prev) => [...prev, { id: `u${prev.length}`, role: "user", text: "New question" }, { id: `r${prev.length}`, role: "assistant", provider: "claude", text: "", status: "running" }]);
            setStreaming(true);
          }}
        >
          Send
        </Button>
        <Button variant="outline" onClick={() => setItems((prev) => [...prev, { id: `s${prev.length}`, role: "user", text: "Same height" }])}>
          Say
        </Button>
        <Button variant="outline" onClick={() => setStreaming(false)}>
          Stop
        </Button>
        <Button
          variant="outline"
          onClick={() => setItems((prev) => [...manyMessages(200).map((item) => ({ ...item, id: `o${prev.length}-${item.id}` })), ...prev])}
        >
          Older
        </Button>
        {["m100", "m1900"].map((id) => (
          <Button key={id} variant="outline" onClick={() => setAnchor(id)}>
            {id}
          </Button>
        ))}
      </div>
      <MessageList items={items} anchorId={anchor} className="flex-1" />
    </div>
  );
}

/** Repeats what is typed, in place of a real shell. */
const echo: TerminalTransport = (() => {
  let write: (data: string) => void = () => {};
  return {
    onOutput: (next) => {
      write = next;
      write("\x1b[32mready\x1b[0m\r\n$ ");
      return () => {};
    },
    send: (data) => write(data === "\r" ? "\r\n$ " : data),
  };
})();

/** `?view=screen&part=IncidentRoom` shows one whole screen. `?view=parts` shows them all. `&part=Dialog` shows one alone, which those that open over the page need. */
function Parts({ only }: { only: string | null }) {
  const shown = CATALOG.filter((example) => (only ? example.name === only : !example.overlay));
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-8 p-4">
      <h1 className="sr-only">Parts</h1>
      {shown.map((example) => (
        <section key={example.name} aria-label={example.name} className="flex min-w-0 flex-col gap-3">
          <h2 className="m-0 text-xs text-muted-foreground">{example.name}</h2>
          {example.node}
        </section>
      ))}
    </main>
  );
}

/** `?view=alone&width=320`: each part by itself in a centred flex box, where one without a width of its own collapses. */
function Alone({ width, only }: { width: number; only: string | null }) {
  return CATALOG.filter((example) => (only ? example.name === only : !example.overlay)).map((example) => (
    <section key={example.name} aria-label={example.name} className="mb-6 flex items-center justify-center" style={{ width }}>
      {example.node}
    </section>
  ));
}

/** For the console: what axe finds on this page, colours included, and what sticks out sideways. */
async function check() {
  const { default: axe } = await import("axe-core");
  const { violations } = await axe.run(document, { rules: { "heading-order": { enabled: false } } });
  const width = document.documentElement.clientWidth;
  const wide = [...document.querySelectorAll<HTMLElement>("section[aria-label] *")].filter((el) => {
    if (el.getBoundingClientRect().right <= width + 1) return false;
    for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflowX !== "visible") return false;
    return true;
  });
  return {
    violations: violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.any[0]?.message ?? ""}`).join(" | ")}`),
    wide: wide.map((el) => `${el.closest("section[aria-label]")?.getAttribute("aria-label")}: ${el.tagName} ${el.className}`),
  };
}
Object.assign(window, { check, checkPrepend });

document.documentElement.dataset.theme = view.get("theme") ?? "night";
document.documentElement.dataset.look = view.get("look") ?? "lit";
createRoot(document.getElementById("root")!).render(
  view.get("view") === "long" ? (
    <Long />
  ) : view.get("view") === "titlebar" ? (
    // The whole window, as a Windows app shows it. Open it in a window without a title bar.
    <Shell windowsTitleBar className="h-dvh" />
  ) : view.get("view") === "companion" ? (
    <CompanionScreen />
  ) : view.get("view") === "prepend" ? (
    <Prepend />
  ) : view.get("view") === "terminal" ? (
    <div className="h-80 p-4">
      <Terminal transport={echo} autoFocus />
    </div>
  ) : view.get("view") === "alone" ? (
    <Alone width={Number(view.get("width") ?? 320)} only={view.get("part")} />
  ) : view.get("view") === "screen" ? (
    SCREENS.find((screen) => screen.name === view.get("part"))?.node
  ) : view.get("view") === "parts" ? (
    <Parts only={view.get("part")} />
  ) : view.get("view") === "approvals" ? (
    // Centred in a grid, where a part without a width of its own collapses.
    <div className="mx-auto grid max-w-3xl place-items-center gap-6 p-4">
      {APPROVALS.map((request) => (
        <AskDock key={request.id} request={request} hotkeys={false} onDecide={() => {}} />
      ))}
    </div>
  ) : (
    <div className="h-dvh">
      <MessageList items={MESSAGES} />
    </div>
  ),
);
