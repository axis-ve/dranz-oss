// @vitest-environment jsdom
import "./setup-dom.js";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderId } from "@dranz-oss/protocol";
import * as K from "@dranz-oss/ui";
import { REPORT, REPORT_FIRST, REPORT_TIED } from "../gallery/fixtures-parts.js";

const EMPTY: K.ReportCardData = { models: [], runsToGrade: 10, tied: false };
const used = (runs: Array<[ProviderId, number]>): K.ReportCardData => ({
  ...EMPTY,
  models: runs.map(([provider, n]) => ({ provider, model: "alpha", runs: n, graded: n, kept: n, undone: 0, failed: 0, stopped: 0, blocked: 0, toGo: 0, lastUsedAt: "2026-07-01T10:00:00.000Z" })),
});

describe("lamp letters", () => {
  it("are five even rows, and an N slants over its full height", () => {
    const rows = K.lampRows("Run $1.50? ~ü");
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((row) => row.length)).size).toBe(1);
    expect(K.lampRows("n")).toEqual(["#..#", "##.#", "##.#", "#.##", "#..#"]);
  });

  it("turn over between words, with no short word left alone and every page in its place", () => {
    const text = "run_shell asks first";
    const pages = K.lampPages(text, 60);
    expect(pages).toEqual(["run shell", "asks first"]);
    expect(K.lampPages("Earned an A", 39)).toEqual(["Earned", "an A"]);
    expect(K.lampPages("Done", 40)).toEqual(["Done"]);
    expect(K.lampPages("", 40)).toEqual([]);
    for (const wide of [8, 20, 39, 57]) {
      const turned = K.lampPages(`${text} averyveryverylongword`, wide);
      expect(turned.every((page) => K.lampRows(page)[0]!.length <= wide)).toBe(true);
      expect(turned.join("").replaceAll(" ", "")).toBe("runshellasksfirstaveryveryverylongword");
    }
  });
});

describe("glassHues", () => {
  it("has a colour for a service, none for this computer, and steps back for a state with its own light", () => {
    expect(K.glassHues("claude", "thinking")).toHaveLength(1);
    expect(K.glassHues("agy").length).toBeGreaterThan(3);
    for (const local of ["ollama", "lmstudio"] as const) expect(K.glassHues(local)).toEqual([]);
    for (const state of ["approval", "question", "limited", "done", "failed", "stopped", "asleep"] as const) expect(K.glassHues("claude", state)).toEqual([]);
  });

  it("drifts with several colours and stays put with one", () => {
    expect(K.hueAt(["#e37f58"], 0.7, 9_000)).toBe("#e37f58");
    const hues = K.glassHues("agy");
    expect(K.hueAt(hues, 0, 0)).toBe("rgb(128, 179, 253)");
    expect(K.hueAt(hues, 0, 5_000)).not.toBe(K.hueAt(hues, 0, 0));
  });
});

describe("report", () => {
  it("shares ten lamps between the most used agents and leaves none of them out", () => {
    const shares = K.agentShares(used([["claude", 960], ["claude", 20], ["agy", 10], ["ollama", 10], ["venice", 1]]));
    expect(shares.map((s) => [s.provider, s.lamps])).toEqual([["claude", 8], ["agy", 1], ["ollama", 1]]);
    expect(shares[0]!.percent).toBe(98);
    for (const card of [REPORT, REPORT_FIRST, REPORT_TIED]) expect(K.agentShares(card).reduce((all, s) => all + s.lamps, 0)).toBe(10);
    expect(K.agentShares(EMPTY)).toEqual([]);
    expect(K.agentShares(used([["claude", 0]]))).toEqual([]);
  });

  it("says no more than the runs do", () => {
    expect(K.reportHeadline(REPORT)).toBe("Works best for you");
    expect(K.reportHeadline(REPORT_FIRST)).toBe("7 more runs to your first grade");
    expect(K.reportHeadline(REPORT_TIED)).toMatch(/too close to call/i);
    // Two grades and nobody ahead is a tie, whatever the flag says.
    expect(K.reportHeadline({ ...REPORT_TIED, tied: false })).toMatch(/too close to call/i);
    expect(K.reportHeadline({ ...REPORT_TIED, tied: false, models: REPORT_TIED.models.slice(0, 1) })).toMatch(/first grade/);
    expect(K.reportHeadline(EMPTY)).toBe("10 more runs to your first grade");
  });

  it("leads with the best model, else the one closest to a grade, else nobody", () => {
    expect(K.reportLead(REPORT)?.model).toBe("alpha-3");
    expect(K.reportLead(REPORT_FIRST)?.provider).toBe("agy");
    expect(K.reportLead(REPORT_TIED)).toBeUndefined();
    expect(K.reportLead(EMPTY)).toBeUndefined();
  });

  it("writes times and shares plainly, and never rounds up to all", () => {
    expect([400, 38_000, 72_000, 5_400_000].map(K.typicalTime)).toEqual(["1 s", "38 s", "1 min", "1.5 h"]);
    const m = { ...REPORT.models[0]!, graded: 300, kept: 299 };
    expect(K.reportFacts(m)).toContain("99% kept");
  });
});

