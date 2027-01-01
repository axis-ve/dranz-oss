#!/usr/bin/env node
// Stands in for the claude CLI, on the same wire format, so a starter's server.ts runs as it is.
// "write <name>" asks for permission to write that file. Anything else is answered in words.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const [first] = process.argv.slice(2);
if (first === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
if (first === "auth") {
  console.log(JSON.stringify({ loggedIn: true }));
  process.exit(0);
}

const out = (message) =>
  console.log(JSON.stringify({ session_id: "s1", ...message }));
const say = (text) =>
  out({
    type: "assistant",
    message: { content: [{ type: "text", text }] },
  });
const waiting = new Map();
let hookId;
const ask = (request) =>
  new Promise((resolve) => {
    const request_id = `r${waiting.size + 1}`;
    waiting.set(request_id, resolve);
    out({ type: "control_request", request_id, request });
  });

async function write(name) {
  const input = { file_path: path.resolve(name), content: "hello\n" };
  const id = "toolu_1";
  out({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id, name: "Write", input }],
    },
  });
  const hook =
    hookId &&
    (await ask({
      subtype: "hook_callback",
      callback_id: hookId,
      tool_use_id: id,
      input: {
        hook_event_name: "PreToolUse",
        tool_name: "Write",
        tool_input: input,
        tool_use_id: id,
        cwd: process.cwd(),
      },
    }));
  let verdict = hook
    ? hook.response?.hookSpecificOutput?.permissionDecision
    : "ask";
  if (verdict === "ask") {
    const answer = await ask({
      subtype: "can_use_tool",
      tool_name: "Write",
      input,
      tool_use_id: id,
    });
    verdict = answer.response.behavior;
  }
  const allowed = verdict === "allow";
  if (allowed) fs.writeFileSync(input.file_path, input.content);
  out({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: allowed ? "Written." : "Denied.",
          is_error: !allowed,
        },
      ],
    },
  });
  say(allowed ? `Wrote ${name}.` : `Did not write ${name}.`);
}

readline
  .createInterface({ input: process.stdin })
  .on("line", async (line) => {
    const message = JSON.parse(line);
    if (message.type === "control_request") {
      const id =
        message.request.hooks?.PreToolUse?.[0]?.hookCallbackIds?.[0];
      if (id) hookId = id;
      out({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: message.request_id,
          response: {
            models: [
              { value: "default", resolvedModel: "demo" },
              { value: "demo", displayName: "Demo model" },
            ],
          },
        },
      });
    } else if (message.type === "control_response") {
      waiting.get(message.response.request_id)?.(message.response);
    } else if (message.type === "user") {
      const text = JSON.stringify(message.message);
      const file = /write ([\w.]+)/.exec(text)?.[1];
      if (file) await write(file);
      else say("Hello from the demo model.");
      out({
        type: "result",
        result: "",
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
  })
  .on("close", () => process.exit(0));
