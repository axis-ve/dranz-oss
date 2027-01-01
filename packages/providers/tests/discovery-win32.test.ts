import { describe, expect, it } from "vitest";
import { pathCandidates } from "../src/discovery.js";

describe("pathCandidates cross-platform discovery", () => {
  it("expands Windows extensions and global bin dirs on win32", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: "C:\\Tools\\bin;C:\\Custom\\cli",
      APPDATA: "C:\\Users\\alice\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
      USERPROFILE: "C:\\Users\\alice",
    };

    const candidates = pathCandidates("codex", env, "win32");

    expect(candidates.slice(0, 8)).toEqual([
      "C:\\Tools\\bin\\codex.exe",
      "C:\\Tools\\bin\\codex.cmd",
      "C:\\Tools\\bin\\codex.bat",
      "C:\\Tools\\bin\\codex",
      "C:\\Custom\\cli\\codex.exe",
      "C:\\Custom\\cli\\codex.cmd",
      "C:\\Custom\\cli\\codex.bat",
      "C:\\Custom\\cli\\codex",
    ]);

    expect(candidates).toContain("C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd");
    expect(candidates).toContain("C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.exe");
    expect(candidates).toContain("C:\\Users\\alice\\AppData\\Local\\pnpm\\codex.cmd");
    expect(candidates).toContain("C:\\Users\\alice\\.local\\bin\\codex.exe");
    expect(candidates).toContain("C:\\Users\\alice\\.cargo\\bin\\codex.exe");
  });

  it("handles lowercase Path env key and deduplicates Windows directories", () => {
    const env: NodeJS.ProcessEnv = {
      Path: "C:\\Users\\alice\\AppData\\Roaming\\npm;C:\\Users\\alice\\AppData\\Roaming\\npm\\",
      APPDATA: "C:\\Users\\alice\\AppData\\Roaming",
    };

    const candidates = pathCandidates("claude", env, "win32");
    expect(candidates).toEqual([
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.exe",
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.cmd",
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.bat",
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\claude",
    ]);
  });

  it("returns plain binary names on darwin", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: "/opt/homebrew/bin:relative/dir:/usr/local/bin",
      APPDATA: "C:\\Ignored\\AppData",
      LOCALAPPDATA: "C:\\Ignored\\LocalAppData",
    };

    const candidates = pathCandidates("codex", env, "darwin");
    expect(candidates).toEqual(["/opt/homebrew/bin/codex", "/usr/local/bin/codex"]);
  });
});
