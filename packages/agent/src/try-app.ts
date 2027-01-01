import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fakeModel, type FakeModel, type FakeModelOptions } from "./testing.js";

export interface TryAppOptions extends FakeModelOptions {
  /** What your server.ts reads: `(model) => ({ OPENAI_BASE_URL: model.url })`. It is asked once, and `PORT` is set for you. */
  env: (model: FakeModel) => Record<string, string>;
  /** Default `server.ts`, in the folder you run it from. */
  server?: string;
  /** Milliseconds before something that is not there counts as missing. Default 8000. */
  timeout?: number;
}

export interface TriedApp {
  model: FakeModel;
  /** Presses what a person would call by this name: a button, a tab, a link, a choice. */
  click: (name: string) => Promise<void>;
  /** Writes in the field with this label. `{ enter: true }` presses Enter after it. */
  fill: (label: string, text: string, options?: { enter?: boolean }) => Promise<void>;
  /** Opens the menu with this label and takes one of its choices. */
  choose: (label: string, choice: string) => Promise<void>;
  /** Waits until the page says this, also inside a field. */
  see: (text: string | RegExp) => Promise<void>;
  /** Waits until the page no longer says this. */
  gone: (text: string | RegExp) => Promise<void>;
  /** Presses the button, gives it a file with this text, and waits until the page has taken it in. */
  upload: (button: string, file: { name: string; text: string }) => Promise<void>;
  /** Presses the button and returns the text of the file it saves. */
  download: (button: string) => Promise<string>;
  /** Types a message in a chat, after the reply before it has ended, and waits for this one or for a question. `{ wait: false }` does not wait, to try Stop. */
  say: (text: string, options?: { wait?: boolean }) => Promise<void>;
  /** Prints `ok`, or `FAIL` with the reason and what the page shows, and goes on. */
  step: (name: string, run: () => unknown) => Promise<void>;
  /** Reloads the page. */
  reload: () => Promise<void>;
  /** Waits until the model has finished its answers, stops the server, starts it again and opens the new link. */
  restart: () => Promise<void>;
  /**
   * What every app needs: nobody gets in without the key or from another website, and a phone does not scroll sideways. It saves a picture of the page
   * on a desktop and on a phone, says how many steps passed, and stops everything. The script ends with 1 when one failed.
   */
  done: () => Promise<void>;
  /** A page of [Playwright](https://playwright.dev/docs/api/class-page), with the app open. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Playwright is the app's, not ours.
  page: any;
  /** Everything the server printed. */
  output: () => string;
}

/** The browser's own names for what it runs, so that this package needs no types of the DOM. */
interface Dom {
  document: { body: { innerText: string }; querySelector(what: string): unknown; querySelectorAll(what: string): ArrayLike<{ value?: string; innerText?: string; type?: string; labels?: ArrayLike<{ innerText: string }>; getAttribute(name: string): string | null; getClientRects(): ArrayLike<unknown> }>; documentElement: { scrollWidth: number; clientWidth: number } };
}

const newest = (dir: string): number =>
  fs.existsSync(dir) ? Math.max(0, ...fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((f) => f.isFile()).map((f) => fs.statSync(path.join(f.parentPath, f.name)).mtimeMs)) : 0;

const NO_BROWSER = "It needs a browser. Run: npx playwright install chromium";

/** The names of what can be pressed or filled in, for a step that looked for something else. */
function whatIsThere(): string {
  const { document } = globalThis as unknown as Dom;
  const names = (what: string, name: (el: ReturnType<Dom["document"]["querySelectorAll"]>[number]) => string | null | undefined) => {
    const all = Array.from(document.querySelectorAll(what)).filter((el) => el.getClientRects().length > 0).map((el) => (name(el) ?? "").replace(/\s+/g, " ").trim().slice(0, 40)).filter(Boolean);
    return [...new Set(all)].slice(0, 25).join(" | ") || "none";
  };
  return `To press: ${names("button, a, [role=tab], [role=option], [role=radio]", (el) => el.getAttribute("aria-label") ?? el.innerText)}\n     Fields: ${names("input, textarea, [role=combobox]", (el) => el.getAttribute("aria-label") ?? el.labels?.[0]?.innerText)}`;
}

/**
 * Starts your built app with a pretend model and uses it in a browser, like a person.
 * It needs `playwright` in your app, and its browser: `npx playwright install chromium`.
 */
