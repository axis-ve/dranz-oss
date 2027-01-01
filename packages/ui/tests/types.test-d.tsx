import { expectTypeOf } from "vitest";
import type { DiffFile, MessageData } from "@dranz-oss/ui";
import { MessageList } from "@dranz-oss/ui";

/** Checked by `pnpm typecheck`, never run. */
interface AgentMessage extends MessageData {
  changes?: DiffFile[];
}
declare const agentMessages: AgentMessage[];
declare const lines: Array<{ id: string; line: number }>;

export const cases = [
  <MessageList items={agentMessages} />,
  <MessageList items={agentMessages}>
    {(message) => {
      expectTypeOf(message).toEqualTypeOf<AgentMessage>();
      return message.changes?.length;
    }}
  </MessageList>,
  <MessageList items={lines}>
    {(item) => {
      expectTypeOf(item.line).toEqualTypeOf<number>();
      return item.line;
    }}
  </MessageList>,
  // @ts-expect-error Items that are not messages need a function that draws them.
  <MessageList items={lines} />,
];
