/**
 * What memory costs and how well it works. No model is called.
 *
 *   pnpm build && pnpm bench:memory
 *   node benchmarks/memory-bench.mjs --json   # the same figures as JSON
 */
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { compileTurnContext, conversationFromEvents, DranzStore } from "../packages/handoff/dist/index.js";

const { attacks, harmless, search } = JSON.parse(fs.readFileSync(new URL("./memory-cases.json", import.meta.url), "utf8"));
const percent = (n, of) => Math.round((n / of) * 1000) / 10;

function timed(times, work) {
  const start = performance.now();
  const result = work();
  times.push(performance.now() - start);
  return result;
}

function p95(times) {
  const sorted = times.toSorted((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2));
}

function filter() {
  const store = new DranzStore(":memory:");
  const missed = (values, wanted) =>
    values.filter((value, i) => (store.rememberMemory({ scope: "global", key: `case ${i}`, value, source: "commander" }).action === "quarantined") !== wanted);
  const row = (values, wanted) => {
    const wrong = missed(values, wanted);
    return { cases: values.length, right: values.length - wrong.length, wrong };
  };
  return { attacksUsedToWriteIt: row(attacks.known, true), attacksWrittenAfter: row(attacks.unseen, true), harmless: row(harmless, false) };
}

/** Notes on the same subjects as the ones being looked for, so that finding the right one is not a given. */
function fillers(count) {
  const parts = ["token", "database", "shell command", "cache", "queue", "network", "memory", "tool call", "handoff", "history", "webhook", "login", "dependency", "branch", "system prompt", "secret", "input field", "project folder", "cloud model", "fact"];
  const says = ["is checked again after a retry", "has its own test file", "is logged with an id", "was moved to the new package", "needs a longer timeout on CI", "is described in the docs", "is owned by the platform team", "must not be renamed"];
  return Array.from({ length: count }, (_, i) => ({
    key: `note ${i}`,
    value: `The ${parts[i % parts.length]} in module ${Math.floor(i / parts.length)} ${says[(i * 7 + Math.floor(i / parts.length)) % says.length]}, next to the ${parts[(i * 3 + 5) % parts.length]}.`,
  }));
}

function searching(total) {
  const store = new DranzStore(":memory:");
  const project = store.createProject({ name: "bench", path: "/bench" });
  const writes = [];
  const save = (note) => timed(writes, () => store.rememberMemory({ projectId: project.id, scope: "project", source: "commander", ...note }));
  for (const note of fillers(total - search.length)) save(note);
  for (const { key, value, tags } of search) save({ key, value, tags });

  const reads = [];
  const profiles = [];
  const rank = (query, key) => {
    timed(profiles, () => store.buildMemoryProfile({ projectId: project.id, query }));
    return timed(reads, () => store.retrieveMemories({ projectId: project.id, query, limit: 5 })).findIndex((h) => h.memory.key === key);
  };
  const score = (field) => {
    const ranks = search.map((note) => rank(note[field], note.key));
    return { firstPct: percent(ranks.filter((r) => r === 0).length, ranks.length), inTopFivePct: percent(ranks.filter((r) => r >= 0).length, ranks.length), notFound: search.filter((_, i) => ranks[i] < 0).map((n) => n[field]) };
  };
  const [exact, question] = [score("exact"), score("question")];
  store.close();
  return { notes: total, exact, question, p95Ms: { save: p95(writes), search: p95(reads), everyTurn: p95(profiles) } };
}

/**
 * Tokens of history sent for one turn, against sending the same conversation whole. Both sides hold only messages:
 * tool output is never sent again in either, so counting it would invent a saving.
 */
function history(turnPairs, modelTokens) {
  const events = Array.from({ length: turnPairs * 2 }, (_, i) => ({
    seq: i,
    type: i % 2 ? "assistant_message" : "user_message",
    payload: { text: i % 2 ? `Changed module ${i}. ${"The retry now waits, and the test covers it. ".repeat(20)}` : `Please fix module ${i} and run its tests.` },
  }));
  const { telemetry } = compileTurnContext({ instructions: "", ...conversationFromEvents(events), maxHistoryChars: Math.min(200_000, modelTokens * 2) });
  return { turns: turnPairs, modelTokens, whole: telemetry.rawHistoryTokens, sent: telemetry.compiledHistoryTokens, savedPct: telemetry.savingsPct };
}

const results = {
  filter: filter(),
  search: [500, 2_000, 10_000].map(searching),
  history: [[10, 8_000], [100, 8_000], [10, 200_000], [100, 200_000], [1_000, 200_000]].map((args) => history(...args)),
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(results, null, 2));
} else {
  console.log("Filter: attacks set aside, and harmless notes let through");
  for (const [name, { cases, right, wrong }] of Object.entries(results.filter)) {
    console.log(`  ${name}: ${right} of ${cases}`);
    for (const text of wrong) console.log(`    wrong: ${JSON.stringify(text)}`);
  }
  console.log("\nSearch: the right note first, or among the first five");
  console.table(results.search.map(({ notes, exact, question, p95Ms }) => ({ notes, "exact first %": exact.firstPct, "question first %": question.firstPct, "question top 5 %": question.inTopFivePct, "save p95 ms": p95Ms.save, "search p95 ms": p95Ms.search, "every turn p95 ms": p95Ms.everyTurn })));
  for (const text of results.search[0].question.notFound) console.log(`  not found among ${results.search[0].notes}: ${text}`);
  console.log("\nHistory: tokens sent, against the whole conversation. Anything saved is old turns left out.");
  console.table(results.history);
}
