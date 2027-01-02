#!/usr/bin/env node
// Builds the shadcn registry from src/: one item per component, lib file and block, plus "theme".
//   node scripts/build-registry.mjs [--namespace @dranz] [--base-url https://host/r] [--out folder]
// Items point at each other by namespace (@dranz/<name>) by default, per shadcn's official
// registry namespace spec. Pass --base-url only when generating URL-addressed dependencies.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readClassic, readTheme, splitStyles } from "./registry-css.mjs";
import { FOLDER, readItems } from "./registry-source.mjs";

export const DEFAULT_NAMESPACE = "@dranz";
export const DEFAULT_BASE_URL = "https://dranz.ai/r";
const THEME = "theme";
const pkgRoot = resolve(import.meta.dirname, "..");

/** What a file of each kind is, and which of the project's folders it goes into. */
const FILE = {
  ui: { type: "registry:ui", folder: "@ui" },
  lib: { type: "registry:lib", folder: "@lib" },
  block: { type: "registry:component", folder: "@components" },
};
const KIND_WORDS = { ui: "component", lib: "shared code", block: "block" };

const DESCRIPTIONS = {
  "account-panel": "Provider account panel: balance, plan usage meters, and key expiry on a dark glass card.",
  "agent-count": "Agent count stepper: choose how many agents work at once, from one to eight.",
  "agent-status": "Single-line agent status row with a state lamp and truncated target.",
  "agent-words": "Human-readable stopwatch, task status lines, and branch clash summaries for agents.",
  "app-shell": "App layout: a sidebar with threads and views, a header, and tabs on a phone. Its parts work on their own.",
  "access-matrix": "Permissions table: roles by permission, with an edit mode that shows what changed before you save.",
  "approval-chain": "Approval steps: who must approve, who has, and what is waiting, with approve and reject.",
  "approval-detail": "Turns a permission approval request into a structured diff or text summary a person can judge.",
  attachments: "Type definitions for message file and image attachments.",
  "audit-log": "Log table to search and filter. It draws only the rows on screen, and can show the state of a hash chain.",
  cn: "Class name merger combining clsx and tailwind-merge.",
  "companion-loop": "Hue transition hook and ResizeObserver/interval loop shared by companion lamp canvases.",
  "companion-portrait": "Hooded companion face on a wall of square lamps, with 18 moods and pointer tracking.",
  "companion-state": "Hook that smooths live agent events into steady companion moods.",
  "compliance-review": "Whole screen: where data goes, the policy with a command test, access, the audit log and an evidence export.",
  "connection-list": "Integrations list: connected services with their state, scopes, last sync, and what to do when one breaks.",
  "data-boundary": "Data flow diagram: how far each kind of data travels, and where it is stopped.",
  delegates: "Builds @-mention delegate presets from available providers and models.",
  diff: "Parses unified git diffs and computes structured line patches between two texts.",
  "evidence-export": "Export dialog: choose a period, a format and the records.",
  "faces-data": "18 companion mood states, pixel face matrices, and 3x5 numeral glyphs.",
  "fact-list": "Key-value fact rows: label, truncated value or path, and an optional action button.",
  "field-context": "React context linking form Field labels, hints, and errors to their input control.",
  "file-browser": "File browser: what changed, folder by folder, search by name, and a file to read in its place.",
  "file-tree": "Lists a folder from a flat list of paths, and finds files by the words in their path.",
  "file-links": "React context for turning inline file paths inside replies into clickable buttons.",
  "focus-return": "Tracks where focus came from before a menu or dialog opened so closing restores it.",
  format: "Cached English formatters for dates, clock times, durations, counts, and currency.",
  "hidden-text": "Escapes BiDi overrides, control characters, and invisible Unicode before showing security-sensitive text.",
  highlight: "Lowlight and highlight.js language bundle turning code into highlighted JSX.",
  highlighter: "Lazy loader for syntax highlighting so grammars load only when code appears.",
  "incident-room": "Whole screen: a timeline, the proposed fix, the approval, the run queue and the sources.",
  "incident-timeline": "Timeline: alerts, runs, handoffs, changes and approvals in the order they happened.",
  "kept-open": "React context preserving open/closed state of sections inside virtualized chat messages.",
  "lamp-type": "5-row pixel bitmap alphabet and word wrapper for companion pager text.",
  lamps: "Status lamp colors and deterministic pixel grain helpers for dark glass surfaces.",
  later: "Lazy module loader with SSR-safe hydration coordination for heavy optional features.",
  "memory-words": "Formatting helpers and types for memory notes, anchor drift, and note relations.",
  "model-catalog": "Groups, filters, and labels live provider models and effort options for ModelPicker.",
  models: "Model lookup, default selection, and maker family matching helpers.",
  pace: "Log-scaled token throughput calculator for agent activity charts.",
  page: "Scrolling page with one column, as wide as the messages in a message list, and its parts.",
  "page-header": "Page title bar: the title, one line on it, and its buttons.",
  "pixel-canvas": "4px pixel-grid canvas setup that reads active CSS theme colors at device pixel ratio.",
  "policy-table": "Rules table: policy rules in order, with a command test that marks the rule that decides.",
  "protocol-types": "Shared TypeScript protocol types extracted for standalone shadcn registry installs.",
  "provider-hues": "Brand color palettes for providers on light cards and dark companion glass.",
  providers: "Provider display labels, hostname parsing, and local vs. Venice endpoint checks.",
  recorder: "Browser microphone recorder hook that encodes 16 kHz WAV audio with live input levels.",
  regexp: "Escapes arbitrary strings for safe use inside regular expressions.",
  report: "Summarizes model report card leads, tie states, losses, and typical run durations.",
  "run-queue": "Job queue: running, held and waiting runs, with stop, cancel and run next.",
  shimmer: "Tailwind utility classes for reduced-motion-safe shimmering text while an agent works.",
  shortcut: "Platform detection and formatting converting Mac shortcut symbols for Windows and Linux.",
  "shortcut-keys": "React context and hook overriding how keyboard shortcuts render per operating system.",
  "signs-data": "16x16 pixel icon path definitions and animation frames for Sign.",
  "spend-and-usage": "Whole screen: spend by day, spend by provider or team against caps, a cap request and held runs.",
  "spend-panel": "Usage and cost panel: spend against caps by provider, model or team, and by day. Says when a price is unknown.",
  surfaces: "Shared Tailwind v4 surface, list, table, and focus-ring class constants.",
  threads: "Types and urgency sorting helpers for conversation lists and thread rails.",
  "tool-words": "Maps raw agent tool names into plain-English labels and icons.",
  urls: "Browser-consistent URL parser that classifies safe, relative, and cross-origin addresses.",
  "use-async-action": "Hook that guards async actions against double submits and captures error messages.",
  "use-both-refs": "Merges an internal ref and a forwarded consumer ref onto one DOM element.",
  "use-copy": "Clipboard copy hook with timed copied/failed status feedback.",
  "use-focus-heir": "Ref hook that moves focus to a fallback element when a focused control unmounts.",
  "use-hydrated": "SSR-safe hydration flag using useSyncExternalStore for clock and locale-dependent UI.",
  "use-now": "Hydration-safe ticking clock hook for live elapsed timers.",
  "use-pixel-canvas": "Hook keeping a pixel-grid canvas sized to its box and synced with theme or look changes.",
  "use-rail": "Hook managing foldable, draggable sidebar rail width, keyboard toggle, and persistence.",
  "use-thread-inbox": "Hook managing inbox state for threads: settle, reopen, pin, mark unread, auto-wake on activity, and browser persistence.",
  "watch-theme": "MutationObserver helper notifying canvas drawings when theme or look attributes change.",
  "ask-dock": "Approve or deny a tool call: the question an agent asks before it acts, with what it wants to do.",
  badge: "Label, tag or status pill.",
  button: "Button, icon button, or a link that looks like one with asChild.",
  card: "Card, panel or box with one border. Give it a title, a note or controls, or arrange its header, content and footer yourself.",
  "checkpoint-bar": "Undo and Git toolbar: go back to a saved point, commit, push, open a pull request.",
  "command-palette": "Command menu (⌘K): search and run anything.",
  composer: "Chat input, the box where a person writes to a model. Plain with one prop, or with a model, a folder, a mode, attachments, voice and slash commands.",
  dialog: "Modal window over the page, and ConfirmDialog, an \"are you sure?\" before something that matters.",
  field: "Form field: a label, control, hint and error tied together, with FormError and FormActions.",
  notice: "Alert, banner or callout inside the page, and EmptyState for a list with nothing in it.",
  "model-picker": "Model selector: the model in use as a button that opens a searchable list, or the list on its own.",
  "context-savings-strip": "Context usage line: what the last turn did not have to send again.",
  "activity-trace": "Activity chart: what an agent did over time, printed in small squares in its own colour.",
  terminal: "Terminal in the page, on xterm.js. It talks to whatever you connect it to.",
  "diff-view": "Code diff, line by line, with counts, line numbers and coloured code, for one file or several.",
  "dranz-mark": "The Dranz logo.",
  eyes: "Two pixel eyes that show the state of an agent.",
  figure: "Big number in pixel numerals, for a stat or a price.",
  "flight-check": "Setup checklist: what is ready, what is missing, and a button for each.",
  "handoff-dialog": "Dialog that hands the work to another model: who, what to do next, and what it gets, to check and edit.",
  "handoff-rule": "Divider in a chat that says one model handed the work to another.",
  input: "Text field, and Textarea, which grows with its text.",
  lamp: "Status dot: a small square light for running, waiting, fine or stopped.",
  "living-ground": "Animated background, quiet and in pixels.",
  mark: "The Cloaky logo.",
  markdown: "GitHub-style Markdown with coloured, copyable code. HTML in the text is never run.",
  "code-block": "Code snippet with colours and a copy button, and InlineCode for a value inside a sentence.",
  "copy-button": "Copy to clipboard button. It says in its own place whether that worked.",
  message: "Chat bubble: one message of a conversation, with its byline, steps, files and actions as separate parts.",
  "message-attachments": "The files of a message: images as pictures, everything else by name.",
  "message-list": "Chat history: a conversation that stays quick with thousands of messages and follows new text while the reader is at the end.",
  "may-window": "Permissions list, read-only: what an agent may do.",
  meter: "Progress bar or quota, in cells that can be counted.",
  "agent-step": "Tool call row: one thing an agent did, which opens to show what came back. Also for work it gave to another agent.",
  memory: "Saved notes and rules that models are given, with what needs a check kept apart.",
  "report-card": "Model comparison: how each model has done on your own work, as a card, a small bar or a grade.",
  companion: "Mascot of an agent in dark glass, open or folded to a pager. Its portrait and its pager also work alone.",
  picks: "Tabs, a segmented control or a toggle group: a few choices side by side, one of them taken.",
  "preset-card": "Card for a server or extension that opens to show its setup, and a grid for several.",
  "provider-icon": "Logos of AI providers: Claude, OpenAI, Gemini, Ollama and more, in one colour.",
  "select-menu": "Select or dropdown, instead of the browser's own <select>.",
  "settings-shell": "Settings page: categories as tabs or a side list, with search, groups and rows.",
  "shell-window": "List of commands and addresses in a dark window, each on one line with a copy button.",
  "command-line": "One command to copy, on one line.",
  text: "Truncate cuts long text at the end with an ellipsis. PathText cuts a path in the middle and keeps the file name.",
  sign: "Icons, 16 pixels, drawn in pixels. Some of them move.",
  "start-screen": "What an empty app or thread shows: a title, the next step, and first things to ask.",
  "status-hud": "Status bar: one line of facts, each of which opens to say more.",
  "delegation-tree": "Tree of agents: who handed work to whom, with cost and trouble added up on every branch.",
  "merge-stream": "Branches going into one, drawn in the colours of the agents that worked on them, with conflicts to resolve.",
  swarm: "Several agents on one job, a multi-agent view: what each does now, when it needs you, and what came of it.",
  resizable: "Split view with panes people can drag wider or narrower: side by side or stacked, foldable, by mouse, touch and keyboard, with sizes that are remembered.",
  thinking: "Live reasoning of a model: its topic with a shimmer, a clock and its words as they come, folded to one line when it is done.",
  switch: "Toggle, on or off, with its label.",
  "thread-switcher": "Chat list behind a button: search and open an older conversation.",
  "thread-inbox": "Inbox-style thread sidebar: shows only what needs you, is running, pinned or active, with a collapsed Settled shelf.",
  "thread-rail": "Sidebar of running chats: what each thread does, where, and one press to be there.",
  toaster: "Toast notifications: toast(\"Saved\") anywhere, on Sonner.",
};

