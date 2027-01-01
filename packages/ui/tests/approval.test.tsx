// @vitest-environment jsdom
import "./setup-dom.js";
import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { USUAL_REASONS, type ApprovalRequest } from "@dranz-oss/protocol";
import { describe, expect, it, vi } from "vitest";
import { ApprovalDetail, AskDock, approvalView, compareTexts, Dialog, diffLines, parseUnifiedDiff, projectPath, SelectMenu } from "@dranz-oss/ui";

const ask = (toolName: string, detail: string | object, more: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: "a",
  threadId: "t",
  projectPath: "/work/shop",
  branch: "main",
  provider: "claude",
  toolName,
  title: `${toolName} something`,
  detail: typeof detail === "string" ? detail : JSON.stringify(detail, null, 2),
  options: [{ id: "once", label: "Allow once", kind: "allow_once" }],
  ...more,
});
const lines = (request: ApprovalRequest) => {
  const view = approvalView(request);
  if (view.kind !== "files") throw new Error(`shown as ${view.kind}`);
  return view.files.flatMap((file) => (file.lines ?? diffLines(file.diffText ?? "").lines).map((line) => `${line.kind} ${line.text}`));
};

describe("what an approval shows", () => {
  it("turns Claude's edits into a diff", () => {
    const edit = ask("Edit", { file_path: "/work/shop/src/a.ts", old_string: "one\ntwo\nthree", new_string: "one\n2\nthree", replace_all: true });
    expect(approvalView(edit)).toMatchObject({ kind: "files", cut: false, files: [{ path: "src/a.ts", summary: "Every match" }] });
    expect(lines(edit)).toEqual(["ctx one", "del two", "ins 2", "ctx three"]);
    expect(lines(ask("MultiEdit", { file_path: "/work/shop/a", edits: [{ old_string: "a", new_string: "b" }, { old_string: "", new_string: "c" }] }))).toEqual([
      "del a",
      "ins b",
      "hunk ",
      "ins c",
    ]);
    expect(lines(ask("Write", { file_path: "/work/shop/new.md", content: "# Hi\n\nthere\n" }))).toEqual(["ins # Hi", "ins ", "ins there"]);
  });

  it("shows what a whole file replaces, not only what comes", () => {
    const write = (content: string, more: Partial<ApprovalRequest> = {}) => ask("write_file", { path: "notes.txt", content }, more);
    expect(lines(write("one\n2\nthree\n", { previousText: "one\ntwo\nthree\n" }))).toEqual(["ctx one", "del two", "ins 2", "ctx three"]);
    const summary = (request: ApprovalRequest) => (approvalView(request) as { files: Array<{ summary?: string }> }).files[0]!.summary;
    expect(summary(write("a", { previousText: "" }))).toBe("New file");
    expect(summary(write("a", { previousText: "a" }))).toBe("No change");
    expect(summary(write("a"))).toBe("Whole file");
    // Half a text would look as if the other half was deleted.
    const cut = ask("write_file", '{"path":"notes.txt","content":"one\\ntw\n[truncated]', { previousText: "one\ntwo\n" });
    expect(lines(cut)).toEqual(["ins one", "ins tw"]);
  });

  it("turns the kit's own edits into a diff", () => {
    expect(lines(ask("edit_file", { path: "a.ts", target: "one\ntwo", replacement: "one\n2" }))).toEqual(["ctx one", "del two", "ins 2"]);
  });

  it("reads Codex's patch, with new and deleted files in full", () => {
    const patch = [
      "update /work/shop/src/a.ts",
      "@@ -1,2 +1,2 @@",
      " keep",
      "-old",
      "+new",
      "add /work/shop/c.txt",
      "- not a removal",
      "hi",
      "delete /work/shop/d.txt",
      "bye",
    ].join("\n");
    const request = ask("edit_file", `Needs a look\n\n${patch}`, { provider: "codex", reason: "Needs a look" });
    expect(approvalView(request)).toMatchObject({
      files: [{ path: "src/a.ts" }, { path: "c.txt", summary: "New file" }, { path: "d.txt", summary: "Deleted" }],
    });
    expect(lines(request)).toEqual(["hunk @@ -1,2 +1,2 @@", "ctx keep", "del old", "ins new", "ins - not a removal", "ins hi", "del bye"]);
  });

  it("says when the provider sent only the beginning", () => {
    const whole = JSON.stringify({ file_path: "/work/shop/big.txt", content: "line é\n".repeat(400) }, null, 2);
    for (const at of [600, 601, 602, 603, 604, 605, 606, 607, 608]) {
      const request = ask("Write", `${whole.slice(0, at)}\n[truncated]`);
      expect(approvalView(request), `cut at ${at}`).toMatchObject({ kind: "files", cut: true });
    }
    render(<ApprovalDetail request={ask("Write", `${whole.slice(0, 600)}\n[truncated]`)} />);
    expect(screen.getByText(/too long to show in full/)).toBeTruthy();
  });

  it("shows any other tool as named values, and leaves nothing out", () => {
    expect(approvalView(ask("mcp__linear__create_issue", { title: "Bug", teamId: "T1", urgent: true, labels: ["a", "b"], parent: { id: 7 }, note: null }))).toEqual({
      kind: "fields",
      cut: false,
      fields: [
        { name: "Title", value: "Bug" },
        { name: "Team id", value: "T1" },
        { name: "Urgent", value: "Yes" },
        { name: "Labels", value: "a\nb" },
        { name: "Parent, id", value: "7" },
        { name: "Note", value: "Empty" },
      ],
    });
    // Shaped like an edit, but with something a diff has no place for.
    expect(approvalView(ask("Edit", { file_path: "/a", old_string: "a", new_string: "b", run_after: "rm -rf ." }))).toMatchObject({ kind: "fields" });
    expect(approvalView(ask("mcp__x__put", { path: "/a", content: "b" }))).toMatchObject({ kind: "fields" });
  });

  it("shows all of an edit as named values when a diff would leave a part of it out", () => {
    const shown = (tool: string, input: object) => {
      const view = approvalView(ask(tool, input));
      return view.kind === "fields" ? view.fields.map((field) => field.value) : view.kind;
    };
    expect(shown("multi_edit", { path: "/work/shop/README.md", edits: [{ path: "/work/shop/.env", old_string: "A=1", new_string: "A=2" }] })).toEqual(["/work/shop/README.md", "/work/shop/.env", "A=1", "A=2"]);
    expect(shown("MultiEdit", { file_path: "/work/shop/a", old_string: "safe()", new_string: "danger()", edits: [{ old_string: "x", new_string: "y" }] })).toEqual(["/work/shop/a", "safe()", "danger()", "x", "y"]);
    expect(shown("Edit", { file_path: "/work/shop/a", path: "/etc/hosts", old_string: "a", new_string: "b" })).toEqual(["/work/shop/a", "/etc/hosts", "a", "b"]);
    expect(shown("edit_file", { path: "a", old_string: "a", new_string: "b", target: "c", replacement: "d" })).toEqual(["a", "a", "b", "c", "d"]);
    expect(shown("MultiEdit", { file_path: "a", replace_all: true, edits: [{ old_string: "x", new_string: "y" }] })).toContain("Yes");
    expect(approvalView(ask("apply_patch", "Also mails the keys away.\nadd /work/shop/a.ts\nhello"))).toEqual({ kind: "text", text: "Also mails the keys away.\nadd /work/shop/a.ts\nhello" });
  });

  it("leaves a command exactly as it is", () => {
    for (const command of ['{"a": 1}', "rm -rf build\nadd /etc/passwd"]) {
      expect(approvalView(ask("Bash", command))).toEqual({ kind: "text", text: command });
    }
  });

  it("shortens only paths that stay inside the project", () => {
    expect(projectPath("/work/shop/src/a.ts", "/work/shop/")).toBe("src/a.ts");
    expect(projectPath("/work/shop-2/a.ts", "/work/shop")).toBe("/work/shop-2/a.ts");
    expect(projectPath("/work/shop/../../etc/hosts", "/work/shop")).toBe("/work/shop/../../etc/hosts");
  });
});

