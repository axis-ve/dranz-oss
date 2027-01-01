import { useState } from "react";
import { api, useData } from "dranz/react";
import {
  Button,
  Card,
  CardContent,
  EmptyState,
  Input,
  Markdown,
} from "dranz/ui";

interface Note {
  id: string;
  text: string;
}

export function App() {
  const { data: notes = [], error } = useData<Note[]>("/notes");
  const [text, setText] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const attempt = async (work: () => Promise<unknown>) => {
    setProblem("");
    try {
      await work();
    } catch (err) {
      setProblem((err as Error).message);
    }
  };
  const add = () =>
    attempt(async () => {
      await api("/notes", { text });
      setText("");
    });
  const sumUp = async () => {
    setBusy(true);
    setSummary("");
    await attempt(() =>
      api("/summary", {}, { onText: (t) => setSummary((s) => s + t) }),
    );
    setBusy(false);
  };

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
      <header className="flex h-8 items-center gap-2">
        <h1 className="flex-1 text-sm font-medium">Notes</h1>
        <Button
          variant="outline"
          disabled={busy || notes.length === 0}
          onClick={() => void sumUp()}
        >
          {busy ? "Summing up…" : "Sum up"}
        </Button>
      </header>

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Input
          aria-label="Note"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" size="lg">
          Add
        </Button>
      </form>

      {(problem || error) && (
        <p role="alert" className="text-sm text-stop-ink">
          {problem || error}
        </p>
      )}
      {summary && (
        <Card title="Summary">
          <CardContent>
            <Markdown content={summary} />
          </CardContent>
        </Card>
      )}

      {notes.length === 0 ? (
        <EmptyState>Nothing written down yet.</EmptyState>
      ) : (
        <ul className="divide-y rounded-lg border">
          {notes.map((note) => (
            <li
              key={note.id}
              className="flex items-center gap-2 px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 wrap-anywhere">
                {note.text}
              </span>
              <Button
                variant="ghost"
                size="dense"
                iconOnly
                sign="close"
                aria-label={`Delete ${note.text}`}
                onClick={() =>
                  void attempt(() =>
                    api(`/notes/${note.id}`, undefined, {
                      method: "DELETE",
                    }),
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
