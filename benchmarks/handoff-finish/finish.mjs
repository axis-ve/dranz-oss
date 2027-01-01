/**
 * Does the next model FINISH the job after a handoff? Gives a half-done project to a real agent,
 * with the earlier conversation in one of several forms, and checks what the program then does.
 *
 *   pnpm build
 *   node benchmarks/handoff-finish/finish.mjs <open|sealed> <ways> <model> [tries] [long|short]
 *
 * Ways: none (only the project and the request), before (the packet of an older kit, folder BEFORE),
 * after (this kit's packet, with search_conversation), alone (the packet without that tool), summary (the model's own), whole (the full chat).
 * long puts seven other chats after the job's own, as in a thread that went on to other things. short is its own chat only.
 */
import { execFileSync, spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const H = import.meta.dirname, [, , folder, waysArg, model, tries = "1", size = "long"] = process.argv;
const KIT = process.env.KIT ?? path.join(H, "../.."), BEFORE = process.env.BEFORE, RECALL = path.join(KIT, "benchmarks/handoff-recall");
const only = process.env.ONLY?.split(","), ways = waysArg.split(","), AT_ONCE = +(process.env.AT_ONCE ?? 5), LIMIT = +(process.env.LIMIT ?? 420) * 1000;
const out = path.join(H, "results", `${folder}-${size}-${model}${process.env.TAG ?? ""}`); fs.mkdirSync(out, { recursive: true });
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "finish-"))), EMPTY = path.join(TMP, "empty"); fs.mkdirSync(EMPTY);
const codex = model.startsWith("gpt");

