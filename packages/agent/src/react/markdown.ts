import type { AgentMessage } from "../shared.js";

const flatHeading = (raw: string) => raw.replace(/[\r\n]+/g, " ").replace(/^#+\s*/, "").trim();

/** Its first words, which is also how the list of threads calls it. */
const titleOf = (messages: AgentMessage[]) => flatHeading(messages.find((m) => m.role === "user")?.text.split("\n")[0]!.slice(0, 80) ?? "Conversation") || "Conversation";

/** Wraps an inline code string in a backtick fence longer than any run inside it and flattens newlines. */
function inlineCode(raw: string): string {
  const flat = raw.replace(/\r?\n/g, " ");
  let maxRun = 0;
  for (const m of flat.matchAll(/`+/g)) if (m[0].length > maxRun) maxRun = m[0].length;
  const fence = "`".repeat(maxRun + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `${fence}${pad}${flat}${pad}${fence}`;
}

/** Formats every line of an error string as a Markdown blockquote. */
function quoteError(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/** A conversation as a Markdown file: who said what, and what was done in between. */
export function threadMarkdown(messages: AgentMessage[]): string {
  const blocks = messages.map((m) => {
    const steps = (m.steps ?? [])
      .map((s) => `- ${flatHeading(s.name)}${s.detail ? ` ${inlineCode(s.detail)}` : ""}${s.status === "completed" ? "" : ` (${s.status})`}`)
      .join("\n");
    const who = m.role === "user" ? "You" : flatHeading(m.modelLabel ?? m.model ?? "Agent") || "Agent";
    return [`## ${who}`, steps, m.text.trim(), m.error ? quoteError(m.error) : ""].filter(Boolean).join("\n\n");
  });
  return `# ${titleOf(messages)}\n\n${blocks.join("\n\n")}\n`;
}

export function downloadMarkdown(messages: AgentMessage[]): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([threadMarkdown(messages)], { type: "text/markdown" }));
  link.download = `${titleOf(messages).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "conversation"}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