describe("Companion", () => {
  const props: K.CompanionProps = { label: "Cloaky", state: "thinking", title: "Thinking", provider: "claude", readings: [{ label: "Venice spent", value: "$0.42" }] };

  it("folds by keyboard and says everything it shows, with the agent's name", async () => {
    const onOpenChange = vi.fn();
    render(<K.Companion {...props} note="Two files" onOpenChange={onOpenChange} />);
    const button = screen.getByRole("button", { name: "Cloaky. Thinking. Two files. With Claude. Venice spent $0.42", expanded: true });
    await userEvent.tab();
    expect(document.activeElement).toBe(button);
    await userEvent.keyboard("{Enter}");
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("status").textContent).toBe("Thinking. Two files");
  });

  it("stays as it is told when controlled", async () => {
    const onOpenChange = vi.fn();
    render(<K.Companion {...props} open={false} onOpenChange={onOpenChange} />);
    await userEvent.click(screen.getByRole("button"));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  });

  it("stands at the foot of the rail in place of the face", () => {
    render(<K.AppShell items={[{ id: "a", label: "Talk", sign: "talk" }]} value="a" onValueChange={() => {}} railFooter={<K.Companion {...props} />}>page</K.AppShell>);
    expect(within(screen.getByRole("complementary")).getByRole("button", { name: /^Cloaky\. Thinking/ })).toBeTruthy();
  });
});

