/** Writes RESULTS.md from results/*.json, so that no figure in it is typed by hand: node write-results.mjs */
import fs from "node:fs";
import path from "node:path";

const H = import.meta.dirname;
const read = (name) => JSON.parse(fs.readFileSync(path.join(H, "results", `${name}.json`), "utf8"));
const mean = (rows, of) => rows.reduce((sum, row) => sum + of(row), 0) / rows.length;
const count = (x) => Math.round(x).toLocaleString("en-US");
const passed = (checks) => `${checks.filter((c) => c.pass).length} of ${checks.length}`;
const kind = (rows, name) => rows.flatMap((r) => r.checks.filter((c) => c.kind === name));

const NAMES = {
  none: "No chat, only the project",
  before: "The packet before",
  alone: "The packet now, without its search",
  after: "**The packet now**",
  summary: "A summary by the same model",
  whole: "The whole chat",
};

function table(rows, money) {
  const head = ["What the next model got", "Characters", "Jobs perfect", "Agreed things", "Seconds", "Tokens read", ...(money ? ["Cost"] : [])];
  const line = (cells) => `| ${cells.join(" | ")} |`;
  const body = Object.keys(NAMES).flatMap((way) => {
    const mine = rows.filter((r) => r.way === way);
    if (mine.length === 0) return [];
    return [
      line([
        NAMES[way],
        count(mean(mine, (r) => r.chars)),
        `${mine.filter((r) => r.checks.every((c) => c.pass)).length} of ${mine.length}`,
        passed(kind(mine, "agreed")),
        count(mean(mine, (r) => r.seconds + (r.made?.seconds ?? 0))),
        count(mean(mine, (r) => r.read + r.cached + (r.made?.read ?? 0))),
        ...(money ? [`$${mean(mine, (r) => r.cost + (r.made?.cost ?? 0)).toFixed(3)}`] : []),
      ]),
    ];
  });
  return [line(head), `|---|${"---:|".repeat(head.length - 1)}`, ...body].join("\n");
}

/** What our own packet still lost, by job. */
function missed(rows) {
  const times = new Map();
  for (const r of rows.filter((r) => r.way === "after")) for (const c of r.checks) if (!c.pass) times.set(`${r.name}: ${c.name}`, (times.get(`${r.name}: ${c.name}`) ?? 0) + 1);
  return times.size === 0 ? "- Nothing." : [...times].map(([what, n]) => `- ${what}${n > 1 ? ` (${n} times)` : ""}`).join("\n");
}

const haiku = read("haiku");
const luna = read("luna");
const works = kind([...haiku, ...luna], "works");

const page = `# Does the next model finish the job?

Measured on 30 December 2026. [handoff-recall](../handoff-recall/RESULTS.md) asks what the next model *knows*. This asks what it *does*: a real agent gets a half-done project and the earlier chat in one of several forms, is asked in a sentence to finish, and then we run what it made.

Another model wrote the jobs. It had not seen this code. There are four small programs, each with a chat of about 45,000 characters in which five things were agreed that the project does not show: a choice made with a short answer, an exact value, something that changed later, a way that had already failed, and a limit. After it come seven other chats, about 320,000 characters, and then the request. The four jobs were opened after the code was committed. A fifth one, in \`open\`, was for practice.

## Claude Haiku 5.5, every job twice

${table(haiku, true)}

For the summary, writing it is included.

## GPT-6 Luna in Codex, every job twice

${table(luna, false)}

The plain part of each job, without the agreed things, worked in ${passed(works)} checks.

## What the packet now still missed

In Claude:

${missed(haiku)}

In Codex:

${missed(luna)}

## What this does not show

- **A summary did slightly better in Claude.** It needs the first model to write it, and it costs several times as much. When that model has reached its limit, it can't.
- **The jobs are small,** a few minutes each, and the chats were written by a model. Real ones are messier.
- **Our checks were wrong at first.** We looked at the failures by hand. One check put its own data file in place of the app's settings, one counted a single mistake three times, and two servers sometimes got the same port. We corrected them and scored every run again. The packet before gained the most from that.
- After the runs we changed the packet once more, for chats that mostly fit. The packets of these four jobs stayed the same, character for character.

\`\`\`bash
pnpm build
node benchmarks/handoff-finish/finish.mjs sealed none,after,summary,whole haiku 2
node benchmarks/handoff-finish/collect.mjs benchmarks/handoff-finish/results/sealed-long-haiku haiku
node benchmarks/handoff-finish/write-results.mjs
\`\`\`

It runs real agents on your own plan, ${haiku.length + luna.length} small jobs for all of the above. \`BRIEF.md\` is what the writers of the jobs were given.
`;
fs.writeFileSync(path.join(H, "RESULTS.md"), page);
console.log("RESULTS.md written");
