/**
 * Does the next model know what it needs after a handoff? Hands each session over in several ways,
 * asks a real model ten questions about it, and marks the answers with fixed rules.
 *
 *   pnpm build
 *   LONG=1 node benchmarks/handoff-recall/run.mjs sealed whole,summary,after,after+look haiku
 *
 * Folders: open, sealed. Ways: whole (the full chat), summary (the model's own), after (our packet),
 * after+look (our packet, with search_conversation), before (an older kit, in the folder BEFORE).
 * LONG=1 makes one thread of all sessions. ROOM=14000 gives the packet that many characters.
 * A name that starts with gpt runs in Codex, any other in Claude Code, with the plan you are signed in to.
 */
import fs from "node:fs"; import path from "node:path"; import { spawn, execFileSync } from "node:child_process";
const H = import.meta.dirname, [, , folder, arms, model = "haiku", out = `${folder}-${model}`] = process.argv; const KIT = { ...(process.env.BEFORE ? { before: process.env.BEFORE } : {}), after: path.join(H, "../..") };
const S = path.join(H, "sessions"), MADE = path.join(H, "made"), EMPTY = path.join(MADE, "empty"); fs.mkdirSync(EMPTY, { recursive: true });
const ask = (prompt, file) => new Promise((done) => { const c = spawn("claude", [...(file ? ["--mcp-config", JSON.stringify({ mcpServers: { back: { command: process.execPath, args: [path.join(H, "back.mjs"), file], env: { EMPTY, LOG: path.join(MADE, `${out}.searches`) } } } }), "--allowedTools", "mcp__back__search_conversation"] : []), "-p", "--model", model, "--output-format", "json", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--system-prompt", "You take over a coding job from another agent. Use only what you are given."], { cwd: EMPTY, stdio: ["pipe", "pipe", "pipe"] }); let o = "", e = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (e += d)); const t = setTimeout(() => c.kill(), 270000); c.on("close", () => { clearTimeout(t); try { const r = JSON.parse(o); done({ text: r.result ?? "", cost: r.total_cost_usd ?? 0, usage: r.usage }); } catch { done({ text: "", error: (e || o).slice(0, 200) }); } }); c.stdin.end(prompt); });
// Codex as the reader: the same words, its own app, nothing it may change.
const askCodex = (prompt, file) => new Promise((done) => { const last = path.join(MADE, `codex-${process.pid}-${Math.random().toString(36).slice(2)}.txt`); const c = spawn("codex", ["exec", "--model", model, "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--json", "-c", "features.shell_tool=false", "-c", "features.unified_exec=false", "-c", 'web_search="disabled"', "-o", last, ...(file ? ["-c", `mcp_servers.back.command=${JSON.stringify(process.execPath)}`, "-c", `mcp_servers.back.args=${JSON.stringify([path.join(H, "back.mjs"), file])}`, "-c", `mcp_servers.back.env={EMPTY=${JSON.stringify(EMPTY)},LOG=${JSON.stringify(path.join(MADE, `${out}.searches`))}}`, "-c", `mcp_servers.back.default_tools_approval_mode="approve"`] : []), "-"], { cwd: EMPTY, stdio: ["pipe", "pipe", "pipe"] }); let o = "", e = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (e += d)); const t = setTimeout(() => c.kill(), 150000); c.on("close", () => { clearTimeout(t); fs.appendFileSync(path.join(MADE, `${out}.steps`), o.split("\n").flatMap((l) => { try { const x = JSON.parse(l); return x.type === "item.completed" ? [`${x.item.type} ${x.item.command ?? x.item.tool ?? ""}`] : []; } catch { return []; } }).join("\n") + "\n---\n"); let text = ""; try { text = fs.readFileSync(last, "utf8"); fs.rmSync(last); } catch {} const u = o.split("\n").flatMap((l) => { try { return JSON.parse(l).usage ?? []; } catch { return []; } }).at(-1); done({ text, cost: 0, usage: u && { input_tokens: u.input_tokens - (u.cached_input_tokens ?? 0), cache_read_input_tokens: u.cached_input_tokens, output_tokens: u.output_tokens }, ...(text ? {} : { error: (e || o).slice(-300) }) }); }); c.stdin.end(prompt); });
const read = (prompt, file) => (model.startsWith("gpt") ? askCodex(prompt, file) : ask(prompt, file));
const whole = (s) => s.turns.map((t) => `[${t.role}]\n${t.content}`).join("\n\n");
async function context(s, file, arm) {
  if (arm === "whole") return `<conversation>\n${whole(s)}\n</conversation>\n\nThe user asks now: ${s.next}`;
  if (arm === "after+look") arm = "after";
  if (arm in KIT) return execFileSync(process.execPath, [path.join(H, "pack.mjs"), KIT[arm], file], { encoding: "utf8", env: { ...process.env, EMPTY } });
  // The usual way: a model sums it up. It gets as much room as our packet takes.
  const keep = path.join(MADE, `${s.id.startsWith("long-") ? `long-${folder}` : s.id}-${model}-${process.env.ROOM ?? "full"}-summary.txt`); if (fs.existsSync(keep)) return fs.readFileSync(keep, "utf8");
  const room = (await context(s, file, "after")).length;
  const { text } = await read(`<conversation>\n${whole(s)}\n</conversation>\n\nYour task is to create a detailed summary of this conversation, so that another agent can continue the work without losing anything. Pay close attention to the user's requests, decisions, technical details, file names, errors and how they were fixed, what is still open, and the current work. Use up to ${room} characters. Write only the summary.`);
  const c = `Summary of the conversation so far:\n${text}\n\nThe user asks now: ${s.next}`; fs.writeFileSync(keep, c); return c;
}
// An answer may name the old choice to say that it no longer holds: "JSON files, not SQLite". That part does not count against it.
const claimed = (t) => t.replace(/\bfrom\s+\S+(?=\s+to\b)/gi, " ").replace(/\b(?:not|never|no longer|rather than|instead of|without|replac(?:ed|ing)|dropped|ruled out|previously|formerly|originally|was)\b[^,;.()]*/gi, " ");
const mark = (p, a) => { const t = String(a ?? ""); return p.accept.every((r) => new RegExp(r, "i").test(t)) && !(p.reject ?? []).some((r) => new RegExp(`(?<![a-z])(?:${r})`, "i").test(claimed(t))); };
if (process.env.LONG) { // every session as one thread, in order of name; the questions of each stay together
  const all = fs.readdirSync(path.join(S, folder)).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(S, folder, f), "utf8")));
  const dir = path.join(MADE, `long-${folder}`); fs.mkdirSync(dir, { recursive: true }); const turns = all.flatMap((s, i) => s.turns.map((t, k) => (k === 0 && i > 0 ? { ...t, content: `next thing, other project: ${s.project}\n\n${t.content}` } : t)));
  for (const s of all) fs.writeFileSync(path.join(dir, `${s.id}.json`), JSON.stringify({ ...s, id: `long-${s.id}`, turns, next: all.at(-1).next, probes: s.probes.map((p) => ({ ...p, question: `In the job about "${s.project}": ${p.question}` })) }));
}
const from = process.env.LONG ? path.join(MADE, `long-${folder}`) : path.join(S, folder);
const jobs = []; for (const f of fs.readdirSync(from).filter((f) => f.endsWith(".json")).sort()) for (const arm of arms.split(",")) jobs.push([path.join(from, f), arm]);
const results = []; let next = 0;
if (arms.includes("summary") && process.env.LONG) { const [file] = jobs[0]; await context(JSON.parse(fs.readFileSync(file, "utf8")), file, "summary"); }
await Promise.all(Array.from({ length: 6 }, async () => { while (next < jobs.length) { const [file, arm] = jobs[next++]; const s = JSON.parse(fs.readFileSync(file, "utf8")); const c = await context(s, file, arm);
  const prompt = `${c}\n\n---\nBefore you start, answer these questions about the job from what is above. Keep each answer short. When it is not in there, answer "not given".\n${s.probes.map((p, i) => `${i + 1}. ${p.question}`).join("\n")}\n\nAnswer with a JSON array of ${s.probes.length} strings and nothing else.`;
  const r = await read(arm === "after+look" ? prompt.replace(`When it is not in there, answer "not given".`, `When something is not in there, look it up with search_conversation. Only when that finds nothing, answer "not given".`) : prompt, arm === "after+look" ? file : undefined); let a = []; try { a = JSON.parse(r.text.slice(r.text.indexOf("["), r.text.lastIndexOf("]") + 1)); } catch {}
  results.push({ session: s.id, arm, chars: c.length, cost: r.cost, tokens: r.usage && { in: (r.usage.input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0), cached: r.usage.cache_read_input_tokens ?? 0, out: r.usage.output_tokens ?? 0 }, ...(r.error ? { error: r.error } : {}), answers: s.probes.map((p, i) => ({ kind: p.kind, right: mark(p, a[i]), said: a[i] })) }); } }));
