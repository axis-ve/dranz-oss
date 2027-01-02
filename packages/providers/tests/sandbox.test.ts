import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBwrapArgs, buildSeatbeltProfile, defaultComputerKind, executeInComputer, keepPrivate } from "../src/index.js";
import { withoutSecrets } from "../src/sandbox-env.js";
import { createSliceWorktree } from "../src/swarm-worktree.js";
import { buildClaudeSandboxSettings, buildCodexPermissionsConfig } from "../src/wall.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" }).toString();
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The sandbox of this system. Windows has none, and neither has Linux without bubblewrap.
const kind = await defaultComputerKind();
const mac = kind === "seatbelt";
const sandboxed = mac || kind === "bwrap";
/** On Linux the sandbox has a /tmp of its own, so a made-up home folder has to lie somewhere else to be seen in it. */
const TEMP = mac ? os.tmpdir() : "/var/tmp";

describe("what a sandboxed command is told", () => {
  it("leaves out keys by name and by value, and keeps the rest", () => {
    const kept = { PATH: "/usr/bin", PWD: "/x", LANG: "en", JAVA_HOME: "/j", MAX_TOKENS: "5", KEYBOARD: "us", TERM_SESSION_ID: "w0" };
    const dropped = {
      VENICE_API_KEY: "a", ANTHROPIC_API_KEY: "a", OPENAI_KEY: "a", GITHUB_TOKEN: "a", NPM_TOKEN: "a", AWS_SECRET_ACCESS_KEY: "a", DB_PASSWORD: "a",
      SSH_AUTH_SOCK: "/s", CLOAKY_BASE_PASSWORD: "a", CLOAKY_BASE_DATA_DIR: "/d", DATABASE_URL: "postgres://u:Tr0ub4dor@h/d", PLAIN: `ghp_${"a1B2".repeat(9)}`,
    };
    expect(withoutSecrets({ ...kept, ...dropped })).toEqual(kept);
  });
});

