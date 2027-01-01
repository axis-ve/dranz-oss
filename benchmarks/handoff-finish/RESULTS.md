# Does the next model finish the job?

Measured on 30 December 2026. [handoff-recall](../handoff-recall/RESULTS.md) asks what the next model *knows*. This asks what it *does*: a real agent gets a half-done project and the earlier chat in one of several forms, is asked in a sentence to finish, and then we run what it made.

Another model wrote the jobs. It had not seen this code. There are four small programs, each with a chat of about 45,000 characters in which five things were agreed that the project does not show: a choice made with a short answer, an exact value, something that changed later, a way that had already failed, and a limit. After it come seven other chats, about 320,000 characters, and then the request. The four jobs were opened after the code was committed. A fifth one, in `open`, was for practice.

## Claude Haiku 5.5, every job twice

| What the next model got | Characters | Jobs perfect | Agreed things | Seconds | Tokens read | Cost |
|---|---:|---:|---:|---:|---:|---:|
| No chat, only the project | 170 | 0 of 8 | 0 of 40 | 40 | 196,247 | $0.011 |
| The packet before | 16,721 | 0 of 8 | 28 of 40 | 60 | 294,791 | $0.016 |
| The packet now, without its search | 41,341 | 5 of 8 | 37 of 40 | 65 | 411,924 | $0.019 |
| **The packet now** | 41,341 | 5 of 8 | 37 of 40 | 71 | 502,987 | $0.022 |
| A summary by the same model | 29,207 | 6 of 8 | 38 of 40 | 98 | 436,374 | $0.170 |
| The whole chat | 369,730 | 8 of 8 | 40 of 40 | 78 | 1,627,164 | $0.272 |

For the summary, writing it is included.

## GPT-6 Luna in Codex, every job twice

| What the next model got | Characters | Jobs perfect | Agreed things | Seconds | Tokens read |
|---|---:|---:|---:|---:|---:|
| The packet before | 16,721 | 1 of 8 | 31 of 40 | 237 | 540,842 |
| **The packet now** | 41,341 | 7 of 8 | 39 of 40 | 236 | 887,957 |
| The whole chat | 369,730 | 8 of 8 | 40 of 40 | 198 | 1,748,227 |

The plain part of each job, without the agreed things, worked in 216 of 216 checks.

## What the packet now still missed

In Claude:

- bus-timetable: uses village (Athens) time even when the machine runs on UTC
- garden-log: reads the old Windows-1252 export without mangling letters
- library-fines: old-style dates are read day first

In Codex:

- bus-timetable: uses village (Athens) time even when the machine runs on UTC

## What this does not show

- **A summary did slightly better in Claude.** It needs the first model to write it, and it costs several times as much. When that model has reached its limit, it can't.
- **The jobs are small,** a few minutes each, and the chats were written by a model. Real ones are messier.
- **Our checks were wrong at first.** We looked at the failures by hand. One check put its own data file in place of the app's settings, one counted a single mistake three times, and two servers sometimes got the same port. We corrected them and scored every run again. The packet before gained the most from that.
- After the runs we changed the packet once more, for chats that mostly fit. The packets of these four jobs stayed the same, character for character.

```bash
pnpm build
node benchmarks/handoff-finish/finish.mjs sealed none,after,summary,whole haiku 2
node benchmarks/handoff-finish/collect.mjs benchmarks/handoff-finish/results/sealed-long-haiku haiku
node benchmarks/handoff-finish/write-results.mjs
```

It runs real agents on your own plan, 72 small jobs for all of the above. `BRIEF.md` is what the writers of the jobs were given.