export async function tryApp({ env, server = "server.ts", timeout = 8_000, ...options }: TryAppOptions): Promise<TriedApp> {
  if (fs.existsSync("dist") && newest("src") > newest("dist")) throw new Error("The built page is older than src. Run npm run build first.");
  const name = "playwright";
  const { chromium } = await import(/* @vite-ignore */ name).catch(() => {
    throw new Error("Install it with: npm install --save-dev playwright. " + NO_BROWSER);
  });
  const browser = await chromium.launch().catch((err: Error) => {
    throw /install|exist/i.test(err.message) ? new Error(NO_BROWSER) : err;
  });
  const model = await fakeModel(options);
  // Once, so that a new start finds the data of the one before it.
  const given = env(model);
  let running: ChildProcess | undefined;
  let printed = "";
  const start = (): Promise<string> => new Promise((resolve, reject) => {
    const from = printed.length;
    const child = (running = spawn(process.execPath, [server], { env: { ...process.env, PORT: "0", ...given }, stdio: ["ignore", "pipe", "pipe"] }));
    const hear = (chunk: Buffer) => {
      printed += String(chunk);
      const link = /https?:\/\/\S+agent-key=\S+/.exec(printed.slice(from))?.[0];
      if (link) resolve(link);
    };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    child.once("exit", () => reject(new Error(`The server stopped before it printed its link:\n${printed.slice(from).slice(-1500)}`)));
  });
  const stop = () => new Promise<void>((resolve) => {
    if (!running || running.exitCode !== null || running.signalCode !== null) return resolve();
    running.once("exit", () => resolve());
    running.kill();
  });

  let link = await start().catch(async (err: unknown) => { await browser.close(); await model.close(); throw err; });
  const page = await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 860 } })).newPage();
  page.setDefaultTimeout(timeout);
  page.on("pageerror", (err: Error) => console.log("ERROR ON THE PAGE", err.message));
  /** What the page asks the server, with the key it sends, so that others can try the same. */
  let waiting = 0;
  const asked = new Map<string, { method: string; url: string; headers: Record<string, string>; body: string | null }>();
  const isOwn = (sent: { url(): string }) => sent.url().startsWith(new URL(link).origin) && sent.url().includes("/api/");
  for (const over of ["requestfinished", "requestfailed"]) page.on(over, (sent: { url(): string }) => { if (isOwn(sent)) waiting = Math.max(0, waiting - 1); });
  page.on("request", (sent: { url(): string }) => { if (isOwn(sent)) waiting++; });
  page.on("request", (sent: { method(): string; url(): string; headers(): Record<string, string>; postData(): string | null }) => {
    const url = sent.url().split("?")[0]!;
    if (url.startsWith(new URL(link).origin) && url.includes("/api/")) asked.set(`${sent.method()} ${url}`, { method: sent.method(), url, headers: sent.headers(), body: sent.postData() });
  });
  await page.goto(link);

  /** The first of these that a person can see, the exact name before one that contains it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Playwright's locators.
  const find = async (what: string, ways: any[]) => {
    const until = Date.now() + timeout;
    for (;;) {
      for (const way of ways) {
        const seen = way.filter({ visible: true });
        if (await seen.count()) return seen.first();
      }
      if (Date.now() > until) throw new Error(`There is no ${what}.`);
      await page.waitForTimeout(100);
    }
  };
  const PRESSED = ["button", "tab", "link", "radio", "option", "menuitem", "menuitemradio", "switch", "checkbox"];
  const pressable = (label: string) => find(`"${label}" to press`, [true, false].flatMap((exact) => [...PRESSED.map((role) => page.getByRole(role, { name: label, exact })), ...(exact ? [] : [page.getByText(label)])]));
  const field = (label: string) => find(`field "${label}"`, [true, false].flatMap((exact) => ["textbox", "searchbox", "spinbutton", "combobox"].map((role) => page.getByRole(role, { name: label, exact })).concat(page.getByLabel(label, { exact }))));

  const says = async (text: string | RegExp, wanted: boolean) => {
    const [source, flags] = typeof text === "string" ? [text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), ""] : [text.source, text.flags.replace("g", "")];
    await page.waitForFunction(([source, flags, wanted]: [string, string, boolean]) => {
      const { document } = globalThis as unknown as Dom;
      const all = [document.body.innerText, ...Array.from(document.querySelectorAll("input, textarea"), (el) => (el.type === "password" ? "" : (el.value ?? "")))].join("\n");
      return new RegExp(source, flags).test(all) === wanted;
    }, [source, flags, wanted], { timeout }).catch(() => { throw new Error(`The page ${wanted ? "does not say" : "still says"} ${text instanceof RegExp ? text : `"${text}"`}.`); });
  };
  /**
   * Waits until the page has sent what it just took in, and read the answer. The stream that stays open all the time
   * is there before, so only what is new counts.
   */
  const takenIn = async (before: number) => {
    await page.waitForTimeout(150);
    for (const until = Date.now() + 3_000; waiting > before && Date.now() < until;) await page.waitForTimeout(50);
    await page.waitForTimeout(100);
  };
  const settled = async () => {
    // A reply starts a moment after it is asked for.
    await page.waitForTimeout(150);
    await page.waitForFunction(() => {
      const { document } = globalThis as unknown as Dom;
      return document.querySelector("[data-slot=ask-dock]") || !document.querySelector("button[aria-label=Stop]");
    }, undefined, { timeout: 30_000 });
  };

  let passed = 0;
  let skipped = 0;
  const broken: string[] = [];
  /** `npm run check -- "a yes writes" "a no"` runs only the steps with one of these in their name. */
  const only = process.argv.slice(2).map((words) => words.trim().toLowerCase()).filter(Boolean);
  const app: TriedApp = {
    model,
    page,
    output: () => printed,
    async click(label) { await (await pressable(label)).click(); },
    async fill(label, text, { enter } = {}) {
      const into = await field(label);
      await into.fill(text);
      if (enter) await into.press("Enter");
    },
    async choose(label, choice) {
      const menu = await find(`menu "${label}"`, [true, false].flatMap((exact) => [page.getByRole("combobox", { name: label, exact }), page.getByLabel(label, { exact })]));
      if (await menu.evaluate((el: { tagName: string }) => el.tagName === "SELECT")) return void (await menu.selectOption({ label: choice }));
      await menu.click();
      await (await find(`choice "${choice}"`, [true, false].flatMap((exact) => ["option", "menuitemradio", "menuitem", "radio"].map((role) => page.getByRole(role, { name: choice, exact }))))).click();
    },
    see: (text) => says(text, true),
    gone: (text) => says(text, false),
    async upload(button, { name, text }) {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), pressable(button).then((b) => b.click())]);
      const before = waiting;
      await chooser.setFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
      await takenIn(before);
    },
    async download(button) {
      const [saved] = await Promise.all([page.waitForEvent("download"), pressable(button).then((b) => b.click())]);
      return fs.readFileSync(await saved.path(), "utf8");
    },
    async say(text, { wait = true } = {}) {
      await settled();
      await page.locator("textarea").first().fill(text);
      await page.keyboard.press("Enter");
      if (wait) await settled();
    },
    async step(what, run) {
      if (only.length && !only.some((words) => what.toLowerCase().includes(words))) return void skipped++;
      try {
        await run();
        passed++;
        console.log(`ok   ${what}`);
      } catch (err) {
        broken.push(what);
        const text: string = await page.locator("body").innerText().catch(() => "");
        const there: string = await page.evaluate(whatIsThere).catch(() => "");
        console.log(`FAIL ${what}\n     ${String(err).split("\n").slice(0, 3).join("\n     ")}\n     ${there}\n     The page ends with: ${text.replace(/\s+/g, " ").slice(-300)}`);
      }
    },
    async reload() { await page.reload(); },
    async restart() {
      // Nobody quits in the middle of a sentence. What is still being written is finished and saved first.
      for (const until = Date.now() + 30_000; model.busy > 0 && Date.now() < until;) await page.waitForTimeout(50);
      await page.waitForTimeout(250);
      await stop();
      await page.goto("about:blank");
      link = await start();
      await page.goto(link);
    },
    async done() {
      const { origin } = new URL(link);
      const own = [...asked.values()].filter(({ url }) => url.startsWith(origin));
      const answers = async (change: (headers: Record<string, string>) => Record<string, string>) => {
        for (const { method, url, headers, body } of own) {
          const { status } = await fetch(url, { method, headers: change(headers), ...(body && method !== "GET" ? { body } : {}) });
          if (status !== 401 && status !== 403) throw new Error(`${method} ${url} answers ${status}.`);
        }
      };
      await app.step("without the key from the link, every address the page used refuses", () =>
        answers((headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => /^(?:content-type|accept)$/i.test(name)))));
      await app.step("another website is refused, even with the key", () =>
        answers((headers) => ({ ...Object.fromEntries(Object.entries(headers).filter(([name]) => /^(?:content-type|accept|authorization|x-.*)$/i.test(name))), origin: "https://elsewhere.example" })));
      const pictures = path.resolve("node_modules/.cache");
      fs.mkdirSync(pictures, { recursive: true });
      await page.screenshot({ path: path.join(pictures, "desktop.png") });
      await app.step("a phone does not scroll sideways", async () => {
        await page.setViewportSize({ width: 390, height: 800 });
        await page.waitForTimeout(300);
        const [needs, has]: [number, number] = await page.evaluate(() => { const { scrollWidth, clientWidth } = (globalThis as unknown as Dom).document.documentElement; return [scrollWidth, clientWidth]; });
        if (needs > has) throw new Error(`The page needs ${needs} pixels and has ${has}.`);
      });
      await page.screenshot({ path: path.join(pictures, "phone.png") });
      const ran = passed + broken.length;
      console.log(`${broken.length ? `${broken.length} FAILED, ` : ""}${passed} of ${ran} steps passed. Pictures: node_modules/.cache/desktop.png and phone.png`);
      if (only.length && ran === 0) console.log(`No step has ${only.map((words) => `"${words}"`).join(" or ")} in its name.`);
      const again = broken.map((what) => ` '${what.replaceAll("'", "'\\''")}'`).join("");
      if (broken.length) console.log(`After a change, run only what failed: npm run check --${again}\nIf a step needs the ones before it, run them all: npm run check`);
      else if (only.length) console.log(`${skipped} steps did not run. When you are finished, run all of them once: npm run check`);
      else console.log("Everything you wrote down works, and so do the start, the link, its key and the phone. There is nothing left to check: do not start the app again.");
      await browser.close();
      await stop();
      await model.close();
      if (broken.length || (only.length && ran === 0)) process.exitCode = 1;
    },
  };
  return app;
}
