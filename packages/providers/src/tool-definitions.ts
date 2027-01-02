/** A tool as OpenAI-style servers want it described. */
export interface OpenAiToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

const fnTool = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required?: string[],
): OpenAiToolDefinition => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, ...(required ? { required } : {}) } },
});

/** File, search and shell tools for models that have no agent of their own. */
export const LOCAL_CODING_TOOLS: OpenAiToolDefinition[] = [
  fnTool(
    "read_file",
    "Read a UTF-8 text file inside the project checkout (capped at 400 lines / 32 KB).",
    {
      path: { type: "string", description: "Relative or absolute path to file." },
      startLine: { type: "integer", description: "1-indexed start line (optional)." },
      endLine: { type: "integer", description: "1-indexed end line inclusive (optional)." },
    },
    ["path"],
  ),
  fnTool("list_files", "List files recursively inside the project checkout (skips .git, node_modules, dist; max 250 entries).", {
    path: { type: "string", description: "Subdirectory relative to project root (optional)." },
    maxDepth: { type: "integer", description: "Maximum recursion depth (default 4)." },
  }),
  fnTool(
    "search_files",
    "Search UTF-8 text files inside the project checkout for a literal or regex query (skips sensitive files). `truncated` means there are more matches, and `skippedFiles` is how many files were too large to look in.",
    {
      query: { type: "string", description: "Search text or regular expression." },
      regex: { type: "boolean", description: "Treat query as a regex (default false)." },
      maxResults: { type: "integer", description: "Maximum matching lines (default 40, max 60)." },
    },
    ["query"],
  ),
  fnTool(
    "edit_file",
    "Replace one exact unique snippet in a file and return a compact unified diff.",
    {
      path: { type: "string", description: "File path relative to project root." },
      target: { type: "string", description: "Exact existing snippet to replace (must occur once)." },
      replacement: { type: "string", description: "New replacement snippet." },
    },
    ["path", "target", "replacement"],
  ),
  fnTool("write_file", "Write a file inside the project checkout (creating parent directories as needed).", {
    path: { type: "string", description: "File path relative to project root." },
    content: { type: "string", description: "Full UTF-8 file content." },
  }, ["path", "content"]),
  fnTool("run_shell", process.platform === "win32"
    ? "Execute a single-line command in the project root with bounded timeout and output cap. cmd.exe reads it, or sh in a container or codespace. Join steps with &&."
    : "Execute a shell command in the project root with bounded timeout and output cap.", {
    command: { type: "string", description: "Shell command string to execute." },
    timeoutMs: { type: "integer", description: "Timeout in ms (default 30000, max 120000)." },
    network: { type: "boolean", description: "Commands have no internet. Set this to true for one that needs it, such as npm install or git push: the person is then asked." },
  }, ["command"]),
];
