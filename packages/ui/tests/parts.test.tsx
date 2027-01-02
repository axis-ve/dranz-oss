// @vitest-environment jsdom
import "./setup-dom.js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as K from "@dranz-oss/ui";
import { COUNCIL, HANDOFF, SAVINGS, SWARM, SWARM_DONE } from "../gallery/fixtures-parts.js";

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("Button", () => {
  it("does not send a form unless told to, and can be a link", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const ref = createRef<HTMLButtonElement>();
    render(
      <form onSubmit={onSubmit}>
        <K.Button ref={ref}>Plain</K.Button>
        <K.Button type="submit">Send</K.Button>
        <K.Button asChild><a href="#x">Go</a></K.Button>
      </form>,
    );
    expect(ref.current).toBe(button("Plain"));
    await user.click(button("Plain"));
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(button("Send"));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(screen.getByRole("link", { name: "Go" }).className).toContain("inline-flex");
  });
});

describe("Field", () => {
  it("ties the label, the hint and the error to the control", () => {
    const { rerender } = render(<K.Field label="Name" hint="Shown to others"><K.Input /></K.Field>);
    const input = screen.getByLabelText("Name");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)!.textContent).toBe("Shown to others");
    rerender(<K.Field label="Name" hint="Shown to others" error="Too long"><K.Input /></K.Field>);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)!.textContent).toBe("Too long");
  });

  it("works the same for a select, a switch and a text area", () => {
    render(
      <>
        <K.Field label="Sort"><K.SelectMenu items={[{ value: "a", label: "A" }]} defaultValue="a" /></K.Field>
        <K.Field label="Notes"><K.Textarea /></K.Field>
      </>,
    );
    expect(screen.getByLabelText("Sort").getAttribute("role")).toBe("combobox");
    expect(screen.getByLabelText("Notes").tagName).toBe("TEXTAREA");
  });

  it("names a row of choices too, which the browser does not do by itself", () => {
    const items = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
    render(<><K.Field label="Format"><K.Picks items={items} defaultValue="a" /></K.Field><K.Field label="Size"><K.Picks aria-label="Paper size" items={items} /></K.Field></>);
    expect(screen.getByRole("radiogroup", { name: "Format" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Paper size" })).toBeTruthy();
  });
});

describe("SelectMenu", () => {
  const items = [{ value: "", label: "None" }, { value: "a", label: "Apple" }, { value: "b", label: "Banana" }];

  it("is worked with the keyboard and keeps its own value", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<K.SelectMenu aria-label="Fruit" items={items} defaultValue="a" onValueChange={onValueChange} />);
    await user.tab();
    await user.keyboard("{Enter}");
    await user.keyboard("b");
    await waitFor(() => expect(document.activeElement?.textContent).toContain("Banana"));
    await user.keyboard("{Enter}");
    expect(onValueChange.mock.calls).toEqual([["b"]]);
    const trigger = screen.getByRole("combobox", { name: "Fruit: Banana" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("takes an empty value for a choice, and shows a value that is not on the list as it is", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<K.SelectMenu aria-label="Fruit" items={items} value="cherry" onValueChange={onValueChange} />);
    await user.click(screen.getByRole("combobox", { name: "Fruit: cherry" }));
    await user.click(screen.getByRole("option", { name: "None" }));
    expect(onValueChange).toHaveBeenCalledWith("");
  });

  it("sends its own value with a form, and takes \"no choice\" for none where one is required", async () => {
    const user = userEvent.setup();
    render(<form aria-label="Order"><K.SelectMenu aria-label="Fruit" name="fruit" required items={items} defaultValue="" /></form>);
    const form = screen.getByRole<HTMLFormElement>("form");
    expect([new FormData(form).getAll("fruit"), form.checkValidity()]).toEqual([[""], false]);
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "Apple" }));
    expect([new FormData(form).getAll("fruit"), form.checkValidity()]).toEqual([["a"], true]);
  });
});

describe("Picks and Switch", () => {
  it("moves with the arrows and never lets go of its choice", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<K.Picks aria-label="Range" defaultValue="day" onValueChange={onValueChange} items={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]} />);
    await user.click(screen.getByRole("radio", { name: "Day" }));
    expect(onValueChange).not.toHaveBeenCalled();
    await user.keyboard("{ArrowRight}{Enter}");
    expect(onValueChange).toHaveBeenLastCalledWith("week");
    expect(screen.getByRole("radio", { name: "Week" }).getAttribute("aria-checked")).toBe("true");
  });

  it("turns on from its words, and not when disabled", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<><K.Switch label="Updates" onCheckedChange={onCheckedChange} /><K.Switch label="Locked" disabled onCheckedChange={onCheckedChange} /></>);
    await user.click(screen.getByText("Updates"));
    await user.click(screen.getByText("Locked"));
    expect(onCheckedChange.mock.calls).toEqual([[true]]);
  });
});

describe("Dialog", () => {
  it("takes the focus, closes with Escape and gives the focus back, with or without its own trigger", async () => {
    const user = userEvent.setup();
    function Held() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Mine</button>
          <K.Dialog open={open} onOpenChange={setOpen} title="Held"><K.Input aria-label="Name" /></K.Dialog>
          <K.Dialog title="Own" trigger={<K.Button>Own</K.Button>}>Words</K.Dialog>
        </>
      );
    }
    render(<Held />);
    for (const name of ["Mine", "Own"]) {
      await user.click(button(name));
      expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(button(name)));
    }
  });

  it("gives the focus back to what opened the menu or the palette it was opened from", async () => {
    const user = userEvent.setup();
    function Held() {
      const [open, setOpen] = useState(false);
      const [commands, setCommands] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setCommands(true)}>Commands</button>
          <K.SelectMenu aria-label="Folder" value="a" items={[{ value: "a", label: "A" }, { value: "add", label: "Add a folder" }]} onValueChange={() => setOpen(true)} />
          <K.CommandPalette open={commands} onOpenChange={setCommands} items={[{ id: "x", group: "App", label: "Add a folder", onSelect: () => setOpen(true) }]} />
          <K.Dialog open={open} onOpenChange={setOpen} title="Add"><K.Input aria-label="Path" /></K.Dialog>
        </>
      );
    }
    render(<Held />);
    for (const opener of [button("Commands"), screen.getByRole("combobox", { name: "Folder: A" })]) {
      await user.click(opener);
      await user.click(screen.getByRole("option", { name: "Add a folder" }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Path")));
      await user.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(opener));
    }
  });

  it("asks first, waits for the act, and stays open with the reason when it fails", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockRejectedValueOnce(new Error("The branch is protected.")).mockResolvedValueOnce(undefined);
    render(<K.ConfirmDialog trigger={<K.Button>Delete</K.Button>} title="Delete it?" description="This cannot be undone." confirmLabel="Delete branch" destructive onConfirm={onConfirm} />);
    await user.click(button("Delete"));
    await user.click(button("Delete branch"));
    expect((await screen.findByRole("alert")).textContent).toBe("The branch is protected.");
    await user.click(button("Delete branch"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});

describe("CommandPalette", () => {
  it("finds by label, group and other words, runs with Enter and closes", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <K.CommandPalette
        defaultOpen
        onOpenChange={onOpenChange}
        items={[
          { id: "a", group: "Threads", label: "New thread", onSelect: () => run("a") },
          { id: "b", group: "App", label: "Settings", keywords: "preferences", onSelect: () => run("b") },
        ]}
      />,
    );
    await user.keyboard("prefer");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Settings"]);
    await user.keyboard("{Enter}");
    expect(run.mock.calls).toEqual([["b"]]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

});

describe("ThreadSwitcher", () => {
  it("is no wider than the place it is in, however long the title", () => {
    render(<K.ThreadSwitcher items={[{ id: "1", title: "A long title ".repeat(9) }]} value="1" onValueChange={() => {}} />);
    expect(screen.getByRole("button").className).toMatch(/max-w-\[min\([^\]]*100%\)\]/);
  });

  it("finds a thread by its title and tells two of one name apart", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const items = ["1", "2", "3"].map((id) => ({ id, title: id === "3" ? "Docs" : "Login", stateLabel: "Done" }));
    render(<K.ThreadSwitcher items={items} value="1" onValueChange={onValueChange} onNewThread={() => {}} />);
    await user.click(button("Switch thread: Login"));
    await user.keyboard("login");
    const found = screen.getAllByRole("option").filter((o) => o.textContent!.includes("Login"));
    expect(found).toHaveLength(2);
    await user.click(found[1]!);
    expect(onValueChange).toHaveBeenCalledWith("2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("work in several places", () => {
  const items: K.ThreadListItem[] = [
    { id: "1", title: "Login", place: "shop", stateLabel: "Claude" },
    { id: "2", title: "Docs", place: "site", stateLabel: "Done", tone: "ok", lampMode: "on" },
    { id: "3", title: "Tests", place: "shop", stateLabel: "Working", lampMode: "busy" },
    { id: "4", title: "Prices", place: "site", stateLabel: "Needs you", tone: "wait", lampMode: "on" },
  ];

  it("puts first what needs someone, and keeps the order otherwise", () => {
    expect(K.byUrgency(items).map((thread) => thread.id)).toEqual(["4", "2", "3", "1"]);
    expect(items[0]!.id).toBe("1");
  });

  it("says on the switcher what waits in another thread, and finds threads by their project", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<K.ThreadSwitcher items={items} value="1" onValueChange={() => {}} />);
    await user.click(button("Switch thread: Login. Another one needs you"));
    await user.keyboard("site");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Docssite·Done", "Pricessite·Needs you"]);
    rerender(<K.ThreadSwitcher items={items} value="4" onValueChange={() => {}} />);
    expect(document.querySelector("[data-slot=thread-switcher]")!.getAttribute("aria-label")).toBe("Switch thread: Prices. Another one is done");
  });

  it("lists them at the side, marks the open one and leads to the others", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<K.ThreadRail items={items} value="1" onValueChange={onValueChange} />);
    const rail = within(screen.getByRole("navigation", { name: "Threads" }));
    expect(rail.getByRole("button", { name: /Login/ }).getAttribute("aria-current")).toBe("page");
    await user.click(rail.getByRole("button", { name: /Prices.*Needs you.*site/ }));
    expect(onValueChange).toHaveBeenCalledWith("4");
  });
});

