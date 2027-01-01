"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { cn } from "../lib/cn.js";
import { MIC_WORDS, useRecorder } from "../lib/recorder.js";
import { POPOVER_SURFACE } from "../lib/surfaces.js";
import { Button, type ButtonProps } from "./Button.js";
import { useComposer } from "./Composer.parts.js";

export interface ComposerMicProps extends Omit<ButtonProps, "onClick" | "children" | "aria-label"> {
  /** Turns a WAV file into text. An empty text means that nobody spoke. */
  onTranscribe: (recording: Blob, signal: AbortSignal) => Promise<string>;
  /** What is still missing before anyone can listen. While it is given, the button opens this instead of recording. */
  setup?: ReactNode;
  /** The longest recording. */
  maxSeconds?: number;
}

const BARS = 20;
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** Puts what someone says into the text. Press, talk, and press again. Escape throws the recording away. */
export function ComposerMic({ onTranscribe, setup, maxSeconds = 300, disabled, className, ...rest }: ComposerMicProps) {
  const composer = useComposer();
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState<ReactNode>(null);
  const job = useRef<AbortController | null>(null);
  const latest = useRef(composer);
  latest.current = composer;
  const finish = useRef(() => {});
  const { state, levels, seconds, start, stop, cancel } = useRecorder({ bars: BARS, maxSeconds, onLimit: () => finish.current() });
  const recording = state !== "idle";

  useEffect(() => () => job.current?.abort(), []);

  const insert = (text: string) => {
    const { value, setValue, inputRef } = latest.current;
    const field = inputRef.current;
    const from = field?.selectionStart ?? value.length;
    const to = field?.selectionEnd ?? from;
    const before = value.slice(0, from);
    const after = value.slice(to);
    const said = `${before && !/\s$/.test(before) ? " " : ""}${text}${after && !/^\s/.test(after) ? " " : ""}`;
    setValue(before + said + after);
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(from + said.length, from + said.length);
    });
  };

  finish.current = async () => {
    // A press at the moment the time is up asks twice. The words go in once.
    if (job.current && !job.current.signal.aborted) return;
    const mine = new AbortController();
    job.current = mine;
    setWriting(true);
    try {
      const clip = await stop();
      const text = clip ? (await onTranscribe(clip, mine.signal)).trim() : "";
      if (mine.signal.aborted) return;
      if (text) insert(text);
      else setNote("I didn't hear anyone speak. Try again a little closer.");
    } catch (err) {
      if (!mine.signal.aborted) setNote(err instanceof Error && err.message ? err.message : MIC_WORDS.failed);
    } finally {
      if (job.current === mine) {
        job.current = null;
        setWriting(false);
      }
    }
  };

  const press = async () => {
    if (note) return setNote(null);
    if (recording) return void finish.current();
    if (setup) return setNote(setup);
    const problem = await start();
    if (problem) setNote(MIC_WORDS[problem]);
  };

  useEffect(() => {
    if (!recording && !writing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
      job.current?.abort();
      setWriting(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, writing, cancel]);

  const label = recording ? "Stop and write it down" : writing ? "Writing it down" : "Speak";
  return (
    <>
      {recording ? (
        <span data-slot="composer-levels" className="flex items-center gap-2 px-1 text-xs text-muted-foreground tabular-nums">
          <span aria-hidden className="flex h-4 items-center gap-px text-foreground @max-md/composer:hidden">
            {Array.from({ length: BARS }, (_, i) => {
              const level = levels[levels.length - BARS + i] ?? 0;
              // Lamps of 2px, one apart, that grow from the middle.
              return <i key={i} className="w-0.5 bg-current mask-[repeating-linear-gradient(180deg,#000_0_2px,#0000_2px_3px)]" style={{ height: 2 + 3 * Math.round(level * 5) }} />;
            })}
          </span>
          {clock(seconds)}
        </span>
      ) : null}
      <span role="status" className="sr-only">{recording ? "Recording" : writing ? "Writing it down" : ""}</span>
      <Popover.Root open={note !== null} onOpenChange={(open) => { if (!open) setNote(null); }}>
        <Popover.Anchor asChild>
          <Button
            variant="ghost" size="dense" iconOnly sign={recording ? "tick" : "mic"} signLive={writing} aria-label={label} title={label} aria-pressed={recording} aria-busy={writing || undefined}
            disabled={disabled || composer.disabled || writing || state === "starting"}
            className={cn("disabled:aria-busy:opacity-100", className)}
            // The text field keeps its place, so the words land where the caret was.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => void press()}
            {...rest}
          />
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            aria-label="Voice" side="top" align="end" sideOffset={8} collisionPadding={12} className={cn(POPOVER_SURFACE, "w-72 max-w-[calc(100vw-24px)] p-3")}
            onOpenAutoFocus={(event) => { if (note !== setup) event.preventDefault(); }}
          >
            {typeof note === "string" ? <p role="alert" className="m-0">{note}</p> : note}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}
