"use client";

import { memo, useContext, useRef, type ComponentProps, type ReactNode } from "react";
import type { ProviderId } from "@dranz-oss/protocol";
import type { MessageAttachment } from "../lib/attachments.js";
import { cn } from "../lib/cn.js";
import { KeptMessageContext } from "../lib/kept-open.js";
import { providerShortLabel } from "../lib/providers.js";
import { CopyButton } from "./CopyButton.js";
import { Lamp } from "./Lamp.js";
import { Markdown } from "./Markdown.js";
import { MessageAttachments } from "./MessageAttachments.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Truncate } from "./Text.js";
import { Thinking } from "./Thinking.js";
import { AgentStepList, type AgentStepData, type StepCards } from "./AgentStep.js";

export type { MessageAttachment } from "../lib/attachments.js";

export interface MessageData {
  id: string;
  role: "user" | "assistant";
  /** Markdown for a reply, plain text for a person's message. Empty while a reply has not started. */
  text: string;
  /**
   * For a reply that arrives as several messages, with work between the words. The first part
   * carries the name and the last one the actions. Leave it out for a whole reply.
   */
  part?: "first" | "middle" | "last";
  /** Leave out while everything is fine: a message without a status is finished. */
  status?: "running" | "completed" | "failed" | "stopped";
  provider?: ProviderId;
  /** The model's id. */
  model?: string;
  /** The provider's own name for the model. Falls back to the id. */
  modelLabel?: string;
  /** Honest provider name when a custom server occupies a built-in slot. */
  providerLabel?: string;
  /** True when a custom server wrote this reply (suppresses built-in brand icons). */
  customProvider?: boolean;
  /** Always-visible execution location badge (e.g. "On this computer · Ollama", "Sent to Venice"). */
  locationLabel?: string;
  /** What the agent did on the way to this reply, oldest first. */
  steps?: AgentStepData[];
  attachments?: MessageAttachment[];
  /** Why it failed, in words a person can use. */
  error?: string;
  /** One short fact beside the model, such as a price: "$0.02". */
  note?: string;
  /** What is worth knowing but not worth reading every time, on hover: where it ran, what it cost. */
  about?: string;
}

export interface MessageBylineProps extends Omit<ComponentProps<"div">, "children"> {
  provider?: ProviderId;
  /** True for custom OpenAI-compatible servers so built-in brand icons are not shown. */
  customProvider?: boolean;
  model?: string;
  modelLabel?: string;
  /** Who wrote it, when it is not one of the kit's providers. */
  name?: string;
  /** Always-visible execution location label (e.g. "On this computer · Ollama", "Sent to Venice"). */
  locationLabel?: string;
  note?: string;
  /** A moving lamp takes the icon's place while the reply is being written. */
  busy?: boolean;
}

/** Who wrote a reply: icon, name, model, execution location, and one fact, on one line. */
export function MessageByline({
  provider, customProvider = false, model, modelLabel, name, locationLabel, note, busy = false, className, ...rest
}: MessageBylineProps) {
  const label = modelLabel ?? model;
  return (
    <div data-slot="message-byline" className={cn("flex min-w-0 items-center gap-2 text-xs text-muted-foreground tabular-nums", className)} {...rest}>
      <span className="grid size-4 shrink-0 place-items-center">
        {busy ? <Lamp mode="busy" /> : provider ? <ProviderIcon provider={provider} custom={customProvider} size={16} /> : <Lamp mode="off" />}
      </span>
      <span className="shrink-0 font-medium text-foreground">{name ?? (provider ? providerShortLabel(provider) : "Assistant")}</span>
      {label ? <Truncate>{label}</Truncate> : null}
      {locationLabel ? (
        <span data-slot="execution-location" className="shrink-0 rounded-sm border border-border bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
          {locationLabel}
        </span>
      ) : null}
      {note ? <span className="shrink-0">{note}</span> : null}
    </div>
  );
}

export interface MessageActionsProps extends ComponentProps<"div"> {
  /** What the Copy button copies. Leave it out for no Copy button. */
  text?: string | (() => string);
}

/** The row under a reply: Copy first, then your own buttons. */
export function MessageActions({ text, className, children, ...rest }: MessageActionsProps) {
  return (
    <div data-slot="message-actions" className={cn("-ml-2 flex flex-wrap items-center gap-1", className)} {...rest}>
      {text ? <CopyButton value={text} /> : null}
      {children}
    </div>
  );
}

