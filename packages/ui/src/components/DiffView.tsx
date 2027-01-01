"use client";

import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { looksLikePath } from "../lib/agent-words.js";
import { cn } from "../lib/cn.js";
import { countLines, diffLines, type DiffFile, type DiffLine } from "../lib/diff.js";
import { countText } from "../lib/format.js";
import { escapeHiddenText } from "../lib/hidden-text.js";
import { highlighter } from "../lib/highlighter.js";
import { useKeptOpen } from "../lib/kept-open.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { Sign } from "./Sign.js";
import { PathText, Truncate } from "./Text.js";

export interface DiffViewProps extends Omit<ComponentProps<"div">, "children" | "title"> {
  /** The file's path, or a name for the whole change. A path also decides the colours of the code. */
  title: string;
  /** One fact beside the title. With `files` it defaults to how many there are. */
  summary?: string;
  /** One file's diff. */
  diffText?: string;
  /** One file's lines, in place of `diffText`. `compareTexts` makes them from two texts. */
  lines?: DiffLine[];
  /** Several files, each opening on its own. `parseUnifiedDiff` makes these from `git diff`. */
  files?: DiffFile[];
  /** Lines shown per file before the rest is asked for. */
  maxLinesPerFile?: number;
  /** No frame and no ground of its own, for a place inside another panel. */
  flush?: boolean;
}

const LINE = "flex min-w-full pr-3 no-underline";
const NUMBER = "w-10 shrink-0 text-right tabular-nums text-muted-foreground select-none";
const MARK = "mr-1 ml-2 w-4 shrink-0 text-center text-muted-foreground select-none";

/** Each side is coloured as its own text, so a removed line never changes how an added one reads. */
function colour(lines: DiffLine[], path: string, colours: ReturnType<typeof highlighter.use>): ReactNode[] {
  const safe = lines.map((line) => escapeHiddenText(line.text));
  const out: ReactNode[] = [...safe];
  if (!colours) return out;
  const language = colours.languageOf(path);
  for (const side of ["del", "ins"] as const) {
    const own = lines.flatMap((line, i) => (line.kind === side || line.kind === "ctx" ? [i] : []));
    colours.highlightLines(own.map((i) => safe[i]!), language).forEach((node, n) => {
      out[own[n]!] = node;
    });
  }
  return out;
}

function Row({ line, numbered, children }: { line: DiffLine; numbered: boolean; children: ReactNode }) {
  const mark = line.kind === "ins" ? "+" : line.kind === "del" ? "−" : "";
  // <ins> and <del> tell a screen reader what the sign tells everyone else.
  const Line = line.kind === "ins" ? "ins" : line.kind === "del" ? "del" : "span";
  const aside = line.kind === "hunk" || line.kind === "note";
  return (
    <Line className={cn(LINE, aside && "text-muted-foreground", line.kind === "hunk" && "not-first:mt-2 not-first:border-t not-first:border-border not-first:pt-2")}>
      {numbered ? <span className={NUMBER} aria-hidden="true">{line.number}</span> : null}
      <span className={cn(MARK, line.kind === "del" && "font-semibold text-stop-ink", line.kind === "ins" && "font-semibold text-ok-ink")} aria-hidden="true">{mark}</span>
      <span className={cn(!aside && (line.kind === "del" ? "text-muted-foreground" : "text-foreground"))}>{children || " "}</span>
    </Line>
  );
}

/** What a file has to show, from its lines when it brings them. */
const contentOf = (file: Pick<DiffFile, "diffText" | "lines">) =>
  file.lines ? { lines: file.lines, ...countLines(file.lines), binary: false } : diffLines(file.diffText ?? "");

function DiffBody({ file, path, maxLines }: { file: Pick<DiffFile, "diffText" | "lines">; path: string; maxLines: number }) {
  const [all, setAll] = useState(false);
  const { lines, binary } = useMemo(() => contentOf(file), [file.diffText, file.lines]);
  const shown = all ? lines : lines.slice(0, maxLines);
  const colours = highlighter.use();
  const nodes = useMemo(() => colour(shown, path, colours), [lines, all, maxLines, path, colours]);
  const hidden = lines.length - shown.length;
  const numbered = lines.some((line) => line.number !== null);

  if (lines.length === 0) {
    return <p className="m-0 px-3 py-3 text-xs text-muted-foreground">{binary ? "A binary file. There is no text to compare." : "No text changes to show."}</p>;
  }
  return (
    <>
      <pre
        tabIndex={0} role="group" aria-label={`Changes in ${path}`}
        className="m-0 overflow-x-auto py-2 font-mono text-xs/5 tracking-normal focus-visible:-outline-offset-2" // mono-ok: the diff
      >
        <code className="flex w-max min-w-full flex-col text-xs/5 font-[inherit]">
          {shown.map((line, i) => <Row key={i} line={line} numbered={numbered}>{nodes[i]}</Row>)}
        </code>
      </pre>
      {hidden > 0 ? (
        <button
          type="button" onClick={() => setAll(true)}
          className="flex h-8 w-full cursor-pointer items-center border-t border-border px-3 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:-outline-offset-2"
        >
          {`Show ${countText(hidden, "more line")}`}
        </button>
      ) : null}
    </>
  );
}

