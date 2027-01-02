// @vitest-environment jsdom
import "./setup-dom.js";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import axe from "axe-core";
import { createRef, useState, type ComponentType } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testPolicy } from "../../handoff/src/policy-rules.js";
import {
  AccessMatrix,
  ApprovalChain,
  AuditLog,
  DataBoundary,
  EvidenceExport,
  IncidentTimeline,
  Card,
  ConnectionList,
  PolicyTable,
  RunQueue,
  SpendByDay,
  SpendPanel,
  type AccessGrid,
  type AuditLogEntry,
  type PolicyTestResult,
} from "@dranz-oss/ui";
import {
  ComplianceReview,
  complianceReviewSample,
  IncidentRoom,
  incidentRoomSample,
  samplePolicyTest,
  SpendAndUsage,
  spendAndUsageSample,
} from "../src/blocks/index.js";

const NOW = Date.parse("2030-04-09T14:41:00Z");
const rowOf = (text: string) => screen.getByText(text).closest<HTMLElement>("tr, li, [role=row]")!;

// jsdom lays nothing out, so everything would be 0px tall and the log would draw no rows.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(36);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(420);
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
});
afterEach(() => vi.restoreAllMocks());

describe("ApprovalChain", () => {
  const steps = [
    { id: "a", label: "Owner", state: "approved" as const, decisions: [{ name: "Ben", at: "2030-04-09T14:33:00Z", via: "phone" }] },
    { id: "b", label: "Operations", state: "waiting" as const, needed: 2, approvers: ["Mira", "Tomas"], since: "2030-04-09T14:33:00Z" },
  ];

  it("says who decided, who is left and how long it has waited", () => {
    render(<ApprovalChain request="Deploy" command="make deploy" requestedBy="Ana" steps={steps} timeZone="UTC" now={NOW} />);
    for (const text of ["Waiting for Operations", "Ben, from phone", "14:33", "0 of 2", "Mira or Tomas", "waiting 8m", "make deploy"]) screen.getByText(text);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("approves in one press, and asks for a reason before it rejects", async () => {
    const user = userEvent.setup();
    const onDecide = vi.fn();
    render(<ApprovalChain request="Deploy" steps={steps} yourStepId="b" onDecide={onDecide} now={NOW} />);
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(onDecide).toHaveBeenLastCalledWith("approve", { stepId: "b" });
    await user.click(screen.getByRole("button", { name: "Reject" }));
    expect(onDecide).toHaveBeenCalledTimes(1);
    await user.keyboard("Not on a Friday{Enter}");
    expect(onDecide).toHaveBeenLastCalledWith("reject", { stepId: "b", note: "Not on a Friday" });
  });

  it("puts the focus back on Reject when someone thinks better of it", async () => {
    const user = userEvent.setup();
    render(<ApprovalChain request="Deploy" steps={steps} yourStepId="b" onDecide={() => {}} />);
    for (const back of ["{Escape}", "{Tab}{Tab}{Enter}"]) {
      screen.getByRole("button", { name: "Reject" }).focus();
      await user.keyboard("{Enter}");
      expect(document.activeElement).toBe(screen.getByRole("textbox"));
      await user.keyboard(back);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Reject" }));
    }
  });

  it("says why someone may not decide", () => {
    render(<ApprovalChain request="Deploy" steps={steps} cannotDecide="You asked for this." onDecide={() => {}} now={NOW} />);
    screen.getByText("You asked for this.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("PolicyTable", () => {
  const rules = [
    { id: "push", effect: "ask" as const, rule: "git push", isPattern: true },
    { id: "test", effect: "allow" as const, rule: "make test", isPattern: true },
    { id: "old", effect: "allow" as const, rule: "make seed", isPattern: true, ended: "Revoked" as const },
  ];

  it("tests a command and marks the rule that decides", async () => {
    const user = userEvent.setup();
    function Host() {
      const [result, setResult] = useState<PolicyTestResult>();
      return <PolicyTable rules={rules} testResult={result} onTest={(command) => setResult({ command, decision: "ask", ruleId: "push", reason: "It pushes." })} />;
    }
    render(<Host />);
    screen.getByText("2 rules, first match decides");
    await user.type(screen.getByLabelText("Command to test"), "git push origin{Enter}");
    expect(screen.getByRole("status").textContent).toBe("Asks first. It pushes.");
    expect(rowOf("git push").getAttribute("aria-current")).toBe("true");
    // An answer about another command would mislead.
    await user.type(screen.getByLabelText("Command to test"), " --force");
    expect(screen.getByRole("status").textContent).toBe("");
    expect(rowOf("git push").getAttribute("aria-current")).toBeNull();
  });

  it("moves the page only for an answer someone asked for here", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    const result = { command: "git push", decision: "ask" as const, ruleId: "push", reason: "It pushes." };
    const { rerender } = render(<PolicyTable rules={rules} defaultCommand="git push" testResult={result} onTest={() => {}} />);
    expect(scroll).not.toHaveBeenCalled();
    const command = "git push origin";
    await userEvent.type(screen.getByLabelText("Command to test"), " origin{Enter}");
    rerender(<PolicyTable rules={rules} testResult={{ ...result, command }} onTest={() => {}} />);
    expect(scroll).toHaveBeenCalled();
  });

  it("offers Revoke only where the host allows it and never on an ended rule", async () => {
    const onRevoke = vi.fn();
    render(<PolicyTable rules={rules} canRevoke={(rule) => rule.id !== "push"} onRevoke={onRevoke} />);
    expect(screen.getAllByRole("button", { name: /^Revoke/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Revoke make test"]);
    await userEvent.click(screen.getByRole("button", { name: "Revoke make test" }));
    expect(onRevoke).toHaveBeenCalledWith("test");
    screen.getByText("Revoked");
  });
});

describe("AuditLog", () => {
  const entries: AuditLogEntry[] = Array.from({ length: 5_000 }, (_, i) => ({
    id: `e${i}`,
    at: new Date(NOW - i * 60_000).toISOString(),
    actor: i % 2 ? "Ana" : "Agent",
    action: `Action ${i}`,
    outcome: i % 5 ? "allowed" : "blocked",
    raw: `command ${i}`,
  }));
  const drawn = () => screen.getAllByRole("button", { expanded: false }).filter((b) => /Action/.test(b.textContent ?? ""));

  it("draws a few of many rows, newest first, and opens one", async () => {
    const user = userEvent.setup();
    const onOpenIdChange = vi.fn();
    render(<AuditLog entries={entries} timeZone="UTC" onOpenIdChange={onOpenIdChange} />);
    // As tall as its rows, then it scrolls.
    expect(screen.getAllByRole("rowgroup").at(-1)!.style.cssText).toBe("max-height: 420px;");
    screen.getByText("5,000 entries");
    expect(drawn().length).toBeGreaterThan(5);
    expect(drawn().length).toBeLessThan(60);
    expect(drawn()[0]!.textContent).toBe("Action 0");
    await user.click(screen.getByRole("button", { name: "Action 1" }));
    screen.getByText("command 1");
    expect(onOpenIdChange).toHaveBeenLastCalledWith("e1");
    await user.click(screen.getByRole("button", { name: "Action 1" }));
    expect(screen.queryByText("command 1")).toBeNull();
  });

  it("leaves the headings as much room for a scrollbar as it takes from the rows, and none without one", () => {
    const { rerender } = render(<AuditLog entries={entries} />);
    const head = () => screen.getByRole("columnheader", { name: "Outcome" }).parentElement!.className.split(" ");
    expect(head()).toEqual(expect.arrayContaining(["overflow-hidden", "[scrollbar-gutter:stable]"]));
    rerender(<AuditLog entries={entries.slice(0, 3)} />);
    expect(head()).not.toContain("[scrollbar-gutter:stable]");
  });

  it("searches everything in an entry, also what is not shown", async () => {
    render(<AuditLog entries={entries} />);
    await userEvent.type(screen.getByRole("searchbox"), "command 4999");
    screen.getByText("1 of 5,000 entries");
    screen.getByRole("button", { name: "Action 4999" });
    await userEvent.type(screen.getByRole("searchbox"), "x");
    screen.getByText("No entry matches.");
  });

  it("moves with the arrow keys, one Tab stop for the list", async () => {
    const user = userEvent.setup();
    render(<AuditLog entries={entries} />);
    expect(drawn().filter((b) => b.tabIndex === 0)).toHaveLength(1);
    act(() => drawn()[0]!.focus());
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await act(() => new Promise((done) => requestAnimationFrame(() => done(undefined))));
    expect(document.activeElement?.textContent).toBe("Action 2");
  });

  it("always has a row that Tab reaches, also when the last one used is scrolled away", async () => {
    render(<AuditLog entries={entries} />);
    const list = screen.getAllByRole("rowgroup").at(-1)!;
    list.scrollTop = 40_000;
    act(() => void list.dispatchEvent(new Event("scroll")));
    await waitFor(() => expect(screen.queryByText("Action 0")).toBeNull());
    expect(drawn().filter((b) => b.tabIndex === 0)).toHaveLength(1);
  });

  it("shows two facts of one name", () => {
    const wrong = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<AuditLog entries={[{ ...entries[0]!, facts: [["File", "a.ts"], ["File", "b.ts"]] }]} defaultOpenId="e0" />);
    screen.getByText("a.ts");
    screen.getByText("b.ts");
    expect(wrong).not.toHaveBeenCalled();
  });

  it("shows only the chain state it is given, and goes to a break even past a filter", async () => {
    const { rerender } = render(<AuditLog entries={entries} />);
    expect(screen.queryByText(/altered|check for changes/i)).toBeNull();
    const onCheckChain = vi.fn();
    rerender(<AuditLog entries={entries} chain={{ state: "unchecked" }} onCheckChain={onCheckChain} />);
    await userEvent.click(screen.getByRole("button", { name: "Check for changes" }));
    expect(onCheckChain).toHaveBeenCalledOnce();
    rerender(<AuditLog entries={entries} chain={{ state: "broken", brokenAt: "e3" }} />);
    await userEvent.type(screen.getByRole("searchbox"), "command 4999");
    await userEvent.click(screen.getByRole("button", { name: "Altered" }));
    screen.getByText("5,000 entries");
    expect(screen.getByRole("button", { name: "Chain breaks here: Action 3" }).getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Chain breaks here: Action 3"));
  });
});

describe("SpendPanel", () => {
  const groups = [
    {
      id: "provider",
      label: "Provider",
      rows: [
        { id: "a", label: "Metered one", billing: "metered" as const, spentUsd: 90, turns: 10, capUsd: 100 },
        { id: "b", label: "Unpriced one", billing: "metered" as const, spentUsd: 0, turns: 7, unknownCostTurns: 7 },
        { id: "c", label: "Plan one", billing: "plan" as const, spentUsd: 0, turns: 50 },
        { id: "d", label: "Local one", billing: "local" as const, spentUsd: 0, turns: 3 },
      ],
    },
  ];

  it("never shows an unknown price as $0", () => {
    render(<SpendPanel period="April" capUsd={200} groups={groups} />);
    screen.getByText("and 7 turns with no known price");
    screen.getByText("At least 45% of the $200 cap");
    within(rowOf("Unpriced one")).getByText("Unknown");
    within(rowOf("Plan one")).getByText("In your plan");
    within(rowOf("Local one")).getByText("Free");
    within(rowOf("Metered one")).getByLabelText("Close to its cap");
  });

  it("leaves out the caps when no row has one", () => {
    const { rerender } = render(<SpendPanel groups={groups} />);
    expect(screen.getByRole("columnheader", { name: "Of its cap" })).toBeTruthy();
    rerender(<SpendPanel groups={[{ ...groups[0]!, rows: groups[0]!.rows.map(({ capUsd: _, ...row }) => row) }]} />);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Provider", "Spent", "Turns"]);
    expect(within(rowOf("Plan one")).getAllByRole("cell")).toHaveLength(3);
  });

  it("has a scale of its own amounts, however small", () => {
    const { container } = render(<SpendByDay days={[{ date: "2030-04-01", spentUsd: 0.004 }]} />);
    const scale = [...container.querySelectorAll("[aria-hidden] > span.h-0")].map((s) => s.textContent);
    expect(scale).toEqual(["$0.005", "$0.0025", "$0"]);
  });

  it("sorts by a column and selects a row", async () => {
    const user = userEvent.setup();
    const onSelectRow = vi.fn();
    render(<SpendPanel groups={groups} onSelectRow={onSelectRow} />);
    await user.click(screen.getByRole("button", { name: "Turns" }));
    expect(screen.getByRole("columnheader", { name: "Turns" }).getAttribute("aria-sort")).toBe("descending");
    expect(screen.getAllByRole("row")[1]!.textContent).toContain("Plan one");
    await user.click(screen.getByRole("button", { name: /Plan one/ }));
    expect(onSelectRow).toHaveBeenCalledWith("c");
  });

  it("reads one day at a time with the keyboard, and has a table for screen readers", async () => {
    const days = [
      { date: "2030-04-01", spentUsd: 3 },
      { date: "2030-04-02", spentUsd: 5, unknownCostTurns: 2 },
    ];
    render(<SpendByDay days={days} />);
    screen.getByText("2 days · $8.00");
    act(() => screen.getByRole("slider").focus());
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("Apr 2 · $5.00 · 2 turns with no known price");
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(2);
  });
});

describe("AccessMatrix", () => {
  const roles = [{ id: "author", label: "Author", members: 6 }, { id: "auditor", label: "Auditor" }];
  const permissions = [{ id: "run", label: "Start a run", group: "Work" }, { id: "log", label: "Read the log", group: "Records" }];

  it("is words, not buttons, when it cannot be edited", () => {
    render(<AccessMatrix roles={roles} permissions={permissions} value={{ author: { run: "allow" } }} />);
    expect(within(rowOf("Start a run")).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Yes", "No"]);
    expect(within(rowOf("Start a run")).queryByRole("button")).toBeNull();
  });

  it("moves a cell on, says it is not saved, and moves with the arrow keys", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    function Host() {
      const [value, setValue] = useState<AccessGrid>({ author: { run: "allow" } });
      return <AccessMatrix roles={roles} permissions={permissions} value={value} saved={{ author: { run: "allow" } }} onValueChange={setValue} onSave={onSave} />;
    }
    render(<Host />);
    await user.click(screen.getByRole("button", { name: "Auditor, Read the log: No" }));
    screen.getByRole("button", { name: "Auditor, Read the log: Asks first, not saved" });
    expect(screen.getByRole("status").textContent).toBe("1 change not saved");
    await user.keyboard("{ArrowUp}{ArrowLeft}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Author, Start a run: Yes");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("goes back to the changed cell when the bar leaves with the last change", async () => {
    const user = userEvent.setup();
    const saved: AccessGrid = { author: { run: "allow" } };
    function Host() {
      const [value, setValue] = useState(saved);
      return <AccessMatrix roles={roles} permissions={permissions} value={value} saved={saved} onValueChange={setValue} onUndo={() => setValue(saved)} />;
    }
    render(<Host />);
    await user.click(screen.getByRole("button", { name: "Auditor, Read the log: No" }));
    screen.getByRole("button", { name: "Undo" }).focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Auditor, Read the log: No" }));
  });
});

describe("IncidentTimeline, DataBoundary, ConnectionList, RunQueue, Card", () => {
  it("tells what happened in order and opens a detail", async () => {
    render(
      <IncidentTimeline
        timeZone="UTC"
        events={[
          { id: "1", at: "2030-04-08T23:58:00Z", kind: "alert", title: "Slow", detail: "It took 6 seconds." },
          { id: "2", at: "2030-04-09T00:04:00Z", kind: "handoff", title: "Hands over", provider: "claude", toProvider: "codex" },
        ]}
      />,
    );
    // Two days, so each is named.
    screen.getByText("Apr 8");
    screen.getByText("Apr 9");
    screen.getByText("Claude to Codex");
    await userEvent.click(screen.getByRole("button", { name: /Slow/ }));
    screen.getByText("It took 6 seconds.");
  });

  it("never says that data stays when it does not know where it goes", () => {
    const zones = [{ id: "here", label: "This computer" }, { id: "out", label: "Outside" }];
    const { container } = render(<DataBoundary zones={zones} flows={[{ id: "p", data: "Prompts", reaches: "cloud", note: "Sent by a plugin" }]} />);
    expect(screen.getByRole("listitem").textContent).toBe("PromptsNot known how far it goes · Sent by a plugin");
    expect(container.querySelectorAll("li i")).toHaveLength(0);
  });

  it("leaves out how long ago when it cannot read the time", () => {
    render(<ConnectionList connections={[{ id: "a", name: "Code host", state: "connected", lastSync: "yesterday" }]} />);
    expect(document.body.textContent).not.toMatch(/NaN|ago/);
  });

  it("says in words where data stops", () => {
    render(
      <DataBoundary
        zones={[{ id: "here", label: "This computer" }, { id: "out", label: "Outside" }]}
        flows={[
          { id: "a", data: "Prompts", reaches: "here", blocked: true, note: "Local only" },
          { id: "b", data: "Updates", reaches: "out", note: "Version only" },
          { id: "c", data: "Log", reaches: "here", note: "Kept" },
        ]}
      />,
    );
    for (const text of ["Stops at This computer", "Goes to Outside", "Stays on This computer"]) screen.getByText(text);
  });

  it("counts places in the queue and moves a run up", async () => {
    const onRunNext = vi.fn();
    const onCancel = vi.fn();
    render(
      <RunQueue
        slots={2}
        now={NOW}
        onRunNext={onRunNext}
        onCancel={onCancel}
        runs={[
          { id: "1", title: "One", state: "running", since: "2030-04-09T14:30:00Z" },
          { id: "2", title: "Two", state: "held", note: "Needs approval" },
          { id: "3", title: "Three", state: "queued" },
          { id: "4", title: "Four", state: "queued" },
          { id: "5", title: "Five", state: "done" },
        ]}
      />,
    );
    screen.getByText("1 of 2 running, 3 waiting");
    within(rowOf("One")).getByText("11m");
    within(rowOf("Three")).getByText("Next");
    within(rowOf("Four")).getByText("No. 2");
    expect(within(rowOf("Five")).queryByRole("button")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Run Four next" }));
    await userEvent.click(screen.getByRole("button", { name: "Stop One" }));
    expect([onRunNext.mock.calls, onCancel.mock.calls]).toEqual([[["4"]], [["1"]]]);
  });

  it("names its region and passes ref and className on", () => {
    const ref = createRef<HTMLElement>();
    render(<Card ref={ref} title="Notes" className="max-w-sm" />);
    expect(screen.getByRole("region", { name: "Notes" })).toBe(ref.current);
    expect(ref.current!.className).toContain("max-w-sm");
  });
});

describe("EvidenceExport", () => {
  const props = {
    open: true,
    onOpenChange: () => {},
    periods: [{ id: "april", label: "April" }],
    formats: [{ id: "jsonl", label: "JSON lines" }, { id: "csv", label: "CSV" }],
    parts: [
      { id: "log", label: "Audit log", count: 3, required: true },
      { id: "policy", label: "Policy" },
      { id: "raw", label: "Full commands", startsOff: true },
    ],
  };

  it("exports what was chosen, always with the required part", async () => {
    const user = userEvent.setup();
    const onExport = vi.fn();
    render(<EvidenceExport {...props} onExport={onExport} />);
    await user.click(screen.getByRole("switch", { name: "Policy" }));
    await user.click(screen.getByRole("switch", { name: "Full commands" }));
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(onExport).toHaveBeenCalledWith({ period: "april", format: "jsonl", parts: ["log", "raw"] });
  });

  it("says when it failed, and gives the checksum when it is done", () => {
    const { rerender } = render(<EvidenceExport {...props} onExport={() => {}} status={{ state: "failed", reason: "The disk is full." }} />);
    expect(screen.getByRole("alert").textContent).toBe("The disk is full.");
    rerender(<EvidenceExport {...props} onExport={() => {}} status={{ state: "done", fileName: "april.jsonl", size: "2 KB", sha256: "ab12" }} />);
    screen.getByText("april.jsonl");
    screen.getByText("ab12");
  });
});

it("exports what is there when the periods and parts arrive after the window opened", async () => {
  const user = userEvent.setup();
  const onExport = vi.fn();
  const early = { open: true, onOpenChange: () => {}, onExport };
  const { rerender } = render(<EvidenceExport {...early} periods={[]} formats={[]} parts={[]} />);
  rerender(
    <EvidenceExport
      {...early} periods={[{ id: "april", label: "April" }]} formats={[{ id: "csv", label: "CSV" }]}
      parts={[{ id: "log", label: "Log", required: true }, { id: "rules", label: "Rules" }, { id: "text", label: "Full text", startsOff: true }]}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Export" }));
  expect(onExport).toHaveBeenLastCalledWith({ period: "april", format: "csv", parts: ["log", "rules"] });
  await user.click(screen.getByRole("switch", { name: "Rules" }));
  await user.click(screen.getByRole("switch", { name: "Full text" }));
  await user.click(screen.getByRole("button", { name: "Export" }));
  expect(onExport).toHaveBeenLastCalledWith({ period: "april", format: "csv", parts: ["log", "text"] });
});

it("keeps unsaved access when the page draws again, and starts over when what is in force changed", async () => {
  const user = userEvent.setup();
  const review = (run: "allow" | "none") => (
    <ComplianceReview {...complianceReviewSample} roles={[{ id: "author", label: "Author" }]} permissions={[{ id: "run", label: "Run" }]} access={{ author: { run } }} onSaveAccess={() => {}} />
  );
  const cell = () => screen.getByRole("button", { name: /^Author, Run/ }).getAttribute("aria-label");
  const { rerender } = render(review("allow"));
  await user.click(screen.getByRole("button", { name: /^Author, Run/ }));
  rerender(review("allow"));
  expect(cell()).toBe("Author, Run: No, not saved");
  rerender(review("none"));
  expect(cell()).toBe("Author, Run: No");
});

describe("blocks", () => {
  const screens: Array<[string, ComponentType, string[]]> = [
    ["incident room", () => <IncidentRoom {...incidentRoomSample} />, ["Timeline", "Approval", "Runs", "Sources"]],
    ["compliance review", () => <ComplianceReview {...complianceReviewSample} />, ["Where data goes", "Access", "Policy", "Audit log"]],
    ["spend and usage", () => <SpendAndUsage {...spendAndUsageSample} />, ["Spend by day", "Where it went", "Cap request", "Runs"]],
  ];
  it.each(screens)("%s draws from its sample, also on a server", (_, Screen, parts) => {
    expect(renderToString(<Screen />)).toContain("<h1");
    cleanup();
    render(<Screen />);
    for (const name of parts) screen.getByRole("region", { name });
  });

  it.each(screens)("%s has no axe violations", async (_, Screen) => {
    const { container } = render(<Screen />);
    // jsdom has no colours or layout, so contrast is checked by eye. A block is a whole page, not a part of one.
    const { violations } = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]!.html.slice(0, 160)}`)).toEqual([]);
  });

  it("incident room takes a note and passes the decision on", async () => {
    const onNote = vi.fn();
    const onDecide = vi.fn();
    render(<IncidentRoom {...incidentRoomSample} onNote={onNote} onDecide={onDecide} />);
    await userEvent.type(screen.getByPlaceholderText("Add a note for the others"), "Rolling back{Enter}");
    expect(onNote).toHaveBeenCalledWith("Rolling back");
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onDecide).toHaveBeenCalledWith("approve", { stepId: "operations" });
  });

  it("compliance review keeps access changes as a draft until they are saved", async () => {
    const onSaveAccess = vi.fn();
    render(<ComplianceReview {...complianceReviewSample} onSaveAccess={onSaveAccess} />);
    await userEvent.click(screen.getByRole("button", { name: "Auditor, Deploy: No" }));
    expect(onSaveAccess).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSaveAccess.mock.calls[0]![0].auditor.deploy).toBe("ask");
    await userEvent.click(screen.getByRole("button", { name: "Export evidence" }));
    screen.getByRole("dialog", { name: "Export evidence" });
  });

  it("spend shows the picked provider's part of each day", async () => {
    render(<SpendAndUsage {...spendAndUsageSample} />);
    await userEvent.click(screen.getByRole("button", { name: /^Venice/ }));
    screen.getByText("30 days · $310.50 · Venice $214.40");
  });

  it("the sample's command test answers as the real gate does", () => {
    const gate = {
      mode: "ask" as const,
      privacyTier: "team_subscriptions" as const,
      projectPath: "/work/app",
      branch: "intake-form",
      toolName: "shell",
      grants: [{ id: "g1", projectId: "p", branch: "intake-form", toolKind: "shell" as const, scopePattern: "make test", duration: "for_project" as const, createdAt: "2030-01-01T00:00:00Z" }],
      repoPolicy: { denyPaths: ["records/live/**"], denyPatterns: ["npm publish"], requireApprovalPatterns: ["git push"], allowReadPatterns: [] },
    };
    const same: Record<string, string> = {
      destructive: "built_in:destructive", outside: "built_in:outside", credentials: "built_in:credentials",
      records: "denyPaths:records/live/**", publish: "denyPatterns:npm publish", push: "requireApprovalPatterns:git push",
      "grant-test": "grant:g1", reading: "mode:allow", rest: "mode:ask",
    };
    for (const command of ["cat records/live/2030-04.csv", "rm -rf build", "cat /etc/hosts", "cat .env", "npm publish", "git push origin intake-form", "make test", "make seed", "ls src", "git status", "make deploy"]) {
      const { decision, ruleId } = samplePolicyTest(command);
      expect({ decision, ruleId: same[ruleId!] }, command).toMatchObject({ decision: testPolicy({ ...gate, command }).decision, ruleId: testPolicy({ ...gate, command }).ruleId });
    }
  });

  it("the samples agree with themselves", () => {
    const { entries, facts, evidence } = complianceReviewSample;
    const april = entries.filter((e) => e.at.startsWith("2030-04"));
    expect(facts.at(-1)!.value).toBe(`${april.filter((e) => e.outcome === "blocked").length} attempts`);
    expect(evidence.parts.find((p) => p.id === "commands")!.count).toBe(entries.filter((e) => e.raw).length);
    const spent = spendAndUsageSample.days.reduce((sum, d) => sum + d.spentUsd, 0);
    for (const { rows } of spendAndUsageSample.groups) expect(rows.reduce((sum, r) => sum + r.spentUsd, 0)).toBeCloseTo(spent, 2);
  });

  it("company blocks render real live props cleanly without leaking sample fixtures and react to dynamic updates", async () => {
    const user = userEvent.setup();
    const onSaveAccess = vi.fn();
    const { rerender } = render(
      <ComplianceReview
        title="Live Billing Service"
        subject="Q4 Production Audit"
        facts={[{ label: "Region", value: "eu-central-1" }]}
        boundary={{ zones: [{ id: "vpc", label: "Private VPC" }], flows: [{ id: "f1", data: "Prompts", reaches: "vpc" }] }}
        rules={[{ id: "r1", effect: "deny", rule: "drop table", scope: "SQL" }]}
        entries={[{ id: "e1", at: "2030-05-01T10:00:00Z", actor: "Nora", action: "Ran check", outcome: "allowed" }]}
        roles={[{ id: "eng", label: "Engineer" }]}
        permissions={[{ id: "deploy", label: "Deploy", group: "Ops" }]}
        access={{ eng: { deploy: "ask" } }}
        onSaveAccess={onSaveAccess}
        evidence={{
          periods: [{ id: "q4", label: "Q4" }],
          formats: [{ id: "jsonl", label: "JSONL" }],
          parts: [{ id: "log", label: "Audit log", required: true }],
          proves: "Live hash check",
          onExport: vi.fn(),
        }}
      />,
    );
    screen.getByText("Live Billing Service");
    expect(screen.queryByText("Intake form")).toBeNull();
    screen.getByRole("button", { name: "Engineer, Deploy: Asks first" });

    // Real data prop refresh updates access grid cleanly instead of keeping stale initial state
    rerender(
      <ComplianceReview
        title="Live Billing Service"
        subject="Q4 Production Audit"
        facts={[{ label: "Region", value: "eu-central-1" }]}
        boundary={{ zones: [{ id: "vpc", label: "Private VPC" }], flows: [{ id: "f1", data: "Prompts", reaches: "vpc" }] }}
        rules={[{ id: "r1", effect: "deny", rule: "drop table", scope: "SQL" }]}
        entries={[{ id: "e1", at: "2030-05-01T10:00:00Z", actor: "Nora", action: "Ran check", outcome: "allowed" }]}
        roles={[{ id: "eng", label: "Engineer" }]}
        permissions={[{ id: "deploy", label: "Deploy", group: "Ops" }]}
        access={{ eng: { deploy: "allow" } }}
        onSaveAccess={onSaveAccess}
        evidence={{
          periods: [{ id: "q4", label: "Q4" }],
          formats: [{ id: "jsonl", label: "JSONL" }],
          parts: [{ id: "log", label: "Audit log", required: true }],
          proves: "Live hash check",
          onExport: vi.fn(),
        }}
      />,
    );
    screen.getByRole("button", { name: "Engineer, Deploy: Yes" });
    cleanup();

    // SpendAndUsage handles empty initial groups followed by asynchronously loaded real groups
    const onPeriodChange = vi.fn();
    const spend = render(
      <SpendAndUsage
        title="Live Spend"
        subject="Core Platform"
        periods={[{ id: "may", label: "May" }]}
        periodId="may"
        onPeriodChange={onPeriodChange}
        days={[{ date: "2030-05-01", spentUsd: 12.5 }]}
        groups={[]}
      />,
    );
    spend.rerender(
      <SpendAndUsage
        title="Live Spend"
        subject="Core Platform"
        periods={[{ id: "may", label: "May" }]}
        periodId="may"
        onPeriodChange={onPeriodChange}
        days={[{ date: "2030-05-01", spentUsd: 12.5 }]}
        groups={[
          {
            id: "agents",
            label: "Agents",
            rows: [{ id: "goose", provider: "goose", label: "Goose", billing: "plan", spentUsd: 0, turns: 19 }],
          },
        ]}
      />,
    );
    screen.getByText("Live Spend");
    screen.getByText("Goose");
    expect(screen.queryByText("Our gateway")).toBeNull();
    cleanup();

    // IncidentRoom renders live custom incident data and wires all action handlers
    const onRunNext = vi.fn();
    const onCancelRun = vi.fn();
    const onConnectionAction = vi.fn();
    render(
      <IncidentRoom
        title="Live API Outage"
        severity="Severity 1"
        state="open"
        openedAt="2030-05-01T12:00:00Z"
        lead="Devon"
        timeZone="UTC"
        now={Date.parse("2030-05-01T12:15:00Z")}
        timeline={[{ id: "t1", at: "2030-05-01T12:00:00Z", kind: "alert", title: "5xx spike" }]}
        runs={[
          { id: "run-a", title: "Inspect gateway", state: "running", since: "2030-05-01T12:05:00Z" },
          { id: "run-b", title: "Rollback config", state: "queued" },
          { id: "run-c", title: "Notify status page", state: "queued" },
        ]}
        slots={2}
        connections={[{ id: "pager", name: "Pager", state: "attention", actionLabel: "Retry" }]}
        onRunNext={onRunNext}
        onCancelRun={onCancelRun}
        onConnectionAction={onConnectionAction}
      />,
    );
    screen.getByText("Live API Outage");
    expect(screen.queryByText("Checkout is timing out")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Stop Inspect gateway" }));
    await user.click(screen.getByRole("button", { name: "Run Notify status page next" }));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCancelRun).toHaveBeenCalledWith("run-a");
    expect(onRunNext).toHaveBeenCalledWith("run-c");
    expect(onConnectionAction).toHaveBeenCalledWith("pager");
  });
});