describe("ThreadInbox", () => {
  const sample: K.ThreadListItem[] = [
    { id: "idle", title: "Old notes", stateLabel: "Claude", provider: "claude", settled: true },
    { id: "pin", title: "Main branch", stateLabel: "Claude", provider: "claude", pinned: true },
    { id: "done", title: "Docs", stateLabel: "Done", place: "site", lampMode: "on", tone: "ok" },
    { id: "busy", title: "Tests", stateLabel: "Working", lampMode: "busy" },
    { id: "wait", title: "Deploy", stateLabel: "Needs you", lampMode: "on", tone: "wait" },
    { id: "fail", title: "Lint", stateLabel: "Failed", lampMode: "hollow", tone: "stop" },
  ];

  it("orders live attention, then pinned, then active, and keeps settled threads tucked away", () => {
    const { inbox, settled, clearableIds } = K.partitionInbox(sample);
    expect(inbox.map((t) => t.id)).toEqual(["wait", "fail", "done", "busy", "pin"]);
    expect(settled.map((t) => t.id)).toEqual(["idle"]);
    // Clear only settles idle/done unpinned threads; never pinned, busy, waiting or failed.
    expect(clearableIds).toEqual(["done"]);
  });

  it("never hides a running or approval-waiting thread even if marked settled", () => {
    const { inbox, settled } = K.partitionInbox([
      { id: "w", title: "Ask", lampMode: "on", tone: "wait", settled: true },
      { id: "b", title: "Run", lampMode: "busy", settled: true },
      { id: "p", title: "Keep", pinned: true, settled: true },
    ]);
    expect(inbox.map((t) => t.id)).toEqual(["w", "b", "p"]);
    expect(settled).toEqual([]);
  });

  it("renders an empty inbox cleanly while keeping settled threads one click away", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const onReopen = vi.fn();
    render(
      <K.ThreadInbox
        items={[{ id: "s1", title: "Yesterday", stateLabel: "Claude", provider: "claude", settled: true }]}
        value={null}
        onValueChange={onValueChange}
        onReopen={onReopen}
      />,
    );
    const nav = within(screen.getByRole("navigation", { name: "Inbox" }));
    expect(nav.getByText("Nothing needs you.")).toBeTruthy();
    expect(nav.queryByRole("button", { name: /^Yesterday/ })).toBeNull();
    await user.click(nav.getByRole("button", { name: /Settled/ }));
    await user.click(nav.getByRole("button", { name: /^Yesterday/ }));
    expect(onValueChange).toHaveBeenCalledWith("s1");
    await user.click(nav.getByRole("button", { name: "Move Yesterday to inbox" }));
    expect(onReopen).toHaveBeenCalledWith("s1");
  });

  it("supports settle, clear, pin and mark-unread via row actions and menu", async () => {
    const user = userEvent.setup();
    const onSettle = vi.fn();
    const onSettleAll = vi.fn();
    const onTogglePin = vi.fn();
    const onMarkUnread = vi.fn();
    render(
      <K.ThreadInbox
        items={[
          { id: "w", title: "Approval", stateLabel: "Needs you", lampMode: "on", tone: "wait" },
          { id: "d", title: "Docs", stateLabel: "Done", lampMode: "on", tone: "ok" },
          { id: "a", title: "Notes", stateLabel: "Claude", provider: "claude" },
        ]}
        value="a"
        onValueChange={() => {}}
        onSettle={onSettle}
        onSettleAll={onSettleAll}
        onTogglePin={onTogglePin}
        onMarkUnread={onMarkUnread}
      />,
    );
    const nav = within(screen.getByRole("navigation", { name: "Inbox" }));
    // Waiting thread cannot be settled directly.
    expect(nav.queryByRole("button", { name: "Settle Approval" })).toBeNull();
    await user.click(nav.getByRole("button", { name: "Settle Docs" }));
    expect(onSettle).toHaveBeenCalledWith("d");
    await user.click(nav.getByRole("button", { name: /Clear 2 idle threads/ }));
    expect(onSettleAll).toHaveBeenCalledWith(["d", "a"]);
    await user.click(nav.getByRole("button", { name: "More for Notes" }));
    await user.click(screen.getByRole("menuitem", { name: "Pin" }));
    expect(onTogglePin).toHaveBeenCalledWith("a", true);
    await user.click(nav.getByRole("button", { name: "More for Notes" }));
    await user.click(screen.getByRole("menuitem", { name: "Mark unread" }));
    expect(onMarkUnread).toHaveBeenCalledWith("a");
  });

  it("manages defaultSettled, persistence, auto-wake and unread clearing via useThreadInbox", async () => {
    const user = userEvent.setup();
    const storageKey = "dranz-test-inbox";
    window.localStorage.removeItem(storageKey);
    const onDismissUnseen = vi.fn();

    function Harness({ items, activeId }: { items: K.ThreadListItem[]; activeId: string | null }) {
      const inbox = K.useThreadInbox({ items, activeId, storageKey, defaultSettled: true, onDismissUnseen });
      return <K.ThreadInbox {...inbox.props} value={activeId} onValueChange={() => {}} />;
    }

    const base: K.ThreadListItem[] = [
      { id: "old", title: "Older chat", stateLabel: "Claude", provider: "claude", updatedAt: "2026-12-30T10:00:00.000Z" },
      { id: "run", title: "Live task", stateLabel: "Working", lampMode: "busy", updatedAt: "2026-12-31T10:00:00.000Z" },
    ];
    const { rerender } = render(<Harness items={base} activeId={null} />);
    const nav = within(screen.getByRole("navigation", { name: "Inbox" }));
    // Quiet historical thread starts tucked in Settled; busy thread is in Inbox.
    expect(nav.getByRole("button", { name: /^Live task/ })).toBeTruthy();
    expect(nav.queryByRole("button", { name: /^Older chat/ })).toBeNull();
    expect(nav.getByRole("button", { name: /Settled.*1/ })).toBeTruthy();

    // Once the live task finishes and goes idle, it stays active in Inbox until settled.
    rerender(
      <Harness
        items={[
          base[0]!,
          { id: "run", title: "Live task", stateLabel: "Claude", provider: "claude", updatedAt: "2026-12-31T10:05:00.000Z" },
        ]}
        activeId="run"
      />,
    );
    expect(nav.getByRole("button", { name: /^Live task/ })).toBeTruthy();

    // Settling it clears the inbox to empty and calls onDismissUnseen.
    await user.click(nav.getByRole("button", { name: "Settle Live task" }));
    expect(onDismissUnseen).toHaveBeenCalledWith("run");
    expect(nav.getByText("Nothing needs you.")).toBeTruthy();
    expect(nav.getByRole("button", { name: /Settled.*2/ })).toBeTruthy();

    // Newer updatedAt wakes the settled thread back into Inbox automatically.
    rerender(
      <Harness
        items={[
          base[0]!,
          { id: "run", title: "Live task", stateLabel: "Claude", provider: "claude", updatedAt: "2026-12-31T10:10:00.000Z" },
        ]}
        activeId={null}
      />,
    );
    expect(nav.getByRole("button", { name: /^Live task/ })).toBeTruthy();

    // Mark unread flags it with Unread; opening it clears Unread while keeping it active.
    await user.click(nav.getByRole("button", { name: "More for Live task" }));
    await user.click(screen.getByRole("menuitem", { name: "Mark unread" }));
    expect(nav.getByRole("button", { name: /^Live task.*Unread/ })).toBeTruthy();
    rerender(
      <Harness
        items={[
          base[0]!,
          { id: "run", title: "Live task", stateLabel: "Claude", provider: "claude", updatedAt: "2026-12-31T10:10:00.000Z" },
        ]}
        activeId="run"
      />,
    );
    await waitFor(() => expect(nav.queryByRole("button", { name: /^Live task.*Unread/ })).toBeNull());
    expect(nav.getByRole("button", { name: /^Live task/ })).toBeTruthy();

    window.localStorage.removeItem(storageKey);
  });
});

