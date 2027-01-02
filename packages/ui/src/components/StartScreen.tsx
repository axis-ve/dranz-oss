"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { PageColumn } from "./Page.js";
import { Sign, type SignName } from "./Sign.js";

export interface StartPrompt {
  id: string;
  /** What is written into the composer when it is pressed. */
  text: string;
  sign?: SignName;
}

export interface StartScreenProps extends Omit<ComponentProps<"div">, "title" | "children"> {
  /** What to do here: "What should we do in bookshop?" */
  title: string;
  description?: string;
  /** A small picture over the title, for a window where your app shows none. */
  picture?: ReactNode;
  /** First things to ask that fit what is there now. */
  prompts?: ReadonlyArray<StartPrompt>;
  onPick?: (text: string) => void;
  /** The one step that comes next, such as a button to add a folder. */
  children?: ReactNode;
}

/** What an empty app or thread shows: one line on what to do, and the next step or a few things to ask. Fills a `PageScroll`. */
export function StartScreen({ title, description, picture, prompts = [], onPick, className, children, ...rest }: StartScreenProps) {
  return (
    <PageColumn data-slot="start-screen" className={cn("flex min-h-full flex-col justify-center gap-6 py-6 font-sans", className)} {...rest}>
      {picture}
      <div>
        <h1 className="m-0 text-xl font-semibold tracking-tight text-foreground">{title}</h1>
        {description ? <p className="m-0 mt-1 max-w-[60ch] text-sm leading-6 text-muted-foreground">{description}</p> : null}
      </div>
      {prompts.length > 0 ? (
        <ul className="m-0 list-none divide-y divide-border border-y border-border p-0">
          {prompts.map((prompt) => (
            <li key={prompt.id}>
              <button
                type="button" onClick={() => onPick?.(prompt.text)}
                className="flex min-h-10 w-full cursor-pointer items-center gap-3 bg-transparent px-0 py-2 text-left text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:-outline-offset-2"
              >
                {prompt.sign ? <Sign name={prompt.sign} /> : null}
                <span className="min-w-0">{prompt.text}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {children}
    </PageColumn>
  );
}
