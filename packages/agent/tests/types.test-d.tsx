import { useAgent, useModels, useThreads, type AgentMessage } from "@dranz-oss/agent/react";
import { AskDock, Composer, DiffView, HandoffRule, Message, MessageList, ModelPicker, ThreadSwitcher, type MessageData } from "@dranz-oss/ui";

/** What the hooks return goes straight into the kit. If a shape drifts, this stops compiling. */
export function Fits() {
  const agent = useAgent();
  const fits: MessageData[] = agent.messages satisfies AgentMessage[];
  return (
    <>
      <ThreadSwitcher {...useThreads()} />
      <MessageList items={fits} announcement={agent.announcement} />
      <MessageList items={agent.messages}>
        {(message) => (
          <>
            {message.handoff ? <HandoffRule packet={message.handoff} /> : null}
            <Message message={message} extra={message.changes ? <DiffView title="Changes" files={message.changes} /> : null} />
          </>
        )}
      </MessageList>
      {agent.approvals[0] ? <AskDock request={agent.approvals[0]} onDecide={agent.answer} /> : null}
      <Composer {...agent.composer} modelSlot={<ModelPicker {...useModels()} />} />
    </>
  );
}
