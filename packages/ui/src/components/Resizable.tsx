"use client";

import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { Group, Panel, Separator, useDefaultLayout, type GroupProps, type LayoutStorage, type PanelProps, type SeparatorProps } from "react-resizable-panels";
import { cn } from "../lib/cn.js";
import { RESIZE_LINE } from "../lib/surfaces.js";

export { usePanelRef as useResizablePanelRef, type PanelImperativeHandle as ResizablePanelHandle } from "react-resizable-panels";

/** A server has no storage, and a private window may refuse it. The sizes then last until the page closes. */
const STORAGE: LayoutStorage = {
  getItem: (key) => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Nothing to do: see above.
    }
  },
};

export interface ResizablePanelGroupProps extends GroupProps {
  /** Side by side, or one above the other. */
  orientation?: "horizontal" | "vertical";
  /** Keeps the sizes people choose in this browser, under this name. Give every panel an `id` then. */
  storageKey?: string;
}

/** Panes that people can make wider or narrower. Put `ResizablePanel`s in it, with a `ResizableHandle` between each two. */
export function ResizablePanelGroup({ storageKey, ...rest }: ResizablePanelGroupProps) {
  return storageKey ? <KeptGroup storageKey={storageKey} {...rest} /> : <PlainGroup {...rest} />;
}

function PlainGroup({ className, ...rest }: GroupProps) {
  return <Group data-slot="resizable-group" className={cn("min-h-0 min-w-0", className)} {...rest} />;
}

/** The panels that are there now. With a pane closed the others have sizes of their own, which are kept apart. */
const panelIds = (children: ReactNode): string[] =>
  Children.toArray(children).flatMap((child) => {
    if (!isValidElement<{ id?: string | number; children?: ReactNode }>(child)) return [];
    if (child.type === Fragment) return panelIds(child.props.children);
    return child.type === ResizablePanel && child.props.id !== undefined ? [String(child.props.id)] : [];
  });

function KeptGroup({ storageKey, onLayoutChanged, children, ...rest }: GroupProps & { storageKey: string }) {
  const kept = useDefaultLayout({ id: storageKey, panelIds: panelIds(children), storage: STORAGE, onlySaveAfterUserInteractions: true });
  return (
    <PlainGroup
      defaultLayout={kept.defaultLayout}
      onLayoutChanged={(layout, meta) => {
        kept.onLayoutChanged(layout, meta);
        onLayoutChanged?.(layout, meta);
      }}
      {...rest}
    >
      {children}
    </PlainGroup>
  );
}

export type ResizablePanelProps = PanelProps;

/**
 * One pane. A number is pixels, "30%" is a share of the group: `defaultSize`, `minSize`, `maxSize`. With `collapsible`
 * it folds to `collapsedSize` once it is dragged past its smallest size. For a side pane that keeps its width
 * while the window grows, set `groupResizeBehavior="preserve-pixel-size"`.
 */
export function ResizablePanel({ className, ...rest }: ResizablePanelProps) {
  return <Panel data-slot="resizable-panel" className={cn("min-h-0 min-w-0", className)} {...rest} />;
}

export interface ResizableHandleProps extends SeparatorProps {
  /** Shows three dots to hold, for a line that people might not find. */
  grip?: boolean;
}

/** The line between two panes. Drag it, or move it with the arrow keys. Two clicks set the pane back to its first size, Enter folds a pane that can fold. */
export function ResizableHandle({ grip = false, className, ...rest }: ResizableHandleProps) {
  return (
    <Separator data-slot="resizable-handle" aria-label="Resize" className={cn(RESIZE_LINE, "relative aria-[orientation=horizontal]:h-px aria-[orientation=vertical]:w-px", className)} {...rest}>
      {grip ? (
        <span aria-hidden className="absolute top-1/2 left-1/2 z-1 flex -translate-1/2 gap-0.5 border border-border bg-background p-1 group-aria-[orientation=vertical]/resize:flex-col">
          {[0, 1, 2].map((dot) => <span key={dot} className="size-0.5 bg-muted-foreground group-data-[separator=active]/resize:bg-foreground" />)}
        </span>
      ) : null}
    </Separator>
  );
}
