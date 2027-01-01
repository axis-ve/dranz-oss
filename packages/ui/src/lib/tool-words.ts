import type { SignName } from "./signs-data.js";

export interface ToolWords {
  /** After it ran: "Read a file". */
  done: string;
  /** While it runs: "Reading a file". */
  doing: string;
  /** What it set out to do, for a step that did not get it done: "Read a file". */
  act: string;
  sign: SignName;
}

const w = (done: string, doing: string, act: string, sign: SignName): ToolWords => ({ done, doing, act, sign });
const RUN = w("Ran a command", "Running a command", "Run a command", "run");
const READ = w("Read a file", "Reading a file", "Read a file", "file");
const EDIT = w("Edited a file", "Editing a file", "Edit a file", "edit");
const WRITE = w("Wrote a file", "Writing a file", "Write a file", "edit");
const DELETE = w("Deleted a file", "Deleting a file", "Delete a file", "remove");
const SEARCH = w("Searched the folder", "Searching the folder", "Search the folder", "search");
const FETCH = w("Opened a page", "Opening a page", "Open a page", "open-outside");
const WEB = w("Searched the web", "Searching the web", "Search the web", "search");
const LIST = w("Listed a folder", "Listing a folder", "List a folder", "folder");
const TOOL = w("Looked up a tool", "Looking up a tool", "Look up a tool", "search");
const RECALL = w("Checked its memory", "Checking its memory", "Check its memory", "search");
const REMEMBER = w("Remembered something", "Remembering something", "Remember something", "tick");
const FORGET = w("Forgot something", "Forgetting something", "Forget something", "remove");
const IMAGE = w("Made an image", "Making an image", "Make an image", "picture");
const HELP = w("Asked a helper", "Asking a helper", "Ask a helper", "swarm");
const THINK = w("Thought about it", "Thinking", "Think about it", "plan");
const ANSWER = w("Wrote its answer", "Writing its answer", "Write its answer", "talk");
const PLAN = w("Updated the plan", "Updating the plan", "Update the plan", "plan");

// Keyed by the names agents really send, in lower case and without dashes or underscores.
const WORDS: Record<string, ToolWords> = {
  bash: RUN, shell: RUN, runshell: RUN, runcommand: RUN,
  read: READ, readfile: READ,
  edit: EDIT, multiedit: EDIT, editfile: EDIT, applypatch: EDIT,
  write: WRITE, writefile: WRITE, deletefile: DELETE,
  grep: SEARCH, glob: SEARCH, searchfiles: SEARCH,
  webfetch: FETCH, websearch: WEB,
  ls: LIST, listfiles: LIST, listdirectory: LIST, listdir: LIST,
  recallmemory: RECALL, rememberpreference: REMEMBER, forgetmemory: FORGET,
  generateimage: IMAGE, invokesubagent: HELP, spawnagent: HELP,
  thinking: THINK, writing: ANSWER, toolsearch: TOOL, todowrite: PLAN, updateplan: PLAN,
};

/** Plain words for a tool. One the kit does not know keeps its own name; an MCP tool is shown as "server: tool". */
export function toolWords(name: string): ToolWords {
  const known = WORDS[name.toLowerCase().replace(/[-_]/g, "")];
  if (known) return known;
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  const label = server ? `${server}: ${tool!.replaceAll("_", " ")}` : name;
  return { done: label, doing: label, act: label, sign: "run" };
}

type Counted = [verb: string, one: string, many: string];
const COUNTED = new Map<ToolWords, Counted>([
  [READ, ["read", "a file", "files"]],
  [EDIT, ["edited", "a file", "files"]],
  [WRITE, ["edited", "a file", "files"]],
  [DELETE, ["deleted", "a file", "files"]],
  [RUN, ["ran", "a command", "commands"]],
  [SEARCH, ["searched", "the folder", "times"]],
  [LIST, ["listed", "a folder", "folders"]],
  [FETCH, ["opened", "a page", "pages"]],
  [WEB, ["searched the web", "", "times"]],
  [TOOL, ["looked up", "a tool", "tools"]],
  [RECALL, ["checked its memory", "", "times"]],
  [REMEMBER, ["remembered", "a thing", "things"]],
  [FORGET, ["forgot", "a thing", "things"]],
]);
const OTHER: Counted = ["used", "another tool", "other tools"];
/** Reading one file three times is one file. */
const THINGS = new Set(["read", "edited", "deleted", "listed", "opened"]);

/** Many steps in one line: "Read 12 files, ran 3 commands". The kinds stand in the order they first came up. */
export function stepsInWords(steps: ReadonlyArray<{ id: string; name: string; detail?: string }>): string {
  const kinds = new Map<string, { words: Counted; seen: Set<string> }>();
  let planned = false;
  for (const step of steps) {
    const known = toolWords(step.name);
    if (known === PLAN) {
      planned = true;
      continue;
    }
    const words = COUNTED.get(known) ?? OTHER;
    const kind = kinds.get(words[0]) ?? { words, seen: new Set<string>() };
    kind.seen.add(THINGS.has(words[0]) && step.detail ? step.detail : step.id);
    kinds.set(words[0], kind);
  }
  const said = [...kinds.values()].map(({ words: [verb, one, many], seen }) => (seen.size === 1 ? `${verb} ${one}`.trim() : `${verb} ${seen.size} ${many}`));
  if (planned) said.push("updated the plan");
  const line = said.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
