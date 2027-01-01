import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { buildSeatbeltProfile, executeInComputer } from "../src/index.js";

/** `sample` reads another program's memory, as a debugger does. */
it.skipIf(process.platform !== "darwin")("keeps a sandboxed command out of the memory of the app that started it", async () => {
  const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-sb-debug-"));
  try {
    const look = `/usr/bin/sample ${process.pid} 1 1 -file /dev/stdout 2>&1`;
    expect(execFileSync("/bin/sh", ["-c", look], { encoding: "utf8" })).toContain("Analysis of sampling");
    const inside = await executeInComputer({ computer: { kind: "seatbelt" }, projectPath, command: look, timeoutMs: 15_000 });
    expect(inside.stdout).toContain("cannot examine process");
    // A moment, so the copy of the shell has become `sleep` before it is looked at.
    const own = `sleep 5 & sleep 0.3; /usr/bin/sample $! 1 1 -file /dev/stdout 2>&1`;
    const itsOwn = await executeInComputer({ computer: { kind: "seatbelt" }, projectPath, command: own, timeoutMs: 15_000 });
    expect(itsOwn.stdout).toContain("Sampling completed");
  } finally {
    fs.rmSync(projectPath, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "darwin")("keeps a sandboxed command out of any browser's storage, also one it has no name for", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-sb-home-")));
  const support = path.join(home, "Library", "Application Support");
  const project = path.join(support, "Some app", "project");
  const put = (file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "made-up-secret");
    return file;
  };
  const secret = [
    "New browser/Default/Local Storage/leveldb/000003.log",
    "New browser/Profile 1/History",
    "New browser/Profile 1/History-journal",
    "New browser/Default/Network/Cookies",
    "Some app/Local Storage/leveldb/1.ldb",
    "Other fox/Profiles/a.default/storage/default/http+++127.0.0.1/ls/data.sqlite",
    "Other fox/Profiles/a.default/places.sqlite",
  ].map((name) => put(path.join(support, name)));
  const outsideProjectInHome = put(path.join(support, "Some app", "settings.json"));
  const insideProject = put(path.join(project, "src", "History", "a.ts"));
  try {
    const profile = buildSeatbeltProfile(project, path.join(home, "tmp"), home)!;
    const read = (file: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/cat", file], { encoding: "utf8" }).stdout;
    expect(secret.filter((file) => read(file) !== "")).toEqual([]);
    expect(read(secret[0]!.replace("Local Storage", "local storage"))).toBe("");
    // Home is denied by default, so unrelated app data outside the project is blocked while project files stay readable.
    expect(read(outsideProjectInHome)).toBe("");
    expect(read(insideProject)).toBe("made-up-secret");

    // Even if $HOME itself is opened as the project, browser storage stays denied.
    const homeProjectProfile = buildSeatbeltProfile(home, path.join(home, "tmp"), home)!;
    const readFromHomeProject = (file: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", homeProjectProfile, "/bin/cat", file], { encoding: "utf8" }).stdout;
    expect(secret.filter((file) => readFromHomeProject(file) !== "")).toEqual([]);
    expect(readFromHomeProject(secret[0]!.replace("Local Storage", "local storage"))).toBe("");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
