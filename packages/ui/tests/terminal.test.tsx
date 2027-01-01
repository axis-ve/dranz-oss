// @vitest-environment jsdom
import "./setup-dom.js";
import { act, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { expect, it, vi } from "vitest";
import { Terminal, type TerminalHandle, type TerminalTransport } from "../src/components/Terminal.js";

// xterm measures letters on a canvas, which jsdom does not have. For a real one: `pnpm gallery`, then /?view=terminal.
const made = vi.hoisted(() => [] as Array<{ options: Record<string, unknown>; type: (text: string) => void; written: string[]; disposed: boolean }>);
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    written: string[] = [];
    disposed = false;
    type: (text: string) => void = () => {};
    constructor(public options: Record<string, unknown>) {
      made.push(this);
    }
    loadAddon() {}
    open() {}
    onResize() {}
    onData(listener: (text: string) => void) {
      this.type = listener;
    }
    write(text: string) {
      this.written.push(text);
    }
    dispose() {
      this.disposed = true;
    }
  },
}));

it("connects a transport both ways, and lets go of it", async () => {
  const stopOutput = vi.fn();
  let push: (data: string) => void = () => {};
  const transport: TerminalTransport = {
    onOutput: (write) => {
      push = write;
      return stopOutput;
    },
    send: vi.fn(),
    resize: vi.fn(),
  };
  const ref = createRef<TerminalHandle>();
  const { unmount } = render(<Terminal ref={ref} transport={transport} />);
  await waitFor(() => expect(transport.resize).toHaveBeenCalledWith(80, 24));
  const view = made[0]!;
  act(() => push("hello"));
  ref.current!.write("there");
  view.type("ls\r");
  expect(view.written).toEqual(["hello", "there"]);
  expect(transport.send).toHaveBeenCalledWith("ls\r");
  expect(view.options.disableStdin).toBe(false);
  expect(screen.getByRole("group", { name: "Terminal" })).toBeTruthy();
  unmount();
  expect(view.disposed).toBe(true);
  expect(stopOutput).toHaveBeenCalledOnce();
});

it("only shows output when there is nowhere to send what is typed", async () => {
  render(<Terminal transport={{ onOutput: () => () => {} }} />);
  await waitFor(() => expect(made).toHaveLength(2));
  expect(made[1]!.options.disableStdin).toBe(true);
});
