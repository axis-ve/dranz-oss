// pack.mjs <kit folder> <session.json>: the packet that kit would send for this session, the way its orchestrator builds it.
import fs from "node:fs"; import path from "node:path"; import { pathToFileURL } from "node:url";
const [, , kit, file] = process.argv; const h = await import(pathToFileURL(path.join(kit, "packages/handoff/dist/index.js")));
const s = JSON.parse(fs.readFileSync(file, "utf8")); const at = Date.parse("2026-12-01T09:00:00Z");
const events = s.turns.map((t, i) => ({ id: `e${i}`, seq: i + 1, threadId: "t", type: t.role === "user" ? "user_message" : "assistant_message", createdAt: new Date(at + i * 60000).toISOString(), ...(t.role === "user" ? {} : { provider: "claude", model: "opus" }), payload: { text: t.content } }));
const conv = h.messagesFromEvents(events), goal = h.goalFromEvents(events);
const packet = await new h.HandoffCompiler().compile({ mode: "handoff", source: { provider: "claude", model: "opus", threadId: "t" }, targetProvider: "codex", targetModel: "gpt", targetCapabilities: { maxContextTokens: 200000, vision: false, sessions: true, zeroNetwork: false, tools: true }, ...(process.env.ROOM ? { maxPromptChars: +process.env.ROOM } : {}), privacyTier: "team_subscriptions", projectPath: process.env.EMPTY, goal, request: s.next, rules: h.extractRulesFromEvents(events), openWork: h.extractOpenWorkFromEvents(events), turns: conv.turns, decisions: [] });
process.stdout.write(h.renderHandoffPrompt(packet));
