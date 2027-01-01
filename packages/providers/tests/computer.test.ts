import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectComputers, executeInComputer } from "../src/index.js";

const PATH = process.env.PATH;
const dirs: string[] = [];
afterEach(() => {
  process.env.PATH = PATH;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fakeTools(tools: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-bin-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(tools)) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  process.env.PATH = `${dir}${path.delimiter}${PATH}`;
}

describe.skipIf(process.platform === "win32")("computers", () => {
  it("does not hold up everything else while it looks for them", async () => {
    fakeTools({ docker: "sleep 0.6; echo 99.0" });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    const found = await detectComputers(os.tmpdir());
    clearInterval(timer);
    expect(found.find((c) => c.kind === "docker")).toMatchObject({ available: true, detail: expect.stringContaining("99.0") });
    expect(ticks).toBeGreaterThan(10);
  });

  it("offers the codespaces of this repository only, and not broken ones", async () => {
    const list = [
      { name: "one", displayName: "Mine", repository: "acme/app", state: "Available" },
      { name: "two", repository: "ACME/App", state: "Failed" },
      { name: "three", repository: "acme/other", state: "Available" },
    ];
    fakeTools({ docker: "exit 1", git: "echo git@github.com:acme/app.git", gh: `echo '${JSON.stringify(list)}'` });
    // Its own folder: a Git that lies in the project is never used.
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-project-"));
    dirs.push(project);
    const found = (await detectComputers(project)).filter((c) => c.kind === "codespace");
    expect(found.map((c) => [c.id, c.label, c.available])).toEqual([["one", "Mine", true], ["two", "two", false]]);
  });

  it("keeps characters whole when they arrive in two pieces", async () => {
    const run = await executeInComputer({ projectPath: os.tmpdir(), command: "printf '\\303'; sleep 0.2; printf '\\251'", timeoutMs: 5_000 });
    expect(run.stdout).toBe("é");
  });

  it("has Docker stop the container's own processes when a command is ended", async () => {
    fakeTools({ docker: 'if [ "$1" = info ]; then echo 1; else echo "$@"; fi' });
    const run = await executeInComputer({ computer: { kind: "docker" }, projectPath: "/tmp/x", command: "make", timeoutMs: 5_000 });
    expect(run.stdout).toContain("run --rm --init --cap-drop=ALL");
    expect(run.stdout).toContain("--network=none");
  });
});

describe("a sandboxed command that needs the internet", async () => {
  const { defaultComputerKind } = await import("../src/index.js");
  const kind = await defaultComputerKind();
  it.runIf(kind === "seatbelt" || kind === "bwrap")("says why it failed, and only then", async () => {
    const projectPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-net-")));
    dirs.push(projectPath);
    const run = (command: string, more = {}) => executeInComputer({ computer: { kind }, projectPath, command, ...more });
    const said = "The sandbox has no internet connection";
    expect((await run("curl -sS -m 5 https://registry.invalid/")).stderr).toContain(said);
    expect((await run("echo ENOTFOUND")).stderr).not.toContain(said);
    // In a Local only thread there is nothing to switch to.
    expect((await run("curl -sS -m 5 https://registry.invalid/", { noNetwork: true })).stderr).not.toContain(said);
  });
});
