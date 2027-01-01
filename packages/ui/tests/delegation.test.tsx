// @vitest-environment jsdom
import "./setup-dom.js";
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { branchesFromSwarm, DelegationTree, MergeStream, treeFromSwarm, type MergeBranch, type SwarmSnapshot } from "@dranz-oss/ui";
import { BRANCHES, SWARM, SWARM_DONE, TREE } from "../gallery/fixtures-parts.js";

afterEach(cleanup);
const NOW = Date.parse(TREE.startedAt!) + 56_000;
const row = (id: string) => document.querySelector<HTMLElement>(`[data-agent="${id}"]`)!.firstElementChild!.parentElement!.querySelector<HTMLElement>(":scope > div")!;

describe("DelegationTree", () => {
  it("adds up what is below each agent", () => {
    render(<DelegationTree root={TREE} now={NOW} />);
    expect(screen.getByRole("status").textContent).toBe("8 agents, 3 working, 1 needs you, 2 failed");
    expect(row("server").textContent).toContain("$0.28");
    // One agent in there has no known price, so the sum is at least this much.
    expect(row("lead").textContent).toContain("$0.81+");
  });

  it("says what is wrong inside a folded branch, and opens it", async () => {
    render(<DelegationTree root={TREE} now={NOW} defaultFolded={["tests"]} />);
    expect(row("tests").textContent).toContain("1 agent below, 1 failed");
    expect(screen.queryByText("Try it in a browser")?.closest("[hidden]")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Agents under Tests" }));
    expect(screen.getByRole("button", { name: "Agents under Tests" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Try it in a browser").closest("[hidden]")).toBeNull();
  });

  it("opens an agent by its name, and has no buttons for that without a handler", async () => {
    const open = vi.fn();
    const { rerender } = render(<DelegationTree root={TREE} now={NOW} onOpenAgent={open} />);
    await userEvent.click(screen.getByRole("button", { name: "Verify a challenge" }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: "verify" }));
    rerender(<DelegationTree root={TREE} now={NOW} />);
    expect(screen.queryByRole("button", { name: "Verify a challenge" })).toBeNull();
  });

  it("makes a tree of a swarm", () => {
    const tree = treeFromSwarm(SWARM_DONE, { provider: "claude" });
    expect(tree).toMatchObject({ name: SWARM_DONE.goal, state: "done", provider: "claude" });
    expect(tree.children).toHaveLength(SWARM_DONE.tasks.length);
    expect(treeFromSwarm(SWARM, { provider: "claude" }).state).toBe("working");
  });
});

describe("MergeStream", () => {
  it("counts what is in, and names what clashes", async () => {
    const resolve = vi.fn();
    render(<MergeStream branches={BRANCHES} onResolve={resolve} />);
    // The branch that was left out is not waited for.
    expect(screen.getByRole("status").textContent).toBe("2 of 5 merged, 1 clashes");
    const [button, ...others] = screen.getAllByRole("button");
    expect(others).toEqual([]);
    await userEvent.click(button!);
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ id: "4" }));
    expect(within(screen.getAllByRole("listitem")[3]!).getByText("Clashes")).toBeTruthy();
  });

  it("reads the branches of a swarm, one going in at a time", () => {
    const task = (id: string, more: Partial<SwarmSnapshot["tasks"][number]>) => ({ ...SWARM_DONE.tasks[0]!, id, joined: undefined, conflictFiles: undefined, ...more });
    const states = (snapshot: SwarmSnapshot) => branchesFromSwarm(snapshot).map((branch: MergeBranch) => `${branch.id} ${branch.state}`);
    const tasks = [
      task("in", { joined: "applied" }),
      task("clash", { joined: "conflict" }),
      task("now", {}),
      task("next", {}),
      task("broken", { state: "failed" }),
      task("nothing", { joined: "no_changes" }),
      task("shared", { sharedFolder: true }),
    ];
    expect(states({ ...SWARM_DONE, phase: "joining", tasks })).toEqual(["in merged", "clash conflict", "now merging", "next waiting", "broken skipped"]);
    expect(states({ ...SWARM_DONE, phase: "working", tasks: [task("a", {}), task("b", { state: "working" })] })).toEqual(["a waiting", "b working"]);
  });
});

it("has no accessibility faults", async () => {
  const { container } = render(<><DelegationTree root={TREE} now={NOW} onOpenAgent={() => {}} /><MergeStream branches={BRANCHES} onOpenBranch={() => {}} onResolve={() => {}} /></>);
  const { violations } = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  expect(violations.map((v) => v.id)).toEqual([]);
});
