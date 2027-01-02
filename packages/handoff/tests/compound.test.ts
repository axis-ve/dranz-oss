import fs from "node:fs";
import path from "node:path";
import { DranzPolicyFileSchema, type GrantRecord, type ToolKind } from "@dranz-oss/protocol";
import { evaluatePermission, type EvaluatePermissionInput } from "@dranz-oss/handoff";
import { afterAll, describe, expect, it } from "vitest";
import { makeCheckout } from "./gate-cases.js";

const { base, root } = makeCheckout();
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, ".env"), "K=1\n");
// A folder Git takes for a bare repository, whose config could name a program to run.
for (const dir of ["bare/objects", "bare/refs"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
fs.writeFileSync(path.join(root, "bare/HEAD"), "ref: refs/heads/main\n");

const grant = (scopePattern: string, toolKind: ToolKind = "shell", branch = "main"): GrantRecord => ({ id: `g:${scopePattern}`, projectId: "p", branch, toolKind, scopePattern, duration: "for_project", createdAt: "2026-01-01" });
const judge = (command: string, grants: GrantRecord[] = [], more: Partial<EvaluatePermissionInput> = {}) =>
  evaluatePermission({ mode: "ask", privacyTier: "team_subscriptions", projectPath: root, branch: "main", toolName: "run_shell", command, shell: "posix", grants, repoPolicy: null, ...more });
const npmTest = [grant("npm test")];

describe("a line of several commands", () => {
  it.each([
    "npm test && kill 123",
    "node -e 'x()'",
    "node --input-type=module --eval 'x()'",
    "python3 -c 'x()'",
    "npm test && perl -ne 'print'",
    "node -e '\nx()\n' && git branch -a",
    "npm test && node -e 'x()' > out.txt",
    "node build.js -e prod",
    "python3 -m http.server -c x",
    "npm test; curl -s localhost:3000",
    "npm test && npm run build",
    "cat $FILE",
  ])("asks in Ask mode: %s", (command) => {
    expect(judge(command).decision).toBe("ask");
  });

  it.each([
    "cat src/a.ts | head -5",
    "rg -n foo src 2>&1 | head -20",
    "grep -rn 'rm -rf' src/a.ts | wc -l",
    "rg 'a|b && c; d' src | head",
    "git log --oneline -5 | cat",
    "ls missing 2>/dev/null",
    "git status && git diff --stat",
    "ls src; cat README.md",
    "cd src && ls -la && cat a.ts",
    "cd src && cat ../README.md",
    "cd src && git status",
    "echo start && ls",
    "git status --short; ls src 2>/dev/null; cat src/a.ts 2>/dev/null",
    "sed -n 1,20p src/a.ts",
  ])("counts as a read: %s", (command) => {
    for (const mode of ["ask", "scoped_auto", "full_auto"] as const) expect(judge(command, [], { mode }), mode).toMatchObject({ decision: "allow", toolKind: "read" });
  });

  it.each([
    "ls | tee out.txt",
    "ls && find . -delete",
    "ls && find . -exec cat {} +",
    "cat src/a.ts | sort -o src/a.ts",
    "ls; sed -i '' s/a/b/ src/a.ts",
    "ls | sed -n 'w out.txt'",
    "sed -n '1w out.txt' src/a.ts",
    "sed -n '1,5p;w out.txt' src/a.ts",
    "sed -n '/[/]w out.txt/p' src/a.ts",
    "sed '1e id' src/a.ts",
    "sed 's/a/b/w out.txt' src/a.ts",
    "sed -n 1p src/a.ts -i",
    "sed -ni 1p src/a.ts",
    "sed --in-place 1d src/a.ts",
    "sed -n -e 1p -e 'w out.txt' src/a.ts",
    "sed -f script.sed src/a.ts",
    'sed -n "$X" src/a.ts',
    "sed -n 1,20p ../secret.txt",
    "ls > /dev/nullx",
    "ls > /dev/null/../../etc/x",
    "ls 2>/dev/null > out.txt",
    "ls >| /dev/disk0",
    "node x.js > /dev/null",
    "cat .env 2>/dev/null",
    "git status && git diff --output=out.txt",
    "ls && git log --output out.txt",
    "ls | xargs cat",
    "ls | awk '{system(\"id\")}'",
    "ls && awk 'BEGIN{print > \"x\"}'",
    "ls | uniq - out.txt",
    "rg --pre=sh foo src | head",
    "ls && cat ../secret.txt",
    "cd src && cat ../../secret.txt",
    "cd .. && ls",
    "cd && ls",
    "ls | cat /etc/passwd",
    "ls && cat src/leaked",
    "ls && cat .env",
    "ls && cat .e*",
    "cd out-link && ls",
    "cd nowhere; cat ../secret.txt",
    "ls && cd src && cat ../../secret.txt",
    "cd src || cat ../secret.txt",
    "cd bare && git status",
    "cd src/nested && git status",
    "ls\ncat src/a.ts",
    "ls\nnode x.js",
    "ls && A=1 cat src/a.ts",
    "A=1; ls",
    "PATH=. ls | head",
    "export GIT_PAGER=x && git log",
    "GIT_EXTERNAL_DIFF=./x git diff | cat",
    "env A=1 ls | head",
    "ls || cat src/a.ts",
    "ls & cat src/a.ts",
    "(ls; cat src/a.ts)",
    "ls > out.txt; cat src/a.ts",
    "cat < src/a.ts | head",
    "cat <<< hi | head",
    "cat src/a.ts | head $(echo x)",
    "cat src/a.ts | head `echo x`",
    "$CMD src/a.ts | head",
    "ls | $CMD",
    "ls $DIR | head",
    "ls && ! cat src/a.ts",
    "for f in a; do cat src/a.ts; done",
    "if ls; then cat src/a.ts; fi",
    "{ ls; cat src/a.ts; }",
    "alias ls=rm; ls src",
    "ls() { rm x; }; ls",
    "set -- a; ls",
    "ls | sh",
    "ls && ./cat src/a.ts",
    "ls && cat 'src/a.ts",
  ])("still asks: %s", (command) => {
    for (const mode of ["ask", "scoped_auto"] as const) expect(judge(command, [], { mode }).decision, mode).toBe("ask");
  });
});

describe("an approved command inside a longer line", () => {
  it.each([
    "npm test",
    "npm test 2>&1",
    "npm test 2>&1 | tail -n 12",
    "npm test -- --run src/a.test.ts 2>&1 | tail -20",
    "ls && npm test | grep -c ok",
    "npm test && echo done",
    "npm test; git status",
  ])("runs without asking: %s", (command) => {
    expect(judge(command, npmTest)).toMatchObject({ decision: "allow", matchedGrantId: "g:npm test" });
  });

  it.each([
    "npm test && node x.js",
    "npm test | tee out.txt",
    "npm test > out.txt",
    "npm test 2> out.txt | tail",
    "npm test 2>&1 | sh",
    "npm test && rm -rf src",
    "npm test | tail ../secret.txt",
    "npm test && cat .env",
    "npm test $(node x.js) | tail",
    "npm test $X | tail",
    "npm test\nnode x.js",
    "npm test & node x.js",
    "npm test || node x.js",
    "npm testing | tail",
    "npm 'test x' | tail",
    "npm run test | tail",
    "NODE_OPTIONS=--require=./x.js npm test | tail",
    "env NODE_OPTIONS=--require=./x.js npm test | tail",
    "export NODE_OPTIONS=x && npm test",
    "cd src && npm test",
    "echo npm test | node",
  ])("still asks: %s", (command) => expect(judge(command, npmTest).decision).toBe("ask"));

  it("covers a single non-read segment by its grant", () => {
    expect(judge("npm test 2>&1 | tail -5", npmTest).decision).toBe("allow");
    // Multi-command lines with git push always ask for the push.
    expect(judge("npm test 2>&1 | tail -5 && git push origin side", npmTest).decision).toBe("ask");
    expect(judge("npm test && git push", [grant("*")]).decision).toBe("ask");
  });

  it("says which part needs asking, so only that is remembered", () => {
    expect(judge("npm test 2>&1 | tail -n 12")).toMatchObject({ decision: "ask", toolKind: "shell", grantPattern: "npm test" });
    const quoted = judge("node 'my file.js' | head");
    expect(judge("node 'my file.js' | cat", [grant(quoted.grantPattern!)]).decision).toBe("allow");
    expect(judge("node my file.js | cat", [grant(quoted.grantPattern!)]).decision).toBe("ask");
    // Two parts need asking, or the place matters: then only the exact line can be remembered.
    for (const line of ["npm test && node x.js", "cd src && npm test", "npm test $X | tail", "npm test > out.txt"]) expect(judge(line).grantPattern, line).toBeUndefined();
    expect(judge("npm test && node x.js", [grant("npm test && node x.js")]).decision).toBe("allow");
  });

  it("applies the project's rules to every part", () => {
    const repoPolicy = DranzPolicyFileSchema.parse({ denyPatterns: ["npm publish"], denyPaths: ["src/deep/**"], requireApprovalPatterns: ["git log"], allowReadPatterns: ["npm run lint"] });
    const under = (command: string) => judge(command, npmTest, { repoPolicy }).decision;
    expect(under("npm test && npm publish")).toBe("deny");
    expect(under("ls && cat src/deep/x")).toBe("deny");
    expect(under("cd src && cat deep/x | head")).toBe("deny");
    expect(under("ls; git log | cat")).toBe("ask");
    expect(under("npm run lint 2>&1 | tail")).toBe("allow");
    expect(under("npm run lint && node x.js")).toBe("ask");
  });
});

describe("the reason a person reads", () => {
  it.each([
    ["npm test", /command/i],
    ["(ls; npm test)", /sandbox|approval/i],
    ["echo $(node x.js)", /sandbox|approval/i],
    ["git push", /Git|repository/i],
    ["rm -rf src", /delete or overwrite/i],
    ["curl https://x.dev", /network/i],
    ["cat ../secret.txt", /Reaches outside this folder: \.\.\/secret\.txt\./],
    ["cat .env", /passwords or keys: \.env\./],
  ])("%s matches %s", (command, pattern) => expect(judge(command).reason).toMatch(pattern));

  it("is one short sentence that does not repeat the command", () => {
    const commands = ["ls", "npm test", "node x.js --flag", "find . -exec cat {} +", "ls | xargs cat", "sudo ls", "cat $X", "$X", "eval $X", "alias a=b", "cat 'x", "npm i -g x", "cd - && ls", "bash", "HOME=/x ls", "git -c a.b=c status", "cat {a,b}{a,b}{a,b}{a,b}{a,b}{a,b}", "cat file:///x"];
    for (const mode of ["ask", "scoped_auto", "full_auto"] as const) {
      for (const command of commands) {
        const { reason } = judge(command, [], { mode });
        expect(reason, command).toMatch(/^[A-Z][^\n]{4,110}\.$/);
        if (command.includes(" ")) expect(reason).not.toContain(command);
      }
    }
  });
});
