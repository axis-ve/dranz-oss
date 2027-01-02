"use client";

import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { cn } from "../lib/cn.js";
import { findFiles, inFolder } from "../lib/file-tree.js";
import { countText } from "../lib/format.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { useBothRefs } from "../lib/use-both-refs.js";
import { useFocusHeir } from "../lib/use-focus-heir.js";
import { Button } from "./Button.js";
import { CodeBlock } from "./CodeBlock.js";
import { FormError } from "./Field.js";
import { Input } from "./Input.js";
import { Markdown } from "./Markdown.js";
import { Sign, type SignName } from "./Sign.js";
import { PathText, Truncate } from "./Text.js";

/** A file to show, with the line to start at. */
export interface OpenFile {
  path: string;
  line?: number;
}

export interface FileBrowserProps extends Omit<ComponentProps<"div">, "children" | "defaultValue"> {
  /** The path of every file, from the top of the project. Leave it out while it is being read. */
  files?: readonly string[];
  /** There are more files than these. */
  more?: boolean;
  /** The list could not be read. With `onRetry` there is a button to try again. */
  failed?: boolean;
  onRetry?: () => void;
  /** What Git says has changed, as `checkout.dirtyFiles` has it. These come first, and each says so wherever it is listed. */
  changes?: ReadonlyArray<{ path: string; status: string }>;
  /** The open file, or null for the list. */
  value?: OpenFile | null;
  defaultValue?: OpenFile | null;
  onValueChange?: (file: OpenFile | null) => void;
  /** What the open file says. Leave it out while it is being read. */
  text?: string;
  /** Why the open file can't be shown. */
  error?: string;
  /** Shows "Changes" on a file that has changed. */
  onShowChanges?: (path: string) => void;
  /** Shows "Mention", to put a file's name into the message. */
  onMention?: (path: string) => void;
}

const LIST = cn(CARD_SURFACE, "divide-y divide-border");
const CHANGE: Record<string, { word: string; ink: string }> = {
  "??": { word: "New", ink: "text-ok-ink" },
  A: { word: "New", ink: "text-ok-ink" },
  R: { word: "Renamed", ink: "text-muted-foreground" },
};
const changeOf = (status: string) => CHANGE[status.trim()] ?? CHANGE[status.trim()[0] ?? ""] ?? { word: "Changed", ink: "text-wait-ink" };
const NO_FILES: readonly string[] = [];
const NO_CHANGES: NonNullable<FileBrowserProps["changes"]> = [];

function Row({ sign, onClick, note, children }: { sign: SignName; onClick: () => void; note?: ReactNode; children: ReactNode }) {
  return (
    <button
      type="button" onClick={onClick}
      className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent px-3 text-left text-sm text-foreground transition-colors hover:bg-muted focus-visible:-outline-offset-2 pointer-coarse:h-10"
    >
      <Sign name={sign} className="text-muted-foreground" />
      <span className="flex min-w-0 flex-1">{children}</span>
      {note}
    </button>
  );
}

