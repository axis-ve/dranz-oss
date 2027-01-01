import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentMemory, DranzStore, type EmbeddingProvider } from "@dranz-oss/handoff";
import { createModelPin, type PrivacyTier, type ProviderAdapter, type ProviderCapabilities, type ProviderId, type ProviderTurnRequest } from "@dranz-oss/protocol";
import { ProviderRegistry, TeamOrchestrator, type ExtendedTurnCallbacks } from "@dranz-oss/providers";
import { afterEach, describe, expect, it } from "vitest";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

const SECRET = "The salary budget is 91000";

/** A model on this computer, Venice, and Claude. `script` is what the next turn does. */
function setup(embeddingProvider?: EmbeddingProvider) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-notes-"));
  const store = new DranzStore(path.join(dir, "db.sqlite"));
  cleanup.push(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const got: Record<string, string[]> = { ollama: [], venice: [], claude: [] };
  let script: (cb: ExtendedTurnCallbacks) => unknown = () => {};
  const registry = new ProviderRegistry();
  for (const [id, endpoint] of [["ollama", "http://127.0.0.1:11434"], ["venice", "https://api.venice.ai/api/v1"], ["claude", undefined]] as Array<[ProviderId, string | undefined]>) {
    const capabilities: ProviderCapabilities = { streaming: true, vision: false, tools: true, mcp: true, sessions: false, maxContextTokens: 100_000, billingKind: "subscription", zeroNetwork: id === "ollama" };
    registry.register({
      id, label: id, capabilities, ...(endpoint ? { endpoint } : {}),
      probe: async () => ({ id, label: id, available: true, billingKind: "subscription", capabilities, models: [{ id: "m", label: "M" }], ...(endpoint ? { endpoint } : {}) }),
      runTurn: async (req: ProviderTurnRequest, cb: ExtendedTurnCallbacks = {}) => {
        got[id]!.push(JSON.stringify([req.systemPrompt, req.turnContext, req.history, req.prompt]));
        await script(cb);
        return { provider: id, model: "m", text: "ok", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
      },
    } as ProviderAdapter);
  }
  const orchestrator = new TeamOrchestrator({ store, registry, ...(embeddingProvider ? { embeddingProvider } : {}) });
  const project = store.createProject({ name: "p", path: dir });
  const thread = (provider: ProviderId, privacyTier: PrivacyTier = "team_subscriptions") => store.createThread({ projectId: project.id, title: "t", activeProvider: provider, activeModel: "m", privacyTier });
  const say = async (threadId: string, text: string, does: typeof script = () => {}) => { script = does; await orchestrator.sendMessage({ threadId, text }); script = () => {}; };
  /** What a model gets of the note when someone asks about it. */
  const hears = async (provider: ProviderId, privacyTier?: PrivacyTier) => {
    await say(thread(provider, privacyTier).id, "What is the salary budget?");
    return got[provider]!.at(-1)!.includes("91000");
  };
  const note = (threadId: string) => say(threadId, "Please keep in mind what I said.", (cb) => cb.onRememberPreference!({ scope: "project", kind: "fact", key: "salary budget", value: SECRET }));
  return { store, registry, orchestrator, project, thread, say, hears, note, got };
}

describe("a note from a chat that stays on this computer", () => {
  it.each<[string, PrivacyTier]>([["a chat set to local only", "strict_local"], ["any chat with a local model", "team_subscriptions"]])("stays here too, from %s", async (_what, tier) => {
    const t = setup();
    await t.note(t.thread("ollama", tier).id);
    expect(await t.hears("ollama")).toBe(true);
    expect([await t.hears("venice"), await t.hears("claude")]).toEqual([false, false]);

    const [saved] = t.store.listMemoryNodes({ projectId: t.project.id });
    expect(saved!.privacyTier).toBe("strict_local");
    // The person lets it go.
    t.store.setMemoryPrivacy(saved!.id, "team_subscriptions");
    expect([await t.hears("venice"), await t.hears("claude")]).toEqual([true, true]);
  });

  it("goes only to Venice from a chat that allows only Venice", async () => {
    const t = setup();
    await t.note(t.thread("venice", "venice_plus_local").id);
    expect([await t.hears("venice"), await t.hears("ollama"), await t.hears("claude")]).toEqual([true, true, false]);
  });

  it("is shared like before from a chat that may leave", async () => {
    const t = setup();
    await t.note(t.thread("claude").id);
    expect([await t.hears("venice"), await t.hears("claude"), await t.hears("ollama")]).toEqual([true, true, true]);
  });

  it("is not found, handed over or summed up by a model elsewhere", async () => {
    const t = setup();
    const here = t.thread("ollama");
    await t.note(here.id);
    for (const key of ["a", "b"]) await t.say(here.id, "And this.", (cb) => cb.onRememberPreference!({ scope: "project", kind: "fact", key, value: `Another 91000 thing, ${key}` }));

    let found: unknown[] = [];
    await t.say(t.thread("claude").id, "Look it up", async (cb) => { found = await cb.onRecallMemory!({ query: "salary budget" }); });
    expect(found).toEqual([]);
    await t.say(t.thread("ollama").id, "Look it up", async (cb) => { found = await cb.onRecallMemory!({ query: "salary budget" }); });
    expect(found.length).toBeGreaterThan(0);

    const from = t.thread("ollama");
    const ask = { threadId: from.id, targetProvider: "claude" as const, targetModel: "m", request: "What is the salary budget?" };
    expect((await t.orchestrator.previewHandoff(ask)).promptPreview).not.toContain("91000");
    await t.orchestrator.delegate({ threadId: from.id, projectId: t.project.id, projectPath: t.project.path, sourceProvider: "ollama", sourceModel: "m", target: createModelPin("claude", "m"), goal: "What is the salary budget?" });
    expect(t.got.claude!.at(-1)).toContain("salary budget?");
    await t.orchestrator.consolidateMemories({ threadId: t.thread("claude").id, useModel: true });
    expect(t.got.claude!.join()).not.toContain("91000");
  });

  it("is not sent to a search service elsewhere, also when it was saved before notes carried this", async () => {
    const sent: string[] = [];
    const t = setup({ model: "e", zeroNetwork: false, embed: async (texts) => (sent.push(...texts), texts.map(() => [1, 0])) });
    const here = t.thread("ollama", "strict_local");
    await t.note(here.id);
    const old = (key: string, sourceThreadId: string, sourceProvider: "ollama" | "venice" | "claude" = "ollama") => t.store.rememberMemory({ projectId: t.project.id, scope: "project", kind: "fact", key, value: `Old 91000 ${key}`, sourceThreadId, sourceProvider }).memory;
    const older = [old("one", here.id), old("two", "thr_gone")];
    expect(older.map((m) => t.store.tierOfNote(m))).toEqual(["strict_local", "strict_local"]);
    // Its chat was deleted since. Claude wrote this one, so it had left already. Venice's place can hold a server on this computer.
    const [byClaude, byVenice] = [old("three", "thr_gone", "claude"), old("four", "thr_gone", "venice")].map((m) => t.store.tierOfNote(m));
    expect([byClaude, byVenice]).toEqual(["team_subscriptions", "strict_local"]);
    for (const m of t.store.listMemoryNodes({ projectId: t.project.id })) if (m.key === "three") t.store.forgetMemory(m.id, { hardDelete: true });
    await t.orchestrator.indexMemories();
    expect(await t.hears("claude")).toBe(false);
    expect(sent.join()).not.toContain("91000");
  });

  it("is neither told nor overwritten when a cloud agent happens to use the same name", async () => {
    const t = setup();
    await t.note(t.thread("ollama").id);
    const [mine] = t.store.listMemoryNodes({ projectId: t.project.id });
    const cloud = new AgentMemory(t.store, t.thread("claude").id, t.orchestrator.notesFor({ provider: "claude", model: "m" }));
    const outcome = await cloud.remember({ scope: "project", kind: "fact", key: mine!.key, value: "Salaries are paid on Fridays" });
    expect(outcome).toMatchObject({ action: "created", memory: { key: `${mine!.key} (2)` } });
    expect(JSON.stringify(outcome)).not.toContain("91000");
    expect(t.store.getMemory(mine!.id)).toEqual(mine);
  });

  it("cannot be removed by a cloud agent that may not read it", async () => {
    const t = setup();
    await t.note(t.thread("ollama").id);
    const [mine] = t.store.listMemoryNodes({ projectId: t.project.id });
    const cloud = new AgentMemory(t.store, t.thread("claude").id, t.orchestrator.notesFor({ provider: "claude", model: "m" }));
    for (const idOrKey of [mine!.id, mine!.key]) expect(cloud.forget({ idOrKey }).ok).toBe(false);
    expect(t.store.getMemory(mine!.id)).toEqual(mine);
  });

  it("becomes a rule for cloud models too, once the person says yes to it there", async () => {
    const t = setup();
    const words = "Always write tests first.";
    const rule = { scope: "project", kind: "standard", key: "style", value: words } as const;
    const agree = async (provider: "ollama" | "claude") => {
      const thread = t.thread(provider);
      t.store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: words } });
      const memory = new AgentMemory(t.store, thread.id, t.orchestrator.notesFor({ provider, model: "m" }));
      const asked = memory.proposeRule(rule);
      if (asked) await memory.remember(rule, "commander", asked);
      return Boolean(asked);
    };
    const forClaude = () => t.store.buildMemoryProfile({ projectId: t.project.id, mayRead: t.orchestrator.notesFor({ provider: "claude", model: "m" }).mayRead }).staticMemories.map((m) => m.value);
    expect(await agree("ollama")).toBe(true);
    expect(forClaude()).toEqual([]);
    expect(await agree("claude")).toBe(true);
    expect(forClaude()).toEqual([words]);
    // Nobody is asked about the same thing again, in either place.
    expect([await agree("claude"), await agree("ollama")]).toEqual([false, false]);
  });

  it("follows its project when that becomes stricter later", async () => {
    const t = setup();
    await t.note(t.thread("claude").id);
    t.store.updateProject(t.project.id, { privacyTier: "strict_local" });
    expect(t.store.listMemoryNodes({ projectId: t.project.id }).map((m) => t.store.tierOfNote(m))).toEqual(["strict_local"]);
  });
});
