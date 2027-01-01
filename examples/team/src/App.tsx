import { useState } from "react";
import { useAgent, useModels, useThreads } from "dranz/react";
import {
  AskDock,
  Button,
  branchesFromSwarm,
  Composer,
  DiffView,
  MergeStream,
  Message,
  MessageList,
  ModelPicker,
  ModelPickerHelp,
  Swarm,
  Truncate,
} from "dranz/ui";

export function App() {
  const agent = useAgent();
  const models = useModels();
  const { onNewThread } = useThreads();
  const question = agent.approvals[0];
  const [team, setTeam] = useState(false);

  return (
    <main className="flex h-dvh flex-col">
      <header className="flex h-12 items-center border-b px-4">
        <h1 className="min-w-0 flex-1 text-sm font-medium">
          <Truncate>{agent.project ?? "Coding agent"}</Truncate>
        </h1>
        <Button
          variant="ghost"
          size="dense"
          sign="plus"
          onClick={onNewThread}
        >
          New task
        </Button>
      </header>

      <div className="min-h-0 flex-1">
        <MessageList
          key={agent.thread?.id}
          columnClassName="md:px-4"
          items={agent.messages}
          empty={
            <p className="text-sm text-muted-foreground">
              It asks before it changes anything.
            </p>
          }
          announcement={agent.announcement}
        >
          {(message) => (
            <Message
              message={message}
              extra={
                <>
                  {message.swarm ? (
                    <Swarm
                      snapshot={message.swarm}
                      maxWorkers={agent.maxAgents}
                    />
                  ) : null}
                  {message.swarm ? (
                    <MergeStream
                      brief
                      branches={branchesFromSwarm(message.swarm)}
                    />
                  ) : null}
                  {message.changes ? (
                    <DiffView title="Changes" files={message.changes} />
                  ) : null}
                </>
              }
            />
          )}
        </MessageList>
      </div>

      <footer className="mx-auto w-full max-w-3xl space-y-2 p-4 pt-0">
        <ModelPickerHelp {...models} />
        {agent.error ? (
          <p role="alert" className="text-sm text-stop-ink">
            {agent.error}
          </p>
        ) : null}
        {question ? (
          <AskDock
            key={question.id}
            request={question}
            onDecide={agent.answer}
          />
        ) : null}
        <Composer
          {...agent.composer}
          onSubmit={(text) =>
            void agent.send(
              text,
              team ? { agents: agent.maxAgents } : {},
            )
          }
          onToggleSwarm={() => setTeam((on) => !on)}
          swarmActive={team}
          modelSlot={<ModelPicker {...models} side="top" />}
        />
      </footer>
    </main>
  );
}
