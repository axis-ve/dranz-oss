import { useEffect, useState } from "react";
import { useAgent, useModels, useThreads } from "dranz/react";
import {
  Composer,
  AskDock,
  Button,
  CommandPalette,
  DiffView,
  HandoffRule,
  Message,
  MessageList,
  ModelPicker,
  ModelPickerHelp,
  ThreadSwitcher,
  type CommandItemDef,
} from "dranz/ui";
import { Settings } from "./Settings";
import { useTheme } from "./theme";

export function App() {
  const agent = useAgent();
  const models = useModels();
  const threads = useThreads();
  const { theme, setTheme } = useTheme();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const question = agent.approvals[0];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "k" || !(event.metaKey || event.ctrlKey))
        return;
      event.preventDefault();
      setPaletteOpen((open) => !open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commands: CommandItemDef[] = [
    {
      id: "new",
      group: "Actions",
      label: "New thread",
      sign: "plus",
      onSelect: threads.onNewThread,
    },
    ...(agent.busy
      ? [
          {
            id: "stop",
            group: "Actions",
            label: "Stop",
            sign: "stop" as const,
            onSelect: agent.stop,
          },
        ]
      : []),
    {
      id: "settings",
      group: "Actions",
      label: "Settings",
      sign: "settings",
      onSelect: () => setSettingsOpen(true),
    },
    ...threads.items
      .filter((t) => t.id !== threads.value)
      .map((t) => ({
        id: t.id,
        group: "Threads",
        label: t.title,
        hint: t.stateLabel,
        onSelect: () => threads.onValueChange(t.id),
      })),
    ...models.providers
      .filter((p) => p.available)
      .flatMap((p) =>
        p.models
          .filter((m) => !m.older)
          .map((m) => ({
            id: `${p.id} ${m.id}`,
            group: `Continue with ${p.label}`,
            label: m.label,
            onSelect: () =>
              models.onValueChange({ provider: p.id, model: m.id }),
          })),
      ),
  ];

  return (
    <main className="flex h-dvh flex-col">
      <header className="flex h-12 items-center gap-2 border-b px-2">
        <div className="flex min-w-0 flex-1">
          <ThreadSwitcher {...threads} />
        </div>
        <Button
          variant="ghost"
          size="dense"
          iconOnly
          sign="search"
          aria-label="Commands (⌘K)"
          onClick={() => setPaletteOpen(true)}
        />
        <Button
          variant="ghost"
          size="dense"
          iconOnly
          sign="settings"
          aria-label="Settings"
          onClick={() => setSettingsOpen(true)}
        />
      </header>

      <div className="min-h-0 flex-1">
        <MessageList
          key={agent.thread?.id}
          columnClassName="md:px-4"
          items={agent.messages}
          empty={
            <p className="text-sm text-muted-foreground">
              Start with one provider and switch at any time. The next
              one is told what happened.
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
          modelSlot={<ModelPicker {...models} side="top" />}
        />
      </footer>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        items={commands}
        placeholder="Find a thread, a model or an action"
      />
      <Settings
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        theme={theme}
        onThemeChange={setTheme}
      />
    </main>
  );
}