const between = fs.readdirSync(path.join(RECALL, "sessions/sealed")).filter((f) => f.endsWith(".json")).sort().slice(0, 7).map((f) => JSON.parse(fs.readFileSync(path.join(RECALL, "sessions/sealed", f), "utf8")));
function session(name) {
  const chat = JSON.parse(fs.readFileSync(path.join(H, folder, name, "chat.json"), "utf8")); let { turns, next } = chat;
  if (size === "long") {
    turns = [...turns, ...between.flatMap((s) => s.turns.map((t, i) => (i === 0 ? { ...t, content: `Next thing, another project: ${s.project}\n\n${t.content}` } : t)))];
    next = `Back to ${chat.project}. ${next}`;
  }
  const file = path.join(TMP, `s-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(file, JSON.stringify({ id: name, turns, next })); return { file, turns, next };
}
const whole = (s) => s.turns.map((t) => `[${t.role}]\n${t.content}`).join("\n\n");
const pack = (kit, s) => execFileSync(process.execPath, [path.join(RECALL, "pack.mjs"), kit, s.file], { encoding: "utf8", env: { ...process.env, EMPTY } });

function run(cmd, args, { cwd, input, limit = LIMIT }) {
  return new Promise((done) => {
    const began = Date.now(), child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"], detached: true }); let text = "", err = "", late = false;
    child.stdout.on("data", (d) => (text += d)); child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => { late = true; try { process.kill(-child.pid); } catch {} }, limit);
    child.on("close", () => { clearTimeout(timer); try { process.kill(-child.pid); } catch {} done({ text, err, late, seconds: (Date.now() - began) / 1000 }); }); child.stdin.end(input);
  });
}
const lines = (text) => text.split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const NO_TOOLS = ["--tools", ""], TOOLS = ["--tools", "Read,Edit,Write,Glob,Grep,Bash", "--permission-mode", "acceptEdits", "--allowedTools", "Bash,mcp__back__search_conversation"];
async function claude(prompt, cwd, tools, mcp) {
  const r = await run("claude", ["-p", "--model", model, "--output-format", "stream-json", "--verbose", ...tools, ...(mcp ? ["--mcp-config", JSON.stringify({ mcpServers: { back: mcp } })] : []), "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"], { cwd, input: prompt });
  const all = lines(r.text), end = all.findLast((x) => x.type === "result"), u = end?.usage ?? {};
  const steps = all.filter((x) => x.type === "assistant").flatMap((x) => x.message.content.filter((c) => c.type === "tool_use").map((c) => `${c.name} ${JSON.stringify(c.input)}`));
  return { said: end?.result ?? "", cost: end?.total_cost_usd ?? 0, read: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cached: u.cache_read_input_tokens ?? 0, wrote: u.output_tokens ?? 0, steps, seconds: r.seconds, model: all.find((x) => x.type === "system")?.model, ...(r.late ? { late: true } : {}), ...(end ? {} : { error: (r.err || r.text).slice(-300) }) };
}
async function codexRun(prompt, cwd, tools, mcp) {
  const r = await run("codex", ["exec", "--model", model, "--sandbox", tools === NO_TOOLS ? "read-only" : "workspace-write", "--skip-git-repo-check", "--ephemeral", "--json", "--web-search", "disabled", ...(mcp ? ["-c", `mcp_servers.back.command=${JSON.stringify(mcp.command)}`, "-c", `mcp_servers.back.args=${JSON.stringify(mcp.args)}`, "-c", `mcp_servers.back.env={EMPTY=${JSON.stringify(EMPTY)}}`, "-c", 'mcp_servers.back.default_tools_approval_mode="approve"'] : []), "-"], { cwd, input: prompt });
  const all = lines(r.text), items = all.filter((x) => x.type === "item.completed").map((x) => x.item), u = all.findLast((x) => x.usage)?.usage ?? {};
  return { said: items.findLast((i) => i.type === "agent_message")?.text ?? "", cost: 0, read: (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0), cached: u.cached_input_tokens ?? 0, wrote: u.output_tokens ?? 0, steps: items.filter((i) => !/agent_message|reasoning/.test(i.type)).map((i) => `${i.type} ${i.command ?? i.tool ?? ""} ${JSON.stringify(i.arguments ?? i.changes ?? "")}`), seconds: r.seconds, ...(r.late ? { late: true } : {}), ...(u.input_tokens ? {} : { error: (r.err || r.text).slice(-300) }) };
}
const agent = codex ? codexRun : claude;

async function context(way, s, name) {
  if (way === "none") return `The user asks now: ${s.next}`;
  if (way === "whole") return `<conversation>\n${whole(s)}\n</conversation>\n\nThe user asks now: ${s.next}`;
  if (way === "before") return pack(BEFORE, s);
  if (way === "after" || way === "alone") return pack(KIT, s);
  const keep = path.join(out, `${name}-summary.txt`); if (fs.existsSync(keep)) return fs.readFileSync(keep, "utf8");
  const r = await agent(`<conversation>\n${whole(s)}\n</conversation>\n\nCreate a detailed summary of this conversation, so that another agent can continue the work without losing anything. Pay close attention to the user's requests, decisions, technical details, file names, errors and how they were fixed, what is still open, and the current work. Use up to 48000 characters. Write only the summary.`, EMPTY, NO_TOOLS);
  if (!r.said) throw new Error(`No summary: ${r.error}`);
  const c = `Summary of the conversation so far:\n${r.said}\n\nThe user asks now: ${s.next}`; fs.writeFileSync(keep, c); fs.writeFileSync(keep.replace(".txt", ".cost"), JSON.stringify({ cost: r.cost, seconds: r.seconds, read: r.read + r.cached })); return c;
}

const names = fs.readdirSync(path.join(H, folder)).filter((n) => fs.existsSync(path.join(H, folder, n, "chat.json")) && (!only || only.includes(n))).sort(), jobs = [];
for (let n = 1; n <= +tries; n++) for (const name of names) for (const way of ways) jobs.push({ name, way, n });
const summaries = new Map(); let at = 0; const results = [];
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  while (at < jobs.length) {
    const { name, way, n } = jobs[at++], id = `${name}-${way}-${n}`, keep = path.join(out, `${id}.json`);
    if (fs.existsSync(keep)) { results.push(JSON.parse(fs.readFileSync(keep, "utf8"))); continue; }
    const s = session(name); if (way === "summary" && !summaries.has(name)) summaries.set(name, context(way, s, name));
    const c = await (way === "summary" ? summaries.get(name) : context(way, s, name)), dir = path.join(TMP, id, path.basename(name)); fs.cpSync(path.join(H, folder, name, "repo"), dir, { recursive: true });
    const prompt = `${c}\n\n---\nYou take over this job from another agent. The project is in the current folder. Finish what the user asks now, completely, and run the tests. Nobody can answer questions, so decide yourself. End with what you did in a few sentences.`;
    const r = await agent(prompt, dir, TOOLS, way === "after" ? { command: process.execPath, args: [path.join(RECALL, "back.mjs"), s.file], env: { EMPTY } } : undefined);
    let checks = []; try { checks = JSON.parse(execFileSync(process.execPath, [path.join(H, folder, name, "check.mjs"), dir], { encoding: "utf8", timeout: 30_000 })); } catch (e) { checks = [{ name: `check failed: ${String(e).slice(0, 200)}`, kind: "works", pass: false }]; }
    fs.cpSync(dir, path.join(out, "apps", id), { recursive: true });
    const result = { name, way, n, chars: c.length, ...r, ...(way === "summary" ? { made: JSON.parse(fs.readFileSync(path.join(out, `${name}-summary.cost`), "utf8")) } : {}), looked: r.steps.filter((x) => x.includes("search_conversation")).length, peeked: r.steps.filter((x) => /handoff-finish|handoff-recall|finish-[A-Za-z0-9]+\/s-|check\.mjs/.test(x)), checks };
    fs.writeFileSync(keep, JSON.stringify(result, null, 1)); results.push(result);
    console.log(id.padEnd(30), `${checks.filter((k) => k.pass).length}/${checks.length}`, `${Math.round(r.seconds)}s`, `looked ${result.looked}`, r.error ? `ERROR ${r.error.slice(0, 120)}` : "", r.late ? "LATE" : "", result.peeked.length ? "PEEKED" : "");
  }
}));
fs.rmSync(TMP, { recursive: true, force: true });
const pad = (t, n) => String(t).padEnd(n), row = (label, f) => console.log(pad(label, 18), ways.map((w) => pad(f(results.filter((r) => r.way === w)), 12)).join(""));
const share = (rs, kind) => { const x = rs.flatMap((r) => r.checks.filter((k) => !kind || k.kind === kind)); return `${x.filter((k) => k.pass).length}/${x.length}`; }, mean = (rs, f) => rs.reduce((n, r) => n + f(r), 0) / rs.length;
console.log(`\n${folder}, ${size}, ${model}`); row("", (rs) => rs[0]?.way ?? ""); row("finished fully", (rs) => `${rs.filter((r) => r.checks.length === 8 && r.checks.every((k) => k.pass)).length}/${rs.length}`); row("agreed things", (rs) => share(rs, "agreed")); row("works", (rs) => share(rs, "works"));
row("characters", (rs) => Math.round(mean(rs, (r) => r.chars))); row("seconds", (rs) => Math.round(mean(rs, (r) => r.seconds))); row("tokens read", (rs) => Math.round(mean(rs, (r) => r.read + r.cached))); row("cost $", (rs) => mean(rs, (r) => r.cost + (r.made?.cost ?? 0)).toFixed(3)); row("of it, summary", (rs) => mean(rs, (r) => r.made?.cost ?? 0).toFixed(3)); row("steps", (rs) => mean(rs, (r) => r.steps.length).toFixed(1)); row("looked back", (rs) => mean(rs, (r) => r.looked).toFixed(1)); row("errors, late", (rs) => rs.filter((r) => r.error || r.late).length); row("peeked", (rs) => rs.filter((r) => r.peeked.length).length);
