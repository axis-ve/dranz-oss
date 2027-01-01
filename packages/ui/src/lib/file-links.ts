"use client";

import { createContext } from "react";

export interface FileLinksValue {
  /** Whether this names a file that can be opened. Only those become buttons. */
  isFile: (path: string) => boolean;
  onOpen: (path: string, line?: number) => void;
}

export const FileLinksContext = createContext<FileLinksValue | null>(null);

/**
 * Lets every `Markdown` inside open the files it names: `src/cart.ts`, `src/cart.ts:42` or a link to one.
 * Keep its value the same object while nothing changes, or every message is drawn again.
 */
export const FileLinks = FileLinksContext;

/** A file name as a model writes it, with a line when there is one. Undefined for anything else. */
export function readFileName(text: string): { path: string; line?: number } | undefined {
  const found = /^(?:\.\/)?([^\n\t:*?"<>|]+?)(?::(\d+)(?:[:-]\d+)?|#L(\d+)(?:-L?\d+)?)?$/.exec(text.trim());
  if (!found || !/[./]/.test(found[1]!)) return undefined;
  const line = Number(found[2] ?? found[3]);
  return { path: found[1]!, ...(line > 0 ? { line } : {}) };
}
