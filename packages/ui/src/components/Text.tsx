"use client";

import { Fragment, type ComponentProps, type MouseEvent } from "react";
import { cn } from "../lib/cn.js";

/** Offers the full text on hover, but only when some of it is actually hidden. A title you gave it stays as it is. */
function titleWhenCut(full: string, given?: string) {
  if (given !== undefined) return undefined;
  return (e: MouseEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const cut = [el, ...el.querySelectorAll<HTMLElement>("*")].some((n) => n.scrollWidth > n.clientWidth + 1);
    if (cut) el.title = full;
    else el.removeAttribute("title");
  };
}

export interface TruncateProps extends Omit<ComponentProps<"span">, "children"> {
  children: string;
}

/**
 * One line, cut at the end. For anything in a row, a label or a control: names, models, branches,
 * titles. The parent must be able to shrink (`min-w-0`).
 */
export function Truncate({ children, className, ...rest }: TruncateProps) {
  return (
    <span className={cn("block min-w-0 truncate", className)} onMouseEnter={titleWhenCut(children, rest.title)} {...rest}>
      {children}
    </span>
  );
}

export interface PathTextProps extends Omit<ComponentProps<"span">, "children"> {
  path: string;
}

/**
 * One line, cut in the middle so the file name stays readable: `src/comp…/ModelPicker.tsx`.
 * For paths and addresses. Set in the interface font, not mono.
 */
export function PathText({ path, className, ...rest }: PathTextProps) {
  const at = path.replace(/\/+$/, "").lastIndexOf("/");
  const head = at > 0 ? path.slice(0, at) : "";
  const tail = at > 0 ? path.slice(at) : path;
  return (
    <span className={cn("flex min-w-0", className)} onMouseEnter={titleWhenCut(path, rest.title)} {...rest}>
      {head ? <span className="min-w-0 truncate">{head}</span> : null}
      <span className="max-w-full shrink-0 truncate">{tail}</span>
    </span>
  );
}

export interface FactsProps extends Omit<ComponentProps<"span">, "children"> {
  items: string[];
}

/**
 * Short facts with a dot between them, over as many lines as they need. A line breaks between two
 * facts, and no line starts or ends with a dot. For one line that is cut, use `Truncate`.
 */
export function Facts({ items, className, ...rest }: FactsProps) {
  return (
    // Each fact brings the dot before it. At the start of a line that dot is outside the box.
    // The space between two facts is a quarter em, so the dot's own box is that much narrower and it sits in the middle.
    <span className={cn("block min-w-0 overflow-x-clip", className)} {...rest}>
      <span className="-ml-2 block">
        {items.map((item, i) => (
          <Fragment key={i}>
            {i > 0 ? " " : null}
            <span data-dot="·" className="relative inline-block max-w-full pl-2 before:absolute before:left-0 before:w-[calc(0.5rem-0.25em)] before:text-center before:content-[attr(data-dot)]">{item}</span>
          </Fragment>
        ))}
      </span>
    </span>
  );
}
