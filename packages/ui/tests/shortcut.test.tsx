// @vitest-environment jsdom
import "./setup-dom.js";
import { act, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppShell, Button, ShortcutKeys, shortcutLabel, ThreadSwitcher } from "@dranz-oss/ui";

const on = (platform: string) => vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
const shell = (
  <AppShell onNewThread={() => {}} onOpenPalette={() => {}} keys={{ newThread: "⌘N", palette: "⌘K" }}>
    <p>Page</p>
  </AppShell>
);
const title = (name: string) => screen.getByRole("button", { name }).title;

describe("Shortcuts", () => {
  afterEach(() => vi.restoreAllMocks());

  it("are written the way the computer does", () => {
    expect(shortcutLabel("⌘⇧M", true)).toBe("⌘⇧M");
    expect(shortcutLabel("⌘⇧M", false)).toBe("Ctrl+Shift+M");
    expect(shortcutLabel("⇧⌘M", false)).toBe("Ctrl+Shift+M");
    expect(shortcutLabel("⌘K ⌥S", false)).toBe("Ctrl+K Alt+S");
    expect(shortcutLabel("Opens settings", false)).toBe("Opens settings");
  });

  it("follow the system in the parts that show them, and the app when it says so", () => {
    on("Win32");
    const { rerender } = render(shell);
    expect([title("New thread"), title("Commands")]).toEqual(["New thread (Ctrl+N)", "Commands (Ctrl+K)"]);
    rerender(<ShortcutKeys value="mac">{shell}</ShortcutKeys>);
    expect(title("Commands")).toBe("Commands (⌘K)");
    render(<ThreadSwitcher defaultOpen items={[]} value="" onValueChange={() => {}} onNewThread={() => {}} newThreadKeys="⌘N" />);
    expect(screen.getByText("Ctrl+N")).toBeTruthy();
  });

  it("agree with what a server sent before they change", async () => {
    on("Linux x86_64");
    const box = document.body.appendChild(document.createElement("div"));
    box.innerHTML = renderToString(shell);
    expect(box.innerHTML).toContain("Commands (⌘K)");
    const wrong = vi.fn();
    const root = await act(async () => hydrateRoot(box, shell, { onRecoverableError: wrong }));
    expect(title("Commands")).toBe("Commands (Ctrl+K)");
    expect(wrong).not.toHaveBeenCalled();
    act(() => root.unmount());
    box.remove();
  });
});

describe("AppShell as the title bar", () => {
  it("moves the window and leaves its buttons alone", () => {
    const { rerender } = render(<AppShell windowsTitleBar brand={<Button>Home</Button>} children="Page" />);
    const header = screen.getByRole("banner");
    expect(header.className).toContain("titlebar-area-width");
    expect(header.className).toContain("no-drag");
    rerender(<AppShell children="Page" />);
    expect(screen.getByRole("banner").className).not.toContain("app-region");
  });
});
