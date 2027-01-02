// @vitest-environment jsdom
import "./setup-dom.js";
import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type {
  MemoryConflictPair,
  MemoryRecord,
} from "@dranz-oss/protocol";
import { Memory, MemoryBank, MemoryConflict, MemoryNote } from "@dranz-oss/ui";
import { memoryBits } from "../src/lib/memory-words.js";

function makeMemory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  const id = overrides.id ?? "mem_1";
  return {
    id,
    projectId: "proj_1",
    scope: "project",
    category: "standard",
    kind: "standard",
    key: "testing.runner",
    value: "Use Vitest with happy-dom for UI kit tests.",
    tags: [],
    trustTier: "user_verified",
    status: "active",
    isLatest: true,
    version: 1,
    rootId: overrides.rootId ?? id,
    source: "user",
    anchorFiles: [],
    quarantineFindings: [],
    redactionCount: 0,
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-28T10:00:00.000Z",
    ...overrides,
  };
}


const row = (id: string) => within(document.querySelector<HTMLElement>(`[data-memory-id="${id}"]`)!);
/** What a note does and where it is from stands behind its arrow. */
const open = (user: ReturnType<typeof userEvent.setup>, id = "mem_1") => user.click(row(id).getByRole("button", { name: /^Details of / }));
const ids = () => [...document.querySelectorAll<HTMLElement>("[data-memory-id]")].map((el) => el.dataset.memoryId);