describe("ThreadSwitcher menu", () => {
  const items = [{ id: "1", title: "Login" }, { id: "2", title: "Docs" }];

  it("is there only with something to do", async () => {
    const user = userEvent.setup();
    render(<K.ThreadSwitcher items={items} value="1" onValueChange={() => {}} />);
    await user.click(button("Switch thread: Login"));
    expect(screen.queryByRole("button", { name: "More for Docs" })).toBeNull();
  });

  it("renames with the keyboard alone, and gives the focus back", async () => {
    const user = userEvent.setup();
    const onRename = vi.fn();
    const onValueChange = vi.fn();
    render(<K.ThreadSwitcher items={items} value="1" onValueChange={onValueChange} onRename={onRename} />);
    await user.click(button("Switch thread: Login"));
    await user.keyboard("docs{Tab}");
    expect(document.activeElement).toBe(button("More for Docs"));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Title")));
    await user.keyboard("Guides{Enter}");
    expect(onRename).toHaveBeenCalledWith("2", "Guides");
    expect(onValueChange).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(button("Switch thread: Login")));
  });

  it("asks before it deletes, and says why it could not", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn().mockRejectedValueOnce(new Error("It is still working.")).mockResolvedValue(undefined);
    render(<K.ThreadSwitcher items={items} value="1" onValueChange={() => {}} onDelete={onDelete} />);
    await user.click(button("Switch thread: Login"));
    await user.click(button("More for Docs"));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Delete thread" }));
    expect((await screen.findByRole("alert")).textContent).toBe("It is still working.");
    await user.click(button("Delete thread"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onDelete).toHaveBeenCalledTimes(2);
  });
});


describe("Settings", () => {
  it("moves between categories with the arrows and searches", async () => {
    const user = userEvent.setup();
    const onQueryChange = vi.fn();
    function Held() {
      const [value, setValue] = useState("a");
      return (
        <K.SettingsShell value={value} onValueChange={setValue} items={[{ id: "a", label: "General" }, { id: "b", label: "Models" }]} onQueryChange={onQueryChange}>
          <p>Open: {value}</p>
        </K.SettingsShell>
      );
    }
    render(<Held />);
    await user.click(screen.getByRole("tab", { name: "General" }));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tabpanel").textContent).toBe("Open: b");
    await user.type(screen.getByRole("searchbox"), "x");
    expect(onQueryChange).toHaveBeenCalledWith("x");
  });

  it("keeps the category tabs on one line on a phone, where the row scrolls", () => {
    render(
      <K.SettingsShell
        value="providers"
        onValueChange={() => {}}
        items={[
          { id: "providers", label: "Providers" },
          { id: "servers", label: "Model servers" },
          { id: "tools", label: "Tools" },
          { id: "memory", label: "Memory" },
          { id: "access", label: "Access and theme" },
        ]}
      >
        <p>Card</p>
      </K.SettingsShell>,
    );
    expect(screen.getByRole("tablist").className).toMatch(/@max-2xl\/settings:flex-nowrap.*@max-2xl\/settings:overflow-x-auto/);
    for (const tab of screen.getAllByRole("tab")) expect(tab.className).toContain("whitespace-nowrap");
  });

  it("follows the pane it stands in and not the window, as a person's message does", () => {
    const { container } = render(
      <>
        <K.SettingsShell layout="rail" value="a" onValueChange={() => {}} query="" onQueryChange={() => {}} footer="Foot" items={[{ id: "a", label: "General" }]}>
          <K.SettingsRow icon={<K.Lamp />} title="Server" description="Here" status="Up" details="Port" control="Stop" actions="Restart" />
        </K.SettingsShell>
        <K.SettingsShell header="Settings" value="a" onValueChange={() => {}} query="" onQueryChange={() => {}} items={[{ id: "a", label: "General" }]} />
        <K.Message message={{ id: "m", role: "user", text: "Hello" }} />
      </>,
    );
    const classes = [...container.querySelectorAll("*")].flatMap((el) => [...el.classList]);
    expect(classes.filter((name) => /^(?:max-)?(?:sm|md|lg|xl|2xl):/.test(name))).toEqual([]);
    // A rule about a pane counts only under an element that is one.
    for (const pane of ["settings", "row"]) for (const el of container.querySelectorAll(`[class*="/${pane}:"]`)) expect(el.parentElement!.closest(`[class*="@container/${pane}"]`), el.className).not.toBeNull();
  });

  it("keeps a row's details folded until it is opened", async () => {
    const user = userEvent.setup();
    render(<K.SettingsRow title="Server" details="Port 11434" />);
    expect(screen.queryByText("Port 11434")).toBeNull();
    await user.click(button(/Server/));
    expect(screen.getByText("Port 11434")).toBeTruthy();
  });
});

