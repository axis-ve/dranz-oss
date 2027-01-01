// @vitest-environment jsdom
import "./setup-dom.js";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CodeBlock, CopyButton, DiffView, Markdown, diffLines, parseUnifiedDiff } from "@dranz-oss/ui";

const GIT = `diff --git a/src/a b.ts b/src/a b.ts
index 1..2 100644
--- a/src/a b.ts
+++ b/src/a b.ts
@@ -1,3 +1,3 @@ function top()
 /* one
-   old */
+   new */
 end
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
\\ No newline at end of file
diff --git a/old.md b/new.md
similarity index 100%
rename from old.md
rename to new.md
diff --git a/x.png b/x.png
index 1..2 100644
Binary files a/x.png and b/x.png differ
`;

describe("diff", () => {
  it("splits git's output into files", () => {
    const files = parseUnifiedDiff(GIT);
    expect(files.map(({ path, from, status, added, removed }) => [path, from, status, added, removed])).toEqual([
      ["src/a b.ts", undefined, "M", 1, 1],
      ["gone.txt", undefined, "D", 0, 1],
      ["new.md", "old.md", "R", 0, 0],
      ["x.png", undefined, "M", 0, 0],
    ]);
    expect(parseUnifiedDiff("  ")).toEqual([]);
  });

  it("numbers lines on the side they belong to", () => {
    const { lines } = diffLines("@@ -10,2 +20,2 @@\n a\n-b\n+c\r\n");
    expect(lines.map(({ kind, number, text }) => [kind, number, text])).toEqual([
      ["hunk", null, "@@ -10,2 +20,2 @@"],
      ["ctx", 20, "a"],
      ["del", 11, "b"],
      ["ins", 21, "c"],
    ]);
  });

  it("reads changed lines that come without a position", () => {
    expect(diffLines("-a\n+b\n c")).toMatchObject({ added: 1, removed: 1, lines: [{ kind: "del", text: "a" }, { kind: "ins", text: "b" }, { kind: "ctx", text: "c" }] });
    expect(diffLines("").lines).toEqual([]);
  });
});

describe("DiffView", () => {
  it("opens files one by one from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<DiffView title="Changes" files={parseUnifiedDiff(GIT)} />);
    expect(screen.getByText("4 files")).toBeTruthy();
    const rows = screen.getAllByRole("button");
    expect(rows.map((row) => row.getAttribute("aria-expanded"))).toEqual(["true", "false", "false", "false"]);
    expect(container.querySelectorAll("ins, del")).toHaveLength(2);
    rows[3]!.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText(/A binary file/)).toBeTruthy();
    rows[2]!.focus();
    await user.keyboard(" ");
    expect(screen.getByText("Was old.md")).toBeTruthy();
  });

  it("asks before it shows a very long file", async () => {
    const user = userEvent.setup();
    const { container } = render(<DiffView title="a.ts" diffText={Array.from({ length: 30 }, (_, i) => `+const v${i} = ${i};`).join("\n")} maxLinesPerFile={10} />);
    expect(container.querySelectorAll("ins")).toHaveLength(10);
    await user.click(screen.getByRole("button", { name: "Show 20 more lines" }));
    expect(container.querySelectorAll("ins")).toHaveLength(30);
  });

});

describe("Markdown", () => {
  it("shows HTML as text and drops script links", () => {
    const { container } = render(<Markdown content={'<img src=x onerror="alert(1)">\n\n[a](javascript:alert(1)) <script>x</script>'} />);
    expect(container.querySelector("img, script")).toBeNull();
    expect(screen.getByText("a").getAttribute("href") ?? "").not.toContain("javascript");
  });

  it("shows a file on disk as its name, not as a link that leaves the page", () => {
    render(<Markdown content={"See [app.ts](file:///tmp/app.ts), [b.ts](src/b.ts) and [the docs](https://example.com)."} />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["the docs"]);
    expect(screen.getByText("app.ts")).toBeTruthy();
    expect(screen.getByText("b.ts")).toBeTruthy();
  });

  it("turns an image from another site into a link unless you allow it", () => {
    const content = "![plan](https://example.com/p.png)";
    const { container, rerender } = render(<Markdown content={content} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("link", { name: "plan" }).getAttribute("href")).toBe("https://example.com/p.png");
    rerender(<Markdown content={content} remoteImages />);
    expect(screen.getByRole("img", { name: "plan" })).toBeTruthy();
  });

  it("keeps a fence inside a longer fence, and one that is still being written", () => {
    const { container, rerender } = render(<Markdown content={"````md\n```ts\nlet a\n```\n````"} />);
    expect(container.querySelectorAll('[data-slot="code-block"]')).toHaveLength(1);
    expect(container.querySelector("pre")!.textContent).toBe("```ts\nlet a\n```");
    rerender(<Markdown content={"```ts\nconst a = 1;"} />);
    expect(container.querySelector(".hljs-keyword")!.textContent).toBe("const");
  });
});

describe("CodeBlock and CopyButton", () => {
  it("copies exactly the code", async () => {
    const user = userEvent.setup();
    render(<CodeBlock code={"a\n\tb"} language="nope" title="run.sh" />);
    await user.click(within(screen.getByText("run.sh").parentElement!).getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe("a\n\tb");
  });

  it("says when copying failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("no")) } });
    const onCopied = vi.fn();
    render(<CopyButton value="x" onCopied={onCopied} />);
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByRole("button", { name: "Could not copy" })).toBeTruthy();
    expect(onCopied).not.toHaveBeenCalled();
  });
});
