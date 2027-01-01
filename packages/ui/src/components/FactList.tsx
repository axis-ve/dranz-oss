import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { PathText, Truncate } from "./Text.js";

export interface Fact {
  label: string;
  /** Text is cut to one line, and a path or an address keeps its end. */
  value: ReactNode;
  /** A small button for this one fact, such as copy or change. */
  action?: ReactNode;
}

export interface FactListProps extends Omit<ComponentProps<"dl">, "children"> {
  items: Fact[];
}

const isPath = (value: string) => /^(~|\/|[a-z]:\\|https?:\/\/)\S*$/i.test(value);

/** Facts one under the other: what it is on the left, how it stands on the right. */
export function FactList({ items, className, ...rest }: FactListProps) {
  // With a button on one line, all lines are as high as that, so they stand evenly.
  const roomy = items.some(({ action }) => action);
  return (
    <dl data-slot="fact-list" className={cn("m-0 flex min-w-0 flex-col text-xs text-muted-foreground", roomy ? "gap-1" : "gap-2", className)} {...rest}>
      {items.map(({ label, value, action }) => (
        <div key={label} className={cn("flex min-w-0 items-center justify-between gap-4", roomy && "min-h-(--control-compact)")}>
          <dt className="shrink-0">{label}</dt>
          <dd className="m-0 flex min-w-0 items-center gap-2 tabular-nums text-foreground">
            {typeof value !== "string" ? value : isPath(value) ? <PathText path={value} /> : <Truncate>{value}</Truncate>}
            {action}
          </dd>
        </div>
      ))}
    </dl>
  );
}