describe("Notice", () => {
  it("reads a failure out at once, and closes", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(<K.Notice tone="stop" onDismiss={onDismiss}>It failed.</K.Notice>);
    expect(screen.getByRole("alert").textContent).toContain("It failed.");
    await user.click(button("Dismiss"));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe("Copying", () => {
  it("copies the whole command, however much of it shows", async () => {
    const user = userEvent.setup();
    const onCopied = vi.fn();
    render(<><K.CommandLine command="pnpm test" onCopied={onCopied} /><K.ShellWindow items={["ls"]} onCopied={onCopied} /></>);
    for (const copy of screen.getAllByRole("button")) await user.click(copy);
    expect(onCopied.mock.calls).toEqual([["pnpm test"], ["ls"]]);
    expect(await navigator.clipboard.readText()).toBe("ls");
  });
});

describe("Cards and bars", () => {
  it("opens a preset to its form, and applies it", async () => {
    const user = userEvent.setup();
    const onPrimaryAction = vi.fn();
    render(<K.PresetCard title="Files" description="One folder" onPrimaryAction={onPrimaryAction}><K.Input aria-label="Folder" /></K.PresetCard>);
    expect(screen.queryByLabelText("Folder")).toBeNull();
    await user.click(button("Configure"));
    expect(screen.getByLabelText("Folder")).toBeTruthy();
    await user.click(button("Apply"));
    expect(onPrimaryAction).toHaveBeenCalledOnce();
    await user.click(button("Cancel"));
    expect(screen.queryByLabelText("Folder")).toBeNull();
  });

  it("takes the keyboard into the form of a preset, and back out", async () => {
    const user = userEvent.setup();
    render(<K.PresetCard title="Files" description="One folder"><K.Input aria-label="Name" disabled /><K.Input aria-label="Folder" /></K.PresetCard>);
    button("Configure").focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByLabelText("Folder"));
    button("Cancel").focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(button("Configure"));
  });

  it("goes back to the chosen checkpoint, and shows only the buttons it was given", async () => {
    const user = userEvent.setup();
    const onRevert = vi.fn();
    render(<K.CheckpointBar items={[{ id: "a", label: "Latest" }, { id: "b", label: "Start" }]} value="b" onRevert={onRevert} />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Revert"]);
    await user.click(button("Revert"));
    expect(onRevert).toHaveBeenCalledWith("b");
  });

  it("goes back to the checkpoint someone picked when the bar keeps the choice itself", async () => {
    const user = userEvent.setup();
    const onRevert = vi.fn();
    render(<K.CheckpointBar items={[{ id: "a", label: "Latest" }, { id: "b", label: "Start" }]} onRevert={onRevert} />);
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "Start" }));
    await user.click(button("Revert"));
    expect(onRevert).toHaveBeenCalledWith("b");
  });

  it("makes Commit the main button only while something is not committed", () => {
    const bar = (hasChanges: boolean) => <K.CheckpointBar items={[]} hasChanges={hasChanges} onCommit={() => {}} onCreatePr={() => {}} />;
    const { rerender } = render(bar(true));
    const main = () => screen.getAllByRole("button").filter((b) => b.className.includes("bg-primary")).map((b) => b.textContent);
    expect(main()).toEqual(["Commit"]);
    rerender(bar(false));
    expect(main()).toEqual([]);
  });

  it("counts what is ready and runs an item's action", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<K.FlightCheck items={[{ id: "a", label: "Git", status: "ok" }, { id: "b", label: "Sandbox", status: "warn", actionLabel: "Set up", onAction }]} />);
    expect(screen.getByText("1 of 2 ready")).toBeTruthy();
    await user.click(button(/Set up/));
    expect(onAction).toHaveBeenCalledOnce();
  });

  it("gives a link that is off no address, so Enter does not follow it", () => {
    const items = (actionDisabled: boolean) => [{ id: "a", label: "Codex", status: "missing" as const, actionLabel: "Get it", actionHref: "https://example.com/", actionDisabled }];
    const { rerender } = render(<K.FlightCheck items={items(true)} />);
    const link = () => screen.getByRole("link", { name: "Get it" });
    link().focus();
    expect([link().getAttribute("href"), link().getAttribute("aria-disabled"), document.activeElement === link()]).toEqual([null, "true", false]);
    rerender(<K.FlightCheck items={items(false)} />);
    expect(link().getAttribute("href")).toBe("https://example.com/");
  });

  it("opens a status and runs its action", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<K.StatusHud items={[{ id: "a", label: "Branch", value: "main", summary: "Two files changed.", action: { label: "See changes", onClick } }]} />);
    await user.click(button(/Branch\s*main/));
    expect(screen.getByRole("dialog", { name: "Branch" }).textContent).toContain("Two files changed.");
    await user.click(button("See changes"));
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("HandoffRule and AgentStepDelegated", () => {
  it("says what was passed on in the right words, and shows it when opened", async () => {
    const user = userEvent.setup();
    const file = HANDOFF.artifacts[0]!;
    const { rerender } = render(<K.HandoffRule packet={HANDOFF} />);
    expect(button(/Codex/).textContent).toContain("1 decision, 1 file");
    rerender(<K.HandoffRule packet={{ ...HANDOFF, artifacts: [file, { ...file, id: "2" }, { ...file, id: "3" }] }} />);
    expect(button(/Codex/).textContent).toContain("1 decision, 3 files");
    rerender(<K.HandoffRule packet={{ ...HANDOFF, decisions: [], artifacts: [file] }} />);
    expect(button(/Codex/).textContent).toMatch(/1 file$/);
    rerender(<K.HandoffRule packet={{ ...HANDOFF, decisions: [], artifacts: [] }} />);
    expect(button(/Codex/).textContent).not.toMatch(/\d (decision|file)/);
    rerender(<K.HandoffRule packet={HANDOFF} />);
    await user.click(button(/Codex/));
    expect(screen.getByText("Keep the old cookie name")).toBeTruthy();
    expect(screen.getByText(file.label)).toBeTruthy();
  });

  it("opens to what was asked and answered", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<K.AgentStepDelegated provider="codex" model="m" goal="Check it" status="completed" summary="All **good**." onOpenChange={onOpenChange} />);
    expect(screen.getAllByText("Check it")).toHaveLength(1);
    await user.click(button(/Codex/));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    // The row and, now that it is open, the question in full.
    expect(screen.getAllByText("Check it")).toHaveLength(2);
    expect(screen.getByText("good").tagName).toBe("STRONG");
  });

  it("names its task on the row, and shows its steps when open", async () => {
    const user = userEvent.setup();
    render(<K.AgentStepDelegated provider="codex" model="m" goal={"Write the docs\n\nOne page, no more."} status="completed" steps={[{ id: "1", name: "Read", detail: "src/a.ts", status: "completed" }]} />);
    expect(button(/Codex/).textContent).toContain("Write the docs");
    expect(button(/Codex/).textContent).not.toContain("One page");
    expect(screen.queryByText("Read a file")).toBeNull();
    await user.click(button(/Codex/));
    expect(screen.getByText("Read a file")).toBeTruthy();
  });

  it("says that work was not allowed, and by whom, and never that it was asked and done", () => {
    const row = (refusedBy?: "person" | "nobody" | "rules") => <K.AgentStepDelegated provider="claude" model="m" goal="Fix it" status="refused" refusedBy={refusedBy} error="Gave up" defaultOpen />;
    const { rerender } = render(row("person"));
    expect(button(/Claude was not allowed/).textContent).not.toMatch(/Asked|Failed/);
    expect(screen.getByText("You said no to its work, so nothing was changed.")).toBeTruthy();
    expect(screen.queryByText("Gave up")).toBeNull();
    rerender(row("nobody"));
    expect(screen.getByText("Nobody answered its question, so nothing was changed.")).toBeTruthy();
    rerender(row("rules"));
    expect(screen.getByText("The rules do not allow its work, so nothing was changed.")).toBeTruthy();
    rerender(row());
    expect(screen.getByText("Gave up")).toBeTruthy();
  });

  it("shows stopped work calmly, not as an error", () => {
    const { container } = render(<K.AgentStepDelegated provider="claude" model="m" goal="Fix it" status="stopped" error="The operation was aborted" defaultOpen />);
    expect(button(/Stopped Claude/).textContent).not.toMatch(/Failed/);
    expect(container.textContent).not.toContain("aborted");
    expect(container.querySelector('[data-tone="stop"], .text-stop-ink')).toBeNull();
  });

  it("writes a cost as money, and never rounds a small one to nothing", () => {
    const usage = { id: "u", projectId: "p", threadId: "t", provider: "venice", model: "m", billingKind: "api_metered", inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, estimatedSavingsUsd: null, createdAt: "2026-07-01T10:00:00.000Z" } as const;
    const { rerender } = render(<K.AgentStepDelegated provider="venice" model="m" goal="a" status="completed" usage={{ ...usage, estimatedCostUsd: 1.234 }} />);
    expect(button(/Venice/).textContent).toContain("$1.23");
    rerender(<K.AgentStepDelegated provider="venice" model="m" goal="a" status="completed" usage={{ ...usage, estimatedCostUsd: 0.0004 }} />);
    expect(button(/Venice/).textContent).toContain("under $0.01");
    expect(K.moneyText(1240.5)).toBe("$1,240.50");
  });
});