/** The nearest box around an element that scrolls. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let up = element.parentElement; up; up = up.parentElement) if (/auto|scroll/.test(getComputedStyle(up).overflowY)) return up;
  return null;
}

function FileView({ file, text, error, onBack, onShowChanges, onMention }: { file: OpenFile; onBack: () => void; onShowChanges?: () => void } & Pick<FileBrowserProps, "text" | "error" | "onMention">) {
  const { path, line } = file;
  // At a line there is nothing to see in the formatted text.
  const [source, setSource] = useState(line !== undefined);
  const code = useRef<HTMLDivElement>(null);
  const led = useRef(false);
  const markdown = /\.mdx?$/i.test(path);

  useEffect(() => {
    const words = code.current?.querySelector("code");
    const box = words && scrollerOf(words.closest("pre") ?? words);
    // Once: a file that is read again while an agent works on it stays where its reader is.
    if (!line || led.current || !words || !box) return;
    led.current = true;
    const { top, height } = words.getBoundingClientRect();
    // As tall as a line really is. A few above it, so that it is seen in its place.
    const step = height / words.textContent!.split("\n").length;
    box.scrollTop += top - box.getBoundingClientRect().top + (line - 4) * step;
  }, [text, line, source]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="dense" iconOnly aria-label="Back to the files" title="Back to the files" onClick={onBack}>
          <Sign name="open-row" className="rotate-180" />
        </Button>
        <PathText path={path} className="flex-[1_1_8rem] text-sm font-medium text-foreground" />
        {markdown && text !== undefined ? <Button variant="ghost" size="dense" onClick={() => setSource(!source)}>{source ? "Show formatted" : "Show source"}</Button> : null}
        {onShowChanges ? <Button variant="outline" size="dense" onClick={onShowChanges}>Changes</Button> : null}
        {onMention ? <Button variant="outline" size="dense" title="Puts its name into your message" onClick={() => onMention(path)}>Mention</Button> : null}
      </div>
      {error ? <FormError>{error}</FormError> : null}
      {text !== undefined ? (
        <div ref={code} className={CARD_SURFACE}>
          {markdown && !source ? <Markdown content={text} className="p-3" /> : <CodeBlock bare code={text} language={path.split(".").pop()} />}
        </div>
      ) : null}
    </>
  );
}

/** The files of a project: what changed first, then folder by folder, or by name. Press one to read it in place of the list. It reads nothing itself: you give it the text. */
export function FileBrowser({
  files, more = false, failed = false, onRetry, changes = NO_CHANGES, value, defaultValue = null, onValueChange, text, error, onShowChanges, onMention, className, ref, ...rest
}: FileBrowserProps) {
  const [file, setFile] = useControllableState<OpenFile | null>({ prop: value, defaultProp: defaultValue, onChange: onValueChange });
  const [folder, setFolder] = useState("");
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  // The row that was pressed goes with the list, and the way back with the file.
  const leaves = useFocusHeir(() => root.current?.querySelector("button"));
  const all = files ?? NO_FILES;
  const status = useMemo(() => new Map(changes.map((change) => [change.path, change.status])), [changes]);
  const changed = useMemo(() => { const known = new Set(all); return changes.filter((change) => known.has(change.path)).map((change) => change.path); }, [changes, all]);
  const view = useMemo(() => inFolder(all, folder), [all, folder]);
  const found = useMemo(() => (query.trim() ? findFiles(all, query) : null), [all, query]);

  const open = (path: string) => setFile({ path });
  const note = (path: string) => {
    const is = status.get(path);
    return is === undefined ? null : <span className={cn("shrink-0 text-xs", changeOf(is).ink)}>{changeOf(is).word}</span>;
  };
  const paths = (list: readonly string[]) => (
    <div className={LIST}>
      {list.map((path) => <Row key={path} sign="file" note={note(path)} onClick={() => open(path)}><PathText path={path} /></Row>)}
    </div>
  );

  return (
    <div ref={useBothRefs(root, ref)} data-slot="file-browser" className={cn("flex w-full min-w-0 flex-col font-sans", file ? "gap-3" : "gap-4", className)} {...rest}>
      {file ? (
        <div key="file" ref={leaves} className="contents">
          <FileView
            key={`${file.path}:${file.line ?? ""}`} file={file} text={text} error={error} onMention={onMention} onBack={() => setFile(null)}
            onShowChanges={onShowChanges && status.has(file.path) ? () => onShowChanges(file.path) : undefined}
          />
        </div>
      ) : (
        <div key="list" ref={leaves} className="contents">
          <Input
            type="search" aria-label="Find a file" placeholder="Find a file" value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && found?.[0]) open(found[0]); }}
          />
          {failed ? (
            <div className="flex items-center justify-between gap-3">
              <FormError>The files could not be read.</FormError>
              {onRetry ? <Button variant="outline" size="dense" onClick={onRetry}>Try again</Button> : null}
            </div>
          ) : !files ? null : found ? (
            found.length === 0 ? <p className="m-0 text-sm text-muted-foreground">No file has that in its name.</p> : paths(found)
          ) : (
            <>
              {changed.length > 0 && !folder ? (
                <section className="flex flex-col gap-2">
                  <h3 className="m-0 text-xs text-muted-foreground">Changed</h3>
                  {paths(changed)}
                </section>
              ) : null}
              <section className="flex flex-col gap-2">
                <h3 className="m-0 text-xs text-muted-foreground">{folder ? "In this folder" : "All files"}</h3>
                {all.length === 0 ? <p className="m-0 text-sm text-muted-foreground">This folder has no files yet.</p> : (
                  <div className={LIST}>
                    {folder ? <Row sign="arrow-up" onClick={() => setFolder(folder.split("/").slice(0, -1).join("/"))}><PathText path={folder} className="text-muted-foreground" /></Row> : null}
                    {view.folders.map((name) => (
                      <Row key={name} sign="folder" note={<Sign name="open-row" className="text-muted-foreground" />} onClick={() => setFolder(folder ? `${folder}/${name}` : name)}><Truncate>{name}</Truncate></Row>
                    ))}
                    {view.files.map((name) => {
                      const path = folder ? `${folder}/${name}` : name;
                      return <Row key={name} sign="file" note={note(path)} onClick={() => open(path)}><Truncate>{name}</Truncate></Row>;
                    })}
                  </div>
                )}
              </section>
              {more ? <p className="m-0 text-xs text-muted-foreground">Shows the first {countText(all.length, "file")}.</p> : null}
            </>
          )}
        </div>
      )}
    </div>
  );
}