/** Two fixed columns, so counts line up from file to file. */
function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="grid shrink-0 grid-cols-2 gap-2 text-right text-xs tabular-nums">
      <span className="min-w-8 text-ok-ink"><span className="sr-only">Added </span>+{added}</span>
      <span className="min-w-8 text-stop-ink"><span className="sr-only">Removed </span>−{removed}</span>
    </span>
  );
}

const STATUS: Record<string, { word: string; ink?: string }> = {
  A: { word: "Added", ink: "text-ok-ink" }, D: { word: "Deleted", ink: "text-stop-ink" }, R: { word: "Renamed" }, M: { word: "Changed" },
};

/** A change this small is shown at once: folded, nobody would see what it is without a press. */
const SMALL = { files: 3, lines: 60 };

function FileSection({ file, counts, maxLines, small }: { file: DiffFile; counts: { added: number; removed: number }; maxLines: number; small: boolean }) {
  const status = file.status?.trim().charAt(0).toUpperCase();
  const known = status ? STATUS[status] : undefined;
  const [open, setOpen] = useKeptOpen(`file:${file.path}`, file.defaultOpen ?? small);
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen}>
      <Collapsible.Trigger className="group flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 bg-transparent px-3 text-left text-xs text-foreground transition-colors hover:bg-muted/60 focus-visible:-outline-offset-2">
        <Sign name="open-row" className="-ml-1 text-muted-foreground group-data-[state=open]:rotate-90" />
        {status ? (
          <span className={cn("w-3 shrink-0 text-center font-medium text-muted-foreground", known?.ink)} title={known?.word}>
            <span aria-hidden="true">{status}</span><span className="sr-only">{known?.word ?? file.status}</span>
          </span>
        ) : null}
        <PathText path={escapeHiddenText(file.path)} className="flex-1" />
        <Counts {...counts} />
      </Collapsible.Trigger>
      <Collapsible.Content className="border-t border-border">
        {file.from ? <p className="m-0 border-b border-border px-3 py-2 text-xs text-muted-foreground">Was {escapeHiddenText(file.from)}</p> : null}
        <DiffBody file={file} path={file.path} maxLines={maxLines} />
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

/** A change, line by line, with counts, line numbers and coloured code. Pass `files` for several at once. */
export function DiffView({ title, summary, diffText = "", lines, files, maxLinesPerFile = 400, flush = false, className, ...rest }: DiffViewProps) {
  const counts = useMemo(
    () => (files ?? [{ path: title, diffText, lines } as DiffFile]).map((file) => {
      if (file.added !== undefined && file.removed !== undefined) return { added: file.added, removed: file.removed };
      const counted = contentOf(file);
      return { added: file.added ?? counted.added, removed: file.removed ?? counted.removed };
    }),
    [files, title, diffText, lines],
  );
  const total = counts.reduce((sum, c) => ({ added: sum.added + c.added, removed: sum.removed + c.removed }), { added: 0, removed: 0 });
  const fact = summary ?? (files ? countText(files.length, "file") : undefined);

  return (
    <div data-slot="diff-view" className={cn("w-full min-w-0 font-sans text-foreground", !flush && CARD_SURFACE, className)} {...rest}>
      <div className="flex h-10 min-w-0 items-center justify-between gap-3 border-b border-border px-3">
        {/* One line: the summary drops out before the title is cut */}
        <div className="flex h-5 min-w-0 flex-1 flex-wrap items-baseline gap-x-3 overflow-hidden">
          <strong className="max-w-full min-w-0 text-sm font-medium">{looksLikePath(title) ? <PathText path={escapeHiddenText(title)} /> : <Truncate>{escapeHiddenText(title)}</Truncate>}</strong>
          {fact ? <Truncate className="max-w-full text-xs/5 tabular-nums text-muted-foreground">{fact}</Truncate> : null}
        </div>
        <Counts {...total} />
      </div>
      {files ? (
        files.length > 0 ? (
          <div className="flex flex-col divide-y divide-border">
            {files.map((file, i) => <FileSection key={`${file.path}:${i}`} file={file} counts={counts[i]!} maxLines={maxLinesPerFile} small={files.length <= SMALL.files && counts.reduce((sum, c) => sum + c.added + c.removed, 0) <= SMALL.lines} />)}
          </div>
        ) : <p className="m-0 px-3 py-3 text-xs text-muted-foreground">No files changed.</p>
      ) : <DiffBody file={{ diffText, lines }} path={title} maxLines={maxLinesPerFile} />}
    </div>
  );
}
