# Does the next model know what it needs?

Measured on 30 December 2026. A packet that is smaller than the chat is only better if the next model still knows what it needs. So this does not measure size. It asks the next model ten questions about each chat, one for each kind of thing that tends to get lost, and marks the answers with fixed rules.

The chats and the questions were written by another model that had not seen this code. The eight sealed ones were opened after the code was committed. Since then we have used them to check later changes, so the rows for the packet are no longer from chats we had never seen. The four jobs in [handoff-finish](../handoff-finish/RESULTS.md) are.

## One long thread: eight jobs, 474 messages, 364,000 characters

| What the next model got | Characters | Claude Haiku 5.5 | GPT-6 Luna in Codex |
|---|---:|---:|---:|
| The whole chat | 369,256 | 78 of 80 | 80 of 80 |
| A summary by the same model | 33,260 | 55 of 80 | |
| The packet before | 15,854 | 21 of 80 | 23 of 80 |
| The packet alone | 44,982 | 34 of 80 | 46 of 80 |
| **The packet, and looking back** | 44,982 | **73 of 80** | **80 of 80** |

For Claude, ten questions cost $0.129 with the whole chat and $0.009 with the packet and looking back. Its 73 is the average of two runs, 75 and 71. An earlier version of this page said 75, from one run of the packet before it looked things up for the request. That one gave Codex 78.

## Eight ordinary chats, about 45,000 characters each

| What the next model got | Characters | Claude Haiku 5.5 |
|---|---:|---:|
| The whole chat | 46,191 | 79 of 80 |
| The packet before | 10,315 | 42 of 80 |
| **The packet** | 45,428 | **78 of 80** |
| The packet, and looking back | 45,428 | 77 of 80 |

## What changed

1. **More room.** At most 48,000 characters, about 12,000 tokens, instead of 24,000. The conversation also gets the room that the rest of the packet leaves. An ordinary chat now goes nearly whole.
2. **A short answer keeps its question.** "Yes, the second one" goes with the options it chose from.
3. **What the agent found goes too.** From each reply that is left out, the lines with causes, failures, changes and open work. No model is involved.
4. **What is asked now decides.** When more than a third of a chat has to be left out, the packet looks up what was said about the request, and takes it along with the messages beside it. It is a plain word search, without a model. When most of a chat fits, nothing changes: a first version took the room anyway, and ordinary chats fell from 78 to 71.
5. **Looking back.** `search_conversation` finds what was said in the thread, word for word, on this computer. The packet says so beside the request, where it is read last.

## What this does not show

- **Looking back takes steps.** Codex read more tokens in all than with the whole chat (about 124,000 against 102,000), most of them from its cache. Ten questions at once is also more than a job usually needs.
- **Without the tool it is weaker** on a very long thread: 34 and 46 of 80. A provider's own app has the tool only when the host app registers the MCP server.
- **Chats written by a model** are tidier than real ones, and most runs were done once.
- **It asks what the next model knows,** not whether it finishes the job. For that, see [handoff-finish](../handoff-finish/RESULTS.md).
- **Codex had its commands switched off,** so that it could not look for the test files. Only its row for the whole chat is from an earlier run where it had them.

```bash
pnpm build
LONG=1 node benchmarks/handoff-recall/run.mjs sealed whole,summary,after,after+look haiku
```
