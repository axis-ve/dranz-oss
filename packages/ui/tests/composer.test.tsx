// @vitest-environment jsdom
import "./setup-dom.js";
import { fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  Composer,
  ComposerAttachments,
  ComposerInput,
  ComposerSend,
  ComposerToolbar,
  Dialog,
  useComposer,
} from "@dranz-oss/ui";

const names = () => screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");

describe("Composer", () => {
  it("is a text field with Send, and nothing it was not given", () => {
    render(<Composer onSubmit={() => {}} />);
    expect(names()).toEqual(["Make the text field taller", "Send"]);
    expect(box().style.minHeight).toBe("calc(2lh + 0.5rem)");
  });

  it("sends with Enter, adds a line with Shift+Enter, and leaves Enter to an input method", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Composer onSubmit={onSubmit} />);
    await user.type(box(), "one{Shift>}{Enter}{/Shift}two");
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    // Safari ends the word before it sends this key. Only the old key code still tells.
    fireEvent.compositionEnd(box());
    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    expect(onSubmit).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledWith("one\ntwo");
    expect(box().value).toBe("");
  });

  it("opens the field when asked, keeps the caret in it, and folds it again after sending", async () => {
    const user = userEvent.setup();
    render(<Composer onSubmit={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Make the text field taller" }));
    expect(names()).toEqual(["Make the text field smaller", "Send"]);
    // It is taller at once, also with nothing written in it.
    expect(box().style.minHeight).toBe("calc(8lh + 0.5rem)");
    expect(document.activeElement).toBe(box());
    await user.keyboard("a longer thought{Enter}");
    expect(names()).toEqual(["Make the text field taller", "Send"]);
  });

  it("puts the caret in the field when an empty part of the box is clicked", async () => {
    const user = userEvent.setup();
    render(<Composer onSubmit={() => {}} />);
    await user.click(document.querySelector("[data-slot=composer-toolbar]")!);
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });

  it("leaves the text to you when you pass value", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Composer value="hi" onValueChange={onValueChange} onSubmit={() => {}} />);
    await user.type(box(), "!{Enter}");
    expect(onValueChange.mock.calls).toEqual([["hi!"]]);
    expect(box().value).toBe("hi");
  });

  it("turns Send into Stop while an answer is on its way", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    render(<Composer defaultValue="next" busy onStop={onStop} onSubmit={onSubmit} />);
    await user.type(box(), "{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("puts the focus back in the text after Send and after Stop, which both take their button away", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Composer defaultValue="hi" onSubmit={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(document.activeElement).toBe(box());
    rerender(<Composer busy onStop={() => {}} onSubmit={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(document.activeElement).toBe(box());
  });

  it("leaves a drop to the app's own handler when that takes it", () => {
    const onAttachFiles = vi.fn();
    const onDrop = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const onDragOver = vi.fn();
    render(<Composer onAttachFiles={onAttachFiles} onDrop={onDrop} onDragOver={onDragOver} onSubmit={() => {}} />);
    const files = { dataTransfer: { files: [new File(["x"], "a.txt")], types: ["Files"] } };
    fireEvent.dragOver(box(), files);
    fireEvent.drop(box(), files);
    expect([onDragOver.mock.calls.length, onDrop.mock.calls.length, onAttachFiles.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it("takes files from a drop and from the clipboard, but keeps text that brings a picture of itself", () => {
    const onAttachFiles = vi.fn();
    render(<Composer onAttachFiles={onAttachFiles} onSubmit={() => {}} />);
    const file = new File(["x"], "shot.png", { type: "image/png" });
    fireEvent.drop(box(), { dataTransfer: { files: [file], types: ["Files"] } });
    fireEvent.paste(box(), { clipboardData: { files: [file], types: ["Files"] } });
    expect(onAttachFiles.mock.calls).toEqual([[[file]], [[file]]]);
    fireEvent.paste(box(), { clipboardData: { files: [file], types: ["text/plain", "text/html", "Files"] } });
    expect(onAttachFiles).toHaveBeenCalledTimes(2);
  });

  it("opens a menu for a word, picks with the keys and puts the word in the text", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const files = [
      { id: "a", name: "#api.ts", insert: "src/api.ts" },
      { id: "b", name: "#app.tsx", insert: "src/app.tsx" },
    ];
    render(<Composer onSubmit={onSubmit} menus={[{ trigger: "#", label: "Files", items: files }]} />);
    await user.type(box(), "read #ap");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(box().getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[0]!.id);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(box().value).toBe("read src/app.tsx ");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.type(box(), "#ap{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("runs a command when a press ends on it, not when a finger lands to scroll the list, and keeps the focus", () => {
    const onRun = vi.fn();
    render(<Composer autoFocus onSubmit={() => {}} slashCommands={[{ command: "/new", label: "New", description: "Starts a thread", onRun }]} />);
    box().focus();
    fireEvent.change(box(), { target: { value: "/", selectionStart: 1 } });
    fireEvent.pointerDown(screen.getByRole("option"), { pointerType: "touch" });
    fireEvent.pointerCancel(screen.getByRole("option"), { pointerType: "touch" });
    expect(onRun).not.toHaveBeenCalled();
    // False means that the browser was told to leave the focus where it is.
    expect(fireEvent.mouseDown(screen.getByRole("option"))).toBe(false);
    fireEvent.click(screen.getByRole("option"));
    expect(onRun).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(box());
  });

  it("opens its menu over a dialog it stands in", () => {
    render(<Dialog defaultOpen title="Ask"><Composer onSubmit={() => {}} slashCommands={[{ command: "/new", label: "New", description: "Starts a thread", onRun: () => {} }]} /></Dialog>);
    fireEvent.change(box(), { target: { value: "/", selectionStart: 1 } });
    const layer = (element: Element) => Number(/(?:^| )z-(\d+)/.exec(element.className)?.[1]);
    expect(layer(screen.getByRole("listbox", { hidden: true }))).toBeGreaterThan(layer(screen.getByRole("dialog", { hidden: true })));
  });

  it("takes the words of the mode away, and not nothing, where the model's name needs the room", () => {
    render(<Composer onSubmit={() => {}} permissionMode="ask" onPermissionModeChange={() => {}} />);
    const menu = screen.getByRole("combobox", { name: /Permission mode/ });
    const [, rule] = /@max-lg\/composer:\[&([^\]]+)\]:hidden/.exec(menu.className)!;
    expect([...menu.querySelectorAll(`:scope${rule!.replaceAll("_", " ")}`)].map((words) => words.textContent)).toEqual(["Ask first"]);
  });

  it("keeps its buttons in one row, and the name of the model gives way while someone writes on a narrow phone", async () => {
    const user = userEvent.setup();
    render(<Composer onSubmit={() => {}} activeProvider="claude" onOpenHandoff={() => {}} onRefinePrompt={() => {}} />);
    const row = document.querySelector("[data-slot=composer-toolbar]")!;
    const gives = () => row.firstElementChild!.className.includes("@max-xs/composer:");
    expect(row.className).not.toContain("wrap");
    expect(row.querySelector("[data-slot=model-trigger] .truncate")).toBeTruthy();
    expect(gives()).toBe(false);
    await user.type(box(), "Fix it");
    expect(gives()).toBe(true);
  });

  it("lets its parts be arranged around your own", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onRemove = vi.fn();
    const Count = () => <output>{useComposer().value.length}</output>;
    render(
      <Composer onSubmit={onSubmit}>
        <ComposerAttachments items={[{ id: "f", label: "notes.md" }]} onRemove={onRemove} />
        <ComposerInput placeholder="Write" expandable={false} />
        <ComposerToolbar start={<Count />}>
          <ComposerSend aria-label="Post" />
        </ComposerToolbar>
      </Composer>,
    );
    await user.type(box(), "abc");
    expect(screen.getByRole("status").textContent).toBe("3");
    await user.click(screen.getByRole("button", { name: "Remove notes.md" }));
    expect(onRemove).toHaveBeenCalledWith("f");
    await user.click(screen.getByRole("button", { name: "Post" }));
    expect(onSubmit).toHaveBeenCalledWith("abc");
  });
});

describe("Composer", () => {
  it("draws no control it was not given", () => {
    const { rerender } = render(<Composer onSubmit={() => {}} />);
    expect(names()).toEqual(["Make the text field taller", "Send"]);
    rerender(<Composer onSubmit={() => {}} permissionMode="ask" />);
    expect(screen.queryByText("Ask first")).toBeNull();
    rerender(<Composer onSubmit={() => {}} permissionMode="ask" onPermissionModeChange={() => {}} onAttachFiles={() => {}} />);
    expect(screen.getByRole("combobox", { name: "Permission mode: Ask first" })).toBeTruthy();
    expect(names()).toContain("Attach files");
  });

  it("calls the swarm by the name of its panel", async () => {
    const onToggleSwarm = vi.fn();
    const refined = { refined: "Fix it.", summary: "Short", suggestedWorkers: 3 };
    render(<Composer onSubmit={() => {}} onToggleSwarm={onToggleSwarm} refinedPreview={refined} onLaunchRefinedSwarm={() => {}} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Swarm" }));
    expect(onToggleSwarm).toHaveBeenCalledOnce();
    expect(names()).toContain("Start swarm");
    expect(screen.getByText("3 agents")).toBeTruthy();
  });

  it("runs a command that is picked, and takes its word out of the text", async () => {
    const user = userEvent.setup();
    const onRun = vi.fn();
    render(<Composer onSubmit={() => {}} slashCommands={[{ command: "/new", label: "New", description: "Start over", onRun }]} />);
    await user.type(box(), "/n{Enter}");
    expect(onRun).toHaveBeenCalledOnce();
    expect(box().value).toBe("");
  });

  it("takes the next message while an answer is on its way, beside Stop", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    render(<Composer busy sendWhileBusy onStop={onStop} onSubmit={onSubmit} />);
    expect(names()).toEqual(["Make the text field taller", "Stop"]);
    await user.type(box(), "and the receipt");
    expect(names()).toEqual(["Make the text field taller", "Stop", "Send when it is done"]);
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("and the receipt");
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("lists what waits, to change, drop or send at once", async () => {
    const user = userEvent.setup();
    const [onEditQueued, onRemoveQueued, onSendQueued] = [vi.fn(), vi.fn(), vi.fn()];
    render(<Composer onSubmit={() => {}} queued={[{ id: "a", text: "first" }, { id: "b", text: "second", files: 2 }]} onEditQueued={onEditQueued} onRemoveQueued={onRemoveQueued} onSendQueued={onSendQueued} />);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["NextfirstSend now", "Thensecond2 files"]);
    await user.click(screen.getByRole("button", { name: "Edit second" }));
    await user.click(screen.getByRole("button", { name: "Do not send first" }));
    await user.click(screen.getByRole("button", { name: "Send now" }));
    expect([onEditQueued.mock.calls, onRemoveQueued.mock.calls, onSendQueued.mock.calls.length]).toEqual([[["b"]], [["a"]], 1]);
  });

  it("becomes the brief for a swarm, with how many agents", async () => {
    const user = userEvent.setup();
    const onSwarmWorkersChange = vi.fn();
    render(<Composer onSubmit={() => {}} onToggleSwarm={() => {}} swarmWorkers={3} onSwarmWorkersChange={onSwarmWorkersChange} />);
    expect(box().placeholder).toBe("What should they do together?");
    expect(screen.getByRole("group", { name: "Agents at once" }).textContent).toBe("3 agents");
    await user.click(screen.getByRole("button", { name: "One agent more" }));
    expect(onSwarmWorkersChange).toHaveBeenCalledWith(4);
    expect(screen.getByRole("button", { name: "Swarm" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Start the swarm" })).toBeTruthy();
  });
});
