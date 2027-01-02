"use client";

import { useEffect, useImperativeHandle, useRef, type ComponentProps, type Ref } from "react";
import type { ITheme, Terminal as Xterm } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { cn } from "../lib/cn.js";
import { watchTheme } from "../lib/watch-theme.js";

/** The other end of the terminal: a shell behind a WebSocket, a container, a recorded log. */
export interface TerminalTransport {
  /** Called once when the terminal is ready. Pass every piece of output to `write`. Return a function that stops. */
  onOutput: (write: (data: string | Uint8Array) => void) => () => void;
  /** What the person typed. Leave it out for a terminal that only shows output. */
  send?: (data: string) => void;
  /** The size in letters, at the start and after each change. */
  resize?: (columns: number, rows: number) => void;
}

export interface TerminalHandle {
  clear: () => void;
  focus: () => void;
  write: (data: string | Uint8Array) => void;
}

export interface TerminalProps extends Omit<ComponentProps<"div">, "children" | "ref"> {
  /** A new object starts a fresh terminal, so keep it in state or a memo. */
  transport: TerminalTransport;
  /** Lines kept above the screen. */
  scrollback?: number;
  /** Put the cursor in it as soon as it is ready. */
  autoFocus?: boolean;
  /** Accessible name. */
  "aria-label"?: string;
  ref?: Ref<TerminalHandle>;
}

/** The sixteen colours programs ask for by number. The rest comes from the kit's tokens. */
const ANSI: ITheme = {
  black: "#181716", red: "#e06c75", green: "#98c379", yellow: "#f5a524",
  blue: "#61afef", magenta: "#c678dd", cyan: "#56b6c2", white: "#e6e2d8",
  brightBlack: "#7d7870", brightRed: "#ea8890", brightGreen: "#b2d696", brightYellow: "#f8bd5b",
  brightBlue: "#82c1f3", brightMagenta: "#d79be7", brightCyan: "#7ac9d3", brightWhite: "#f7f5ef",
};

/**
 * A terminal on xterm.js. It fills its parent, which needs a height. Needs `@xterm/xterm` and
 * `@xterm/addon-fit` in your project; both load only when a terminal is on the page.
 */
export function Terminal({ transport, scrollback = 3000, autoFocus = false, "aria-label": label = "Terminal", className, ref, ...rest }: TerminalProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<Xterm | null>(null);

  useImperativeHandle(ref, () => ({
    clear: () => terminal.current?.clear(),
    focus: () => terminal.current?.focus(),
    write: (data) => terminal.current?.write(data),
  }), []);

  useEffect(() => {
    let stopped = false;
    const stop: Array<() => void> = [];

    const start = async () => {
      // xterm reads `window` as it loads, so a static import would fail on a server.
      const [{ Terminal: Xterm }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      const box = host.current;
      if (stopped || !box) return;
      const style = getComputedStyle(box);
      const token = (name: string) => style.getPropertyValue(name).trim();
      const fontFamily = token("--font-mono") || "monospace"; // mono-ok: terminal output
      // The letters are measured once, so the font has to be there first. One that fails to load is no reason to stop.
      await document.fonts?.load(`12px ${fontFamily}`).catch(() => undefined);
      if (stopped) return;

      const colours = () => ({ ...ANSI, background: token("--glass"), foreground: token("--foreground"), cursor: token("--foreground"), cursorAccent: token("--glass") });
      const view = new Xterm({
        cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
        disableStdin: !transport.send, fontFamily, fontSize: 12, lineHeight: 1.38, scrollback, theme: colours(),
      });
      const fit = new FitAddon();
      view.loadAddon(fit);
      view.open(box);
      view.textarea?.setAttribute("aria-label", label);
      terminal.current = view;
      stop.push(() => view.dispose());
      stop.push(watchTheme(box, () => { view.options.theme = colours(); }));

      view.onResize(({ cols, rows }) => transport.resize?.(cols, rows));
      view.onData((data) => transport.send?.(data));
      fit.fit();
      transport.resize?.(view.cols, view.rows);
      const size = new ResizeObserver(() => { if (box.clientWidth > 0 && box.clientHeight > 0) fit.fit(); });
      size.observe(box);
      stop.push(() => size.disconnect(), transport.onOutput((data) => view.write(data)));
      if (autoFocus) view.focus();
    };
    void start();

    return () => { stopped = true; terminal.current = null; for (const end of stop.reverse()) end(); };
  }, [transport]);

  return (
    <div data-slot="terminal" data-theme="night" role="group" aria-label={label} className={cn("size-full min-h-0 min-w-0 rounded-lg forced-color-adjust-none bg-(--glass) p-3", className)} {...rest}>
      <div ref={host} className="size-full overflow-hidden" />
    </div>
  );
}