describe("files a reply names", () => {
  it("reads names with lines, and leaves other words alone", () => {
    expect(["src/cart.ts", "./src/cart.ts:42", "src/cart.ts:42:7", "README.md#L3-L9", "app/[id]/page.tsx"].map((name) => K.readFileName(name))).toEqual([
      { path: "src/cart.ts" }, { path: "src/cart.ts", line: 42 }, { path: "src/cart.ts", line: 42 }, { path: "README.md", line: 3 }, { path: "app/[id]/page.tsx" },
    ]);
    expect(["cartTotal", "npm test", "a ? b : c", ""].map((name) => K.readFileName(name))).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("opens those that are there, and nothing that is not", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <K.FileLinks value={{ isFile: (path) => path === "src/cart.ts" || path === "docs/a b.md", onOpen }}>
        <K.Markdown content={"See `src/cart.ts:42`, `src/gone.ts`, `Math.round` and [the notes](docs/a%20b.md)."} />
      </K.FileLinks>,
    );
    await user.click(await screen.findByRole("button", { name: "src/cart.ts:42" }));
    await user.click(screen.getByRole("button", { name: "the notes" }));
    expect(onOpen.mock.calls).toEqual([["src/cart.ts", 42], ["docs/a b.md", undefined]]);
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});

describe("a swarm made small", () => {
  it("keeps its first line, and cannot be closed while it runs", async () => {
    const user = userEvent.setup();
    const onFoldedChange = vi.fn();
    const { rerender } = render(<K.Swarm snapshot={SWARM} maxWorkers={4} onStop={() => {}} onClose={() => {}} onFoldedChange={onFoldedChange} />);
    expect(screen.queryByRole("button", { name: "Close swarm" })).toBeNull();
    expect(screen.getAllByRole("listitem").length).toBeGreaterThan(1);
    await user.click(button("Make it small"));
    expect(onFoldedChange).toHaveBeenCalledWith(true);
    rerender(<K.Swarm snapshot={SWARM} maxWorkers={4} onStop={() => {}} onClose={() => {}} folded onFoldedChange={onFoldedChange} />);
    expect(screen.queryAllByRole("listitem")).toEqual([]);
    expect(screen.getByRole("status").textContent).not.toBe("");
    expect(button("Show each agent").getAttribute("aria-expanded")).toBe("false");
  });

  it("says how far it is and what goes on, opens from anywhere on it, and leaves Stop alone", async () => {
    const user = userEvent.setup();
    const [onFoldedChange, onStop] = [vi.fn(), vi.fn()];
    const working = { ...SWARM, tasks: SWARM.tasks.filter((task) => task.state === "working" || task.state === "done") };
    render(<K.Swarm snapshot={working} maxWorkers={4} onStop={onStop} folded onFoldedChange={onFoldedChange} />);
    expect(screen.getByRole("status").textContent).toBe("1 of 3 done");
    expect(screen.getByText(/src\/pages\/SearchPage\.tsx/)).toBeTruthy();
    await user.click(button("Stop"));
    expect(onStop).toHaveBeenCalledOnce();
    expect(onFoldedChange).not.toHaveBeenCalled();
    await user.click(screen.getByText(working.goal));
    expect(onFoldedChange).toHaveBeenCalledWith(false);
  });
});

describe("AppShell", () => {
  it("names no app but yours", () => {
    const { container } = render(<K.AppShell items={[{ id: "a", label: "Talk", sign: "talk" }]} value="a" hoodState="running" hoodTitle="Working" theme="night" onThemeChange={() => {}} onNewThread={() => {}}>Body</K.AppShell>);
    expect(container.innerHTML).not.toMatch(/cloaky|dranz/i);
  });

  it("says what a lamp beside a page means", () => {
    render(<K.AppShell items={[{ id: "a", label: "Runs", sign: "file", tone: "stop" }]} value="a">Body</K.AppShell>);
    // Once in the rail and once in the tabs of a phone.
    expect(screen.getAllByRole("button", { name: /^Runs ?Failed$|^Failed ?Runs$/ })).toHaveLength(2);
  });

  it("draws only what it was given", () => {
    render(<K.AppShell>Body</K.AppShell>);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.getByRole("main").textContent).toBe("Body");
  });

  it("marks the open page and passes on the next, and says which theme comes", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const onThemeChange = vi.fn();
    render(<K.AppShell items={[{ id: "a", label: "Talk", sign: "talk" }, { id: "b", label: "Files", sign: "file" }]} value="a" onValueChange={onValueChange} theme="night" onThemeChange={onThemeChange}>Body</K.AppShell>);
    const rail = within(document.querySelector<HTMLElement>("[data-slot=app-shell-rail]")!);
    expect(rail.getByRole("button", { name: "Talk" }).getAttribute("aria-current")).toBe("page");
    await user.click(rail.getByRole("button", { name: "Files" }));
    expect(onValueChange).toHaveBeenCalledWith("b");
    await user.click(button("Switch to the paper theme"));
    expect(onThemeChange).toHaveBeenCalledWith("paper");
  });

  describe("with a rail that folds", () => {
    const ITEMS = [{ id: "a", label: "Talk", sign: "talk" as const }];
    const shell = () => document.querySelector<HTMLElement>("[data-slot=app-shell]")!;
    const edge = () => screen.getByRole("separator", { name: "Sidebar width" });
    const press = (init: KeyboardEventInit, on: Element | Window = window) => fireEvent.keyDown(on, { key: "b", ...init });
    // jsdom knows no window sizes: this is one with room for the rail.
    beforeEach(() => void vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query.includes("min-width"), media: query, addEventListener() {}, removeEventListener() {} }) as never));
    afterEach(() => {
      vi.restoreAllMocks();
      localStorage.clear();
    });

    it("folds by its button and by Control B, and leaves the key to bold text", async () => {
      const user = userEvent.setup();
      render(<K.AppShell items={ITEMS} value="a"><p contentEditable suppressContentEditableWarning>Text</p></K.AppShell>);
      expect(button("Sidebar").getAttribute("aria-expanded")).toBe("true");
      await user.click(button("Sidebar"));
      expect(shell().dataset.railRoomy).toBe("folded");
      press({ ctrlKey: true });
      expect(shell().dataset.railRoomy).toBe("open");
      press({ ctrlKey: true, shiftKey: true });
      press({});
      const text = screen.getByText("Text");
      // jsdom does not work this out from the attribute.
      Object.defineProperty(text, "isContentEditable", { value: true });
      press({ ctrlKey: true }, text);
      expect(shell().dataset.railRoomy).toBe("open");
    });

    it("opens in a window that larger text in the browser makes a small one, as its styles do", async () => {
      // 1280px wide with text of 24px: 53rem, so the classes that start with "lg:" do not count.
      const rem = 24;
      vi.mocked(window.matchMedia).mockImplementation((query) => {
        const [, from, unit] = /min-width: (\d+)(px|rem)/.exec(query) ?? [];
        return { matches: from !== undefined && 1280 >= Number(from) * (unit === "rem" ? rem : 1), media: query, addEventListener() {}, removeEventListener() {} } as never;
      });
      render(<K.AppShell items={ITEMS} value="a">Body</K.AppShell>);
      expect(shell().dataset.railSmall).toBe("folded");
      await userEvent.click(button("Sidebar"));
      expect(shell().dataset.railSmall).toBe("open");
    });

    it("moves its edge with the keyboard, folds under the smallest width, and goes back with two clicks", () => {
      render(<K.AppShell items={ITEMS} value="a">Body</K.AppShell>);
      const now = (key: string) => (fireEvent.keyDown(edge(), { key }), Number(edge().getAttribute("aria-valuenow")));
      expect(now("ArrowRight")).toBe(K.RAIL_WIDTH.normal + 16);
      expect(now("End")).toBe(K.RAIL_WIDTH.max);
      expect(now("ArrowRight")).toBe(K.RAIL_WIDTH.max);
      expect(now("Home")).toBe(K.RAIL_WIDTH.min);
      expect(now("ArrowLeft")).toBe(K.RAIL_WIDTH.folded);
      expect(now("ArrowLeft")).toBe(K.RAIL_WIDTH.folded);
      expect(now("ArrowRight")).toBe(K.RAIL_WIDTH.min);
      fireEvent.doubleClick(edge());
      expect(edge().getAttribute("aria-valuenow")).toBe(String(K.RAIL_WIDTH.normal));
    });

    it("puts its edge where the finger is, also beside the notch of a phone held sideways", () => {
      vi.spyOn(Element.prototype, "setPointerCapture").mockImplementation(() => {});
      // What env(safe-area-inset-left) comes to there.
      render(<K.AppShell items={ITEMS} value="a" style={{ paddingLeft: 59 }}>Body</K.AppShell>);
      fireEvent.pointerDown(edge(), { button: 0, clientX: 59 + K.RAIL_WIDTH.normal });
      fireEvent.pointerMove(edge(), { clientX: 59 + 250 });
      fireEvent.pointerUp(edge());
      expect(edge().getAttribute("aria-valuenow")).toBe("250");
      // On the line between the rail and the page, wherever the grid has it. Counted from the window it would miss the notch.
      expect(edge().className).toMatch(/col-\[1\/2\]/);
      expect(edge().className).not.toMatch(/(?:^| )left-/);
    });

    it("comes back as it was left, and shrugs at what it cannot read", () => {
      const Kept = () => <K.AppShell items={ITEMS} value="a" rail={K.useRail({ storageKey: "rail" })}>Body</K.AppShell>;
      const first = render(<Kept />);
      fireEvent.keyDown(edge(), { key: "ArrowRight" });
      press({ ctrlKey: true });
      first.unmount();
      const second = render(<Kept />);
      expect(shell().dataset.railRoomy).toBe("folded");
      expect(shell().style.getPropertyValue("--rail-width")).toBe(`${K.RAIL_WIDTH.normal + 16}px`);
      second.unmount();
      for (const broken of ["{", "7", '{"folded":"yes","width":"wide"}', '{"width":99999}']) {
        localStorage.setItem("rail", broken);
        const again = render(<Kept />);
        expect(shell().dataset.railRoomy).toBe("open");
        expect(Number.parseInt(shell().style.getPropertyValue("--rail-width"), 10)).toBeLessThanOrEqual(K.RAIL_WIDTH.max);
        again.unmount();
      }
    });
  });
});

