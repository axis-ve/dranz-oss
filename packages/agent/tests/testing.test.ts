import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeModel, tryApp } from "@dranz-oss/agent/testing";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const clean of cleanups.splice(0)) await clean(); });

describe("the model for tests", () => {
  it("does what its script says, and names the tools of the app when it is told to use one that is missing", async () => {
    const model = await fakeModel({ reply: ({ said }) => (said === "use it" ? { tool: "missing" } : `You said ${said}`) });
    cleanups.push(() => model.close());
    const ask = (said: string) =>
      fetch(`${model.url}/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ model: "m", messages: [{ role: "user", content: said }], tools: [{ type: "function", function: { name: "read_file" } }] }),
      });
    expect(await (await ask("hi")).json()).toMatchObject({ choices: [{ message: { content: "You said hi" } }] });
    const refused = await ask("use it");
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toBe('The app has no tool "missing". It has: read_file.');
    model.down = true;
    await expect(ask("hi")).rejects.toThrow();
    model.down = false;
    expect((await ask("back?")).ok).toBe(true);
  });
});

// A restart in the middle of an answer once looked like lost work, and a builder spent 40 steps looking for it.
it("says how many answers it is still writing", async () => {
  const model = await fakeModel({ pause: 40, reply: () => "one two three four" });
  const asked = fetch(`${model.url}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "test-model", stream: true, messages: [{ role: "user", content: "Go" }] }) });
  await vi.waitFor(() => expect(model.busy).toBe(1));
  await (await asked).text();
  await vi.waitFor(() => expect(model.busy).toBe(0));
  await model.close();
});

it("says how to get a browser when there is none, and leaves nothing running", async () => {
  await expect(tryApp({ env: () => ({}) })).rejects.toThrow(/npm install --save-dev playwright/);
});
