import type { ReplyText } from "../reply-text.js";

const DIRECTIVE = String.raw`::[a-z][a-z0-9-]*\{(?:\s*[\w-]+=(?:"(?:\\.|[^"\\])*"|[^\s"}]+))*\s*\}`;
const ONLY_DIRECTIVES = new RegExp(String.raw`^\s*${DIRECTIVE}(?:\s*${DIRECTIVE})*\s*$`);
const MAY_BECOME_ONE = /^\s*(?::(?::(?:[a-z][a-z0-9-]*(?:\{.*)?)?)?)?$/;
const FENCE = /^\s*(?:```|~~~)/;

/**
 * Codex's reply without the lines that are meant for its own app, such as `::browser-complete{id="1"}`. A line that may
 * turn out to be one is held back until it is clear. Code blocks are left as they are.
 */
export class CodexReply {
  private held = "";
  private line = "";
  private inCode = false;

  constructor(private readonly reply: ReplyText) {}

  add(delta: string): void {
    this.held += delta;
    this.drain(false);
  }

  /** Call when a message ends, so whatever comes next starts a new paragraph. */
  endMessage(): void {
    this.drain(true);
    this.line = "";
    this.inCode = false;
    this.reply.pause();
  }

  private drain(ended: boolean): void {
    while (this.held) {
      const newline = this.held.indexOf("\n");
      const rest = newline === -1 ? this.held : this.held.slice(0, newline);
      if (!this.line && !this.inCode) {
        if (newline === -1 && !ended && MAY_BECOME_ONE.test(rest)) return;
        if (ONLY_DIRECTIVES.test(rest)) {
          this.held = newline === -1 ? "" : this.held.slice(newline + 1);
          this.reply.pause();
          continue;
        }
      }
      this.line += rest;
      this.reply.add(newline === -1 ? rest : `${rest}\n`);
      this.held = this.held.slice(newline === -1 ? rest.length : newline + 1);
      if (newline !== -1) {
        if (FENCE.test(this.line)) this.inCode = !this.inCode;
        this.line = "";
      }
    }
  }
}
