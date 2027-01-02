// @vitest-environment jsdom
import "./setup-dom.js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { VirtuosoMockContext } from "react-virtuoso";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Message, MessageActions, MessageAttachments, MessageByline, MessageList, AgentStep, AgentStepList, toolWords, type MessageData, type MessageListHandle } from "@dranz-oss/ui";
import { createRef } from "react";
import { fakeLayout } from "./fake-layout.js";

const reply: MessageData = { id: "r", role: "assistant", provider: "claude", model: "demo-1", text: "It is **done**." };

describe("Message", () => {
  it("shows a reply with who wrote it, and copies its Markdown", async () => {
    const user = userEvent.setup();
    render(<Message message={{ ...reply, modelLabel: "Demo", note: "$0.02" }} />);
    const article = screen.getByRole("article", { name: "Claude" });
    expect(within(article).getByText("Demo")).toBeTruthy();
    expect(within(article).getByText("$0.02")).toBeTruthy();
    expect(within(article).getByText("done").tagName).toBe("STRONG");
    await user.click(within(article).getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe("It is **done**.");
  });

  it("shows a person's text as they typed it", () => {
    render(<Message message={{ id: "u", role: "user", text: "**not bold** <b>x</b>" }} />);
    expect(screen.getByRole("article", { name: "You" }).textContent).toBe("**not bold** <b>x</b>");
  });

  it("is busy while it runs, and offers no actions until it ends", () => {
    const { rerender } = render(<Message message={{ ...reply, text: "", status: "running" }} />);
    expect(screen.getByText("Thinking")).toBeTruthy();
    rerender(<Message message={{ ...reply, status: "running" }} />);
    expect(screen.queryByText("Thinking")).toBeNull();
    expect(screen.getByRole("article").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<Message message={{ ...reply, status: "failed", error: "The key was refused." }} />);
    expect(screen.getByRole("alert").textContent).toBe("The key was refused.");
    rerender(<Message message={{ ...reply, status: "stopped" }} />);
    expect(screen.getByText("Stopped before the end.")).toBeTruthy();
  });

  it("takes your own actions, or your own inside", () => {
    const { rerender } = render(<Message message={reply} actions={<MessageActions>{<button>Retry</button>}</MessageActions>} />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Retry"]);
    rerender(<Message message={reply} actions={null} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(
      <Message message={reply} className="mine">
        <MessageByline name="Reviewer" />
      </Message>,
    );
    expect(screen.getByRole("article").textContent).toBe("Reviewer");
    expect(screen.getByRole("article").className).toContain("mine");
  });

  it("opens attachments only when it can", async () => {
    const user = userEvent.setup();
    const items = [
      { id: "1", label: "a.png", mimeType: "image/png", url: "data:image/png;base64," },
      { id: "2", label: "b.png", mimeType: "image/png" },
    ];
    const onOpen = vi.fn();
    const { rerender } = render(<MessageAttachments items={items} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getAllByRole("img")).toHaveLength(1);
    rerender(<MessageAttachments items={items} onOpen={onOpen} />);
    await user.click(screen.getByRole("button", { name: "b.png" }));
    expect(onOpen).toHaveBeenCalledWith(items[1]);
  });
});

describe("AgentStep", () => {
  it("opens with the keyboard, and starts open when it failed", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const { unmount } = render(
      <AgentStep step={{ id: "1", name: "Bash", status: "completed", detail: "ls", output: "a.txt" }} onOpenChange={onOpenChange} />,
    );
    const row = screen.getByRole("button", { name: /Ran a command\s*ls/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.getByText("a.txt")).toBeTruthy();
    unmount();
    render(<AgentStep step={{ id: "2", name: "Bash", status: "failed", output: "exit 1" }} />);
    expect(screen.getByRole("button").textContent).toContain("Failed");
    expect(screen.getByText("exit 1")).toBeTruthy();
  });

  it("is a plain row when there is nothing to open, and says when it leaves output out", () => {
    const { rerender } = render(<AgentStep step={{ id: "1", name: "read_file", status: "running" }} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Reading a file")).toBeTruthy();
    rerender(<AgentStep step={{ id: "1", name: "Bash", status: "completed", output: "x".repeat(30_000) }} defaultOpen />);
    expect(screen.getByText(/the rest is not shown/)).toBeTruthy();
  });

  it("names tools in plain words", () => {
    expect(toolWords("MultiEdit").done).toBe("Edited a file");
    expect(toolWords("recall_memory").done).toBe("Checked its memory");
    expect(toolWords("ToolSearch").done).toBe("Looked up a tool");
    expect(toolWords("mcp__linear__create_issue").done).toBe("linear: create issue");
    expect(toolWords("mcp__cua_repl__js").done).toBe("cua_repl: js");
    render(<AgentStep step={{ id: "1", name: "mcp__cua_repl__js", status: "completed" }} />);
    expect(screen.getByTitle("mcp__cua_repl__js").textContent).toBe("cua_repl: js");
    expect(toolWords("deploy").doing).toBe("deploy");
  });

  it("folds finished steps into one line, and never what runs or went wrong", async () => {
    const user = userEvent.setup();
    const step = (id: string, name: string, detail: string, status: "completed" | "failed" | "running" = "completed") => ({ id, name, detail, status });
    const items = [step("1", "Read", "a.ts"), step("2", "Read", "b.ts"), step("3", "Read", "a.ts"), step("4", "Bash", "ls"), step("5", "Bash", "npm test", "failed"), step("6", "Edit", "a.ts"), step("7", "Bash", "npm test", "running")];
    const { rerender } = render(<AgentStepList items={items} />);
    expect(screen.queryByText("b.ts")).toBeNull();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("Running a command")).toBeTruthy();
    expect(screen.getByText("Edited a file")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Read 2 files, ran a command" }));
    expect(screen.getByText("b.ts")).toBeTruthy();
    // It stays open while more steps come in.
    rerender(<AgentStepList items={[...items.slice(0, 4), step("8", "Read", "c.ts"), ...items.slice(4)]} />);
    expect(screen.getByText("c.ts")).toBeTruthy();
  });

  it("never folds a step away from somebody who has opened it or stands on it", async () => {
    const user = userEvent.setup();
    const read = (id: string, output?: string) => ({ id, name: "Read", detail: `${id}.ts`, status: "completed" as const, output });
    const { rerender, unmount } = render(<AgentStepList items={[read("a", "what a.ts holds")]} />);
    await user.click(screen.getByRole("button", { name: /a\.ts/ }));
    const step = document.activeElement;
    rerender(<AgentStepList items={[read("a", "what a.ts holds"), read("b")]} />);
    expect(screen.getByRole("button", { name: "Read 2 files" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("what a.ts holds")).toBeTruthy();
    expect(document.activeElement).toBe(step);
    unmount();
    // Nobody is there, so it folds.
    const other = render(<AgentStepList items={[read("a", "x")]} />);
    other.rerender(<AgentStepList items={[read("a", "x"), read("b")]} />);
    expect(screen.getByRole("button", { name: "Read 2 files" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("reads a failure out as it happens, and not again when the message comes back into view", () => {
    const failed: MessageData = { ...reply, status: "failed", error: "The connection broke." };
    const { rerender, unmount } = render(<Message message={{ ...reply, status: "running" }} />);
    rerender(<Message message={failed} />);
    expect(screen.getByRole("alert").textContent).toBe("The connection broke.");
    unmount();
    render(<Message message={failed} />);
    expect(screen.getByText("The connection broke.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

});

describe("MessageList", () => {
  it("keeps room for the scrollbar on the left only when the list is wide", () => {
    const { container } = render(<MessageList items={[{ id: "a", role: "user", text: "Hello" }]} />);
    const list = container.querySelector<HTMLElement>("[data-slot=message-list]")!;
    expect(list.className.split(" ")).toContain("@container");
    const scroller = list.querySelector<HTMLElement>("[class*=scrollbar-gutter]")!.className.split(" ");
    expect(scroller.filter((name) => name.includes("both-edges"))).toEqual(["@min-[50rem]:[scrollbar-gutter:stable_both-edges]"]);
    // The column gives the room of the scrollbar from its own margin.
    expect(scroller).toContain("[--scrollbar:calc(100cqi-100%)]");
    expect(list.querySelector("[class*=max-w-3xl]")!.className).toContain("@max-[50rem]:pr-[calc(1rem-var(--scrollbar,0px))]");
  });

  const sized = (items: MessageData[]) => (
    <VirtuosoMockContext value={{ viewportHeight: 900, itemHeight: 100 }}>
      <MessageList items={items} />
    </VirtuosoMockContext>
  );

  it("keeps a step open when the next message arrives, and after it has left the page", async () => {
    const user = userEvent.setup();
    const work: MessageData = { ...reply, steps: [{ id: "s", name: "Bash", status: "completed", output: "42 passed" }] };
    const step = () => screen.getByRole("button", { name: /Ran a command/ });
    const { rerender } = render(sized([work]));
    await user.click(step());
    rerender(sized([work, { id: "u", role: "user", text: "Next" }]));
    expect(step().getAttribute("aria-expanded")).toBe("true");
    rerender(sized([{ id: "u", role: "user", text: "Next" }]));
    expect(screen.queryByText("42 passed")).toBeNull();
    rerender(sized([work, { id: "u", role: "user", text: "Next" }]));
    expect(screen.getByText("42 passed")).toBeTruthy();
    await user.click(step());
    rerender(sized([work, { id: "u", role: "user", text: "Next" }, { ...reply, id: "r2" }]));
    expect(step().getAttribute("aria-expanded")).toBe("false");
  });

  it("shows a reply in parts as one: one name, one row of actions, all of the text copied", async () => {
    const user = userEvent.setup();
    render(
      sized([
        { ...reply, id: "0", text: "An older reply." },
        { ...reply, id: "1", part: "first", text: "Let me look." },
        { ...reply, id: "2", part: "middle", text: "Found it." },
        { ...reply, id: "3", part: "last", text: "Fixed." },
      ]),
    );
    expect(screen.getAllByText("Claude")).toHaveLength(2);
    const copy = screen.getAllByRole("button", { name: "Copy" });
    expect(copy).toHaveLength(2);
    await user.click(copy[1]!);
    expect(await navigator.clipboard.readText()).toBe("Let me look.\n\nFound it.\n\nFixed.");
  });

  it("keeps the page small however many messages there are", () => {
    const items = Array.from({ length: 2000 }, (_, i) => ({ ...reply, id: `${i}` }));
    const { container } = render(<MessageList items={items} announcement="Claude replied" />);
    expect(container.querySelectorAll("article").length).toBeLessThan(50);
    expect(screen.getByRole("status").textContent).toBe("Claude replied");
    expect(screen.getByRole("region", { name: "Conversation" })).toBeTruthy();
  });

  describe("in a box of three messages", () => {
    let restore = () => {};
    beforeEach(() => {
      restore = fakeLayout();
    });
    afterEach(() => restore());
    const many = Array.from({ length: 200 }, (_, i): MessageData => ({ ...reply, id: `m${i}`, role: i % 2 ? "assistant" : "user", text: `Number ${i}.` }));
    const older = many.slice(0, 50).map((item) => ({ ...item, id: `older-${item.id}` }));
    /** The messages a reader sees. None while the list keeps itself out of sight. */
    const seen = () => {
      const scroller = document.querySelector("[data-virtuoso-scroller]")!;
      if (scroller.className.includes("invisible")) return [];
      const rows = [...scroller.querySelectorAll("[data-item]")].filter((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return bottom > 0 && top < 300;
      });
      return rows.map((row) => row.getAttribute("data-item"));
    };
    const sees = (...ids: string[]) => waitFor(() => expect(seen()).toEqual(ids), { timeout: 4000 });
    const settled = () => new Promise((done) => setTimeout(done, 600));

    it("opens at one message and shows no other first", async () => {
      const flashed = new Set<string | null>();
      const watch = setInterval(() => seen().forEach((id) => flashed.add(id)), 1);
      render(<MessageList items={many} anchorId="m100" />);
      await sees("m100", "m101", "m102");
      await settled();
      clearInterval(watch);
      expect([...flashed].sort()).toEqual(["m100", "m101", "m102"]);
    });

    it("shows itself when it is sent to a message before it was ever at its end", async () => {
      restore();
      // Taller than the box, so the list does not start at its end either.
      restore = fakeLayout(1000);
      const ref = createRef<MessageListHandle>();
      render(<MessageList ref={ref} items={many} />);
      act(() => void ref.current!.scrollToItem("m100"));
      await sees("m100", "m101", "m102");
    });

    it("goes to another message, and says when it does not have one", async () => {
      const ref = createRef<MessageListHandle>();
      const { rerender } = render(<MessageList ref={ref} items={many} anchorId="m100" />);
      await sees("m100", "m101", "m102");
      expect(ref.current!.scrollToItem("m20")).toBe(true);
      await sees("m20", "m21", "m22");
      expect(ref.current!.scrollToItem("gone")).toBe(false);
      rerender(<MessageList ref={ref} items={many} anchorId="m150" />);
      await sees("m150", "m151", "m152");
    });

    it("keeps the reader's place when older messages are put in front", async () => {
      const { rerender } = render(<MessageList items={many} anchorId="m100" />);
      await sees("m100", "m101", "m102");
      await settled();
      fireEvent.wheel(document.querySelector("[data-virtuoso-scroller]")!);
      rerender(<MessageList items={[...older, ...many]} />);
      await settled();
      await sees("m100", "m101", "m102");
      rerender(<MessageList items={[...older, ...many, { id: "mine", role: "user", text: "New" }]} />);
      await sees("m198", "m199", "mine");
    });

    it("keeps it through two lots before the next frame, and draws each message with its own place in the list", async () => {
      const oldest = older.map((item) => ({ ...item, id: `oldest-${item.id}` }));
      const row = (item: MessageData, index: number) => <p>{`${item.id} is ${index}`}</p>;
      const { rerender } = render(<MessageList items={many} anchorId="m100" children={row} />);
      await sees("m100", "m101", "m102");
      await settled();
      fireEvent.wheel(document.querySelector("[data-virtuoso-scroller]")!);
      const others = new Set<string | null>();
      const watch = setInterval(() => seen().forEach((id) => others.add(id)), 1);
      rerender(<MessageList items={[...older, ...many]} children={row} />);
      rerender(<MessageList items={[...oldest, ...older, ...many]} children={row} />);
      await settled();
      clearInterval(watch);
      expect([...others].sort()).toEqual(["m100", "m101", "m102"]);
      await sees("m100", "m101", "m102");
      expect(screen.getByText("m100 is 200")).toBeTruthy();
    });
  });

  it("renders on a server", () => {
    expect(renderToStaticMarkup(<MessageList items={[reply]} />)).toContain('aria-label="Conversation"');
    expect(renderToStaticMarkup(<Message message={reply} />)).toContain("<strong");
  });
});
