/** The text of one reply. Puts a blank line where the agent stopped writing to use a tool. */
export class ReplyText {
  text = "";
  private paused = false;

  constructor(private readonly onDelta: ((text: string) => void) | undefined) {}

  add(delta: string): void {
    if (!delta) return;
    let piece = delta;
    if (this.paused && this.text) {
      const newlines = /\n*$/.exec(this.text)![0].length + /^\n*/.exec(delta)![0].length;
      piece = "\n".repeat(Math.max(0, 2 - newlines)) + delta;
    }
    this.paused = false;
    this.text += piece;
    this.onDelta?.(piece);
  }

  /** Whether the agent wrote something after the last thing it did. */
  get answered(): boolean {
    return this.text.length > 0 && !this.paused;
  }

  /** Call when a tool runs or a new message begins. Whatever comes next starts a new paragraph. */
  pause(): void {
    this.paused = true;
  }
}