it("says why a note could not be changed", async () => {
  const user = userEvent.setup();
  const fails = () => Promise.reject(new Error("The disk is full"));
  const { unmount } = render(<ul><MemoryNote memory={makeMemory({ trustTier: "agent_inferred" })} defaultOpen onBlock={fails} /></ul>);
  await user.click(screen.getByRole("button", { name: "Block" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The disk is full");
  unmount();
  const [active, conflicting] = [makeMemory({ id: "a" }), makeMemory({ id: "b", value: "Use Jest." })];
  render(<MemoryConflict conflict={{ edgeId: "e", active, conflicting } as MemoryConflictPair} onResolve={fails} />);
  await user.click(screen.getByRole("button", { name: "Use this instead" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The disk is full");
});

describe("Memory", () => {
  it("says what each note is, and asks to verify only those a person has not", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    render(
      <Memory
        items={[
          makeMemory({ id: "mine", key: "git.style", kind: "workflow", scope: "global", version: 2 }),
          makeMemory({ id: "theirs", key: "release.todo", kind: "errand", trustTier: "agent_inferred", forgetAfter: "2027-01-15T00:00:00.000Z" }),
        ]}
        onApprove={onApprove}
      />,
    );
    expect(row("mine").getByText("Way of working")).toBeTruthy();
    expect(row("mine").getByText("All projects")).toBeTruthy();
    expect(row("mine").queryByRole("button", { name: "Verify" })).toBeNull();
    await open(user, "mine");
    expect(row("mine").getByText("git.style")).toBeTruthy();
    expect(row("mine").getByText("You wrote it")).toBeTruthy();
    expect(row("theirs").getByText("From a model")).toBeTruthy();
    expect(row("theirs").getByText("To do")).toBeTruthy();
    expect(row("theirs").getByText("Until Jan 15, 2027")).toBeTruthy();
    await user.click(row("theirs").getByRole("button", { name: "Verify" }));
    expect(onApprove).toHaveBeenCalledWith("theirs");
  });

  it("asks before it removes a note, and keeps it on Cancel", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(<Memory items={[makeMemory()]} onRemove={onRemove} />);
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    await open(user);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onRemove).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Remove note" }));
    expect(onRemove).toHaveBeenCalledWith("mem_1");
  });

  it("says which notes stay on this computer, and lets every model read one only after a yes", async () => {
    const user = userEvent.setup();
    const onRelease = vi.fn();
    render(<Memory items={[makeMemory({ privacyTier: "strict_local" }), makeMemory({ id: "free", key: "b", privacyTier: "team_subscriptions" })]} onRelease={onRelease} />);
    expect(row("mem_1").getByText("Stays on this computer")).toBeTruthy();
    expect(row("free").queryByText("Stays on this computer")).toBeNull();
    await open(user, "free");
    expect(row("free").queryByRole("button", { name: "Let all models read it" })).toBeNull();
    await open(user);
    await user.click(row("mem_1").getByRole("button", { name: "Let all models read it" }));
    expect(onRelease).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Let them read it" }));
    expect(onRelease).toHaveBeenCalledWith("mem_1");
  });

  it("names the files that changed or are missing", () => {
    render(
      <Memory
        items={[makeMemory({ anchorFiles: [{ path: "src/auth/session.ts", sha256: "abc" }] })]}
        staleById={{ mem_1: { state: "stale", changedFiles: ["src/auth/session.ts"], missingFiles: ["src/auth/legacy.ts"] } }}
      />,
    );
    expect(row("mem_1").getByText("May be out of date")).toBeTruthy();
    const text = document.querySelector("[data-memory-id]")!.textContent;
    expect(text).toContain("Missingsrc/auth/legacy.ts");
    expect(text).toContain("Changedsrc/auth/session.ts");
  });

  it("keeps blocked notes apart, with what was found, and can allow them", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    const onBlock = vi.fn();
    render(
      <Memory
        items={[
          makeMemory({ id: "clean" }),
          makeMemory({
            id: "bad",
            trustTier: "external_untrusted",
            status: "quarantined",
            quarantineReason: "It tells the model what to do.",
            quarantineFindings: [{ severity: "high", rule: "prompt-injection", message: "Tries to replace the instructions." }],
          }),
        ]}
        onApprove={onApprove}
        onBlock={onBlock}
      />,
    );
    expect(ids()).toEqual(["clean"]);
    await open(user, "clean");
    await user.click(row("clean").getByRole("button", { name: "Block" }));
    expect(onBlock).toHaveBeenCalledWith("clean");
    await user.click(screen.getByRole("radio", { name: "To check (1)" }));
    expect(ids()).toEqual(["bad"]);
    expect(row("bad").getByText("Tries to replace the instructions.")).toBeTruthy();
    await open(user, "bad");
    expect(row("bad").queryByRole("button", { name: "Block" })).toBeNull();
    await user.click(row("bad").getByRole("button", { name: "Allow" }));
    expect(onApprove).toHaveBeenCalledWith("bad");
  });

  it("puts two versions side by side and passes on which to keep", async () => {
    const user = userEvent.setup();
    const onResolveConflict = vi.fn();
    const conflict: MemoryConflictPair = {
      edgeId: "edge_1",
      active: makeMemory({ id: "a", value: "Use pnpm." }),
      conflicting: makeMemory({ id: "b", value: "Use npm.", trustTier: "agent_inferred" }),
      createdAt: "2026-12-28T11:00:00.000Z",
    };
    render(<Memory items={[]} conflicts={[conflict]} onResolveConflict={onResolveConflict} />);
    expect(screen.getByText("Two notes disagree")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Choose" }));
    await user.click(within(screen.getByRole("group", { name: "In use" })).getByRole("button"));
    await user.click(within(screen.getByRole("group", { name: "Other version" })).getByRole("button"));
    expect(onResolveConflict.mock.calls).toEqual([
      ["a", "b"],
      ["b", "a"],
    ]);
  });

  it("shows cross-key contradictions with both keys and renders linked memory graph notes", async () => {
    const user = userEvent.setup();
    const onResolveConflict = vi.fn();
    const seed = makeMemory({ id: "jwt", key: "auth_strategy", value: "Use JWT for user authentication." });
    const cookie = makeMemory({ id: "cookie", key: "session_auth", value: "Use opaque cookies instead of JWT.", trustTier: "agent_inferred" });
    const conflict: MemoryConflictPair = {
      edgeId: "edge_cross",
      active: seed,
      conflicting: cookie,
      reason: "Contradicts auth_strategy on session tokens.",
      createdAt: "2026-12-28T11:30:00.000Z",
    };
    render(
      <Memory
        items={[seed, cookie]}
        conflicts={[conflict]}
        relatedById={{ cookie: [{ relation: "derives", memory: seed }] }}
        onResolveConflict={onResolveConflict}
      />,
    );
    expect(row("jwt").getByText("In conflict")).toBeTruthy();
    await open(user, "cookie");
    expect(row("cookie").getByText("Derived from").nextElementSibling?.textContent).toBe("auth_strategy");
    await user.click(screen.getByRole("button", { name: "Choose" }));
    expect(screen.getByText("Conflict")).toBeTruthy();
    expect(screen.getByText("auth_strategy · session_auth")).toBeTruthy();
    // Both sides are amber on the wall, though one of them is confirmed.
    expect(screen.getAllByRole("radio", { name: /In conflict\.$/ }).map((lamp) => lamp.dataset.light)).toEqual(["wait", "wait"]);
    await user.click(within(screen.getByRole("group", { name: "Other note" })).getByRole("button", { name: "Use this instead" }));
    expect(onResolveConflict).toHaveBeenCalledWith("cookie", "jwt");
  });

  it("sorts notes into those in use, to check, and past, and waits while it checks", async () => {
    const user = userEvent.setup();
    const onCheck = vi.fn();
    const items = [
      makeMemory({ id: "active" }),
      makeMemory({ id: "stale", status: "stale" }),
      makeMemory({ id: "old", status: "superseded", isLatest: false }),
      makeMemory({ id: "expired", status: "expired", isLatest: false }),
    ];
    const { rerender } = render(<Memory items={items} onCheck={onCheck} />);
    expect(ids()).toEqual(["active", "stale"]);
    await user.click(screen.getByRole("radio", { name: "To check (1)" }));
    expect(ids()).toEqual(["stale"]);
    await user.click(screen.getByRole("radio", { name: "Past" }));
    expect(ids()).toEqual(["old", "expired"]);
    await user.click(screen.getByRole("radio", { name: "All" }));
    expect(ids()).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "Check notes" }));
    expect(onCheck).toHaveBeenCalledOnce();
    rerender(<Memory items={items} onCheck={onCheck} checking />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Checking…" }).disabled).toBe(true);
  });

  it("sets what an opened note says in once at every width, under its words and not further in", () => {
    render(<ul><MemoryNote memory={makeMemory()} defaultOpen /></ul>);
    const insets: string[] = [];
    for (let up = screen.getByText("From").parentElement; up && up.tagName !== "LI"; up = up.parentElement) insets.push(...up.className.split(" ").filter((name) => /(?:^|:)pl-/.test(name)));
    expect(insets).toEqual(["@max-md/row:pl-6", "@md/row:pl-6"]);
  });

  it("opens the thread a note came from, when it has one", async () => {
    const user = userEvent.setup();
    const onOpenSource = vi.fn();
    const from = makeMemory({ id: "a", sourceThreadId: "t9" });
    render(<Memory items={[from, makeMemory({ id: "b" })]} onOpenSource={onOpenSource} />);
    await open(user, "b");
    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
    await open(user, "a");
    await user.click(screen.getByRole("button", { name: "Open thread" }));
    expect(onOpenSource).toHaveBeenCalledWith(from);
  });

  it("loads earlier versions when they are asked for", async () => {
    const user = userEvent.setup();
    const onLoadHistory = vi.fn();
    const now = makeMemory({ id: "v2", version: 2 });
    const { rerender } = render(<Memory items={[now]} onLoadHistory={onLoadHistory} />);
    expect(onLoadHistory).not.toHaveBeenCalled();
    await open(user, "v2");
    expect(onLoadHistory).toHaveBeenCalledExactlyOnceWith("v2");
    expect(row("v2").getByRole("button", { name: /^Details of / }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("status").textContent).toContain("Reading");
    const before = makeMemory({ id: "v1", value: "Use JSON files.", status: "superseded", validUntil: "2026-12-25T00:00:00.000Z" });
    rerender(<Memory items={[now]} historyById={{ v2: [now, before] }} onLoadHistory={onLoadHistory} />);
    expect(screen.getByText("Version 1, until Dec 25, 2026")).toBeTruthy();
    expect(screen.getByText("Use JSON files.")).toBeTruthy();
  });

  const hit = (memory: MemoryRecord, score: number) => ({ memory, score, anchorState: "unanchored" as const });
  const ask = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Ask your notes" });

  it("finds notes while someone types, best first, and goes back when the field is empty", async () => {
    const user = userEvent.setup();
    const [tests, cents, style] = [makeMemory({ id: "tests", value: "Run the tests." }), makeMemory({ id: "cents", value: "Prices are whole cents." }), makeMemory({ id: "style", value: "Keep it short." })];
    const onSearch = vi.fn(async () => [hit(cents, 1), hit(tests, 0.4)]);
    render(<Memory items={[tests, cents, style]} onSearch={onSearch} />);
    await user.type(ask(), "prices");
    expect((await screen.findByRole("status")).textContent).toBe("2 notes, best first");
    expect(onSearch).toHaveBeenCalledExactlyOnceWith("prices");
    expect(ids()).toEqual(["cents", "tests"]);
    await user.keyboard("{Escape}");
    expect(ask().value).toBe("");
    expect(ids()).toEqual(["tests", "cents", "style"]);
  });

  it("waits for Enter when a search leaves the computer", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn(async () => []);
    render(<Memory items={[makeMemory()]} onSearch={onSearch} searchAsYouType={false} />);
    await user.type(ask(), "a private thought");
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(onSearch).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onSearch).toHaveBeenCalledExactlyOnceWith("a private thought");
    expect((await screen.findByRole("status")).textContent).toBe("No note fits");
  });

  it("says why a question could not be answered", async () => {
    const user = userEvent.setup();
    render(<Memory items={[makeMemory()]} onSearch={() => Promise.reject(new Error("The server is away."))} />);
    await user.type(ask(), "anything{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("The server is away.");
    expect(ids()).toEqual(["mem_1"]);
  });

  it("opens a note from its lamps, also one that the list is not showing, and closes it again", async () => {
    const user = userEvent.setup();
    render(<Memory items={[makeMemory({ id: "good", value: "Fine." }), makeMemory({ id: "bad", value: "Held back.", status: "quarantined" })]} />);
    const wall = within(screen.getByRole("radiogroup", { name: "Every note" }));
    const bad = wall.getByRole("radio", { name: "Held back. Blocked." });
    await user.click(bad);
    expect(ids()).toEqual(["bad"]);
    expect(row("bad").getByRole("button", { name: /^Details of / }).getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(wall.getByRole("radio", { name: "Fine." }));
    await user.click(bad);
    expect(row("bad").getByRole("button", { name: /^Details of / }).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("memoryBits", () => {
  it("lays its buttons out in the pixels its lamps are drawn in, so larger text moves neither away from the other", () => {
    render(<MemoryBank items={[makeMemory()]} />);
    const wall = screen.getByLabelText("Every note");
    expect([wall.style.gridTemplateColumns, wall.style.gridAutoRows, wall.parentElement!.style.padding]).toEqual(["repeat(auto-fill, 24px)", "24px", "8px"]);
    // A size in rem: size-6, p-2.
    for (const element of [wall.parentElement!, wall, ...wall.children]) expect(element.className).not.toMatch(/(?:^| )(?:size|[wh]|p[xytblr]?|gap)-\d/);
  });

  it("gives each id its own pattern, and always the same one", () => {
    const all = Array.from({ length: 200 }, (_, i) => memoryBits(`mem_${i}`));
    expect(memoryBits("mem_7")).toEqual(all[7]);
    expect(all.every((bits) => bits.length >= 6 && bits.length <= 10 && new Set(bits).size === bits.length && bits.every((b) => b >= 0 && b < 16))).toBe(true);
    expect(new Set(all.map(String)).size).toBeGreaterThan(190);
  });
});
