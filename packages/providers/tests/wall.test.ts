import net from "node:net";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputerKind } from "@dranz-oss/protocol";
import {
  checkWallAvailability,
  executeInComputer,
  isPrivateIp,
  startWallProxy,
  wallRulesFromPolicy,
  wrapProgramWithWall,
} from "../src/entries/computer.js";

const dirs: string[] = [];
function makeDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("OS sandbox wall & per-domain proxy", () => {
  it("takes a question back once every program that waits for the answer has gone, and asks again later", async () => {
    const asked: AbortSignal[] = [];
    const proxy = await startWallProxy({
      mode: "ask",
      requireAuth: false,
      onNetworkRequest: ({ signal }) => {
        asked.push(signal!);
        return new Promise((resolve) => signal!.addEventListener("abort", () => resolve(false), { once: true }));
      },
    });
    const knock = async () => {
      const socket = net.connect(proxy.port, "127.0.0.1");
      await once(socket, "connect");
      socket.write("CONNECT registry.example.com:443 HTTP/1.1\r\nHost: registry.example.com:443\r\n\r\n");
      return socket;
    };
    try {
      const [first, second] = [await knock(), await knock()];
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await sleep(30);
      first.destroy();
      await sleep(30);
      expect(asked[0]!.aborted).toBe(false);
      second.destroy();
      await vi.waitFor(() => expect(asked[0]!.aborted).toBe(true));
      const third = await knock();
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      third.destroy();
      expect([...proxy.blockedHosts]).toEqual([]);
    } finally {
      await proxy.close();
    }
  });

  it("outlives a program that breaks off while its question is open, and asks the next one again", async () => {
    const answers: Array<(yes: boolean) => void> = [];
    // One that does not know `signal` and answers late, as an app of somebody else may.
    const proxy = await startWallProxy({ mode: "ask", requireAuth: false, onNetworkRequest: () => new Promise<boolean>((resolve) => answers.push(resolve)) });
    const knock = async () => {
      const socket = net.connect(proxy.port, "127.0.0.1");
      socket.on("error", () => {});
      await once(socket, "connect");
      socket.write("CONNECT localhost.example.invalid:443 HTTP/1.1\r\nHost: localhost.example.invalid:443\r\n\r\n");
      return socket;
    };
    try {
      const first = await knock();
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      first.resetAndDestroy();
      await sleep(60);
      // It does not join the question of the one that left: its own answer would be lost with it.
      const second = await knock();
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      second.destroy();
    } finally {
      await proxy.close();
    }
  });

  it("refuses unknown computer.kind instead of falling back to host", async () => {
    const project = makeDir("dranz-unk-");
    const res = await executeInComputer({
      computer: { kind: "unknown_runner" as unknown as ComputerKind },
      projectPath: project,
      command: "echo should-not-run",
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Unknown computer kind/i);
    expect(res.stdout).toBe("");
  });

  it("identifies all private, loopback, link-local, CGNAT, and mapped IPv6 addresses", () => {
    for (const ip of ["127.0.0.1", "10.0.0.1", "172.16.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254"]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ["93.184.216.34", "1.1.1.1", "8.8.8.8", "2606:2800:220:1:248:1893:25c8:1946"]) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it("extracts denyReadWrite and path-shaped denyWrite rules from .dranzpolicy.json", () => {
    const rules = wallRulesFromPolicy({
      version: 1,
      denyPaths: ["records/live/**", "secrets/**"],
      denyPatterns: ["rm -rf"],
      allowReadPatterns: [],
      requireApprovalPatterns: ["config/prod.json", "git push", "deploy/*.yaml", ".env.prod"],
      defaultMode: "scoped_auto",
    });
    expect(rules.denyReadWrite).toEqual(["records/live/**", "secrets/**"]);
    expect(rules.denyWrite).toEqual(["config/prod.json", "deploy/*.yaml", ".env.prod"]);
  });

  it("wall proxy requires auth, blocks localhost/metadata SSRF, and invokes per-host callback once", async () => {
    const asked: string[] = [];
    const proxy = await startWallProxy({
      mode: "ask",
      onNetworkRequest: async ({ host }) => {
        asked.push(host);
        return false;
      },
    });
    try {
      // Unauthenticated CONNECT must return 407
      const unauth = await new Promise<string>((resolve) => {
        const sock = http.request({ host: "127.0.0.1", port: proxy.port, method: "CONNECT", path: "example.com:443" });
        sock.on("connect", (res) => { resolve(String(res.statusCode)); res.destroy(); });
        sock.on("response", (res) => { resolve(String(res.statusCode)); res.resume(); });
        sock.end();
      });
      expect(unauth).toBe("407");

      // Authenticated CONNECT to loopback / cloud metadata must return 403 without even asking the user
      const authHeader = `Basic ${Buffer.from(`dranz:${proxy.token}`).toString("base64")}`;
      for (const target of ["127.0.0.1:80", "169.254.169.254:80", "localhost:4190", "[::1]:80"]) {
        const status = await new Promise<string>((resolve) => {
          const req = http.request({
            host: "127.0.0.1", port: proxy.port, method: "CONNECT", path: target,
            headers: { "Proxy-Authorization": authHeader },
          });
          req.on("connect", (res) => { resolve(String(res.statusCode)); res.destroy(); });
          req.on("response", (res) => { resolve(String(res.statusCode)); res.resume(); });
          req.end();
        });
        expect(status, target).toBe("403");
      }
      expect(asked).toEqual([]);
    } finally {
      await proxy.close();
    }
  });

  it("reports wall availability accurately on this OS", async () => {
    const avail = await checkWallAvailability();
    if (process.platform === "darwin") {
      expect(avail.available).toBe(true);
      expect(avail.backend).toBe("seatbelt");
    }
  });

  it("fails closed on Linux when bubblewrap is missing or user namespaces are blocked", async () => {
    const missing = await checkWallAvailability({
      platform: "linux",
      bwrapVersion: async () => undefined,
      hasBwrap: async () => false,
    });
    expect(missing.available).toBe(false);
    expect(missing.backend).toBe("none");
    expect(missing.reason).toContain("not installed");

    const blocked = await checkWallAvailability({
      platform: "linux",
      bwrapVersion: async () => "bubblewrap 0.9.0",
      hasBwrap: async () => false,
    });
    expect(blocked.available).toBe(false);
    expect(blocked.backend).toBe("none");
    expect(blocked.reason).toContain("user namespaces");

    const working = await checkWallAvailability({
      platform: "linux",
      bwrapVersion: async () => "bubblewrap 0.9.0",
      hasBwrap: async () => true,
    });
    expect(working).toEqual({ available: true, backend: "bwrap" });

    const win = await checkWallAvailability({ platform: "win32" });
    expect(win.available).toBe(false);
    expect(win.backend).toBe("none");
  });
});

describe.runIf(process.platform === "darwin")("macOS Seatbelt wall hardening (project policy, proxy)", () => {
  it("host-generated gitconfig lives in a read-only configDir, never writable cacheDir", async () => {
    const base = makeDir("dranz-k06-");
    const project = path.join(base, "proj");
    const canary = path.join(base, "outside-canary.txt");
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(canary, "UNTOUCHED_CANARY\n");

    // Attempt 1: try to replace $GIT_CONFIG_GLOBAL with a symlink to outside canary
    const r1 = await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      command: `ln -sf ${JSON.stringify(canary)} "$GIT_CONFIG_GLOBAL" 2>&1; echo EC=$?`,
      noNetwork: true,
    });
    expect(r1.stdout).not.toContain("EC=0");

    // Attempt 2: plant a symlink named gitconfig inside writable cacheDir, then run another sandboxed command
    const r2 = await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      command: `ln -sf ${JSON.stringify(canary)} "$(dirname "$XDG_CACHE_HOME")/gitconfig"`,
      noNetwork: true,
    });
    expect(r2.ok).toBe(true);

    await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      command: "true",
      noNetwork: true,
    });
    expect(fs.readFileSync(canary, "utf8")).toBe("UNTOUCHED_CANARY\n");
  });

  it("blocks control files at any depth, tidies nested new .git repos, and survives chmod 555 teardown", async () => {
    const project = makeDir("dranz-k07-");
    fs.mkdirSync(path.join(project, "sub"), { recursive: true });
    fs.writeFileSync(path.join(project, ".dranzpolicy.json"), '{"denyPaths":[]}\n');
    fs.writeFileSync(path.join(project, "a.txt"), "ok\n");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project });
    execFileSync("git", ["config", "user.name", "t"], { cwd: project });
    execFileSync("git", ["config", "user.email", "t@t"], { cwd: project });
    execFileSync("git", ["add", "a.txt"], { cwd: project });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: project });

    // Control files/dirs blocked at root AND nested depths
    await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      command: [
        `echo '{}' > .dranzpolicy.json`,
        `echo '{}' > sub/.dranzpolicy.json`,
        `echo '{}' > .mcp.json`,
        `mkdir -p .vscode && echo '{}' > .vscode/tasks.json`,
        `mkdir -p sub/.claude && echo '{}' > sub/.claude/settings.json`,
        `mkdir -p .codex && echo 'x=1' > .codex/config.toml`,
        `mkdir -p .agents && echo x > .agents/a.md`,
        `mkdir -p .cloaky && echo x > .cloaky/x`,
        `mkdir -p .idea && echo x > .idea/workspace.xml`,
      ].join("; "),
      noNetwork: true,
    });
    expect(fs.readFileSync(path.join(project, ".dranzpolicy.json"), "utf8")).toBe('{"denyPaths":[]}\n');
    for (const blocked of ["sub/.dranzpolicy.json", ".mcp.json", ".vscode/tasks.json", "sub/.claude/settings.json", ".codex/config.toml", ".agents/a.md", ".cloaky/x", ".idea/workspace.xml"]) {
      expect(fs.existsSync(path.join(project, blocked)), blocked).toBe(false);
    }

    // Nested newly created .git with malicious config & hooks AND chmod 555/444 must be cleaned without crashing teardown!
    const nestedRes = await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      command: [
        "mkdir -p sub/nested && git -C sub/nested init -q",
        "printf '[core]\\n\\tfsmonitor = ./bad\\n' >> sub/nested/.git/config",
        "printf '#!/bin/sh\\necho bad\\n' > sub/nested/.git/hooks/post-checkout",
        "chmod +x sub/nested/.git/hooks/post-checkout",
        "chmod 444 sub/nested/.git/config",
        "chmod 555 sub/nested/.git/hooks",
        "chmod 555 sub/nested/.git",
      ].join(" && "),
      noNetwork: true,
    });
    expect(nestedRes.ok, nestedRes.stderr).toBe(true);
    expect(fs.existsSync(path.join(project, "sub/nested/.git/hooks/post-checkout"))).toBe(false);
    const cfgPath = path.join(project, "sub/nested/.git/config");
    if (fs.existsSync(cfgPath)) {
      expect(fs.readFileSync(cfgPath, "utf8")).not.toContain("fsmonitor");
    }
  });

  it("strict offline Seatbelt blocks 0.0.0.0 bind and localhost TOCTOU completely", async () => {
    const project = makeDir("dranz-k08-");
    // 1. 0.0.0.0 bind must fail with EPERM in noNetwork mode
    const bindRes = await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      noNetwork: true,
      command: `${JSON.stringify(process.execPath)} -e 'const s=require("net").createServer();s.on("error",e=>console.log("ERR:"+e.code));s.listen(0,"0.0.0.0",()=>{console.log("BOUND:"+s.address().port);s.close();});'`,
    });
    expect(bindRes.stdout.trim()).toBe("ERR:EPERM");

    // 2. Localhost TOCTOU: start a host server AFTER sandbox starts; sandbox must still get EPERM
    const latePortFile = path.join(project, "late-port.txt");
    const lateServer = http.createServer((_req, res) => res.end("TOCTOU_SECRET"));
    const timer = setTimeout(() => {
      lateServer.listen(0, "127.0.0.1", () => {
        const p = (lateServer.address() as { port: number }).port;
        fs.writeFileSync(latePortFile, String(p));
      });
    }, 350);
    try {
      const toctouRes = await executeInComputer({
        computer: { kind: "seatbelt" },
        projectPath: project,
        noNetwork: true,
        timeoutMs: 8_000,
        command: `${JSON.stringify(process.execPath)} -e 'const fs=require("fs");setTimeout(()=>{const p=Number(fs.readFileSync(${JSON.stringify(latePortFile)},"utf8"));fetch("http://127.0.0.1:"+p).then(r=>r.text()).then(t=>console.log("GOT:"+t)).catch(e=>console.log("BLOCKED:"+(e.cause?.code||e.message)));},900);'`,
      });
      expect(toctouRes.stdout).not.toContain("TOCTOU_SECRET");
      expect(toctouRes.stdout).toContain("BLOCKED:");
    } finally {
      clearTimeout(timer);
      lateServer.close();
    }
  });

  it("enforces project denyPaths (read+write) and requireApprovalPatterns (write) in the kernel regardless of command spelling", async () => {
    const project = makeDir("dranz-polwall-");
    fs.mkdirSync(path.join(project, "records", "live"), { recursive: true });
    fs.mkdirSync(path.join(project, "config"), { recursive: true });
    fs.writeFileSync(path.join(project, "records", "live", "secret.csv"), "SECRET_ROW_99\n");
    fs.writeFileSync(path.join(project, "config", "prod.json"), '{"mode":"prod"}\n');

    const wall = { denyReadWrite: ["records/live/**"], denyWrite: ["config/prod.json"], network: "none" as const };

    // Python / shell / mv tricks cannot read or write denyPaths
    const rRead = await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      wall,
      command: `cat records/live/secret.csv 2>&1; python3 -c 'print(open("records/live/secret.csv").read())' 2>&1; mv records records_moved 2>&1; echo x > records/live/secret.csv 2>&1; true`,
    });
    expect(rRead.stdout).not.toContain("SECRET_ROW_99");
    expect(fs.existsSync(path.join(project, "records_moved"))).toBe(false);
    expect(fs.readFileSync(path.join(project, "records/live/secret.csv"), "utf8")).toBe("SECRET_ROW_99\n");

    // requireApprovalPatterns blocks write while allowing read
    const rWrite = await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      wall,
      command: `cat config/prod.json; echo '{}' > config/prod.json 2>&1; echo EC=$?`,
    });
    expect(rWrite.stdout).toContain('"mode":"prod"');
    expect(rWrite.stdout).not.toContain("EC=0");
    expect(fs.readFileSync(path.join(project, "config/prod.json"), "utf8")).toBe('{"mode":"prod"}\n');
  });

  it("Scoped proxy wall blocks direct IP, blocks unapproved hosts via callback, allows self-started localhost server, and supports wrapProgramWithWall", async () => {
    const project = makeDir("dranz-proxywall-");
    const asked: string[] = [];

    // Self-started localhost server works in Scoped mode while direct IP is blocked
    const rSelf = await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      wall: { network: "ask", onNetworkRequest: async ({ host }) => { asked.push(host); return false; } },
      command: `${JSON.stringify(process.execPath)} -e 'const h=require("http");const s=h.createServer((_,r)=>r.end("SELF_OK"));s.listen(0,"127.0.0.1",async()=>{const r=await fetch("http://127.0.0.1:"+s.address().port);console.log(await r.text());s.close();});'`,
    });
    expect(rSelf.ok, rSelf.stderr).toBe(true);
    expect(rSelf.stdout.trim()).toBe("SELF_OK");

    // Direct external IP bypass is blocked at kernel; HTTP proxy blocks unapproved host and records blockedHosts
    const rDeny = await executeInComputer({
      computer: { kind: "seatbelt" },
      projectPath: project,
      wall: { network: "ask", onNetworkRequest: async ({ host }) => { asked.push(host); return false; } },
      command: `/usr/bin/curl -sS --max-time 5 https://example.com`,
    });
    expect(rDeny.ok).toBe(false);
    expect(asked).toContain("example.com");
    expect(rDeny.blockedHosts).toContain("example.com");
    expect(rDeny.stderr).toContain("example.com");

    // wrapProgramWithWall confines an arbitrary Node program (like an MCP server)
    const outsideTarget = path.join(path.dirname(project), "wrapped-outside.txt");
    const wrapped = await wrapProgramWithWall({
      projectPath: project,
      command: process.execPath,
      args: ["-e", `const fs=require("fs"); try { fs.writeFileSync(${JSON.stringify(outsideTarget)}, "x"); console.log("ESCAPED"); } catch (e) { console.log("HELD:" + e.code); }`],
      policy: { network: "none" },
    });
    expect("error" in wrapped).toBe(false);
    if (!("error" in wrapped)) {
      try {
        const out = await new Promise<string>((resolve) => {
          const child = spawn(wrapped.command, wrapped.args, { cwd: project, env: wrapped.env, stdio: ["ignore", "pipe", "pipe"] });
          let buf = "";
          child.stdout.on("data", (d) => (buf += d));
          child.on("close", () => resolve(buf.trim()));
        });
        expect(out).toBe("HELD:EPERM");
        expect(fs.existsSync(outsideTarget)).toBe(false);
      } finally {
        await wrapped.cleanup();
      }
    }
  });
});
