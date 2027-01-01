# For Claude Code

From recordings of 22 builds with this kit. These cost the most:

- **Reading compiled code.** One build read 305,000 characters of `dist`, for a page of 16,000 that had the answer. Read `AGENTS.md` once and trust it.
- **Building around the kit.** Your own server beside ours means you pay for both. If `createAgentServer` seems not to fit, look in `node_modules/dranz/docs/` first.
- **Testing the same thing again.** No test server, no second script, no extra browser run beside `npm run check`.
- **Many small steps.** Every step reads everything again. Write each file whole, in one go.

Keep talk short: no plan document, no recap of what the person said. When they say something looks wrong, look at that first. Do not explain why it is fine.
