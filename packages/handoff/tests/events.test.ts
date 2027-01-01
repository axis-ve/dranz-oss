import { expect, it } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";

it("pages back through a thread's events from the newest with beforeSeq", () => {
  const store = new DranzStore(":memory:");
  const project = store.createProject({ name: "demo", path: "/tmp/demo" });
  const { id } = store.createThread({ projectId: project.id, title: "t", activeProvider: "ollama", activeModel: "m" });
  const total = () => store.listEvents(id).length;
  for (let i = 0; i < 7; i++) store.appendEvent({ threadId: id, type: "user_message", payload: { text: `m${i}` } });

  const seen: string[] = [];
  let beforeSeq: number | undefined;
  for (;;) {
    const page = store.listRecentEvents(id, 3, { beforeSeq });
    if (page.events.length === 0) break;
    seen.unshift(...page.events.map((e) => String(e.payload.text ?? e.type)));
    expect(page.omittedCount).toBe(total() - seen.length);
    expect(page.totalCount).toBe(total());
    beforeSeq = page.events[0]!.seq;
  }
  expect(seen.slice(-7)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6"]);
  store.close();
});
