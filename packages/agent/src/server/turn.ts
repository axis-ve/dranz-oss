import crypto from "node:crypto";
import { redactToolOutputForCloud } from "@dranz-oss/providers";
import type { HandoffPacketV1, ProviderId, RefusedBy, SwarmSnapshot } from "@dranz-oss/protocol";
import type { AgentMessage, AgentStep, ChangedFile } from "../shared.js";
import { describeStep } from "./describe-step.js";
import { stopped } from "./messages.js";

/** Tokens can arrive faster than a screen can draw them. */
const TEXT_INTERVAL_MS = 30;

export interface TurnOptions {
  projectPath: string;
  /** The plain name of one of the app's own tools. */
  ownName?: (reported: string) => string | undefined;
  /** What such a tool returned, when the model was told something else. */
  ownResult?: (output: string) => { data: unknown } | undefined;
  /** A message was added or replaced as a whole. */
  onChange: (message: AgentMessage) => void;
  /** Text was added to the end of a message. */
  onText: (id: string, delta: string) => void;
}

export interface TurnRoute {
  provider: ProviderId;
  model: string;
  modelLabel: string;
  providerLabel?: string;
  customProvider?: boolean;
  locationLabel?: string;
}

/** Some providers put a line of their own around a tool's answer. */
function parsed(output: string): unknown {
  for (const text of [output, output.slice(output.search(/[[{]/), Math.max(output.lastIndexOf("}"), output.lastIndexOf("]")) + 1)]) {
    try {
      return JSON.parse(text);
    } catch {
      // Not this one.
    }
  }
  return undefined;
}

/** Turns what a provider reports during one turn into messages. */
export class Turn {
  route?: TurnRoute;
  current?: AgentMessage;
  private readonly earlier: AgentMessage[] = [];
  private unsent = "";
  private timer?: NodeJS.Timeout;
  /** Some providers still have something to say when nobody listens any more. */
  private over = false;

  constructor(private readonly options: TurnOptions) {}

  begin(route: TurnRoute): void {
    this.route = route;
    this.open();
  }

  handedOver(packet: HandoffPacketV1): void {
    this.replace({ ...this.open(), handoff: packet });
  }

  swarm(swarm: SwarmSnapshot): void {
    this.replace({ ...this.open(), swarm });
  }

  text(delta: string): void {
    if (this.over) return;
    const message = this.open();
    this.current = { ...message, text: message.text + delta };
    this.unsent += delta;
    this.timer ??= setTimeout(() => this.flush(), TEXT_INTERVAL_MS);
  }

  stepStarted({ id, name, input }: { id: string; name: string; input: unknown }): void {
    if (this.over) return;
    // Work after words belongs to the next message, so the order on screen is the order it happened.
    if (this.current?.text) {
      const { status: _running, ...rest } = this.current;
      const done: AgentMessage = { ...rest, part: this.earlier.length === 0 ? "first" : "middle" };
      this.replace(done);
      this.earlier.push(done);
      this.current = undefined;
    }
    const message = this.open();
    const step: AgentStep = { id, ...describeStep(this.options.ownName?.(name) ?? name, input, this.options.projectPath), status: "running" };
    this.replace({ ...message, steps: [...(message.steps ?? []), step] });
  }

  stepEnded({ id, name, output, isError, refusedBy }: { id: string; name: string; output: string; isError?: boolean; refusedBy?: RefusedBy }): void {
    if (this.over) return;
    const holds = (m?: AgentMessage) => m?.steps?.some((s) => s.id === id);
    if (!holds(this.current) && !this.earlier.some(holds)) this.stepStarted({ id, name, input: {} });
    const data = !isError && !refusedBy && this.options.ownName?.(name) ? (this.options.ownResult?.(output) ?? { data: parsed(output) }).data : undefined;
    const safeOutput = output ? redactToolOutputForCloud(output) : output;
    const finish = (m: AgentMessage): AgentMessage => ({
      ...m,
      steps: m.steps?.map((s) => (s.id === id ? { ...s, status: refusedBy ? "refused" : isError ? "failed" : "completed", ...(refusedBy ? { refusedBy } : {}), output: safeOutput, ...(data !== undefined ? { data } : {}) } : s)),
    });
    if (holds(this.current)) {
      this.replace(finish(this.current!));
      return;
    }
    const at = this.earlier.findIndex(holds);
    this.earlier[at] = finish(this.earlier[at]!);
    this.options.onChange(this.earlier[at]);
  }

  finish(changes?: ChangedFile[]): void {
    const { status: _running, ...message } = this.open();
    this.replace({ ...message, ...(changes ? { changes } : {}) });
    this.over = true;
  }

  cutShort(error?: string, changes?: ChangedFile[]): void {
    this.replace({ ...stopped(this.open()), ...(changes ? { changes } : {}), ...(error ? { status: "failed", error } : {}) });
    this.over = true;
  }

  /** Sends the text that is still waiting for the next interval. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.unsent && this.current) this.options.onText(this.current.id, this.unsent);
    this.unsent = "";
  }

  private open(): AgentMessage {
    if (!this.current) {
      this.replace({
        id: crypto.randomUUID(),
        role: "assistant",
        text: "",
        status: "running",
        ...(this.earlier.length > 0 ? { part: "last" as const } : {}),
        ...this.route,
      });
    }
    return this.current!;
  }

  private replace(message: AgentMessage): void {
    // The whole message carries any text still waiting, so sending that too would repeat it.
    clearTimeout(this.timer);
    this.timer = undefined;
    this.unsent = "";
    this.current = message;
    this.options.onChange(message);
  }
}