describe("Resizable", () => {
  const Panes = ({ side = true }: { side?: boolean }) => (
    <K.ResizablePanelGroup storageKey="panes">
      <K.ResizablePanel id="page">Page</K.ResizablePanel>
      {side ? <><K.ResizableHandle grip /><K.ResizablePanel id="side">Side</K.ResizablePanel></> : null}
    </K.ResizablePanelGroup>
  );
  const kept = "react-resizable-panels:panes:page:side";
  const share = (id: string) => Number(document.getElementById(id)!.style.flexGrow).toFixed(2);
  afterEach(() => localStorage.clear());

  it("starts with the sizes that were kept, also when a pane opens later", () => {
    localStorage.setItem(kept, JSON.stringify({ page: 30, side: 70 }));
    const { rerender } = render(<Panes />);
    expect(screen.getByRole("separator", { name: "Resize" }).getAttribute("aria-orientation")).toBe("vertical");
    expect([share("page"), share("side")]).toEqual(["0.30", "0.70"]);
    rerender(<Panes side={false} />);
    expect(screen.queryByRole("separator")).toBeNull();
    rerender(<Panes />);
    expect([share("page"), share("side")]).toEqual(["0.30", "0.70"]);
  });

  it("works where nothing can be kept", () => {
    const refuse = () => { throw new Error("no storage here"); };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    render(<Panes />);
    expect(screen.getByText("Side")).toBeTruthy();
    vi.restoreAllMocks();
  });
});

describe("Swarm", () => {
  it("starts with a job, within its limits", async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();
    const onMaxWorkersChange = vi.fn();
    render(<K.Swarm snapshot={null} maxWorkers={8} onMaxWorkersChange={onMaxWorkersChange} onStart={onStart} />);
    expect(button("Start").disabled).toBe(true);
    expect(button("One agent more").disabled).toBe(true);
    await user.click(button("One agent fewer"));
    expect(onMaxWorkersChange).toHaveBeenCalledWith(7);
    await user.type(screen.getByRole("textbox"), "Move the pages{Enter}");
    expect(onStart).toHaveBeenCalledWith("Move the pages", 8);
  });

  it("names a task whose description is still being written", () => {
    const task = { id: "1", title: "Search page", provider: "codex" as const, model: "m", state: "waiting" as const, activity: [], activityMs: 1_000 };
    render(<K.Swarm snapshot={{ ...SWARM, phase: "planning", tasks: [task] }} maxWorkers={4} now={Date.parse(SWARM.updatedAt)} />);
    expect(screen.getByRole("status").textContent).toBe("Splitting the job into tasks");
    expect(button(/Search page/).textContent).toContain("Being planned");
  });

  it("says what each agent does, who needs an answer and what went wrong", async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(<K.Swarm snapshot={SWARM} maxWorkers={4} onStop={onStop} now={Date.parse(SWARM.updatedAt)} />);
    expect(screen.getByRole("status").textContent).toBe("2 working, 1 needs you, 1 waiting, 1 done, 1 failed");
    expect(button(/Settings page/).textContent).toContain("Editing a file");
    expect(button(/Search page/).textContent).toContain("Read a file");
    expect(button(/Login page/).textContent).toContain("Needs your answerpnpm test login");
    expect(button(/Checkout page/).textContent).toContain("The test did not pass.");
    expect(button(/Remove the old router/).textContent).toContain("Waits for a free place");
    await user.click(button("Stop"));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("shows the first line of a long job", () => {
    render(<K.Swarm snapshot={{ ...SWARM, goal: "Move sign-in to passkeys\nKeep the old login for a month." }} maxWorkers={3} />);
    expect(screen.getByText("Move sign-in to passkeys")).toBeTruthy();
    expect(screen.queryByText(/Keep the old login/)).toBeNull();
  });

  it("opens a task to show what came of it", async () => {
    const user = userEvent.setup();
    render(<K.Swarm snapshot={SWARM} maxWorkers={4} now={Date.parse(SWARM.updatedAt)} />);
    const row = button(/Home page/);
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await user.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByText(/opens through the new router/)).toBeTruthy();
    expect(screen.getByText("Antigravity, gamma-2, 18,240 tokens")).toBeTruthy();
  });

  it("shows a council as its members, with both things each one said", async () => {
    const user = userEvent.setup();
    const onGoOn = vi.fn();
    const [claude, codex, ...others] = COUNCIL.tasks as [typeof COUNCIL.tasks[0], ...typeof COUNCIL.tasks];
    const { rerender } = render(<K.Swarm snapshot={COUNCIL} maxWorkers={4} defaultFolded={false} />);
    expect(screen.getByRole("status").textContent).toBe("3 of 4 answered, 1 missing");
    expect(button(/^Grok/).textContent).toContain("Not signed in");
    await user.click(button(/^Claude/));
    const opened = document.getElementById(button(/^Claude/).getAttribute("aria-controls")!)!;
    expect(opened.hidden).toBe(false);
    for (const words of ["one too far", "I had missed it"]) expect(opened.textContent).toContain(words);

    const say = (snapshot: typeof COUNCIL) => { rerender(<K.Swarm snapshot={snapshot} maxWorkers={4} defaultFolded={false} onGoOn={onGoOn} now={Date.parse(COUNCIL.updatedAt)} />); return screen.getByRole("status").textContent; };
    expect(say({ ...COUNCIL, phase: "working", tasks: [claude, { ...codex!, state: "working", summary: undefined, reply: undefined }, ...others] })).toBe("2 of 4 answered, 1 missing");
    expect(say({ ...COUNCIL, phase: "working", tasks: [{ ...claude, state: "working" }, codex!, ...others] })).toBe("Reading each other's answers");
    expect(screen.queryByRole("button", { name: "Go on" })).toBeNull();
    expect(say({ ...COUNCIL, phase: "stopped", tasks: [claude, { ...codex!, state: "stopped", summary: undefined, reply: undefined }, ...others] })).toBe("2 of 4 answered, 1 missing, 1 stopped");
    await user.click(screen.getByRole("button", { name: "Go on" }));
    expect(onGoOn).toHaveBeenCalledOnce();
  });

  it("stops its clock with the run and names work that clashes", () => {
    render(<K.Swarm snapshot={SWARM_DONE} maxWorkers={4} onStart={() => {}} />);
    expect(screen.getByText("Took 2:50")).toBeTruthy();
    expect(button(/Checkout page/).textContent).toContain("Its changes clash with another task's");
    expect(screen.getByRole("status").textContent).toBe("5 done, 1 clashes");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });
});

