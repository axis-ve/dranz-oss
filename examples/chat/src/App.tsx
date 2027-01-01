import { useAgent, useModels, useThreads } from "dranz/react";
import {
  Composer,
  Button,
  MessageList,
  ModelPicker,
  ModelPickerHelp,
} from "dranz/ui";

export function App() {
  const agent = useAgent();
  const models = useModels();
  const { onNewThread } = useThreads();

  return (
    <main className="flex h-dvh flex-col">
      <header className="flex h-12 items-center border-b px-4">
        <h1 className="flex-1 text-sm font-medium">Chat</h1>
        <Button
          variant="ghost"
          size="dense"
          sign="plus"
          onClick={onNewThread}
        >
          New chat
        </Button>
      </header>

      <div className="min-h-0 flex-1">
        <MessageList
          key={agent.thread?.id}
          columnClassName="md:px-4"
          items={agent.messages}
          empty={
            <p className="text-sm text-muted-foreground">
              This chat cannot read your files or run commands.
            </p>
          }
          announcement={agent.announcement}
        />
      </div>

      <footer className="mx-auto w-full max-w-3xl space-y-2 p-4 pt-0">
        <ModelPickerHelp {...models} />
        {agent.error ? (
          <p role="alert" className="text-sm text-stop-ink">
            {agent.error}
          </p>
        ) : null}
        <Composer
          {...agent.composer}
          modelSlot={<ModelPicker {...models} side="top" />}
        />
      </footer>
    </main>
  );
}
