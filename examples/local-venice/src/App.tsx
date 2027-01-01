import { useState } from "react";
import { useAgent, useModels, useThreads } from "dranz/react";
import {
  AskDock,
  Button,
  Composer,
  ConfirmDialog,
  DiffView,
  HandoffRule,
  Message,
  MessageList,
  ModelPicker,
  ModelPickerHelp,
  Notice,
  Picks,
  ThreadSwitcher,
} from "dranz/ui";

const MODES = [
  { value: "local_only", label: "Local only" },
  { value: "local_first", label: "Local first" },
  { value: "venice_only", label: "Venice only" },
] as const;

export function App() {
  const agent = useAgent();
  const models = useModels();
  const threads = useThreads();
  const [pickerOpen, setPickerOpen] = useState(false);
  const { routing } = agent;
  const question = agent.approvals[0];

  return (
    <main className="flex h-dvh flex-col">
      <header className="flex min-h-12 flex-wrap items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1 basis-40">
          <ThreadSwitcher {...threads} />
        </div>
        {routing ? (
          <Picks
            aria-label="Where this thread may run"
            value={routing.mode}
            onValueChange={routing.onModeChange}
            items={MODES}
          />
        ) : null}
      </header>

      <div className="min-h-0 flex-1">
        <MessageList
          key={agent.thread?.id}
          columnClassName="md:px-4"
          items={agent.messages}
          empty={
            <p className="text-sm text-muted-foreground">
              This starts on your computer. It asks before anything is
              sent to Venice.
            </p>
          }
          announcement={agent.announcement}
        >
          {(message) => (
            <div className="flex flex-col gap-3">
              {message.handoff ? (
                <HandoffRule
                  packet={message.handoff}
                  targetModelLabel={message.modelLabel}
                />
              ) : null}
              <Message
                message={message}
                extra={
                  message.changes ? (
                    <DiffView title="Changes" files={message.changes} />
                  ) : null
                }
              />
            </div>
          )}
        </MessageList>
      </div>

      <footer className="mx-auto w-full max-w-3xl space-y-2 p-4 pt-0">
        {routing?.offer ? (
          <Notice
            action={
              <Button
                variant="outline"
                size="dense"
                onClick={routing.onAcceptOffer}
              >
                Continue on Venice
              </Button>
            }
          >
            {routing.offer}
          </Notice>
        ) : null}
        {routing?.needsModel ? (
          <Notice
            tone="wait"
            action={
              <Button
                variant="outline"
                size="dense"
                onClick={() => setPickerOpen(true)}
              >
                Choose a model
              </Button>
            }
          >
            Venice models cost different amounts, so pick the one to
            use.
          </Notice>
        ) : (
          <ModelPickerHelp {...models} />
        )}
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
          modelSlot={
            <>
              <ModelPicker
                {...models}
                open={pickerOpen}
                onOpenChange={setPickerOpen}
                side="top"
              />
              <span className="truncate text-xs text-muted-foreground">
                {routing?.place}
              </span>
            </>
          }
        />
      </footer>

      <ConfirmDialog
        open={Boolean(routing?.leavingTo)}
        onOpenChange={(open) =>
          !open && routing?.onAnswerLeaving(false)
        }
        title={`Send this thread to ${routing?.leavingTo ?? "Venice"}?`}
        description="It has stayed on your computer so far. Your messages and the files it reads will be sent, without the keys and passwords it recognizes. You are asked once per thread."
        confirmLabel="Send it"
        onConfirm={() => routing?.onAnswerLeaving(true)}
      />
    </main>
  );
}