it("runs no timer for what is over", () => {
  const timers = vi.spyOn(window, "setInterval");
  const { rerender } = render(<><K.Swarm snapshot={SWARM_DONE} maxWorkers={4} /><K.Swarm snapshot={null} maxWorkers={4} /><K.Thinking text="It was the cache." ms={3_000} /></>);
  expect(timers).not.toHaveBeenCalled();
  rerender(<K.Thinking running />);
  expect(timers).toHaveBeenCalledOnce();
  timers.mockRestore();
});

describe("Small signs", () => {
  it("keep a title they were given, and offer the whole text only when it is cut", () => {
    render(<><K.Truncate title="Paid by card">$4</K.Truncate><K.PathText path="src/a.ts" title="The file it is in" /><K.Truncate>Short</K.Truncate></>);
    for (const text of ["$4", "Short"]) fireEvent.mouseEnter(screen.getByText(text));
    const path = screen.getByTitle("The file it is in");
    fireEvent.mouseEnter(path);
    expect([screen.getByText("$4").title, path.title, screen.getByText("Short").title]).toEqual(["Paid by card", "The file it is in", ""]);
  });

  it("call the portrait by no app's name", () => {
    render(<K.CompanionPortrait state="ready" />);
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Companion ready");
  });

  it("say what they show", () => {
    render(<><K.Meter label="Today" valueText="$5 of $10" ratio={1.7} /><K.Lamp label="Waiting" /><K.Figure value="42" /><K.PathText path="src/a/b.ts" /><K.Mark label="" /></>);
    expect(screen.getByRole("meter", { name: "Today" }).getAttribute("aria-valuetext")).toBe("$5 of $10");
    expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("100");
    expect(screen.getByRole("img", { name: "Waiting" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "42" })).toBeTruthy();
    expect(screen.getByText("/b.ts").parentElement!.textContent).toBe("src/a/b.ts");
    expect(document.querySelector("[data-slot=mark]")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("draw letters too, each one different", () => {
    const { container } = render(<>{[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/+-"].map((value) => <K.Figure key={value} value={value} />)}</>);
    const drawn = [...container.querySelectorAll("path")].map((path) => path.getAttribute("d"));
    expect(drawn.every(Boolean)).toBe(true);
    // An O is drawn as a zero.
    expect(new Set(drawn).size).toBe(drawn.length - 1);
  });

  it("are no two alike, so refresh never reads as hand off", () => {
    const { send, "arrow-up": up, ...rest } = K.SIGNS;
    expect(send).toBe(up);
    const drawn = [up, ...Object.values(rest)].map((rows) => rows.join());
    expect(new Set(drawn).size).toBe(drawn.length);
    expect(K.SIGNS.again).not.toEqual(K.SIGNS.undo.map((row) => [...row].reverse().join("")));
  });

  it("keep facts apart in the text itself, with the dot only drawn", () => {
    const { container } = render(<K.Facts items={["62 runs", "96% kept", "96% kept"]} />);
    expect(container.textContent).toBe("62 runs 96% kept 96% kept");
  });

});

describe("Toaster", () => {
  it("stands beside the rail as wide as it is now, and not as wide as it started", async () => {
    render(<><K.AppShell items={[{ id: "a", label: "Talk", sign: "talk" }]} value="a">Body</K.AppShell><K.Toaster placement="top-bar" /></>);
    act(() => void K.toast("Saved."));
    await screen.findByText("Saved.");
    const anchor = /\[anchor-name:(--[\w-]+)\]/.exec(document.querySelector("[data-slot=app-shell-rail]")!.className)![1]!;
    const place = document.querySelector("[data-sonner-toaster]")!.className;
    expect(place).toContain(`anchor(${anchor}_right`);
    expect(place).toContain(`anchor-size(${anchor}_width`);
    // A plain width may only stand where there are no anchors.
    expect(place.split(" ").filter((name) => /^(?:lg|xl):left-\d/.test(name))).toEqual([]);
  });
});

describe("small parts", () => {
  it("counts agents from one to eight, and stops at both ends", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const { rerender } = render(<K.AgentCount value={1} onValueChange={onValueChange} />);
    expect(button("One agent fewer").disabled).toBe(true);
    await user.click(button("One agent more"));
    rerender(<K.AgentCount value={99} onValueChange={onValueChange} />);
    screen.getByText(`${K.MOST_AGENTS} agents`);
    expect(button("One agent more").disabled).toBe(true);
    await user.click(button("One agent fewer"));
    expect(onValueChange.mock.calls).toEqual([[2], [K.MOST_AGENTS - 1]]);
  });

  it("offers the model's own levels, and gives nothing for the provider's default", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const efforts = [{ id: "low", label: "Low" }, { id: "high", label: "High" }];
    const { rerender, container } = render(<K.ModelPickerEffort model={{ id: "a", label: "A", efforts }} value="max" onValueChange={onValueChange} />);
    await user.click(screen.getByRole("combobox", { name: "Effort: max" }));
    // Chosen before, and not offered any more: it is shown, and cannot be chosen again.
    expect(screen.getByRole("option", { name: /max/ }).getAttribute("aria-disabled")).toBe("true");
    await user.click(screen.getByRole("option", { name: /^Default/ }));
    expect(onValueChange).toHaveBeenLastCalledWith(undefined);
    rerender(<K.ModelPickerEffort model={{ id: "b", label: "B" }} onValueChange={onValueChange} />);
    expect(container.textContent).toBe("");
  });

  it("says what a turn saved and left out, and nothing at all when there was nothing", () => {
    const { rerender, container } = render(<K.ContextSavingsStrip telemetry={SAVINGS} />);
    const facts = Object.fromEntries([...container.querySelectorAll("dt")].map((name) => [name.textContent, name.nextElementSibling!.textContent]));
    expect(facts).toMatchObject({ "Tokens saved": "9,600 (80%)", "Notes used": "4", "Left out": "2" });
    expect(screen.getByText("Left out").parentElement!.title).toBe("1 about files that changed, 1 blocked");
    rerender(<K.ContextSavingsStrip telemetry={Object.fromEntries(Object.entries(SAVINGS).map(([name, value]) => [name, typeof value === "number" ? 0 : value])) as typeof SAVINGS} />);
    expect(container.firstChild).toBeNull();
  });

  it("tells what runs by itself from what asks first, in the mark as in the word", () => {
    render(<K.MayWindow items={[{ label: "Read files", rule: "Runs", free: true }, { label: "Push", rule: "Asks first", free: false }]} />);
    expect(screen.getAllByRole("listitem").map((row) => [row.textContent, row.querySelector<HTMLElement>("[data-slot=lamp]")!.dataset.mode])).toEqual([["Read filesRuns", "on"], ["PushAsks first", "hollow"]]);
  });

  it("heads a page with one h1, and a part of it with an h2", () => {
    render(<><K.PageHeader title="Settings" /><K.PageHeader level={2} title="Keys" actions={<K.Button>Add</K.Button>} /></>);
    expect(screen.getAllByRole("heading").map((heading) => `${heading.tagName} ${heading.textContent}`)).toEqual(["H1 Settings", "H2 Keys"]);
  });

  it("cuts a long word in a badge and offers the whole of it", () => {
    render(<K.Badge variant="wait">{"Waits for somebody to say yes"}</K.Badge>);
    const words = screen.getByText(/Waits/);
    Object.defineProperties(words, { scrollWidth: { value: 200 }, clientWidth: { value: 90 } });
    fireEvent.mouseEnter(words);
    expect(words.title).toBe("Waits for somebody to say yes");
  });

  it("lights as many lamps as it is told, and says a grade that is only drawn", () => {
    const { container } = render(<><K.ReportCardCells provider="claude" lit={7} /><K.ReportCardGrade grade="B" /></>);
    const cells = container.querySelector("[data-slot=agent-cells]")!;
    expect([cells.children.length, cells.querySelectorAll(":scope > span > span").length]).toEqual([10, 7]);
    screen.getByRole("img", { name: "Grade B" });
  });
});

describe("FileBrowser", () => {
  const FILES = ["README.md", "src/cart.ts", "src/cart/total.ts", "test/cart.test.ts"];
  const rows = () => screen.getAllByRole("button").map((row) => row.textContent);

  it("shows what changed first, a folder at a time, and finds by every word with the best name first", async () => {
    const user = userEvent.setup();
    render(<K.FileBrowser files={FILES} changes={[{ path: "src/cart.ts", status: " M" }, { path: "gone.ts", status: "D" }]} />);
    // A file that was deleted cannot be opened.
    expect(rows()).toEqual(["src/cart.tsChanged", "src", "test", "README.md"]);
    await user.click(button("src"));
    expect(rows()).toEqual(["src", "cart", "cart.tsChanged"]);
    await user.type(screen.getByRole("searchbox"), "cart t");
    expect(rows()).toEqual(["src/cart.tsChanged", "test/cart.test.ts", "src/cart/total.ts"]);
    await user.keyboard("x");
    screen.getByText("No file has that in its name.");
  });

  it("opens a file in place of the list and goes back, and the keyboard goes along", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const onMention = vi.fn();
    const { rerender } = render(<K.FileBrowser files={FILES} onValueChange={onValueChange} onMention={onMention} />);
    await user.type(screen.getByRole("searchbox"), "readme{Enter}");
    expect(onValueChange).toHaveBeenLastCalledWith({ path: "README.md" });
    // Nothing of it is shown, and nothing claimed, before its text is there.
    expect(screen.queryByRole("group", { name: "Code" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button("Back to the files")));
    rerender(<K.FileBrowser files={FILES} onValueChange={onValueChange} onMention={onMention} text="# Shop" />);
    screen.getByRole("heading", { name: "Shop" });
    await user.click(button("Show source"));
    expect(screen.getByRole("group", { name: "Code" }).textContent).toBe("# Shop");
    await user.click(button("Mention"));
    expect(onMention).toHaveBeenCalledWith("README.md");
    await user.click(button("Back to the files"));
    expect(onValueChange).toHaveBeenLastCalledWith(null);
    await waitFor(() => expect(document.activeElement?.tagName).toBe("BUTTON"));
  });
});

it("shows the line a file was opened at, by how tall its lines really are", () => {
  // jsdom has no layout: 300 lines in 6,000px, in a box that scrolls.
  const size = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return { top: 0, height: this.tagName === "CODE" ? 6_000 : 500 } as DOMRect; });
  const text = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join("\n");
  const draw = (said: string) => <div style={{ overflowY: "auto" }}><K.FileBrowser files={["a.ts"]} value={{ path: "a.ts", line: 120 }} text={said} /></div>;
  const { container, rerender } = render(draw(text));
  const box = container.firstChild as HTMLElement;
  expect(box.scrollTop).toBe(116 * 20);
  // Read again because an agent changed it: the reader, who has moved on, is not pulled back.
  box.scrollTop = 40;
  rerender(draw(`${text}\nmore`));
  expect(box.scrollTop).toBe(40);
  size.mockRestore();
});

describe("HandoffDialog", () => {
  const model = (id: string) => ({ id, label: id.toUpperCase() });
  const provider = (id: "claude" | "codex" | "venice", models: K.ProviderModelInfo[], available = true) => ({ id, label: id, available, billingKind: "subscription", capabilities: {}, models }) as unknown as K.ProviderStatus;
  const providers = [provider("claude", [model("a")]), provider("venice", [model("v")], false), provider("codex", [model("b"), { ...model("c"), isDefault: true, efforts: [{ id: "high", label: "High" }] }])];
  const brief: K.HandoffBrief = { goal: "Fix the cents", rules: ["Whole cents"], openWork: [], decisions: ["Round once"], testResults: [] };
  const draw = (more: Partial<K.HandoffDialogProps> = {}) => <K.HandoffDialog open from="claude" providers={providers} onSubmit={() => {}} {...more} />;

  it("offers somebody else first, and passes on who, what, and what was changed in the brief", async () => {
    const user = userEvent.setup();
    const [onRouteChange, onSubmit, onOpenChange] = [vi.fn(), vi.fn(), vi.fn()];
    const { rerender } = render(draw({ onRouteChange, onSubmit, onOpenChange }));
    expect(onRouteChange.mock.calls).toEqual([[{ provider: "codex", model: "c" }]]);
    rerender(draw({ onRouteChange, onSubmit, onOpenChange, brief }));
    await user.click(button("Check or edit what it gets"));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Rules, one per line").value).toBe("Whole cents");
    await user.type(screen.getByLabelText("Rules, one per line"), "{Enter}- No floats{Enter}");
    // A new brief, for another model, does not take away what was written.
    rerender(draw({ onRouteChange, onSubmit, onOpenChange, brief: { ...brief, rules: ["Something else"] } }));
    await user.type(screen.getByLabelText("What should it do next?"), " Check the receipt ");
    await user.click(button("Hand off to Codex"));
    expect(onSubmit).toHaveBeenCalledWith({ route: { provider: "codex", model: "c" }, request: "Check the receipt", startNow: true, brief: { goal: "Fix the cents", rules: ["Whole cents", "No floats"], openWork: [] } });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("never passes on an empty brief for one that was not there yet", async () => {
    const onSubmit = vi.fn();
    render(draw({ onSubmit, preparing: true }));
    await userEvent.click(button("Hand off to Codex"));
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty("brief");
  });

  it("offers no provider that may not take it, and the way out when there is none", async () => {
    const onOpenSettings = vi.fn();
    const { rerender } = render(draw({ whyNot: (p) => (p.id === "codex" ? "Not allowed here" : undefined), from: "codex" }));
    screen.getByRole("button", { name: "Hand off to Claude" });
    rerender(<K.HandoffDialog key="none" open from="claude" providers={[providers[1]!]} onSubmit={() => {}} onOpenSettings={onOpenSettings} />);
    await userEvent.click(button("Open Settings"));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });
});

describe("Page", () => {
  it("scrolls its own box, in the column the messages of a conversation have", () => {
    let box: HTMLDivElement | null = null;
    const { container } = render(<><K.Page scrollRef={(element) => { box = element; }} tabIndex={-1}><K.PageHeader title="Work" /></K.Page><K.MessageList items={[]} empty="Nothing" /></>);
    act(() => box!.focus());
    expect(document.activeElement).toBe(box);
    const edges = (element: Element) => element.className.split(" ").filter((name) => /^(?:md:)?(?:mx|px|max-w|w)-/.test(name)).sort();
    expect(edges(container.querySelector("[data-slot=page-column]")!)).toEqual(edges(screen.getByText("Nothing").closest("[class*=max-w-3xl]") ?? screen.getByText("Nothing")));
  });

  it("starts an empty thread with things to ask, and writes the one that was pressed", async () => {
    const onPick = vi.fn();
    render(<K.PageScroll><K.StartScreen title="What should we do?" prompts={[{ id: "a", text: "Run the tests" }]} onPick={onPick} /></K.PageScroll>);
    await userEvent.click(button("Run the tests"));
    expect(onPick).toHaveBeenCalledWith("Run the tests");
  });
});