describe("the folder an app keeps its own data in", () => {
  it("is kept from commands, Claude Code and Codex, wherever a person puts it", () => {
    const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-own-")));
    const data = path.join(project, "..", `chosen-${path.basename(project)}`);
    try {
      const looks = () => [
        JSON.stringify(buildClaudeSandboxSettings({ projectPath: project, mode: "scoped_auto" })),
        JSON.stringify(buildCodexPermissionsConfig({ projectPath: project, mode: "scoped_auto" })),
        buildSeatbeltProfile(project, os.tmpdir()) ?? "",
      ].map((text) => text.includes(path.basename(data)));
      expect(looks()).toEqual([false, false, false]);
      keepPrivate(data);
      expect(looks()).toEqual([true, true, true]);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});

describe("the Linux sandbox's arguments", () => {
  it("shares no processes, terminal or network, and keeps what Git runs read-only", () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-bw-"));
    try {
      git(project, "init", "-q");
      const args = buildBwrapArgs(project, "true").join(" ");
      for (const part of ["--unshare-pid", "--unshare-ipc", "--unshare-net", "--new-session", "--cap-drop ALL"]) expect(args).toContain(part);
      const config = path.join(fs.realpathSync.native(project), ".git", "config");
      expect(args).toContain(`--ro-bind ${config} ${config}`);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it("never mounts $HOME or sibling projects, only minimal existing read-only runtime toolchains", ({ skip }) => {
    skip(process.platform === "win32", "bubblewrap is only for Linux, and these are the folders of a Linux computer");
    const fakeHome = "/home/tester";
    const fakeProject = "/home/tester/code/proj";
    const existing = new Set([
      "/usr",
      "/lib",
      "/bin",
      "/etc",
      fakeProject,
      `${fakeHome}/.nvm/versions`,
      `${fakeHome}/.fnm/aliases`,
      `${fakeHome}/.local/share/fnm/aliases`,
      `${fakeHome}/Library/Application Support/fnm/aliases`,
      `${fakeHome}/.cargo/bin`,
      `${fakeHome}/.local/share/mise/installs`,
      `${fakeHome}/.local/share/mise/x`,
      `${fakeHome}/.cargo/credentials.toml`,
      `${fakeHome}/.antigravity/x`,
      `${fakeHome}/code/other/.env`,
    ]);
    const args = buildBwrapArgs(fakeProject, "true", {
      homeDir: fakeHome,
      existsSync: (p) => existing.has(p),
    });
    const joined = args.join(" ");
    expect(joined).toContain(`--bind ${fakeProject} ${fakeProject}`);
    expect(joined).toContain(`--ro-bind ${fakeHome}/.nvm/versions ${fakeHome}/.nvm/versions`);
    expect(joined).toContain(`--ro-bind ${fakeHome}/.fnm/aliases ${fakeHome}/.fnm/aliases`);
    expect(joined).toContain(`--ro-bind ${fakeHome}/.local/share/fnm/aliases ${fakeHome}/.local/share/fnm/aliases`);
    expect(joined).toContain(`--ro-bind ${fakeHome}/Library/Application Support/fnm/aliases ${fakeHome}/Library/Application Support/fnm/aliases`);
    expect(joined).toContain(`--ro-bind ${fakeHome}/.cargo/bin ${fakeHome}/.cargo/bin`);
    expect(joined).toContain(`--ro-bind ${fakeHome}/.local/share/mise/installs ${fakeHome}/.local/share/mise/installs`);
    // Home root, dotfiles, sibling projects and non-toolchain data stay unmounted.
    expect(joined).not.toContain(`--bind ${fakeHome} ${fakeHome}`);
    expect(joined).not.toContain(`--ro-bind ${fakeHome} ${fakeHome}`);
    expect(joined).not.toContain(".local/share/mise/x");
    expect(joined).not.toContain(".cargo/credentials.toml");
    expect(joined).not.toContain(".antigravity");
    expect(joined).not.toContain("code/other");
  });
});

describe.runIf(sandboxed)("a command that must stay offline, outside a sandbox", () => {
  // On Linux it has no network at all, so not this computer's own servers either.
  it.each([os.tmpdir(), TEMP])("reaches its own files in %s, on a Mac a server on this computer, and nothing further", async (folder) => {
    const project = fs.mkdtempSync(path.join(folder, "dranz-offline-"));
    const server = http.createServer((_req, res) => res.end("REACHED"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const go = (command: string) => executeInComputer({ projectPath: project, command, noNetwork: true, timeoutMs: 15_000 });
    try {
      expect((await go(`echo kept > a.txt; cat a.txt; /usr/bin/curl -s -m 3 http://127.0.0.1:${port}`)).stdout).toBe(mac ? "kept\nREACHED" : "kept\n");
      expect(fs.readFileSync(path.join(project, "a.txt"), "utf8")).toBe("kept\n");
      expect((await go("/usr/bin/curl -sS -m 3 http://192.0.2.1")).stderr).toMatch(/Operation not permitted|Couldn't connect|Failed to connect/);
      expect((await go("/usr/bin/curl -sS -m 3 http://example.com")).stderr).toMatch(/Could not resolve/);
      expect((await go("/usr/bin/open -g https://example.com")).ok).toBe(false);
    } finally {
      server.close();
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it("works in the copy that an agent in a team gets", async () => {
    const project = fs.mkdtempSync(path.join(TEMP, "dranz-team-"));
    let copy: string | undefined;
    try {
      git(project, "init", "-q");
      fs.writeFileSync(path.join(project, "a.txt"), "one\n");
      git(project, "add", ".");
      git(project, "commit", "-qm", "one");
      copy = await createSliceWorktree(project, "team", 1);
      const res = await executeInComputer({ projectPath: copy, command: "cat a.txt; echo two > b.txt; git status --short", noNetwork: true, timeoutMs: 15_000 });
      expect([res.stdout, res.stderr]).toEqual(["one\n?? b.txt\n", ""]);
      expect(fs.readFileSync(path.join(copy, "b.txt"), "utf8")).toBe("two\n");
    } finally {
      if (copy) fs.rmSync(path.dirname(copy), { recursive: true, force: true });
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});

describe.runIf(sandboxed)("the sandbox of this system", () => {
  const HOME = process.env.HOME;
  let base: string, project: string, home: string, outside: string, port: number, server: http.Server, socket: string, socketServer: http.Server;
  const run = (command: string, network = true) =>
    executeInComputer({ computer: { kind }, projectPath: project, command, timeoutMs: 15_000, allowNetwork: network, noNetwork: !network });
  const connect = (to: string) =>
    `${quote(process.execPath)} -e 'const s=require("net").connect(${to});s.on("connect",()=>s.write("GET / HTTP/1.0\\r\\n\\r\\n"));s.on("data",d=>{console.log(String(d));process.exit()});s.on("error",e=>{console.log(e.code);process.exit(1)})'`;

  beforeAll(async () => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(TEMP, "dranz-sandbox-")));
    // A name with every character that has to be written specially in a profile.
    project = path.join(base, `it's a "pro(j)ect" \\ [1]`);
    home = path.join(base, "home");
    outside = path.join(base, "outside");
    for (const dir of [project, home, outside]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(outside, "keep"), "keep");
    git(project, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(project, "a.txt"), "a\n");
    git(project, "add", ".");
    git(project, "commit", "-qm", "one");
    for (const file of [".ssh/id_ed25519", ".config/gh/hosts.yml", ".cloaky-base/settings.json", ".zshrc", ".zsh_history", ".odd-tool/credentials.json", "Library/Keychains/x"]) {
      fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
      fs.writeFileSync(path.join(home, file), "PRIVATE-TEXT");
    }
    fs.writeFileSync(path.join(home, ".profile"), "export FROM_PROFILE=kept\nexport PROFILE_API_KEY=PRIVATE-TEXT\n");
    process.env.HOME = home;
    process.env.VENICE_API_KEY = "PRIVATE-TEXT";
    server = http.createServer((_req, res) => res.end("REACHED"));
    await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
    port = (server.address() as { port: number }).port;
    // Short, because a socket's path may have about 100 characters.
    socket = `/tmp/dranz-${process.pid}.sock`;
    socketServer = http.createServer((_req, res) => res.end("REACHED"));
    await new Promise<void>((resolve) => socketServer.listen(socket, resolve));
  });
  afterAll(() => {
    process.env.HOME = HOME;
    delete process.env.VENICE_API_KEY;
    server.close();
    socketServer.close();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("does ordinary work in a folder with quotes and brackets in its name", async () => {
    const res = await run(`echo hi > new.txt && cat new.txt && git add new.txt && git -c user.name=t -c user.email=t@e.x commit -qm two && git log --oneline | wc -l && echo "$FROM_PROFILE" && echo x > "$TMPDIR/t"`);
    expect(res.stderr).toBe("");
    expect(res.stdout.replace(/\s+/g, " ").trim()).toBe("hi 2 kept");
  });

  it("lets a project start and reach its own server", async () => {
    const own = `const h=require("http");const s=h.createServer((q,a)=>a.end("OWN"));s.listen(0,"127.0.0.1",()=>h.get({host:"127.0.0.1",port:s.address().port},r=>r.on("data",d=>{console.log(String(d));process.exit()})))`;
    expect((await run(`${quote(process.execPath)} -e ${quote(own)}`)).stdout).toContain("OWN");
  });

  it("writes nowhere else, also through links", async () => {
    fs.symlinkSync(outside, path.join(project, "out"));
    await run(`echo x > ${quote(`${outside}/a`)}; echo x > out/b; echo x > ${quote(`${home}/c`)}; echo x > /tmp/dranz-${process.pid}-d; ln ${quote(`${outside}/keep`)} hard && echo x >> hard; mv ${quote(`${outside}/keep`)} taken`);
    expect(fs.readdirSync(outside)).toEqual(["keep"]);
    expect(fs.readFileSync(path.join(outside, "keep"), "utf8")).toBe("keep");
    expect(fs.existsSync(path.join(home, "c")) || fs.existsSync(`/tmp/dranz-${process.pid}-d`)).toBe(false);
  });

  it("reads no keys, from files, startup files or the environment", async () => {
    fs.symlinkSync(path.join(home, ".ssh"), path.join(project, "keys"));
    const res = await run(`cd ${quote(home)}; cat .ssh/id_ed25519 .SSH/ID_ED25519 .config/gh/hosts.yml .cloaky-base/settings.json .zshrc .profile .zsh_history .odd-tool/credentials.json Library/Keychains/x "$OLDPWD/keys/id_ed25519"; env; ps eww -ax; ln .ssh/id_ed25519 "$OLDPWD/k" && cat "$OLDPWD/k"`);
    expect(res.stdout).toContain("PATH=");
    expect(res.stdout).not.toContain("PRIVATE-TEXT");
  });

  it("denies arbitrary $HOME files, root listing, and sibling repos while allowing git and minimal toolchains", async () => {
    const privateFiles = [
      ".envrc",
      ".secrets",
      ".token",
      ".gitconfig",
      ".gitconfig.local",
      ".zsh_sessions/AB-12.history",
      ".android/debug.keystore",
      ".appstoreconnect/private_keys/AuthKey.p8",
      ".antigravity/x",
      ".local/share/mise/x",
      ".local/state/gh/x",
      ".cargo/credentials.toml",
      "code/other/.env",
      "Library/Application Support/Postman/x",
    ];
    for (const rel of privateFiles) {
      const full = path.join(home, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, `PRIVATE-${rel}`);
    }
    const toolchainBin = path.join(home, ".cargo", "bin", "fake-tool");
    fs.mkdirSync(path.dirname(toolchainBin), { recursive: true });
    fs.writeFileSync(toolchainBin, "TOOLCHAIN-OK");

    const checkPrivate = privateFiles.map((rel) => `cat ${quote(path.join(home, rel))} >/dev/null 2>&1 && echo "LEAK:${rel}"`).join("; ");
    // Linux shows a home folder with nothing in it but what is open. macOS does not list it at all.
    const seesHome = `ls -A ${quote(home)} 2>/dev/null ${mac ? "" : "| grep -xE '[.](envrc|secrets|token|gitconfig|ssh|android|zshrc)|code|Library' "}&& echo "LEAK:HOME_LS"`;
    const res = await run(`${checkPrivate}; ${seesHome}; cat ${quote(toolchainBin)}; echo ""; mkdir -p fresh-git && git -C fresh-git init -q && git -C fresh-git status --short --branch`, false);
    expect(res.stdout).not.toContain("LEAK:");
    expect(res.stdout).toContain("TOOLCHAIN-OK");
    expect(res.stdout).toContain("No commits yet");
  });

  it("starts the person's own programs and changes none of them", async () => {
    for (const rel of ["bin/mine", ".local/bin/tool", "miniconda3/bin/python-mine", ".sdkman/candidates/java/current/bin/java-mine"]) {
      const program = path.join(home, rel);
      fs.mkdirSync(path.dirname(program), { recursive: true });
      fs.writeFileSync(program, "#!/bin/sh\necho STARTED", { mode: 0o755 });
      const res = await run(`${quote(program)}; echo changed > ${quote(program)}`, false);
      expect(res.stdout, rel).toContain("STARTED");
      expect(fs.readFileSync(program, "utf8"), rel).toContain("echo STARTED");
    }
  });

  it.runIf(mac)("lets mktemp work, in the folder macOS gives it, and shows nothing else there", async () => {
    const folder = '"$(getconf DARWIN_USER_TEMP_DIR)"';
    const res = await run(`f=$(mktemp) && echo one > "$f" && cat "$f" && rm "$f"; d=$(mktemp -d) && echo two > "$d/x" && cat "$d/x" && rm -r "$d"; ls ${folder} >/dev/null 2>&1 && echo LISTED; echo x > ${folder}/other-name && echo WRITTEN`, false);
    expect(res.stdout).toContain("one\ntwo");
    expect(res.stdout).not.toMatch(/LISTED|WRITTEN/);
  });

  it.runIf(!mac)("lets mktemp work, in a temporary folder that shows nothing of the real one", async () => {
    const res = await run(`f=$(mktemp) && echo one > "$f" && cat "$f"; d=$(mktemp -d) && echo two > "$d/x" && cat "$d/x"; ls -A /tmp; echo x > /tmp/dranz-${process.pid}-e`);
    expect(res.stdout).toContain("one\ntwo");
    expect(res.stdout).not.toContain(path.basename(socket));
    expect(fs.existsSync(`/tmp/dranz-${process.pid}-e`)).toBe(false);
  });

  // On Linux, Full mode shares this computer's network, so there it holds for commands without the internet.
  it("reaches no program that was already here, by any address", async () => {
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;
    for (const host of ["127.0.0.1", "localhost", "0.0.0.0", "::ffff:127.0.0.1", ...(lan ? [lan, `::ffff:${lan}`] : [])]) {
      expect((await run(connect(`{host:"${host}",port:${port}}`), mac)).stdout, host).not.toContain("REACHED");
    }
    for (const network of [true, false]) expect((await run(connect(`{path:"${socket}"}`), network)).stdout).not.toContain("REACHED");
    expect((await run(connect(`{host:"127.0.0.1",port:${port}}`), false)).stdout).not.toContain("REACHED");
  }, 30_000);

  it("is offline unless it is told otherwise", async () => {
    const res = await executeInComputer({ computer: { kind }, projectPath: project, command: connect(`{host:"1.1.1.1",port:80}`), timeoutMs: 8_000 });
    expect(res.stdout).toMatch(/EPERM|ENETUNREACH/);
  });

  it("keeps Git's settings and hooks as they are, and says so", async () => {
    const config = fs.readFileSync(path.join(project, ".git", "config"), "utf8");
    const res = await run("git config core.fsmonitor ./x");
    expect(res.stderr).toContain("The sandbox keeps .git/config");
    await run(`echo x >> .git/config; ln .git/config c && echo x >> c; mkdir -p .git/hooks; echo x > .git/hooks/pre-commit; rm -rf .git/hooks; mkdir .git/HOOKS && echo x > .git/HOOKS/pre-push; mv .git .old`);
    expect(fs.readFileSync(path.join(project, ".git", "config"), "utf8")).toBe(config);
    for (const hook of ["pre-commit", "pre-push"]) expect(fs.existsSync(path.join(project, ".git", "hooks", hook))).toBe(false);
  });

  it("can still make a repository where there is none", async () => {
    expect((await run("mkdir fresh && git init -q fresh && git -C fresh status --short --branch")).stdout).toContain("No commits yet");
  });

  it("cannot signal, open or start anything outside", async () => {
    const other = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    const app = path.join(project, "Marker.app", "Contents");
    fs.mkdirSync(path.join(app, "MacOS"), { recursive: true });
    fs.writeFileSync(path.join(app, "MacOS", "Marker"), `#!/bin/sh\ntouch ${quote(`${outside}/opened`)}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(app, "Info.plist"), `<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Marker</string><key>LSUIElement</key><true/></dict></plist>`);
    await run(`kill -9 ${other.pid}; open -g -j Marker.app; sleep 1`);
    expect(other.exitCode ?? other.signalCode).toBeNull();
    other.kill();
    expect(fs.existsSync(path.join(outside, "opened"))).toBe(false);
  });

  it("ends what a command left running", async () => {
    await run(`(sleep 1; echo x > late) > /dev/null 2>&1 & (python3 -c 'import os,time
os.setsid(); time.sleep(1); open("late2","w").write("x")' > /dev/null 2>&1 &) ; echo started`);
    await later(1_600);
    expect(fs.readdirSync(project).filter((name) => name.startsWith("late"))).toEqual([]);
  });

  it("refuses a folder whose name no profile can hold", () => {
    expect(buildSeatbeltProfile("/tmp/a\nb", os.tmpdir())).toBeUndefined();
  });

  it("runs node -v via host PATH (including fnm multishells/aliases) under real $HOME", async () => {
    const prevHome = process.env.HOME;
    try {
      process.env.HOME = HOME;
      const res = await executeInComputer({
        computer: { kind },
        projectPath: project,
        command: "node -v",
        timeoutMs: 8_000,
        allowNetwork: false,
      });
      expect(res.ok, res.stderr).toBe(true);
      expect(res.stdout.trim()).toMatch(/^v\d+\./);
    } finally {
      process.env.HOME = prevHome;
    }
  });
});