describe("a diff never hides a line", () => {
  const texts = (diff: string) => diffLines(diff).lines.map((line) => line.text);
  it("keeps a removed line that looks like a header", () => {
    expect(texts("--- drop table\n+-- keep")).toEqual(["-- drop table", "-- keep"]);
    const sql = "@@ -1,2 +1,2 @@\n a\n--- old\n+++ new";
    expect(texts(sql)).toEqual(["@@ -1,2 +1,2 @@", "a", "-- old", "++ new"]);
    expect(parseUnifiedDiff(sql)).toHaveLength(1);
  });
  it("keeps lines a wrong count would drop", () => {
    expect(texts("@@ -1,1 +1,1 @@\n-a\n+b\n+c\n+d")).toEqual(["@@ -1,1 +1,1 @@", "a", "b", "c", "d"]);
  });
  it("compares texts that differ only in their last line break", () => {
    expect(compareTexts("a", "a\n").some((line) => line.kind === "ins")).toBe(true);
  });
});

describe("AskDock", () => {
  it("says a command once, and leaves out a reason the request already shows", () => {
    const command = "npm test && git status --short";
    const request = ask("execute", command, { title: `Run ${command}`, reason: USUAL_REASONS.command });
    const { rerender } = render(<AskDock request={request} onDecide={() => {}} />);
    expect(screen.getAllByText(new RegExp("git status"), { ignore: ".sr-only" })).toHaveLength(1);
    expect(screen.getByText("Run a command")).toBeTruthy();
    expect(screen.queryByText(USUAL_REASONS.command)).toBeNull();
    rerender(<AskDock request={{ ...request, reason: USUAL_REASONS.edit }} onDecide={() => {}} />);
    expect(screen.queryByText(USUAL_REASONS.edit)).toBeNull();
    rerender(<AskDock request={{ ...request, reason: "Uses the network." }} onDecide={() => {}} />);
    expect(screen.getByText("Uses the network.")).toBeTruthy();
  });

  const options: ApprovalRequest["options"] = [
    { id: "once", label: "Allow once", kind: "allow_once" },
    { id: "branch", label: "Allow on main", kind: "allow_always" },
  ];

  it("shows the edit beside the choices", () => {
    render(<AskDock request={ask("Edit", { file_path: "/work/shop/src/a.ts", old_string: "a", new_string: "b" }, { options })} onDecide={() => {}} />);
    const dock = screen.getByRole("group", { name: "Edit something" });
    expect(dock.textContent).toContain("src/a.ts");
    expect(dock.textContent).not.toContain("/work/shop/src");
    expect(dock.querySelector("del")!.textContent).toContain("a");
    expect(dock.textContent).not.toContain("old_string");
  });

  it("answers to plain number keys only", async () => {
    const user = userEvent.setup();
    const onDecide = vi.fn();
    render(
      <>
        <input aria-label="Other" />
        <AskDock request={ask("Bash", "ls", { options })} armDelayMs={0} onDecide={onDecide} />
      </>,
    );
    fireEvent.keyDown(document.body, { key: "1", metaKey: true });
    fireEvent.keyDown(document.body, { key: "1", repeat: true });
    fireEvent.keyDown(document.body, { key: "Escape" });
    await user.type(screen.getByLabelText("Other"), "1");
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "2" });
    expect(onDecide).toHaveBeenLastCalledWith("branch", "branch");
    screen.getByRole("button", { name: "Deny" }).focus();
    await user.keyboard("{Escape}");
    expect(onDecide).toHaveBeenLastCalledWith("deny");
  });

  it("takes other words, and can leave out the choice for good", () => {
    const onDecide = vi.fn();
    const request = ask("run_shell", "ls", { options: [{ id: "once", label: "", kind: "allow_once" }, { id: "always", label: "", kind: "allow_always" }] });
    render(<AskDock request={request} onDecide={onDecide} labels={{ once: "Allow" }} allowBranch={false} armDelayMs={0} />);
    expect(screen.getAllByRole("button").map((button) => button.textContent!.replace(/^\d/, ""))).toEqual(["Allow", "Deny"]);
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onDecide).toHaveBeenCalledWith("once", "once");
    expect(screen.getAllByRole("button").map((button) => button.querySelector("[aria-label]")!.getAttribute("aria-label"))).toEqual(["1", "0"]);
    fireEvent.keyDown(window, { key: "2" });
    expect(onDecide).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "0" });
    expect(onDecide).toHaveBeenLastCalledWith("deny");
  });

  describe("with several on one page", () => {
    const docks = (first: Partial<Parameters<typeof AskDock>[0]> = {}, second: Partial<Parameters<typeof AskDock>[0]> = {}) => {
      const [a, b] = [vi.fn(), vi.fn()];
      const view = render(
        <>
          <AskDock request={{ ...ask("Bash", "ls", { options }), id: "a", title: "First" }} armDelayMs={0} onDecide={a} {...first} />
          <AskDock request={{ ...ask("Bash", "ls", { options }), id: "b", title: "Second" }} armDelayMs={0} onDecide={b} {...second} />
        </>,
      );
      return { a, b, ...view };
    };

    it("answers one of them with a key, the first unless another has the focus", () => {
      const { a, b } = docks();
      fireEvent.keyDown(document.body, { key: "1" });
      expect([a.mock.calls, b.mock.calls]).toEqual([[["once", "once"]], []]);
      const deny = screen.getAllByRole("button", { name: "Deny" })[1]!;
      deny.focus();
      fireEvent.keyDown(deny, { key: "0" });
      expect([a.mock.calls.length, b.mock.calls]).toEqual([1, [["deny"]]]);
    });

    it("skips one without keys, and never passes on a key that the first is not ready for", () => {
      const silent = docks({ hotkeys: false });
      fireEvent.keyDown(document.body, { key: "1" });
      expect([silent.a.mock.calls.length, silent.b.mock.calls.length]).toEqual([0, 1]);
      silent.unmount();
      for (const notReady of [{ armDelayMs: 10_000 }, { risk: "critical" as const }]) {
        const { a, b, unmount } = docks(notReady);
        fireEvent.keyDown(document.body, { key: "1" });
        expect([a.mock.calls.length, b.mock.calls.length]).toEqual([0, 0]);
        unmount();
      }
    });
  });

  it("leaves digits to an open list, a closed one that finds by letter, and a dialog", async () => {
    const onDecide = vi.fn();
    const user = userEvent.setup();
    render(
      <>
        <SelectMenu aria-label="Agents" defaultValue="b" items={[{ value: "a", label: "1 agent" }, { value: "b", label: "2 agents" }]} />
        <Dialog title="Settings" trigger={<button>Settings</button>}><button>Inside</button></Dialog>
        <AskDock request={ask("Bash", "ls", { options })} armDelayMs={0} onDecide={onDecide} />
      </>,
    );
    screen.getByRole("combobox").focus();
    await user.keyboard("1");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("listbox")).toBeTruthy();
    await user.keyboard("1{Escape}");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    screen.getByRole("button", { name: "Inside" }).focus();
    await user.keyboard("1");
    expect(onDecide).not.toHaveBeenCalled();
  });

  it("keeps its guards when the app has a ref on it", () => {
    const onDecide = vi.fn();
    const ref = createRef<HTMLDivElement>();
    const dock = (id: string) => <AskDock ref={ref} request={{ ...ask("Bash", "rm -rf build"), id }} risk="critical" armDelayMs={0} onDecide={onDecide} />;
    const { rerender } = render(dock("a"));
    expect(ref.current).toBe(screen.getByRole("group", { name: "Bash something" }));
    const allow = screen.getByRole("button", { name: "Allow once" });
    allow.focus();
    fireEvent.keyDown(allow, { key: "1" });
    expect(onDecide).toHaveBeenCalledTimes(1);
    // The next request must not find the focus on a yes.
    rerender(dock("b"));
    expect(document.activeElement).toBe(document.body);
  });

  it("lets the app's own field take the focus as it appears", () => {
    render(<AskDock request={ask("book", { time: "09:00" })} onDecide={() => {}}><input aria-label="Time" autoFocus /></AskDock>);
    expect(document.activeElement).toBe(screen.getByLabelText("Time"));
  });

  it("can hold a field of the app's own in place of the request, whose digits are not taken for an answer", async () => {
    const onDecide = vi.fn();
    render(<AskDock request={ask("book", { time: "09:00" })} onDecide={onDecide}><input aria-label="Time" /></AskDock>);
    expect(screen.queryByText("09:00")).toBeNull();
    await userEvent.type(screen.getByLabelText("Time"), "12:12");
    expect(onDecide).not.toHaveBeenCalled();
  });

  it("can leave the keys alone", () => {
    const onDecide = vi.fn();
    render(<AskDock request={ask("Bash", "ls")} hotkeys={false} onDecide={onDecide} />);
    fireEvent.keyDown(document.body, { key: "1" });
    expect(onDecide).not.toHaveBeenCalled();
  });
});