describe("a reading with details", () => {
  const readings = [{ label: "Spent", value: "$0.42", details: <p>Two models</p> }, { label: "Runs", value: "12" }];

  it("opens them from the keyboard or a touch, and the portrait stays as it was", async () => {
    const onOpenChange = vi.fn();
    render(<K.Companion label="Cloaky" state="ready" title="Ready" readings={readings} onOpenChange={onOpenChange} />);
    const spent = screen.getByRole("button", { name: /^Spent/ });
    fireEvent.click(spent);
    expect(screen.getByRole("dialog", { name: "Spent" }).textContent).toBe("Two models");
    fireEvent.click(spent);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Runs/ })).toBeNull();
  });

  it("goes into them from the keyboard and comes back, and leaves the focus alone under a pointer", async () => {
    const user = userEvent.setup();
    render(<><K.Companion state="ready" title="Ready" readings={[{ label: "Spent", value: "$0.42", details: <button>Show all</button> }]} /><button>Next</button></>);
    const spent = screen.getByRole("button", { name: /^Spent/ });
    spent.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show all" })));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(spent));
    screen.getByRole("button", { name: "Next" }).focus();
    await user.hover(spent);
    await screen.findByRole("dialog", { name: "Spent" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next" }));
  });

  it("says so when a provider does not report its plan, and never guesses", () => {
    render(
      <K.CompanionUsage
        models={[{ provider: "claude", label: "Sonnet", tokens: 1_234_000, cost: "In plan" }]}
        plans={[{ provider: "claude", windows: [{ minutes: 300, usedPercent: 41 }] }, { provider: "codex" }, { provider: "agy", windows: [] }, { provider: "venice", windows: null }]}
      />,
    );
    expect(screen.getByRole("meter", { name: "5 hours" }).getAttribute("aria-valuenow")).toBe("41");
    expect(screen.getAllByRole("meter")).toHaveLength(1);
    expect(screen.getByText("1.2M")).toBeTruthy();
    expect(screen.getByText("Checking…")).toBeTruthy();
    expect(screen.getByText(/doesn't say how much is used/)).toBeTruthy();
    expect(screen.getByText("The plan could not be read just now.")).toBeTruthy();
  });
});

describe("AccountPanel", () => {
  const days = (n: number) => new Date(Date.now() + n * 86_400_000 - 60_000).toISOString();
  const said = () => screen.getByRole("region", { name: "Account" }).textContent;
  const money = (left: number) => [{ label: "Balance", left }];

  it("says what is left, how that compares with a month, and when the key ends", () => {
    render(<K.AccountPanel monthUsd={0.21} balance={{ canSpend: true, parts: money(0.79), keyExpiresAt: days(30) }} />);
    expect(screen.getByRole("img", { name: "$0.79" })).toBeTruthy();
    expect(said()).toContain("Left to spend");
    expect(screen.getByRole("meter", { name: "$0.21 spent in 30 days" }).getAttribute("aria-valuetext")).toBe("79% left");
    expect(said()).toMatch(/Key ends\w{3} \d+/);
  });

  it("shows credits that fill up again and credits that do not", () => {
    render(<K.AccountPanel balance={{ canSpend: true, parts: [...money(42.5), { label: "DIEM", unit: "DIEM", left: 1, of: 10 }, { label: "Included credits", left: 10 }] }} />);
    for (const left of ["$42.50", "1", "$10.00"]) expect(screen.getByRole("img", { name: left })).toBeTruthy();
    expect(screen.getByRole("meter", { name: "Each day" }).getAttribute("aria-valuetext")).toBe("of 10");
    expect(said()).not.toContain("Key");
  });

  it.each([
    ["Used up", { canSpend: false, parts: money(0) }],
    ["Owed", { canSpend: false, parts: money(-2) }],
    ["This key may not spend it", { canSpend: false, parts: money(9) }],
    ["Key ended", { canSpend: true, parts: money(9), keyExpiresAt: days(-1) }],
    ["Key endsin 4 days", { canSpend: true, parts: money(9), keyExpiresAt: days(4) }],
  ])("says it in words: %s", (words, balance) => {
    render(<K.AccountPanel balance={balance} />);
    expect(said()).toContain(words);
  });

  it("keeps its place while it is asked, and says why when it is not known", () => {
    const { rerender } = render(<K.AccountPanel />);
    expect(said()).toContain("Asking…");
    rerender(<K.AccountPanel balance={null} problem="Venice did not answer." />);
    expect(said()).toContain("Venice did not answer.");
  });

  it.each([
    [false, "less than a dollar that lasts for months", { canSpend: true, parts: money(0.79) }, 0.21],
    [true, "much money that lasts for a few days", { canSpend: true, parts: money(50) }, 450],
    [true, "a few cents", { canSpend: true, parts: money(0.05) }, undefined],
    [true, "a key that may not spend", { canSpend: false, parts: money(50) }, 1],
    [false, "no money but credits left", { canSpend: true, parts: [...money(0), { label: "DIEM", unit: "DIEM", left: 5, of: 10 }] }, 9],
  ])("is low: %s, for %s", (low, _what, balance, month) => expect(K.isBalanceLow(balance, month)).toBe(low));

  it("is one more bar among the plans in what was used", () => {
    const { rerender } = render(<K.CompanionUsage models={[]} balances={[{ provider: "venice" }]} />);
    expect(screen.getByText("Checking…")).toBeTruthy();
    rerender(<K.CompanionUsage models={[]} balances={[{ provider: "venice", monthUsd: 0.21, balance: { canSpend: true, parts: money(0.79), keyExpiresAt: days(4) } }]} />);
    expect(screen.getByRole("meter", { name: "Left to spend · key ends in 4 days" }).getAttribute("aria-valuetext")).toBe("$0.79");
  });
});

describe("FactList", () => {
  it("names each fact, keeps the end of a path, and has a button for one of them", async () => {
    const change = vi.fn();
    render(<K.FactList items={[{ label: "Version", value: "2.1" }, { label: "Program", value: "/opt/tools/bin/agent" }, { label: "Key", value: "ab…yz", action: <button onClick={change}>Change</button> }]} />);
    expect(screen.getAllByRole("term").map((one) => one.textContent)).toEqual(["Version", "Program", "Key"]);
    expect(screen.getAllByRole("definition").map((one) => one.textContent)).toEqual(["2.1", "/opt/tools/bin/agent", "ab…yzChange"]);
    expect(screen.getByText("/agent")).toBeTruthy();
    screen.getByRole("button", { name: "Change" }).click();
    expect(change).toHaveBeenCalledOnce();
  });
});

describe("useCompanionState", () => {
  afterEach(() => vi.useRealTimers());
  const start = (now: K.CloakyState) => {
    vi.useFakeTimers();
    const hook = renderHook(({ now }) => K.useCompanionState(now), { initialProps: { now } });
    return { shown: () => hook.result.current, tell: (next: K.CloakyState) => hook.rerender({ now: next }), pass: (ms: number) => act(() => vi.advanceTimersByTime(ms)) };
  };

  it("keeps done for six seconds, also when ready follows at once", () => {
    const { shown, tell, pass } = start("writing");
    tell("done");
    expect(shown()).toBe("done");
    pass(1_000);
    tell("ready");
    pass(4_900);
    expect(shown()).toBe("done");
    pass(200);
    expect(shown()).toBe("ready");
  });

  it("takes a short pause for writing, and shows what matters at once", () => {
    const { shown, tell, pass } = start("writing");
    tell("thinking");
    pass(600);
    expect(shown()).toBe("writing");
    tell("writing");
    pass(5_000);
    tell("thinking");
    pass(1_300);
    expect(shown()).toBe("thinking");
    tell("writing");
    tell("approval");
    expect(shown()).toBe("approval");
    tell("done");
    tell("failed");
    expect(shown()).toBe("failed");
  });
});

describe("ReportCard", () => {
  it("calls only a refused run not allowed, and names what else was in the way", () => {
    const [model] = used([["codex", 3]]).models;
    const blockedBy = { refused: 2, auth_failed: 1, rate_limited: 3, network_error: 1 };
    expect(K.reportLosses({ ...model!, blocked: 8, blockedBy })).toEqual(["2 not allowed", "1 not signed in", "3 over a limit", "1 without a connection", "1 could not run"]);
    expect(K.reportLosses({ ...model!, blocked: 0, blockedBy })).toEqual([]);
  });

  it("shows the grade or what is missing, and how runs were lost only when asked", () => {
    const { rerender } = render(<K.ReportCard report={REPORT} />);
    expect(screen.getByRole("row", { name: /^Claude ?alpha-3 62 96% Grade ?A$/ })).toBeTruthy();
    expect(screen.getByRole("row", { name: /gamma-1 6 100% 4 to go$/ })).toBeTruthy();
    expect(screen.queryByText(/1 undone/)).toBeNull();
    rerender(<K.ReportCard report={REPORT} detailed />);
    expect(screen.getByText("1 undone, 1 failed").title).toBe("1 undone, 1 failed, 2 stopped");
    expect(screen.getByText("3 undone, 4 failed").title).toBe("3 undone, 4 failed, 3 not allowed");
  });

  it("names models the app's way and leads to the rest", async () => {
    const onShowAll = vi.fn();
    const { rerender } = render(<K.ReportCard report={REPORT} limit={1} nameFor={(_, model) => model.toUpperCase()} onShowAll={onShowAll} showAllLabel="Open Ledger" />);
    expect(screen.getByRole("row", { name: /ALPHA-3/ })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "See 2 more" }));
    expect(onShowAll).toHaveBeenCalledOnce();
    rerender(<K.ReportCard report={REPORT} onShowAll={onShowAll} showAllLabel="Open Ledger" />);
    expect(screen.getByRole("button", { name: "Open Ledger" })).toBeTruthy();
  });
});

describe("ReportCardBar", () => {
  it("says who works most, follows the theme, and opens the card by keyboard", async () => {
    const onShowAll = vi.fn();
    render(<K.ReportCardBar report={REPORT} onShowAll={onShowAll} />);
    const bar = screen.getByRole("button", { name: /Claude 59%, Codex 31%, Antigravity 6%\. Works best for you: alpha-3, grade A/ });
    expect(bar.hasAttribute("data-theme")).toBe(false);
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    const card = screen.getByRole("dialog", { name: "Report card" });
    expect(document.activeElement).toBe(card);
    expect(card.hasAttribute("data-theme")).toBe(false);
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(bar);
    await userEvent.click(bar);
    await userEvent.click(screen.getByRole("button", { name: "Open the full list" }));
    expect(onShowAll).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows nothing before the first run", () => {
    const { container } = render(<K.ReportCardBar report={EMPTY} />);
    expect(container.innerHTML).toBe("");
  });
});
