import type { SwarmTask } from "@dranz-oss/protocol";

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1_000));
  if (seconds < 90) return count(seconds, "second");
  return count(Math.round(seconds / 60), "minute");
}

/** How a swarm went, in two sentences. */
export function swarmTotals(swarm: { tasks: SwarmTask[]; stopped: boolean; tokens: number; cost: string }): string {
  const { length } = swarm.tasks;
  const done = swarm.tasks.filter((task) => task.state === "done").length;
  const how = length === 0 ? "No task was started. " : done === length ? "" : done === 0 ? "No task was finished. " : `${done} of ${count(length, "task")} ${done === 1 ? "is" : "are"} done. `;
  const all = length === 1 ? "The task is done. " : length === 2 ? "Both tasks are done. " : `All ${length} tasks are done. `;
  return `${swarm.stopped ? "The swarm was stopped. " : ""}${how || all}${swarm.tokens.toLocaleString("en-US")} tokens. ${swarm.cost}`;
}

/** Keeps both ends of a long report: the start says what was done, the end how it was checked and what is left. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor((max - 9) / 2);
  return `${text.slice(0, half).trimEnd()}\n\n[…]\n\n${text.slice(-half).trimStart()}`;
}

function outcome(task: SwarmTask, room: number): string {
  const full = room > 0;
  const said = (text = "") => (full ? shorten(text, room) : text.length > 240 ? `${text.slice(0, 239).trimEnd()}…` : text);
  if (task.state === "stopped") return task.startedAt ? "Stopped." : "Not started.";
  if (task.state !== "done") return `Failed. ${said(task.error ?? "No reason was given.")} ${said(task.summary)}`.trim();
  const files = task.changes?.files.length ? `, ${count(task.changes.files.length, "file")} changed (+${task.changes.insertions} -${task.changes.deletions})` : "";
  const joined =
    task.joined === "conflict" ? ` Its changes did not fit in the project: ${task.conflictFiles?.join(", ") || "Git did not say where"}.`
    : task.joined === "applied" ? " The changes are in the project now."
    : task.joined === "skipped" ? " Its changes were not joined."
    : "";
  const names = full && files ? ` Files: ${task.changes!.files.join(", ")}.` : "";
  return `Done in ${duration(task.durationMs ?? 0)}${files}.${names}${joined} ${said(task.summary)}`.trim();
}

/** What became of every task, in the order they were planned. With `room`, the characters all tasks share, it names the files and keeps more of what was said. */
export function swarmReport(totals: string, tasks: SwarmTask[], room = 0): string {
  return [totals, "", ...tasks.map((task) => `- ${task.title}: ${outcome(task, Math.floor(room / tasks.length))}`)].join("\n");
}
