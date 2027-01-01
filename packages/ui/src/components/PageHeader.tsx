import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn.js";

export interface PageHeaderProps extends Omit<ComponentProps<"header">, "title" | "children"> {
  title: ReactNode;
  /** One line on what the page is for. */
  description?: ReactNode;
  /** Buttons, on the right. Under the text in a narrow box. */
  actions?: ReactNode;
  /** 1 for the page itself, 2 for a part of it. Defaults to 1. */
  level?: 1 | 2;
}

/** The top of a page: its name, one line on it, and what you can do there. */
export function PageHeader({ title, description, actions, level = 1, className, ...rest }: PageHeaderProps) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <header data-slot="page-header" className={cn("@container w-full min-w-0 font-sans", className)} {...rest}>
      <div className="flex flex-col gap-4 @lg:flex-row @lg:items-start @lg:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <Heading className="m-0 text-xl font-semibold tracking-tight text-foreground wrap-anywhere">{title}</Heading>
          {description ? <p className="m-0 max-w-[60ch] text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}
