#!/usr/bin/env node
// Every check a change has to pass, one line for each. What fails prints its first errors.
import { spawn } from "node:child_process";

const run = (command) =>
  new Promise((done) => {
    const from = Date.now();
    const child = spawn(command, { shell: true, env: { ...process.env, FORCE_COLOR: "0" } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => (output += text));
    child.on("close", (code) => done({ code, output, seconds: Math.round((Date.now() - from) / 1000) }));
  });

/** The command for the test files that only ran out of time. Nothing when a test found something wrong. */
function timedOut(output) {
  const text = output.replaceAll(/\x1b\[[0-9;]*m/g, "");
  const files = [...text.matchAll(/^\s*FAIL\s+(\S+\.test\.tsx?)/gm)].map((match) => match[1]);
  const reasons = text.split("Failed Tests").at(-1).match(/^(?:\w*Error): .*$/gm) ?? [];
  if (files.length > 0 && reasons.length > 0 && reasons.every((reason) => /timed out in/.test(reason))) return `npx vitest run --maxWorkers=2 ${[...new Set(files)].join(" ")}`;
}

let failed = false;
async function check(name, command, { again } = {}) {
  const { code, output, seconds } = await run(command);
  const alone = code ? again?.(output) : undefined;
  if (alone) {
    console.log(`     ${name}: some ran out of time (${seconds} s), so they run once more alone`);
    return check(`${name}, alone`, alone);
  }
  console.log(`${code ? "FAIL" : "ok  "} ${name} (${seconds} s)`);
  if (!code) return true;
  failed = true;
  const lines = output.replaceAll(/\x1b\[[0-9;]*m/g, "").split("\n").filter((line) => /^\s*(?:FAIL|×|✗|Error:|\S*Error:|error)|error TS|\[warn\]/.test(line));
  console.log((lines.length ? lines.slice(0, 15) : output.split("\n").slice(-15)).map((line) => `       ${line.trim().slice(0, 200)}`).join("\n"));
  console.log(`       Alone: ${command}`);
  return false;
}

// The tests read what the build writes.
if (await check("build", "pnpm build")) {
  await Promise.all([
    check("types", "pnpm typecheck"),
    check("model names", "pnpm check:models"),
    check("format", "pnpm check:format"),
    check("scale", "pnpm --filter @dranz-oss/ui check:scale"),
    check("parts", "pnpm --filter @dranz-oss/ui check:parts"),
  ]);
  // Half the cores: with all of them busy, tests that wait for a program run out of time.
  await check("tests", "pnpm test --maxWorkers=50%", { again: timedOut });
}
console.log(failed ? "\nNot done yet." : "\nAll checks pass. What people see, they do not see: look at it yourself.");
process.exit(failed ? 1 : 0);
