import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { agentOwnDirsForProject, encodeAgentProjectSlug, evaluatePermission, type EvaluatePermissionInput } from "@dranz-oss/handoff";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-own-dirs-"));
const root = path.join(base, "my-app");
fs.mkdirSync(path.join(root, "src"), { recursive: true });
const realRoot = fs.realpathSync(root);
const otherRoot = path.join(base, "other-app");
fs.mkdirSync(otherRoot, { recursive: true });

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function evalCall(over: Partial<EvaluatePermissionInput>) {
  return evaluatePermission({
    mode: "scoped_auto",
    wallEnforced: true, // Claude Code brings its own sandbox.
    privacyTier: "team_subscriptions",
    targetProvider: "claude",
    projectPath: realRoot,
    branch: "main",
    toolName: "Write",
    shell: "posix", // Claude's Bash, which is Git Bash on Windows.
    grants: [],
    repoPolicy: null,
    ...over,
  });
}

describe("Part 5B: agent own project memory & temp directories in Auto in a sandbox", () => {
  const slug = encodeAgentProjectSlug(realRoot);
  const otherSlug = encodeAgentProjectSlug(fs.realpathSync(otherRoot));
  const claudeMemoryDir = path.join(os.homedir(), ".claude", "projects", slug, "memory");
  const claudeOtherMemoryDir = path.join(os.homedir(), ".claude", "projects", otherSlug, "memory");
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : undefined;
  const claudeTmpDir = path.join(os.tmpdir(), uid ? `claude-${uid}` : "claude", slug);

  it("allows Claude in Auto to read/write its own project memory and project temp folder without stopping to ask", () => {
    expect(agentOwnDirsForProject(realRoot, "claude").length).toBeGreaterThanOrEqual(2);
    expect(evalCall({ toolName: "Read", targetPath: path.join(claudeMemoryDir, "MEMORY.md") }).decision).toBe("allow");
    expect(evalCall({ toolName: "Write", targetPath: path.join(claudeMemoryDir, "MEMORY.md") }).decision).toBe("allow");
    expect(evalCall({ toolName: "Edit", targetPath: path.join(claudeMemoryDir, "project_notes.md") }).decision).toBe("allow");
    expect(evalCall({ toolName: "Write", targetPath: path.join(claudeTmpDir, "scratch.txt") }).decision).toBe("allow");
    expect(evalCall({ toolName: "Bash", command: `cat "${path.join(claudeMemoryDir, "MEMORY.md")}"` }).decision).toBe("allow");
  });

  it("still asks for writes outside the checkout in Ask first, and in Auto without a sandbox", () => {
    expect(evalCall({ mode: "ask", toolName: "Write", targetPath: path.join(claudeMemoryDir, "MEMORY.md") }).decision).toBe("ask");
    expect(evalCall({ wallEnforced: false, toolName: "Write", targetPath: path.join(claudeMemoryDir, "MEMORY.md") }).decision).toBe("ask");
    // A repo policy capping defaultMode to ask must still ask even when thread requests full_auto.
    expect(
      evalCall({
        mode: "full_auto",
        toolName: "Write",
        targetPath: path.join(claudeMemoryDir, "MEMORY.md"),
        repoPolicy: { defaultMode: "ask", denyPatterns: [], denyPaths: [], allowReadPatterns: [], requireApprovalPatterns: [] },
      }).decision,
    ).toBe("ask");
  });

  it("never weakens security: still asks for ~/.claude settings, other projects' memory, generic /tmp, sensitive files, destructive cmds, or cross-provider access", () => {
    const mustAsk: Array<[string, Partial<EvaluatePermissionInput>]> = [
      ["claude settings.json", { toolName: "Write", targetPath: path.join(os.homedir(), ".claude", "settings.json") }],
      ["claude credentials", { toolName: "Read", targetPath: path.join(os.homedir(), ".claude", ".credentials.json") }],
      ["claude global CLAUDE.md", { toolName: "Write", targetPath: path.join(os.homedir(), ".claude", "CLAUDE.md") }],
      ["other project's memory", { toolName: "Write", targetPath: path.join(claudeOtherMemoryDir, "MEMORY.md") }],
      ["parent traversal out of memory", { toolName: "Write", targetPath: path.join(claudeMemoryDir, "..", "settings.json") }],
      ["generic /tmp file", { toolName: "Write", targetPath: path.join(os.tmpdir(), "unrelated.txt") }],
      ["sensitive .env inside memory", { toolName: "Write", targetPath: path.join(claudeMemoryDir, ".env") }],
      ["sensitive key inside memory", { toolName: "Read", targetPath: path.join(claudeMemoryDir, "server.pem") }],
      ["destructive rm -rf on memory", { toolName: "Bash", command: `rm -rf ${claudeMemoryDir}`, wallEnforced: false }],
      ["codex accessing claude memory", { targetProvider: "codex", toolName: "Write", targetPath: path.join(claudeMemoryDir, "MEMORY.md") }],
    ];
    for (const [label, call] of mustAsk) {
      expect(evalCall(call).decision, label).toBe("ask");
    }
  });

  it("blocks a symlink inside the agent's project temp dir that escapes to an outside file", () => {
    const outsideSecret = path.join(base, "outside.txt");
    fs.writeFileSync(outsideSecret, "nope\n");
    fs.mkdirSync(claudeTmpDir, { recursive: true });
    const escapeLink = path.join(claudeTmpDir, "escape.txt");
    try {
      fs.symlinkSync(outsideSecret, escapeLink);
      expect(evalCall({ toolName: "Read", targetPath: escapeLink }).decision).toBe("ask");
      expect(evalCall({ toolName: "Write", targetPath: escapeLink }).decision).toBe("ask");
      // A command that follows it runs in the sandbox, and asks where there is none.
      for (const command of [`cd "${claudeTmpDir}" && cat escape.txt`, `cp -rL "${claudeTmpDir}" "${path.join(realRoot, "copied")}"`, `tar -chf "${path.join(realRoot, "out.tar")}" "${claudeTmpDir}"`]) {
        expect(evalCall({ toolName: "Bash", command, wallEnforced: false }).decision, command).toBe("ask");
      }
    } finally {
      fs.rmSync(claudeTmpDir, { recursive: true, force: true });
    }
  });

  it("blocks cd <agentOwnDir> && <escape> and recursive secret search inside agentOwnDirs", () => {
    fs.mkdirSync(claudeTmpDir, { recursive: true });
    fs.writeFileSync(path.join(claudeTmpDir, ".env"), "API_KEY=fake-secret-123\n");
    try {
      for (const command of [
        `cd "${claudeTmpDir}" && cat /etc/passwd`,
        `cd "${claudeTmpDir}" && echo hacked >> ~/.zshrc`,
        `cd "${claudeTmpDir}" && cat ../"${otherSlug}"/notes.txt`,
        `cd "${claudeTmpDir}" && cat ../unrelated.txt`,
        `grep -r API_KEY "${claudeTmpDir}"`,
        `rg --hidden API_KEY "${claudeTmpDir}"`,
      ]) {
        expect(evalCall({ toolName: "Bash", command, wallEnforced: command.includes("API_KEY") }).decision, command).toBe("ask");
      }
      // Benign work inside agentOwnDir after cd still works in Auto in a sandbox.
      fs.writeFileSync(path.join(claudeTmpDir, "notes.md"), "hello\n");
      expect(evalCall({ toolName: "Bash", command: `cd "${claudeTmpDir}" && cat notes.md`, wallEnforced: true }).decision).toBe("allow");
    } finally {
      fs.rmSync(claudeTmpDir, { recursive: true, force: true });
    }
  });
});
