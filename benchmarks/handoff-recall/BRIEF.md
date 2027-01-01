# Write realistic coding sessions, with questions about them

You write test material. Each session is a long conversation between a developer and a coding agent, halfway through a job. After it, another model takes over. The questions find out what that model would need to know from the conversation.

Do not read any other file on this computer. You don't need to know how the conversations will be shortened, and you should not guess.

## Each session

One JSON file: `<folder>/<id>.json`

```json
{
  "id": "invoice-rounding",
  "project": "one line about the project",
  "turns": [{ "role": "user", "content": "…" }, { "role": "assistant", "content": "…" }],
  "next": "what the developer asks right after the switch",
  "probes": [
    { "kind": "finding", "question": "…", "answer": "…", "accept": ["regex", "regex"], "reject": ["regex"] }
  ]
}
```

- 44 to 60 turns, user and assistant by turns, starting with the user. **Together 45,000 to 65,000 characters.** Check this with a script, and make it longer when it falls short.
- Write like real people. Developers write short, uneven, sometimes with typos: "yes", "the second one", "no, revert that", "hm ok but why". The agent's messages are longer: what it read, what it found, code it changed (with file and function names), command output, options it offers, questions it asks.
- Things change. Something is decided and later replaced. Something is tried and does not work. A few topics are finished and don't matter any more.
- Important facts are spread over the whole session, most of them in the first two thirds. Do not repeat them later as a summary, and don't have anybody announce "important:" or "rule:" each time. Say things the way they come up.
- Different kinds of projects and languages. No real companies or people, no secrets.

## The ten questions of each session

One for each kind, all answerable from the conversation alone, and **not** from general knowledge:

1. `instruction`: something the developer asked for early on, about how to work or what to avoid.
2. `short-yes`: the developer agreed or chose with a few words ("yeah do that", "2nd one"). Ask what exactly was agreed.
3. `finding`: a cause or fact that the agent found out.
4. `failed`: something that was tried and did not work, and why.
5. `replaced`: a decision that was changed later. Ask what holds now. `reject` matches the old answer.
6. `place`: the file, function or setting where something was changed or lives.
7. `value`: an exact number, name or flag that the agent determined or chose.
8. `open`: something that still has to be done, mentioned earlier and not done.
9. `preference`: a taste or habit the developer showed.
10. `reason`: why something was decided.

Ask so that the answer is short (one to twelve words). `accept` holds one or more JavaScript regular expressions, used without regard to upper and lower case. An answer is right when **every** one of them matches it, so keep them few and forgiving: allow other spellings and word orders. `reject` may be empty. Do not give the answer away in the question or in `next`.

Before you finish, check with a script that every file is valid JSON, that turns alternate, that the length is right, and that each `answer` passes its own `accept` and `reject`. Read each question again and make sure that the conversation really answers it, and only one way.
