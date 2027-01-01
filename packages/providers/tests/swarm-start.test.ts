import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";
import type { ProviderAdapter, ProviderCapabilities, ProviderTurnCallbacks, ProviderTurnRequest, SwarmSnapshot, UsageRecord } from "@dranz-oss/protocol";
import { ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";

const dirs: string[] = [];
const stores: DranzStore[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

type Reply = string | { text: string; inputTokens?: number; outputTokens?: number; cachedInputTokens?: number };
type Answer = (req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks) => Promise<Reply>;

/** A project with one commit and a paid model at 1 dollar for a million tokens read and 2 for a million written. */
function setUp({ plan, work = async () => "Done.", report = async () => "All of it is done." }: { plan: Answer; work?: Answer; report?: Answer }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-start-"));
  dirs.push(dir);
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.local", ...args], { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "first");

  const store = new DranzStore(path.join(dir, "db.sqlite"));
  stores.push(store);
  const project = store.createProject({ name: "p", path: repo });
  const thread = store.createThread({ projectId: project.id, title: "t", activeProvider: "venice", activeModel: "m", permissionMode: "ask", privacyTier: "team_subscriptions" });
  const capabilities: ProviderCapabilities = { streaming: true, vision: false, tools: true, mcp: false, sessions: false, maxContextTokens: 64_000, billingKind: "api_metered" };
  const models = [{ id: "m", label: "M", inputPricePerMillionUsd: 1, outputPricePerMillionUsd: 2, cachedInputPricePerMillionUsd: 0.1 }];
  const adapter: ProviderAdapter = {
    id: "venice", label: "Venice", capabilities,
    probe: async () => ({ id: "venice", label: "Venice", available: true, billingKind: "api_metered", capabilities, models }),
    runTurn: async (req, callbacks = {}) => {
      const answer = req.prompt.startsWith("Decompose") ? plan : req.prompt.startsWith("Agents have worked") ? report : work;
      const reply = await answer(req, callbacks);
      const { text, inputTokens = 0, outputTokens = 0, cachedInputTokens = 0 } = typeof reply === "string" ? { text: reply } : reply;
      return { provider: "venice", model: "m", text, inputTokens, outputTokens, cachedInputTokens, durationMs: 1 };
    },
  };
  const registry = new ProviderRegistry();
  registry.register(adapter);
  const saved: UsageRecord[] = [];
  return { store, thread, git, saved, team: new TeamOrchestrator({ store, registry, onUsage: (usage) => saved.push(usage) }) };
}

const task = (n: number) => JSON.stringify({ title: `Part ${n}`, brief: `Do part ${n}` });
const partOf = (req: ProviderTurnRequest) => Number(/Do part (\d)/.exec(req.prompt)?.[1] ?? 0);
const until = async (ready: () => boolean) => { while (!ready()) await new Promise((done) => setTimeout(done, 5)); };

describe("a swarm starts without waiting for its whole plan", () => {
  it("starts each agent when its task is written, once, while the model writes the next", async () => {
    const started: number[] = [];
    const seen: SwarmSnapshot[] = [];
    const { team, thread, git } = setUp({
      plan: async (_req, { onDelta }) => {
        onDelta?.(`Here is the plan.\n{"tasks":[${task(1).slice(0, 32)}`);
        await until(() => seen.at(-1)?.tasks.length === 1);
        onDelta?.(task(1).slice(32));
        onDelta?.(`,{"title":"Pa`);
        await until(() => started.length === 1);
        onDelta?.(`rt 2","brief":"Do pa`);
        await until(() => seen.at(-1)?.tasks.length === 2);
        onDelta?.(`rt 2"},`);
        onDelta?.(`{"title":"Part 3","br`);
        await until(() => started.length === 2);
        return `{"tasks":[${task(1)},${task(2)},${task(3)}]}`;
      },
      work: async (req) => { started.push(partOf(req)); return "Done."; },
    });
    const { snapshot } = await team.runSwarm({ threadId: thread.id, goal: "Three parts", maxWorkers: 3 }, { onSwarmUpdate: (now) => seen.push(now) });
    expect(started).toEqual([1, 2, 3]);
    expect(snapshot.tasks.map(({ title, state }) => [title, state])).toEqual([["Part 1", "done"], ["Part 2", "done"], ["Part 3", "done"]]);
    // The name of a task is on screen while its description is still being written.
    const names = seen.map(({ tasks }) => tasks.map(({ title, state }) => `${title} ${state}`).join(", "));
    expect(names).toContain("Part 1 waiting");
    expect(names.some((line) => /^Part 1 (working|done), Part 2 waiting$/.test(line))).toBe(true);
    expect(seen.every(({ tasks }) => new Set(tasks.map(({ id }) => id)).size === tasks.length)).toBe(true);
    expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("has every agent in a copy of its own, and leaves none of the unused ones behind", async () => {
    const folders: string[] = [];
    const { team, thread, git } = setUp({
      plan: async () => `{"tasks":[${task(1)},${task(2)}]}`,
      work: async (req) => { folders.push(req.projectPath); return "Done."; },
    });
    // A temporary folder of its own, because other tests make copies too.
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-start-"));
    dirs.push(temp);
    for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, temp);
    const { snapshot } = await team.runSwarm({ threadId: thread.id, goal: "Two parts", maxWorkers: 5 });
    expect(new Set(folders).size).toBe(2);
    expect(snapshot.tasks.some((one) => one.sharedFolder)).toBe(false);
    expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
    expect(folders.every((folder) => folder.startsWith(fs.realpathSync(temp)))).toBe(true);
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  it("gives what is left to one more agent when the plan breaks off after work has begun", async () => {
    const briefs: string[] = [];
    const { team, thread } = setUp({
      plan: async (_req, { onDelta }) => {
        onDelta?.(`{"tasks":[${task(1)},{"title":"Part 2","brief":"Do pa`);
        await until(() => briefs.length === 1);
        throw new Error("The connection was lost");
      },
      work: async (req) => { briefs.push(req.prompt); return "Done."; },
    });
    const { snapshot } = await team.runSwarm({ threadId: thread.id, goal: "The whole goal", maxWorkers: 2 });
    expect(snapshot.tasks.map(({ title }) => title)).toEqual(["Part 1", "Everything else"]);
    expect(briefs[1]).toContain("Others already do these parts: Part 1.");
    expect(briefs[1]).toContain("The whole goal");
  });

  it.each([["nothing that can be read", "I cannot do that."], ["only one task", `{"tasks":[${task(1)}]}`]])("falls back to its own plan when the model gives %s", async (_what, text) => {
    const { team, thread } = setUp({ plan: async () => text });
    const { snapshot } = await team.runSwarm({ threadId: thread.id, goal: "Go", maxWorkers: 3 });
    expect(snapshot.tasks.map(({ title }) => title)).toEqual(["Design & plan", "Implement core changes", "Verify & review"]);
  });

  it("starts nothing more once it is stopped, and leaves no copy", async () => {
    const stop = new AbortController();
    const started: number[] = [];
    const { team, thread, git } = setUp({
      plan: async (_req, { onDelta }) => {
        onDelta?.(`{"tasks":[${task(1)},{"title":"Part 2","brief":"Do part 2"}`);
        await until(() => started.length === 1);
        stop.abort();
        throw new Error("aborted");
      },
      work: async (req) => {
        started.push(partOf(req));
        await until(() => stop.signal.aborted);
        throw new Error("aborted");
      },
    });
    const { snapshot } = await team.runSwarm({ threadId: thread.id, goal: "Stop me", maxWorkers: 3, signal: stop.signal });
    expect(started).toEqual([1]);
    expect(snapshot.phase).toBe("stopped");
    expect(snapshot.tasks.every(({ state }) => state === "stopped")).toBe(true);
    expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
  });
});

describe("what a turn costs is counted while it runs", () => {
  it("adds up the plan, every agent and the report, and shows the sum while they work", async () => {
    const seen: SwarmSnapshot[] = [];
    const { team, thread, store, saved } = setUp({
      plan: async () => ({ text: `{"tasks":[${task(1)},${task(2)}]}`, inputTokens: 1_000_000 }),
      work: async (_req, { onUsage }) => {
        onUsage?.({ inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0 });
        await until(() => (seen.at(-1)?.costUsd ?? 0) >= 3);
        return { text: "Done.", inputTokens: 2_000_000, outputTokens: 500_000 };
      },
      report: async () => ({ text: "Both done.", outputTokens: 1_000_000 }),
    });
    const { totalCostUsd, totalTokens } = await team.runSwarm({ threadId: thread.id, goal: "Two parts", maxWorkers: 2 }, { onSwarmUpdate: (now) => seen.push(now) });
    // 1 for the plan, 3 for each agent and 2 for the report.
    expect(totalCostUsd).toBeCloseTo(9);
    expect(totalTokens).toBe(7_000_000);
    expect(store.getUsageSummary({ threadId: thread.id })).toMatchObject({ totalVeniceUsd: 9, totalTurns: 4 });
    expect(new Set(saved.map(({ id }) => id)).size).toBe(4);
  });

  it.each(["fails", "is stopped"])("counts what an agent used before it %s", async (how) => {
    const stop = new AbortController();
    const { team, thread, store } = setUp({
      plan: async () => "",
      work: async (_req, { onUsage }) => {
        onUsage?.({ inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 900_000 });
        if (how === "is stopped") stop.abort();
        throw new Error("It ended early");
      },
    });
    const pin = { provider: "venice" as const, model: "m" };
    await expect(team.delegate({ threadId: thread.id, projectId: thread.projectId, sourceProvider: "venice", sourceModel: "m", target: pin, goal: "Try", signal: stop.signal })).rejects.toThrow();
    // 100,000 read at 1 dollar, 900,000 from the cache at 0.1 and 100,000 written at 2.
    expect(store.getUsageSummary({ threadId: thread.id }).totalVeniceUsd).toBeCloseTo(0.1 + 0.09 + 0.2);
  });

  it("keeps one record for a reply, with the final numbers, also when it is stopped half way", async () => {
    const { team, thread, store } = setUp({
      plan: async () => "",
      work: async (req, { onUsage, onDelta }) => {
        onUsage?.({ inputTokens: 10, outputTokens: 1, cachedInputTokens: 0 });
        onDelta?.("Half ");
        if (req.prompt.includes("break")) throw new Error("It broke");
        onUsage?.({ inputTokens: 20, outputTokens: 2, cachedInputTokens: 0 });
        return { text: "Half and half", inputTokens: 20, outputTokens: 2 };
      },
    });
    await team.sendMessage({ threadId: thread.id, text: "Hello" });
    expect(store.getUsageSummary({ threadId: thread.id })).toMatchObject({ totalTurns: 1, totalInputTokens: 20, totalOutputTokens: 2 });
    await expect(team.sendMessage({ threadId: thread.id, text: "Please break" })).rejects.toThrow("It broke");
    expect(store.getUsageSummary({ threadId: thread.id })).toMatchObject({ totalTurns: 2, totalInputTokens: 30, totalOutputTokens: 3 });
  });
});