export interface MessageProps extends Omit<ComponentProps<"article">, "children"> {
  message: MessageData;
  /** Replaces the row under a finished reply. `null` removes it. */
  actions?: ReactNode;
  onOpenAttachment?: (file: MessageAttachment) => void;
  /** Draws one step your way, for example with a `DiffView` inside. */
  renderStep?: (step: AgentStepData) => ReactNode;
  /** Your own drawing of what a tool returned, by the tool's name: `{ lookup_order: (order) => <OrderCard {...order} /> }`. */
  cards?: StepCards;
  /** Your own content after the text and files and before the actions: a `DiffView` of what changed, for example. */
  extra?: ReactNode;
  /** Your own inside. The message keeps only its place and frame. */
  children?: ReactNode;
}

/**
 * One message in a conversation. A person's sits in a box on the right; a reply takes the whole
 * column. Give it `children` to arrange the parts yourself. It redraws only when its own props
 * change, so keep finished messages as the same objects while a new one streams.
 */
export const Message = memo(function Message({ message, actions, onOpenAttachment, renderStep, cards, extra, children, className, ...rest }: MessageProps) {
  const { role, text, status = "completed", provider, attachments = [], steps = [], error, part } = message;
  const isUser = role === "user";
  const running = status === "running";
  // Only a reply that failed under the reader's eyes is news. One that comes into view again must not be read out again.
  const wasRunning = useRef(false);
  if (running) wasRunning.current = true;
  const named = part === undefined || part === "first";
  const ends = part === undefined || part === "last";
  // The last part copies all of the reply, which only the list around it knows.
  const kept = useContext(KeptMessageContext);
  const whole = part === "last" && kept ? kept.replyText : text;
  // Where it ran is said once, above. A step says it only when it ran somewhere else.
  const visibleSteps = message.locationLabel
    ? steps.map((step) => (step.locationLabel === message.locationLabel ? { ...step, locationLabel: undefined } : step))
    : steps;

  return (
    <article
      data-slot="message" data-role={role} data-status={isUser ? undefined : status} data-part={isUser ? undefined : part}
      aria-label={isUser ? "You" : (message.providerLabel ?? (provider ? providerShortLabel(provider) : "Assistant"))}
      aria-busy={!isUser && running ? true : undefined}
      className={cn(
        isUser
          // Most of a narrow pane, and four fifths of one with room to spare.
          ? "ml-auto flex w-fit max-w-[min(92%,max(80%,32rem))] flex-col gap-3 overflow-clip rounded-lg border border-border bg-card px-3 py-3 text-sm leading-6 text-foreground"
          : "flex w-full min-w-0 flex-col gap-2",
        className,
      )}
      {...rest}
    >
      {children ??
        (isUser ? (
          <>
            {text ? <p className="m-0 whitespace-pre-wrap wrap-anywhere">{text}</p> : null}
            <MessageAttachments items={attachments} onOpen={onOpenAttachment} />
            {extra}
            {status === "failed" ? <p className="m-0 text-xs text-stop-ink">{error ?? "This was not sent."}</p> : null}
          </>
        ) : (
          <>
            {named ? (
              <MessageByline
                provider={provider} customProvider={message.customProvider} name={message.providerLabel}
                model={message.model} modelLabel={message.modelLabel} locationLabel={message.locationLabel} note={message.note} title={message.about} busy={running}
              />
            ) : null}
            <AgentStepList items={visibleSteps} cards={cards}>{renderStep}</AgentStepList>
            {running && !text && !extra && message.steps?.at(-1)?.status !== "running" ? <Thinking running /> : null}
            {/* Sentences stay short enough to read, while code and tables use the whole column. */}
            {text ? <Markdown content={text} className="[&>:is(p,ul,ol,blockquote)]:max-w-[68ch]" /> : null}
            <MessageAttachments items={attachments} onOpen={onOpenAttachment} whole />
            {extra}
            {status === "failed" ? <p role={wasRunning.current ? "alert" : undefined} className="m-0 text-sm text-stop-ink wrap-anywhere">{error ?? "The reply did not finish."}</p>
              : status === "stopped" ? <p className="m-0 text-xs text-muted-foreground">Stopped before the end.</p> : null}
            {actions !== undefined ? actions : ends && !running && whole ? <MessageActions text={whole} /> : null}
          </>
        ))}
    </article>
  );
});
