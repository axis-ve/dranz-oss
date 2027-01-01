import type { SwarmTask } from "@dranz-oss/protocol";
import { countText } from "./format.js";
import { toolWords } from "./tool-words.js";

/** "0:42", "12:05", "1:02:09" */
export function stopwatch(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1_000));
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(s / 3_600);
  return `${hours ? `${hours}:${two(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${two(s % 60)}`;
}

export const looksLikePath = (target: string) => /^[^\s]*\/[^\s]*$/.test(target) && !/^\w+:\/\//.test(target);

export const clashes = (task: Pick<SwarmTask, "state" | "joined">) => task.state === "done" && task.joined === "conflict";

export interface AgentLine {
  words: string;
  /** The file, command or address the words are about. */
  target?: string;
  tone?: "wait" | "stop";
}

/** What an agent does now or what came of it, in one line. */
export function agentLine(task: Pick<SwarmTask, "state" | "step" | "brief" | "error" | "startedAt" | "joined" | "changes">): AgentLine {
  const step = task.step && toolWords(task.step.tool);
  switch (task.state) {
    case "waiting":
      // Without a description, the plan is still being written.
      return { words: task.brief === undefined ? "Being planned" : "Waits for a free place" };
    case "asking":
      return { words: "Needs your answer", target: task.step?.target ?? step?.doing, tone: "wait" };
    case "working":
      return step ? { words: task.step!.finished ? step.done : step.doing, target: task.step!.target } : { words: "Getting started" };
    case "failed":
      return { words: task.error?.split("\n")[0] ?? "It did not finish", tone: "stop" };
    case "stopped":
      return { words: task.startedAt ? "Stopped" : "Not started" };
    case "done":
      if (clashes(task)) return { words: "Its changes clash with another task's", tone: "stop" };
      if (task.joined === "skipped") return { words: "Done, but its changes were not added" };
      return task.changes?.files.length ? { words: `Changed ${countText(task.changes.files.length, "file")}` } : { words: "Done" };
  }
}
