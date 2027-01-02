import type { ComponentProps, Ref } from "react";
import { cn } from "../lib/cn.js";
import { PAGE_COLUMN } from "../lib/surfaces.js";

/** The one column of an app, as wide as the messages in a `MessageList`. Put a composer, a notice and a page in it, and their edges are one line. */
export function PageColumn({ className, ...rest }: ComponentProps<"div">) {
  return <div data-slot="page-column" className={cn(PAGE_COLUMN, className)} {...rest} />;
}

export interface PageScrollProps extends ComponentProps<"div"> {
  /** The box that scrolls, to send it back to the top. */
  scrollRef?: Ref<HTMLDivElement>;
}

/** Scrolls what is in it, and fills its parent. The column stays in the middle where a scrollbar takes room. In a narrow pane the scrollbar stands in the margin on the right. */
export function PageScroll({ scrollRef, tabIndex, className, children, ...rest }: PageScrollProps) {
  // A flush button reaches 8px into the margin, so a scrollbar never takes those.
  return (
    <div data-slot="page-scroll" className={cn("@container h-full min-h-0 w-full", className)} {...rest}>
      <div ref={scrollRef} tabIndex={tabIndex} className="h-full overflow-y-auto outline-none [--scrollbar:min(0.5rem,calc(100cqi-100%))] md:[--scrollbar:calc(100cqi-100%)] [scrollbar-gutter:stable] @min-[50rem]:[scrollbar-gutter:stable_both-edges]">
        {children}
      </div>
    </div>
  );
}

/** A page that scrolls: a `PageHeader` and what follows it, in the one column. Give `tabIndex={-1}` to move the focus there. */
export function Page({ children, ...rest }: PageScrollProps) {
  return (
    <PageScroll data-slot="page" {...rest}>
      <PageColumn className="flex flex-col gap-6 pt-6 pb-12">{children}</PageColumn>
    </PageScroll>
  );
}
