# Check the app

`npm run check` builds the app, starts it with a pretend model that does what `reply` says, uses it in a browser like a person, and prints one line for each step. The starter has a `check.ts`: change its steps to what your app does.

```ts
// check.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tryApp } from "dranz/testing";

const app = await tryApp({
  // What server.ts reads. PORT is set for you.
  env: (model) => ({ OPENAI_BASE_URL: model.url, OPENAI_API_KEY: "any", DATA_DIR: mkdtempSync(join(tmpdir(), "check-")) }),
  reply: ({ said, results, tools }) => {
    if (results.length) return `The tool said: ${results.at(-1)}`; // what a tool answered, or that the person said no
    if (tools.includes("sort_mail")) return { tool: "sort_mail", input: { kind: said.includes("broken") ? "Complaint" : "Order" } }; // for ask() with a form
    if (said === "book") return { tool: "book_table", input: { name: "Ann", time: "19:00" } };
    return "Some **bold** words.";
  },
});
const { model, step, click, fill, choose, see, gone, upload, download, say, reload, restart } = app;

await step("takes a file and sorts it", async () => {
  await upload("Import", { name: "mails.csv", text: "id,text\n1,It came broken\n2,Two more please\n" });
  await click("Sort");
  await see("Complaint");
  assert(model.busiest <= 3);
});
await step("the person corrects it", async () => {
  await choose("Kind", "Other");
  await see("By hand");
});
await step("answers a question", async () => {
  await fill("Question", "How many?", { enter: true });
  await see("bold");
});
await step("asks before it books", async () => {
  await say("book"); // for a chat: waits until the reply ends or asks something
  await click("Confirm");
  await see("The tool said");
});
await step("saves a file", async () => assert.match(await download("Download"), /^id,text,kind/));
await step("is still there after a restart", async () => {
  await reload();
  await restart();
  await see("Complaint");
});
await step("says so when the model is gone, and goes on once it is back", async () => {
  model.down = true;
  await fill("Question", "Again?", { enter: true });
  await see("Could not reach");
  model.down = false;
  await fill("Question", "And now?", { enter: true });
  await gone("Could not reach");
});
await app.done(); // also checks that strangers get nothing and that a phone does not scroll sideways
```

- `click`, `fill` and `choose` take the name a person sees. The exact name wins over one that contains it. `see` and `gone` wait up to eight seconds, and also look inside fields.
- A step that fails lists what can be pressed and filled in at that moment, and the next one goes on.
- After a change, run only what it touches: `npm run check -- "part of a step's name"`. Run them all once at the end.
- `model.requests` holds everything the model was sent: `said`, `results`, `tools`, and `all` as one text. `pause: 100` in the options makes the model slow enough to press Stop, and `say(text, { wait: false })` does not wait.
- `app.page` is [Playwright](https://playwright.dev/docs/api/class-page)'s, for anything else.
- Without a browser: `npx playwright install chromium`, once.
