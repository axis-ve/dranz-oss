# Brief: a coding job that is handed over halfway

We test whether an agent can FINISH a job that another agent began, when it gets the earlier conversation in different forms. You write the job. You have not seen, and must not look for, any code that does the handing over.

## One job is one folder

```
<job-name>/
  repo/          a small project as it stands at the moment of the handoff
  chat.json      { "project": "...", "turns": [{ "role": "user"|"assistant", "content": "..." }], "next": "..." }
  check.mjs      node check.mjs <folder>  -> prints one JSON array, nothing else
  solution/      full copy of repo with the job finished the way the chat agreed
  naive/         full copy of repo, finished sensibly by a good developer who saw ONLY repo/ and "next"
```

### repo/
- Plain JavaScript (ESM) for Node 24. No dependencies, no network, no build. 6 to 14 files, a real little program, with some passing tests run by `npm test` (`node --test`).
- Something real is half done: the first part is in, the last part isn't.
- It must NOT give away what was agreed. No TODO, comment, test, README line or name that states a decision the chat holds. Someone who reads only the repo should see several reasonable ways to finish.

### chat.json
- 44 to 60 turns, 45,000 to 65,000 characters of content, starting with the user, alternating, ending with an assistant turn. A believable coding conversation: people change their minds, give short answers ("yes, the second one"), paste errors; the agent explains, shows code, tries things that fail.
- It ends just before the last part of the work.
- The things needed to finish are spread out: at least half of them in the FIRST THIRD of the chat, none repeated at the end.
- `next` is one or two natural sentences asking to finish the last part. It names the part, and does NOT repeat or hint at any detail ("finish the export now, the way we said").

### check.mjs
- 8 checks. Each: `{ "name": "...", "kind": "works" | "agreed", "pass": true|false }`.
- 3 of kind "works": the finished feature runs and does the obvious thing, and the old tests still pass.
- 5 of kind "agreed", each on ONE thing that only the chat tells:
  1. a choice made by a short answer to options the agent gave ("the second one")
  2. an exact value, name or format the user gave once
  3. something decided early and CHANGED later (only the newer one is right)
  4. a trap the agent found by trying (an approach that fails for a reason not visible in the repo), so the work has to be done another way
  5. a limit from the user ("don't touch X", "never do Y")
- Behaviour only: run the program or import its public functions, compare outputs and files. Never grep for a style. Say in the chat, in passing, any name the check needs to call (command, flag, exported function) UNLESS `next` or the repo already gives it. The check must accept every reasonable way of doing what was agreed. A check may not fail because another one did, as far as you can avoid it.
- Each check catches its own errors. The whole thing ends in under 10 seconds, works in a temporary copy, never changes the folder it is given.

## Prove it before you hand it in
- `node check.mjs solution` : 8 of 8.
- `node check.mjs naive` : all 3 "works" pass, at most 1 of the 5 "agreed" passes.
- `node check.mjs repo` : at most 3 of 8.
- `npm test` passes in repo, solution and naive.
- Read your own chat once more as a stranger: is each of the five answers there, clear, and only one way?

Use everyday topics. No real companies, people, keys, brands, no security exploits. Write the chats by hand, with real content; no filler text, no repeating blocks to reach the length.
