"use client";

import { useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import type { CloakyState, LitTone } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";
import { useShortcutLabel } from "../lib/shortcut-keys.js";
import { HIGHLIGHT_SURFACE, POPOVER_SURFACE, RESIZE_LINE } from "../lib/surfaces.js";
import { RAIL_WIDTH, useRail, useRailKey, type Rail } from "../lib/use-rail.js";
import { Button } from "./Button.js";
import { CompanionPortrait } from "./CompanionPortrait.js";
import { Lamp } from "./Lamp.js";
import { Picks } from "./Picks.js";
import { Sign, type SignName } from "./Sign.js";

export interface NavItemDef {
  id: string;
  label: string;
  sign: SignName;
  /** Shown after the label. Zero is left out. */
  count?: number;
  /** A lamp beside it: something there needs a look. */
  tone?: LitTone;
}

interface NavProps {
  items: NavItemDef[];
  /** The open page's id. */
  value?: string;
  onValueChange?: (id: string) => void;
}

/** What a lamp beside a page says to somebody who does not see it. */
const TONE_WORD: Record<LitTone, string> = { wait: "Needs you", stop: "Failed", ok: "Done" };

const NAV_ITEM =
  `relative flex cursor-pointer items-center rounded-md font-sans text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:-outline-offset-2 aria-[current=page]:font-medium aria-[current=page]:text-foreground ${HIGHLIGHT_SURFACE.currentPage}`;

export interface AppShellFrameProps extends ComponentProps<"div"> {
  /** Leaves room for an `AppShellRail`, and for `AppShellTabs` on a phone. With what `useRail` returns, the rail can fold and change its width. */
  rail?: boolean | Rail;
}

/**
 * The grid the parts of a shell stand on. The rail is 208px from 1024px, 56px with signs only from
 * 640px, and gives way to tabs at the bottom under that. `--rail-now` is its width at this moment.
 */
export function AppShellFrame({ rail = true, className, style, ...rest }: AppShellFrameProps) {
  const own = typeof rail === "object" ? rail : null;
  return (
    <div
      data-slot="app-shell"
      data-rail-roomy={own ? (own.foldedIn.roomy ? "folded" : "open") : undefined}
      data-rail-small={own ? (own.foldedIn.small ? "folded" : "open") : undefined}
      style={own ? ({ "--rail-width": `${own.width}px`, ...style } as CSSProperties) : style}
      className={cn(
        "relative grid h-dvh w-full grid-cols-[minmax(0,1fr)] overflow-hidden bg-background font-sans text-foreground",
        // Clear of the notch and the home bar, on a page with viewport-fit=cover.
        "pt-[env(safe-area-inset-top,0px)] pr-[env(safe-area-inset-right,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)]", // scale-ok: the phone says how much
        rail
          ? "group/rail grid-rows-[48px_minmax(0,1fr)_56px] [--rail-now:56px] sm:grid-cols-[var(--rail-now)_minmax(0,1fr)] sm:grid-rows-[48px_minmax(0,1fr)] sm:max-lg:data-[rail-small=open]:[--rail-now:var(--rail-width)] lg:[--rail-now:var(--rail-width,208px)] lg:data-[rail-roomy=folded]:[--rail-now:56px] motion-safe:transition-[grid-template-columns] motion-safe:duration-120 motion-safe:ease-[cubic-bezier(0.16,1,0.3,1)] data-rail-drag:transition-none"
          : "grid-rows-[48px_minmax(0,1fr)]",
        className,
      )}
      {...rest}
    />
  );
}

export interface AppShellBrandProps extends Omit<ComponentProps<"div">, "children"> {
  icon?: ReactNode;
  /** The app's name. Beside a narrow rail only the icon shows. */
  children?: string;
}

/** Your icon and name, on the rail's own line. */
export function AppShellBrand({ icon, className, children, ...rest }: AppShellBrandProps) {
  return (
    <div
      data-slot="app-shell-brand"
      className={cn(
        "w-auto shrink-0 text-sm font-semibold group-has-[[data-slot=app-shell-rail]]/rail:sm:@container/rail group-has-[[data-slot=app-shell-rail]]/rail:sm:w-(--rail-now) motion-safe:transition-[width] motion-safe:duration-120 motion-safe:ease-[cubic-bezier(0.16,1,0.3,1)] group-data-rail-drag/rail:transition-none",
        className,
      )}
      {...rest}
    >
      <div className={cn("flex min-w-0 items-center gap-3 pl-4 sm:pl-3", icon && "@max-[100px]/rail:justify-center @max-[100px]/rail:pl-0")}>
        {icon}
        {children ? <span className={cn("truncate", icon && "group-has-[[data-slot=app-shell-rail]]/rail:max-sm:sr-only @max-[100px]/rail:sr-only")}>{children}</span> : null}
      </div>
    </div>
  );
}

export interface AppShellHeaderProps extends ComponentProps<"header"> {
  /** Usually an `AppShellBrand`. */
  brand?: ReactNode;
  /** Buttons at the right end. */
  actions?: ReactNode;
  /** For a macOS app with a hidden title bar: the bar moves the window, and leaves room for its buttons on the left. */
  macDesktopInset?: boolean;
  /** The same on Windows and Linux, with the room on the right. It takes the size from the browser's `titlebar-area-width`. */
  windowsTitleBar?: boolean;
}

/** The bar at the top. Its children say where you are. */
export function AppShellHeader({ brand, actions, macDesktopInset = false, windowsTitleBar = false, className, children, ...rest }: AppShellHeaderProps) {
  return (
    <header
      data-slot="app-shell-header"
      className={cn(
        "relative z-2 col-span-full row-start-1 flex min-w-0 items-center max-sm:bg-background",
        macDesktopInset &&
          "pl-20 [-webkit-app-region:drag] sm:*:data-[slot=app-shell-brand]:w-[max(calc(var(--rail-now)-80px),40px)]!", // scale-ok: clears the macOS window buttons
        // 100vw where the browser has no title bar to tell of, so no room is left then.
        windowsTitleBar && !macDesktopInset && "pr-[calc(100vw-env(titlebar-area-width,100vw))] [-webkit-app-region:drag]", // scale-ok: clears the Windows window buttons
        (macDesktopInset || windowsTitleBar) && "[&_:is(a,button,input,[role=button])]:[-webkit-app-region:no-drag]",
        className,
      )}
      {...rest}
    >
      {brand}
      <div className="flex min-w-0 flex-1 items-center pl-1 sm:pl-3 xl:max-w-100">{children}</div>
      <div className="ml-auto flex shrink-0 items-center gap-1 pr-2 pl-2 sm:pr-3">{actions}</div>
    </header>
  );
}

export interface AppShellRailProps extends ComponentProps<"aside">, NavProps {
  /** Under the pages, while the rail is open. */
  footer?: ReactNode;
  /** In place of the footer while the rail shows icons only: 40px wide at most. */
  footerFolded?: ReactNode;
  /** Between the two, for example a `ThreadInbox` or `ThreadRail`, which folds along. It scrolls when there is not enough room. */
  children?: ReactNode;
}

/**
 * The pages, down the left side. Under 100px it shows icons only, and so does everything in it that has a
 * `@max-[100px]/rail:` style. Not drawn on a phone: see `AppShellTabs`.
 */
export function AppShellRail({ items, value, onValueChange, footer, footerFolded, className, children, ...rest }: AppShellRailProps) {
  return (
    <aside data-slot="app-shell-rail" className={cn("@container/rail relative z-2 row-start-2 flex min-h-0 w-full [anchor-name:--app-rail] flex-col justify-between overflow-x-clip max-sm:hidden", !children && "overflow-y-auto", className)} {...rest}>
      <nav className="flex shrink-0 flex-col gap-0.5 p-2" aria-label="Pages">
        {items.map((item) => (
          <button
            key={item.id} type="button" title={item.label} aria-current={value === item.id ? "page" : undefined}
            className={cn(NAV_ITEM, "h-(--control-compact) shrink-0 gap-3 px-2 text-left text-sm @max-[100px]/rail:w-full @max-[100px]/rail:justify-center @max-[100px]/rail:px-0")}
            onClick={() => onValueChange?.(item.id)}
          >
            <Sign name={item.sign} />
            <span className="min-w-0 flex-1 truncate @max-[100px]/rail:sr-only">{item.label}</span>
            {item.count ? (
              <span className="flex items-center gap-2 text-xs font-normal text-muted-foreground tabular-nums @max-[100px]/rail:hidden">
                {item.tone ? <Lamp mode="on" tone={item.tone} label={TONE_WORD[item.tone]} /> : null}{item.count}
              </span>
            ) : null}
            {item.tone ? <span className={cn("absolute top-1 right-1 flex", item.count && "@min-[100px]/rail:hidden")}><Lamp mode="on" tone={item.tone} label={TONE_WORD[item.tone]} /></span> : null}
          </button>
        ))}
      </nav>
      {children ? <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-3 [scrollbar-width:none]">{children}</div> : null}
      {footer ? <div className="shrink-0 p-3 has-[>[data-slot=perch]]:p-2 @max-[100px]/rail:hidden">{footer}</div> : null}
      {footerFolded ? <div className="flex shrink-0 justify-center p-2 @min-[100px]/rail:hidden">{footerFolded}</div> : null}
    </aside>
  );
}

/** Folds the rail to its icons and opens it again. Put it first in the header, beside the brand. */
export function AppShellRailToggle({ rail, className, ...rest }: Omit<ComponentProps<typeof Button>, "children" | "onClick"> & { rail: Rail }) {
  const shortcutLabel = useShortcutLabel();
  const label = rail.folded ? "Open the sidebar" : "Fold the sidebar";
  return (
    <Button
      data-slot="app-shell-rail-toggle" variant="ghost" size="dense" iconOnly sign="panel" aria-label="Sidebar" aria-expanded={!rail.folded}
      title={rail.hotkey ? `${label} (${shortcutLabel("⌘B")})` : label} className={cn("max-sm:hidden", className)} onClick={rail.toggle} {...rest}
    />
  );
}

/** Arrow keys move the edge this far, in pixels. */
const EDGE_STEP = 16;

/** The rail's right edge, on the grid's own line. Drag it, or move it with the arrow keys. Far to the left it folds, two clicks set it back. */
export function AppShellRailEdge({ rail, className, ...rest }: Omit<ComponentProps<"div">, "children" | "role"> & { rail: Rail }) {
  const { folded, setFolded, toggle, width, setWidth } = rail;
  const [dragging, setDragging] = useState(false);
  /** Where the pointer has it. The shell moves without React until it lets go, so a full page stays quick. */
  const at = useRef<{ frame: HTMLElement; folded: boolean; width: number } | null>(null);

  const move = (event: PointerEvent) => {
    const now = at.current;
    if (!now) return;
    // The rail starts after the room a phone keeps clear beside its notch.
    const x = event.clientX - now.frame.getBoundingClientRect().left - (Number.parseFloat(getComputedStyle(now.frame).paddingLeft) || 0);
    const fold = x < (RAIL_WIDTH.folded + RAIL_WIDTH.min) / 2;
    if (fold !== now.folded) setFolded((now.folded = fold));
    if (fold) return;
    now.width = Math.min(RAIL_WIDTH.max, Math.max(RAIL_WIDTH.min, x));
    now.frame.style.setProperty("--rail-width", `${now.width}px`);
  };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    const frame = event.currentTarget.closest<HTMLElement>("[data-slot=app-shell]");
    if (event.button !== 0 || !frame) return;
    // Otherwise the pointer marks text on its way.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    at.current = { frame, folded, width };
    frame.dataset.railDrag = "";
    setDragging(true);
  };
  const stop = () => {
    const now = at.current;
    if (!now) return;
    at.current = null;
    delete now.frame.dataset.railDrag;
    setDragging(false);
    setWidth(now.width);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const to = { ArrowLeft: width - EDGE_STEP, ArrowRight: width + EDGE_STEP, Home: RAIL_WIDTH.min, End: RAIL_WIDTH.max }[event.key];
    if (event.key === "Enter") toggle();
    else if (to === undefined) return;
    else if (folded) setFolded(event.key === "ArrowLeft" || event.key === "Home");
    else if (to < RAIL_WIDTH.min) setFolded(true);
    else setWidth(to);
    event.preventDefault();
  };
  return (
    <div
      data-slot="app-shell-rail-edge" role="separator" aria-orientation="vertical" aria-label="Sidebar width" tabIndex={0}
      aria-valuemin={RAIL_WIDTH.folded} aria-valuemax={RAIL_WIDTH.max} aria-valuenow={folded ? RAIL_WIDTH.folded : width}
      data-separator={dragging ? "active" : undefined}
      className={cn(
        RESIZE_LINE,
        "absolute inset-y-0 -right-px col-[1/2] row-[2/3] z-3 w-px cursor-col-resize touch-none bg-transparent! before:absolute before:inset-y-0 before:-inset-x-1 hover:after:bg-input pointer-coarse:before:-inset-x-2 max-sm:hidden",
        className,
      )}
      onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
      onDoubleClick={() => { setFolded(false); setWidth(RAIL_WIDTH.normal); }}
      onKeyDown={onKeyDown}
      {...rest}
    />
  );
}

/** The page itself. It scrolls what you put in it, not itself. */
export function AppShellMain({ className, ...rest }: ComponentProps<"main">) {
  return (
    <main
      data-slot="app-shell-main"
      className={cn("relative z-1 row-start-2 flex min-h-0 min-w-0 flex-col overflow-hidden group-has-[[data-slot=app-shell-rail]]/rail:sm:col-start-2", className)}
      {...rest}
    />
  );
}

/** The pages along the bottom, on a phone only. It has room for five. */
export function AppShellTabs({ items, value, onValueChange, className, ...rest }: Omit<ComponentProps<"nav">, "children"> & NavProps) {
  return (
    <nav data-slot="app-shell-tabs" aria-label="Pages" className={cn("relative z-2 row-start-3 grid auto-cols-fr grid-flow-col border-t border-border bg-background sm:hidden", className)} {...rest}>
      {items.map((item) => (
        <button
          key={item.id} type="button" aria-current={value === item.id ? "page" : undefined}
          className={cn(NAV_ITEM, "m-(--inset) min-w-0 flex-col justify-center gap-1 text-xs")}
          onClick={() => onValueChange?.(item.id)}
        >
          <span className="relative flex">
            <Sign name={item.sign} />
            {item.tone ? <span className="absolute -top-1 -right-3 flex"><Lamp mode="on" tone={item.tone} label={TONE_WORD[item.tone]} /></span> : null}
          </span>
          <span className="max-w-full truncate px-0.5">{item.label}</span>
        </button>
      ))}
    </nav>
  );
}

/** The one side panel the top bar can open, for example a workbench. */
export interface PanelToggleDef {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
}

export interface AppShellProps extends Omit<ComponentProps<"div">, "children" | "defaultValue">, Partial<NavProps> {
  /** Your icon and name, usually an `AppShellBrand`. */
  brand?: ReactNode;
  /** Where you are: a `ThreadSwitcher`, or `topCrumb` for plain words. */
  topCenter?: ReactNode;
  topCrumb?: string;
  /** Before the shell's own buttons. */
  topRight?: ReactNode;
  /** A labelled button from 640px, its sign alone on a phone. */
  panelToggle?: PanelToggleDef;
  /** Behind everything, for example a `LivingGround`. */
  ground?: ReactNode;
  /** Shows the hooded face at the foot of the rail. */
  hoodState?: CloakyState;
  hoodTitle?: string;
  hoodSub?: string;
  showRailHood?: boolean;
  /** At the foot of the rail in place of that face. For example a `Companion`. */
  railFooter?: ReactNode;
  /** In place of the foot while the rail shows icons only. Left out, a small face stays when `hoodState` is given. */
  railFooterFolded?: ReactNode;
  /** In the rail between the pages and its foot. For example a `ThreadInbox` or `ThreadRail`. */
  railContent?: ReactNode;
  /**
   * The rail folds to icons by its button, its edge and Command B, and starts open in a window of 1024px or more.
   * Give what `useRail` returns to keep that between visits, or to fold it from a menu of your own.
   */
  rail?: Rail;
  /** With `onThemeChange`, shows a button for the other theme. */
  theme?: "night" | "paper";
  onThemeChange?: (theme: "night" | "paper") => void;
  /** With `onLookChange`, the theme button opens a small menu with both choices. */
  look?: "lit" | "classic";
  onLookChange?: (look: "lit" | "classic") => void;
  /** Shows a search button. */
  onOpenPalette?: () => void;
  /** Shows a new thread button. */
  onNewThread?: () => void;
  /** The keys your app gives to these, to name them in the buttons' titles. The shell listens for its rail's key only. */
  keys?: { newThread?: string; palette?: string };
  /** For a macOS desktop app with a hidden title bar. */
  macDesktopInset?: boolean;
  /** For a Windows or Linux desktop app with a hidden title bar: the header moves the window and leaves room for its buttons. */
  windowsTitleBar?: boolean;
  children: ReactNode;
}

/** A whole app window: top bar, pages at the side, content. For your own arrangement, use the `AppShell…` parts. */
export function AppShell({
  items = [], value, onValueChange, brand, topCenter, topCrumb, topRight, panelToggle, ground,
  hoodState, hoodTitle, hoodSub, showRailHood = true, railFooter, railFooterFolded, railContent, rail: givenRail, theme, onThemeChange, look, onLookChange,
  onOpenPalette, onNewThread, keys, macDesktopInset = false, windowsTitleBar = false, children, ...rest
}: AppShellProps) {
  const nav = { items, value, onValueChange };
  const shortcutLabel = useShortcutLabel();
  const withKeys = (title: string, shortcut?: string) => (shortcut ? `${title} (${shortcutLabel(shortcut)})` : title);
  const hasRail = items.length > 0;
  const ownRail = useRail();
  const rail = givenRail ?? ownRail;
  useRailKey(rail, hasRail);
  const other = theme === "night" ? "paper" : "night";
  return (
    <AppShellFrame rail={hasRail && rail} {...rest}>
      {ground}
      <AppShellHeader
        brand={brand} macDesktopInset={macDesktopInset} windowsTitleBar={windowsTitleBar}
        actions={
          <>
            {topRight}
            {panelToggle ? (
              <Button
                variant="ghost" size="dense" sign="panel" aria-label={panelToggle.label} aria-pressed={panelToggle.open}
                title={panelToggle.title ?? panelToggle.label} className="max-sm:w-(--control-compact) max-sm:px-0 [&>[data-slot=sign]]:-scale-x-100"
                onClick={() => panelToggle.onOpenChange(!panelToggle.open)}
              >
                <span className="max-sm:hidden">{panelToggle.label}</span>
              </Button>
            ) : null}
            {onNewThread ? <Button variant="ghost" size="dense" iconOnly sign="plus" aria-label="New thread" title={withKeys("New thread", keys?.newThread)} onClick={onNewThread} /> : null}
            {onOpenPalette ? <Button variant="ghost" size="dense" iconOnly sign="search" aria-label="Commands" title={withKeys("Commands", keys?.palette)} onClick={onOpenPalette} /> : null}
            {theme && onThemeChange && look && onLookChange ? (
              <ThemeMenu theme={theme} onThemeChange={onThemeChange} look={look} onLookChange={onLookChange} className={cn(hasRail && "max-sm:hidden")} />
            ) : theme && onThemeChange ? (
              <Button
                variant="ghost" size="dense" iconOnly sign={theme === "night" ? "day" : "night"}
                aria-label={`Switch to the ${other} theme`} title={`Switch to the ${other} theme`}
                className={cn(hasRail && "max-sm:hidden")} onClick={() => onThemeChange(other)}
              />
            ) : null}
          </>
        }
      >
        {hasRail ? <AppShellRailToggle rail={rail} className="mr-1" /> : null}
        {topCenter ?? (topCrumb ? <span className="truncate px-2 text-sm text-muted-foreground">{topCrumb}</span> : null)}
      </AppShellHeader>
      {hasRail ? (
        <AppShellRail
          {...nav}
          footerFolded={railFooterFolded ?? (hoodState && showRailHood ? <div className="size-10 overflow-hidden"><CompanionPortrait state={hoodState} cols={36} label={hoodTitle ?? hoodState} /></div> : null)}
          footer={
            railFooter ?? (hoodState && showRailHood ? (
              <>
                <div className="size-18 overflow-hidden"><CompanionPortrait state={hoodState} cols={36} label={hoodTitle ?? hoodState} /></div>
                {hoodTitle ? <div className="mt-3 text-sm font-medium">{hoodTitle}</div> : null}
                {hoodSub ? <div className="text-xs text-muted-foreground tabular-nums">{hoodSub}</div> : null}
              </>
            ) : null)
          }
        >
          {railContent}
        </AppShellRail>
      ) : null}
      <AppShellMain>{children}</AppShellMain>
      {hasRail ? <AppShellRailEdge rail={rail} /> : null}
      {hasRail ? <AppShellTabs {...nav} /> : null}
    </AppShellFrame>
  );
}

/** Day or night, and which look, behind one button. */
function ThemeMenu({ theme, onThemeChange, look, onLookChange, className }: Required<Pick<AppShellProps, "theme" | "onThemeChange" | "look" | "onLookChange">> & { className?: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="dense" iconOnly sign={theme === "night" ? "night" : "day"} aria-label="Theme" title="Theme" className={className} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="Theme" align="end" sideOffset={8} collisionPadding={12} className={cn(POPOVER_SURFACE, "grid gap-2 border-border p-3")}>
          <div className="flex items-center justify-between gap-6">
            Theme<Picks aria-label="Theme" value={theme} onValueChange={onThemeChange} items={[{ value: "night", label: "Night" }, { value: "paper", label: "Paper" }]} />
          </div>
          <div className="flex items-center justify-between gap-6">
            Look<Picks aria-label="Look" value={look} onValueChange={onLookChange} items={[{ value: "lit", label: "Lit" }, { value: "classic", label: "Classic" }]} />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
