import { page } from "../../packages/agent/tests/page.js";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ComponentType } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { until } from "../../packages/agent/tests/fake-provider.js";

const EXAMPLES = path.resolve(import.meta.dirname, "..");
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  document.body.innerHTML = "";
});

beforeAll(() => {
  // The message list draws only what fits, so the page needs a size.
  const size = { configurable: true, get: () => 600 };
  for (const side of ["offsetHeight", "offsetWidth", "clientHeight"]) {
    Object.defineProperty(HTMLElement.prototype, side, size);
  }
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const contentRect = {
        width: 600,
        height: 600,
      } as DOMRectReadOnly;
      const entry = { target, contentRect } as ResizeObserverEntry;
      setTimeout(() => this.callback([entry], this));
    }
    unobserve() {}
    disconnect() {}
  };
});

/** Builds a starter, runs its own server.ts, and opens its own App. */
async function open(name: string) {
  const folder = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `starter-${name}-`)),
  );
  // Windows holds the folder for a moment after the server in it has ended.
  cleanups.push(() =>
    fs.rmSync(folder, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    }),
  );
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder });
  const root = path.join(EXAMPLES, name);
  // Not the command in `.bin`, which is a script for the shell on Windows.
  execFileSync(
    process.execPath,
    [
      path.join(root, "node_modules/vite/bin/vite.js"),
      "build",
      "--outDir",
      path.join(folder, "dist"),
      "--logLevel",
      "error",
    ],
    { cwd: root },
  );

  const server = spawn("node", [path.join(root, "server.ts")], {
    cwd: folder,
    env: {
      ...process.env,
      PORT: "0",
      CLAUDE_BIN: path.join(import.meta.dirname, "fake-claude.mjs"),
    },
  });
  let output = "";
  server.stdout.on("data", (chunk) => (output += chunk));
  server.stderr.on("data", (chunk) => (output += chunk));
  cleanups.push(
    () =>
      new Promise((resolve) => {
        server.once("exit", resolve);
        server.kill();
      }),
  );
  const url = await until(
    () => /Open (\S+)/.exec(output)?.[1],
    "the server",
  );
  expect(await (await fetch(url)).text()).toContain('<div id="root">');

  page.happyDOM.setURL(url);
  sessionStorage.clear();
  // A new visit: nothing is left from the page before.
  vi.resetModules();
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { App } = (await import(`../${name}/src/App.tsx`)) as {
    App: ComponentType;
  };
  const view = createRoot(
    document.body.appendChild(document.createElement("div")),
  );
  view.render(createElement(App));
  cleanups.push(() => view.unmount());

  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((b) =>
      `${b.textContent} ${b.getAttribute("aria-label")}`.includes(
        label,
      ),
    );
  if (name !== "records")
    await until(() => button("Demo model"), "the model list");
  return {
    folder,
    button,
    shows: (text: string) =>
      until(() => document.body.textContent!.includes(text), text),
    async say(text: string) {
      const box = document.querySelector("textarea")!;
      const set = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      set.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      const send = await until(() => {
        const found = button("Send");
        return found && !found.disabled && found;
      }, "Send");
      send.click();
    },
  };
}

describe("starters", () => {
  it("chat talks, and has no permission menu", async () => {
    const app = await open("chat");
    await app.say("Hi");
    await app.shows("Hello from the demo model.");
    expect(app.button("Permission")).toBeUndefined();
  });

  it("chat refuses a tool that asks anyway", async () => {
    const app = await open("chat");
    await app.say("write a.txt");
    await app.shows("Did not write a.txt.");
    expect(app.button("Allow once")).toBeUndefined();
  });

  it("records keeps a note, and the model reads it", async () => {
    const app = await open("records");
    await app.shows("Nothing written down yet.");
    const box = document.querySelector<HTMLInputElement>("input")!;
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    set.call(box, "Water the plants");
    box.dispatchEvent(new Event("input", { bubbles: true }));
    app.button("Add")!.click();
    await until(
      () => app.button("Delete Water the plants"),
      "the note",
    );
    const saved = path.join(app.folder, "data/notes.json");
    expect(fs.readFileSync(saved, "utf8")).toContain(
      "Water the plants",
    );
    await until(() => !app.button("Sum up")!.disabled, "Sum up");
    app.button("Sum up")!.click();
    await app.shows("Hello from the demo model.");
    app.button("Delete Water the plants")!.click();
    await app.shows("Nothing written down yet.");
  });

  for (const name of ["coding-agent", "team", "workbench"]) {
    it(`${name} asks, writes after a yes, and shows the change`, async () => {
      const app = await open(name);
      await app.say("write a.txt");
      const allow = await until(
        () => app.button("Allow once"),
        "Allow",
      );
      expect(fs.existsSync(path.join(app.folder, "a.txt"))).toBe(false);
      // Wait past AskDock's 400ms clickjacking arming delay before approving.
      await new Promise((r) => setTimeout(r, 420));
      allow.click();
      await app.shows("Wrote a.txt.");
      await app.shows("Changes");
      expect(fs.existsSync(path.join(app.folder, "a.txt"))).toBe(true);

      await app.say("write b.txt");
      (await until(() => app.button("Deny"), "Deny")).click();
      await app.shows("Did not write b.txt.");
      expect(fs.existsSync(path.join(app.folder, "b.txt"))).toBe(false);
    });
  }
});
