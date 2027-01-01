# Benchmarks

What we measured, how, and where it does worse. Every folder has its own results and the script that made them.

| Folder | The question |
| --- | --- |
| [handoff-recall](handoff-recall/RESULTS.md) | After a switch, how much does the next model still know? |
| [handoff-finish](handoff-finish/RESULTS.md) | Can the next agent finish the job the way it was agreed? |
| [handoff-fair](handoff-fair/README.md) | Is a handoff better than good notes of the same size? It is not: both passed 10 of 10, and the notes took less time. |
| [memory-recall](memory-recall/RESULTS.md) | Does the right note turn up at the right time? |

`results.json` holds the timings of the permission rules, the packets and the database on one computer. Make your own with:

```bash
pnpm build
pnpm bench          # no model is asked
pnpm bench:memory
```

The runs with a real model cost money or use your plan, so nothing starts them by itself. Each script says at the top how to run it.