const titleOf = (name) => name.replace(/(^|-)([a-z])/g, (_, dash, letter) => (dash ? " " : "") + letter.toUpperCase());

/** Returns file name -> JSON value for the whole registry. */
export function buildRegistry({ namespace = DEFAULT_NAMESPACE, baseUrl } = {}) {
  // A checkout on Windows may have CRLF. The registry is the same on every system.
  const lf = (text) => text.replaceAll("\r\n", "\n");
  const src = (name) => lf(readFileSync(join(pkgRoot, "src", name), "utf8"));
  const theme = readTheme(src("tokens.css"), src("theme.css"));
  const items = readItems(pkgRoot, theme);
  const styles = splitStyles(src("styles.css"), items, { themeName: THEME, renameTokens: theme.renameTokens });
  if (items.has(THEME)) throw new Error(`"${THEME}" is the theme item. Rename ${items.get(THEME).path}.`);

  styles.set(THEME, { ...theme.night, ...styles.get(THEME) });

  const refOf = baseUrl
    ? (name) => `${baseUrl.replace(/\/$/, "")}/${name}.json`
    : (name) => `${namespace.replace(/\/$/, "")}/${name}`;
  // A cascade layer per item keeps its rules in source order, whatever is installed before or after it.
  const layer = (name) => (styles.has(name) ? { [`@layer ${FOLDER}-${name}`]: styles.get(name) } : {});

  const entries = [
    {
      name: THEME,
      // Not "registry:theme": the CLI overwrites a project's existing variables for that type.
      type: "registry:item",
      title: "Theme",
      description: "Color tokens, Tailwind v4 theme variables, and shared rules used by every component. Adds only variables the project does not have.",
      cssVars: theme.cssVars,
      css: { ...layer(THEME), ...theme.css },
      docs: "Dranz colors were added to your stylesheet for the variable names it did not have. Existing values were kept. Dark mode is the .dark class.",
    },
  ];
  if (items.has("classic")) throw new Error(`"classic" is the second look. Rename ${items.get("classic").path}.`);
  entries.push({
    name: "classic",
    type: "registry:item",
    title: "Classic look",
    description: "A second look for every component: gentle corners, quieter lines and a warmer ground, by day and by night.",
    registryDependencies: [refOf(THEME)],
    css: readClassic(src("classic.css")),
    docs: 'Put data-look="classic" on <html>, or on any part of a page. Take it off to go back.',
  });
  for (const item of [...items.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const siblings = [...item.siblings].sort();
    if (item.kind !== "lib" || styles.has(item.name)) siblings.unshift(THEME);
    if (!DESCRIPTIONS[item.name]) console.warn(`No description for "${item.name}" in build-registry.mjs`);
    entries.push({
      name: item.name,
      type: `registry:${item.kind}`,
      title: titleOf(item.name),
      description: DESCRIPTIONS[item.name] ?? `${titleOf(item.name)} (${KIND_WORDS[item.kind]}) from dranz/ui.`,
      dependencies: [...item.npm].sort(),
      registryDependencies: siblings.map(refOf),
      files: [item, ...(item.extra ?? [])].map(({ path, file, content }) => ({
        path,
        type: FILE[item.kind].type,
        target: `${FILE[item.kind].folder}/${FOLDER}/${file}`,
        content: lf(content),
      })),
      ...(styles.has(item.name) ? { css: layer(item.name) } : {}),
    });
  }

  const files = new Map(entries.map((entry) => [`${entry.name}.json`, { $schema: "https://ui.shadcn.com/schema/registry-item.json", ...entry }]));
  const index = {
    $schema: "https://ui.shadcn.com/schema/registry.json",
    name: "dranz",
    homepage: "https://dranz.ai",
    items: entries.map(({ css, cssVars, docs, files: own = [], ...entry }) => ({ ...entry, files: own.map(({ content, ...file }) => file) })),
  };
  // registry.json is what the CLI's list and search read; index.json is the older name of the same file.
  return files.set("registry.json", index).set("index.json", index);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { namespace: { type: "string" }, "base-url": { type: "string" }, out: { type: "string" } },
  });
  const outDir = resolve(values.out ?? join(pkgRoot, "registry"));
  const files = buildRegistry({
    ...(values.namespace ? { namespace: values.namespace } : {}),
    ...(values["base-url"] ? { baseUrl: values["base-url"] } : {}),
  });
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const [name, value] of files) writeFileSync(join(outDir, name), `${JSON.stringify(value, null, 2)}\n`);
  console.log(`Generated shadcn registry: ${files.size - 2} items`);
}