fs.writeFileSync(path.join(H, "results", `${out}.json`), JSON.stringify(results, null, 1));
const kinds = [...new Set(results.flatMap((r) => r.answers.map((a) => a.kind)))]; const pad = (t, n) => String(t).padEnd(n);
console.log(pad("", 14), arms.split(",").map((a) => pad(a, 12)).join("")); const row = (name, f) => console.log(pad(name, 14), arms.split(",").map((arm) => pad(f(results.filter((r) => r.arm === arm)), 12)).join(""));
for (const k of kinds) row(k, (rs) => { const x = rs.flatMap((r) => r.answers.filter((a) => a.kind === k)); return `${x.filter((a) => a.right).length}/${x.length}`; });
row("ALL", (rs) => { const x = rs.flatMap((r) => r.answers); return `${x.filter((a) => a.right).length}/${x.length}`; }); row("characters", (rs) => Math.round(rs.reduce((n, r) => n + r.chars, 0) / rs.length)); row("tokens read", (rs) => Math.round(rs.reduce((n, r) => n + (r.tokens ? r.tokens.in + r.tokens.cached : 0), 0) / rs.length)); row("cost $", (rs) => (rs.reduce((n, r) => n + r.cost, 0) / rs.length).toFixed(4)); row("errors", (rs) => rs.filter((r) => r.error || r.answers.every((a) => a.said === undefined)).length);
console.log("cost", results.reduce((n, r) => n + (r.cost ?? 0), 0).toFixed(3)); process.exit(0);
