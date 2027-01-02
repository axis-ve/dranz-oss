"use client";

import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import * as Popover from "@radix-ui/react-popover";
import type { PermissionMode } from "@dranz-oss/protocol";
import type { MessageAttachment } from "../lib/attachments.js";
import { cn } from "../lib/cn.js";
import { pageHue } from "../lib/provider-hues.js";
import { escapeRegExp } from "../lib/regexp.js";
import { HIGHLIGHT_SURFACE, OPTION_ROW, POPOVER_SURFACE } from "../lib/surfaces.js";
import { isOwnImage } from "../lib/urls.js";
import { useBothRefs } from "../lib/use-both-refs.js";
import { Button, type ButtonProps } from "./Button.js";
import { SelectMenu, type SelectMenuProps } from "./SelectMenu.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export interface ComposerMenuItem {
  id: string;
  /** What a person types, with its sign: "@claude", "/new". */
  name: string;
  /** A few words after the name. */
  detail?: string;
  /** Other words that find it. */
  also?: readonly string[];
  icon?: ReactNode;
  /** Put this in place of the typed word. Without it the word is taken out. */
  insert?: string;
  /** Runs when it is picked. */
  onSelect?: () => void;
}

/** A list that opens over the text field while someone types a word that starts with its sign. */
export interface ComposerMenu {
  /** The sign that opens it, such as "@" or "/". */
  trigger: string;
  /** Its heading. */
  label: string;
  items: ReadonlyArray<ComposerMenuItem>;
  /** Only when the sign is the first thing in the text, as for commands. */
  atStart?: boolean;
}

export interface ComposerState {
  value: string;
  setValue: (value: string) => void;
  /** There is something to send, and nothing in the way. */
  canSend: boolean;
  send: () => void;
  busy: boolean;
  disabled: boolean;
  stop?: () => void;
  attachFiles?: (files: File[]) => void;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

interface MenuState {
  id: string; open: boolean; activeId?: string;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onCaret: (at: number) => void;
}

const ComposerContext = createContext<(ComposerState & { menu: MenuState }) | null>(null);

function useParts() {
  const state = useContext(ComposerContext);
  if (!state) throw new Error("Composer parts belong inside <Composer>.");
  return state;
}

/** The composer around your own button or part: its text, whether it can be sent, and how to send it. */
export const useComposer = (): ComposerState => useParts();

export interface ComposerFrameProps extends Omit<ComponentProps<"div">, "defaultValue" | "onChange" | "onSubmit"> {
  /** Controlled text value, owned by `Composer`. */
  value: string;
  onValueChange: (value: string) => void;
  /** Enter or the Send button. The text comes without spaces around it. */
  onSubmit: (text: string) => void;
  /** An answer is on its way. Send waits, and becomes Stop when there is `onStop`. */
  busy?: boolean;
  /** Takes a message while an answer is on its way. Your app keeps it until then: see `ComposerQueue`. */
  sendWhileBusy?: boolean;
  /** Colours of the lamps along the bottom edge while someone writes, from `glassHues`. Without any they have the colour of the text. */
  hues?: readonly string[];
  onStop?: () => void;
  disabled?: boolean;
  /** Something is missing before the text can go. It can still be changed. */
  hold?: boolean;
  /** Takes files from the button, a drop or the clipboard. Without it there is no way to add any. */
  onAttachFiles?: (files: File[]) => void;
  /** Lists for words such as "@name" and "/command". */
  menus?: ReadonlyArray<ComposerMenu>;
  children: ReactNode;
}

/** The word being typed at `caret`, if a menu answers to it. */
function openMenu(menus: ReadonlyArray<ComposerMenu>, value: string, caret: number) {
  const before = value.slice(0, caret);
  for (const menu of menus) {
    const word = new RegExp(`${menu.atStart ? "^" : "(?:^|\\s)"}(${escapeRegExp(menu.trigger)}[\\w./-]*)$`).exec(before)?.[1];
    if (word === undefined) continue;
    const query = word.toLowerCase();
    const rest = query.slice(menu.trigger.length);
    const items = menu.items.filter((item) => [item.name, ...(item.also ?? [])].some((name) => name.toLowerCase().startsWith(query)) || (rest.length > 1 && item.detail?.toLowerCase().includes(rest)));
    if (items.length > 0) return { menu, items, from: caret - word.length };
  }
  return null;
}

/** The box, its text and its menus. `Composer` fills it. */
export function ComposerFrame({
  value, onValueChange, onSubmit, busy = false, sendWhileBusy = false, hues = [], onStop, disabled = false, hold = false, onAttachFiles, menus = [], className, children, ref, ...rest
}: ComposerFrameProps) {
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const frame = useRef<HTMLDivElement | null>(null);
  const nextCaret = useRef<number | null>(null);
  const menuId = useId();

  const canSend = value.trim() !== "" && (!busy || sendWhileBusy) && !disabled && !hold;
  const send = () => {
    if (!canSend) return;
    onSubmit(value.trim());
    setExpanded(false);
    // The Send button turns itself off with the text gone, and would drop the focus. The next message is written here.
    inputRef.current?.focus();
  };

  // No library ties a menu to a word inside a text area without owning the text area, so the keys are handled here. Radix places the menu.
  const found = dismissed || disabled ? null : openMenu(menus, value, Math.min(caret, value.length));
  const active = found ? picked % found.items.length : 0;
  const optionId = (index: number) => `${menuId}-${index}`;
  const pick = (item: ComposerMenuItem) => {
    if (!found) return;
    const insert = item.insert === undefined ? "" : `${item.insert} `;
    nextCaret.current = found.from + insert.length;
    onValueChange(value.slice(0, found.from) + insert + value.slice(caret).trimStart());
    setPicked(0);
    inputRef.current?.focus();
    item.onSelect?.();
  };
  // The browser puts the caret at the end when the text is changed from outside.
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    inputRef.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    setCaret(nextCaret.current);
    nextCaret.current = null;
  }, [value]);

  const onMenuKey = (event: KeyboardEvent) => {
    if (!found) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0) setPicked((active + step + found.items.length) % found.items.length);
    else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) pick(found.items[active]!);
    else return;
    event.preventDefault();
  };

  return (
    <ComposerContext
      value={{
        value, setValue: onValueChange, canSend, send, busy, disabled, stop: onStop, attachFiles: onAttachFiles, expanded, setExpanded, inputRef,
        menu: {
          id: menuId, open: found !== null, activeId: found ? optionId(active) : undefined, onKeyDown: onMenuKey,
          onCaret: (at) => { if (at === caret) return; setCaret(at); setPicked(0); setDismissed(false); },
        },
      }}
    >
      <Popover.Root open={found !== null}>
        <Popover.Anchor asChild>
          <div
            data-slot="composer" data-dragging={dragging || undefined}
            className={cn(
              "group/composer @container/composer relative flex w-full min-w-0 flex-col gap-1 rounded-lg border border-input/60 bg-card p-2 font-sans text-sm transition-[border-color,box-shadow] duration-150 has-[textarea:focus]:border-ring/50 has-[textarea:focus]:ring-3 has-[textarea:focus]:ring-ring/8 data-dragging:border-ring",
              className,
            )}
            {...rest}
            ref={useBothRefs(frame, ref)}
            onMouseDown={(event) => {
              rest.onMouseDown?.(event);
              // The whole box looks like the field, so its empty parts act like it. Words and controls inside keep their own click.
              const target = event.target as HTMLElement;
              const empty = target === event.currentTarget || target.matches("[data-slot=composer-toolbar], [data-slot=composer-toolbar] > *");
              if (!empty || event.defaultPrevented) return;
              event.preventDefault();
              inputRef.current?.focus();
            }}
            onDragOver={(event) => {
              rest.onDragOver?.(event);
              // Dragged text belongs to the text field, and what your own handler took belongs to it.
              if (event.defaultPrevented || !onAttachFiles || disabled || !event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(event) => { rest.onDragLeave?.(event); if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
            onDrop={(event) => {
              setDragging(false);
              rest.onDrop?.(event);
              if (event.defaultPrevented || !onAttachFiles || disabled || event.dataTransfer.files.length === 0) return;
              event.preventDefault();
              onAttachFiles([...event.dataTransfer.files]);
            }}
          >
            {dragging ? (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 bg-card font-medium text-foreground">
                <Sign name="picture" />Drop files to attach them
              </div>
            ) : null}
            {children}
            {/* A row of lamps on the bottom edge, which comes on from the left while someone writes. */}
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-[var(--radius,0px)] -bottom-px h-0.5 origin-left mask-[repeating-linear-gradient(90deg,#000_0_2px,#0000_2px_4px)] scale-x-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-has-[textarea:focus]/composer:scale-x-100 motion-reduce:transition-none forced-colors:hidden"
              style={{ background: hues.length > 1 ? `linear-gradient(90deg, ${hues.map(pageHue).join(", ")})` : hues[0] ? pageHue(hues[0]) : "var(--foreground)" }}
            />
          </div>
        </Popover.Anchor>
        {found ? (
          <Popover.Portal>
            <Popover.Content
              id={menuId} role="listbox" aria-label={found.menu.label} side="top" align="start" sideOffset={8} collisionPadding={12}
              // The text field keeps the focus the whole time.
              onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => event.preventDefault()}
              // Radix hears Escape before the text field does, and closes only this and not a dialog around it.
              onEscapeKeyDown={() => setDismissed(true)}
              onInteractOutside={(event) => { if (!frame.current?.contains(event.target as Node)) setDismissed(true); }}
              // A press would take the focus from the text field. What it means is known when it ends: a finger may only scroll.
              onMouseDown={(event) => event.preventDefault()}
              className={cn(POPOVER_SURFACE, "max-h-[min(288px,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) overflow-y-auto py-1")}
            >
              <div role="presentation" className="flex h-8 items-center px-3 text-xs text-muted-foreground">{found.menu.label}</div>
              {found.items.map((item, index) => (
                <div
                  key={item.id} id={optionId(index)} role="option" aria-selected={index === active}
                  ref={index === active ? (element) => element?.scrollIntoView({ block: "nearest" }) : undefined}
                  className={cn(OPTION_ROW, HIGHLIGHT_SURFACE.ariaSelected)}
                  onPointerMove={() => setPicked(index)} onClick={() => pick(item)}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{item.icon}</span>
                  <Truncate className={cn("font-medium text-foreground", item.detail && "w-24 shrink-0")}>{item.name}</Truncate>
                  {item.detail ? <Truncate className="flex-1 text-muted-foreground">{item.detail}</Truncate> : null}
                </div>
              ))}
            </Popover.Content>
          </Popover.Portal>
        ) : null}
      </Popover.Root>
    </ComposerContext>
  );
}

export interface ComposerInputProps extends Omit<ComponentProps<"textarea">, "value" | "defaultValue" | "ref" | "rows"> {
  /** The fewest lines it shows. */
  minRows?: number;
  /** The most lines it grows to before it scrolls. */
  maxRows?: number;
  /** Shows the button that opens the field to `maxRows` at once, with room for twice that. Sending folds it again. */
  expandable?: boolean;
}

/** The browser grows the field by itself. One that cannot yet is told the height after every change. */
function useGrowingField(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [ref, value]);
}

/** The text. It starts at two lines and grows with what is written. Enter sends, Shift and Enter starts a new line. */
export function ComposerInput({
  expandable = true, placeholder = "Ask anything", minRows = 2, maxRows = 8, className, style, onChange, onKeyDown, onSelect, onPaste, ...rest
}: ComposerInputProps) {
  const composer = useParts();
  const { menu, expanded } = composer;
  useGrowingField(composer.inputRef, composer.value);
  const lines = (count: number) => `calc(${count}lh + 0.5rem)`;
  return (
    <div className="flex items-start gap-1">
      <textarea
        rows={minRows} style={{ minHeight: lines(expanded ? Math.max(minRows, maxRows) : minRows), maxHeight: lines(expanded ? maxRows * 2 : maxRows), ...style }}
        aria-label={placeholder} aria-autocomplete={menu.open ? "list" : undefined}
        aria-controls={menu.open ? menu.id : undefined} aria-activedescendant={menu.activeId}
        {...rest}
        ref={composer.inputRef} data-slot="composer-input" data-zoom="off"
        className={cn("field-sizing-content min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-sm leading-5 text-foreground caret-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-45", className)}
        value={composer.value} disabled={composer.disabled} placeholder={placeholder}
        onChange={(event) => { onChange?.(event); composer.setValue(event.target.value); menu.onCaret(event.target.selectionStart); }}
        onSelect={(event) => { onSelect?.(event); menu.onCaret(event.currentTarget.selectionStart); }}
        onPaste={(event) => {
          onPaste?.(event);
          const files = [...event.clipboardData.files];
          // A copied table or document brings a picture of itself along. Its text is what was meant.
          const { types } = event.clipboardData;
          if (!composer.attachFiles || files.length === 0 || (types.includes("text/plain") && types.includes("text/html"))) return;
          event.preventDefault();
          composer.attachFiles(files);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          // Enter that picks a word in a Japanese or Chinese keyboard is not a send. Safari can end the word before it
          // sends the key, and then only the old key code, 229, still tells.
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
          menu.onKeyDown(event);
          if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          composer.send();
        }}
      />
      {expandable ? (
        <Button
          variant="ghost" size="dense" iconOnly sign={expanded ? "collapse" : "expand"}
          aria-label={expanded ? "Make the text field smaller" : "Make the text field taller"}
          title={expanded ? "Smaller" : "Taller"} onClick={() => { composer.setExpanded(!expanded); composer.inputRef.current?.focus(); }}
        />
      ) : null}
    </div>
  );
}

export interface ComposerToolbarProps extends ComponentProps<"div"> {
  /** What applies to this turn, on the left: the model, the folder, the mode. It gives way when space runs out. */
  start?: ReactNode;
}

/** The row under the text: settings on the left, buttons on the right. It is always one row. */
export function ComposerToolbar({ start, className, children, ...rest }: ComposerToolbarProps) {
  const writing = Boolean(useComposer().value.trim());
  return (
    <div data-slot="composer-toolbar" className={cn("flex min-w-0 items-center justify-between gap-4 @max-md/composer:gap-1", className)} {...rest}>
      {/* Where only a letter of the model's name would fit, its picture stands for it. */}
      <div
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1 @max-sm/composer:gap-0 @max-2xs/composer:[&_[data-slot=model-trigger]_.truncate]:hidden",
          writing && "@max-xs/composer:[&_[data-slot=model-trigger]_.truncate]:hidden",
        )}
      >
        {start}
      </div>
      <div className="flex shrink-0 items-center gap-1 @max-md/composer:gap-0">{children}</div>
    </div>
  );
}

export interface ComposerChipProps extends ComponentProps<"div"> {
  icon?: ReactNode;
  /** A small picture in place of the icon. */
  image?: string;
  onRemove?: () => void;
  /** What the remove button is called. */
  removeLabel?: string;
  /** A few quiet words after it. */
  detail?: string;
  children: string;
}

/** One thing that goes along with the text: a file, a picture, a person to ask. */
export function ComposerChip({ icon, image, onRemove, removeLabel, detail, className, children, ...rest }: ComposerChipProps) {
  return (
    <div
      data-slot="composer-chip"
      className={cn("inline-flex h-8 max-w-60 items-center gap-2 overflow-clip rounded-md bg-foreground/5 text-xs text-foreground", !image && "pl-2", !onRemove && "pr-2", className)}
      {...rest}
    >
      {image ? <img className="size-8 shrink-0 object-cover" src={image} alt="" /> : icon}
      <Truncate className={cn(detail && "shrink-0")}>{children}</Truncate>
      {detail ? <Truncate data-slot="composer-chip-detail" className="text-muted-foreground">{detail}</Truncate> : null}
      {onRemove ? (
        <Button variant="ghost" size="dense" iconOnly sign="close" className="focus-visible:-outline-offset-2" aria-label={removeLabel ?? `Remove ${children}`} onClick={onRemove} />
      ) : null}
    </div>
  );
}

export interface ComposerAttachmentsProps extends ComponentProps<"div"> {
  items?: ReadonlyArray<MessageAttachment>;
  onRemove?: (id: string) => void;
  /** Other chips, before the files. */
  children?: ReactNode;
}

/** The files that go along with the text. Nothing is drawn while there are none. */
export function ComposerAttachments({ items = [], onRemove, className, children, ...rest }: ComposerAttachmentsProps) {
  if (items.length === 0 && !children) return null;
  return (
    <div data-slot="composer-attachments" className={cn("flex flex-wrap gap-2 px-2 pt-2", className)} {...rest}>
      {children}
      {items.map((item) => (
        <ComposerChip
          key={item.id} icon={<Sign name="file" />}
          image={item.mimeType?.startsWith("image/") && item.url && isOwnImage(item.url) ? item.url : undefined}
          onRemove={onRemove ? () => onRemove(item.id) : undefined}
        >
          {item.label}
        </ComposerChip>
      ))}
    </div>
  );
}

/** Opens the file picker. Nothing is drawn unless the composer has `onAttachFiles`. */
export function ComposerAttach({
  accept = "image/*,application/pdf,.diff,.patch,.log,.txt,.md,.json,.csv", multiple = true, onClick, ...rest
}: ButtonProps & { accept?: string; multiple?: boolean }) {
  const { attachFiles, disabled } = useParts();
  const picker = useRef<HTMLInputElement | null>(null);
  if (!attachFiles) return null;
  return (
    <>
      <input
        ref={picker} type="file" hidden multiple={multiple} accept={accept}
        onChange={(event) => { if (event.target.files?.length) attachFiles([...event.target.files]); event.target.value = ""; }}
      />
      <Button
        variant="ghost" size="dense" iconOnly sign="picture" aria-label="Attach files" title="Attach files" disabled={disabled}
        onClick={(event) => { onClick?.(event); if (!event.defaultPrevented) picker.current?.click(); }}
        {...rest}
      />
    </>
  );
}

/**
 * Sends the text. While an answer is on its way it is a Stop button, when the composer has `onStop`. A composer that
 * takes messages in the meantime shows both, once there is something to send.
 */
export function ComposerSend({ className, "aria-label": label = "Send", ...rest }: Omit<ButtonProps, "onClick" | "disabled">) {
  const { busy, stop, canSend, send, inputRef } = useParts();
  const next = busy && canSend;
  const title = next ? "Send when it is done" : label;
  return (
    <>
      {busy && stop ? (
        <Button
          variant={next ? "secondary" : "default"} size="dense" iconOnly sign="stop" aria-label="Stop" title="Stop"
          className={cn("@max-md/composer:ml-1", className)} onClick={() => { stop(); inputRef.current?.focus(); }} {...rest}
        />
      ) : null}
      {busy && stop && !next ? null : (
        <Button
          variant={canSend ? "default" : "secondary"} size="dense" iconOnly sign="send" aria-label={title} title={title} disabled={!canSend}
          // Empty is the resting state, so it reads as quiet rather than broken.
          className={cn("disabled:text-muted-foreground disabled:opacity-100 @max-md/composer:ml-1", className)} onClick={send} {...rest}
        />
      )}
    </>
  );
}

export interface QueuedMessage {
  id: string;
  text: string;
  /** How many files go with it. */
  files?: number;
}

export interface ComposerQueueProps extends Omit<ComponentProps<"ul">, "children"> {
  /** In the order they will be sent. */
  items: ReadonlyArray<QueuedMessage>;
  /** Puts it back into the text field. */
  onEdit?: (id: string) => void;
  onRemove?: (id: string) => void;
  /** Sends the first one now. Give it only while nothing is running. */
  onSend?: () => void;
}

/** Messages that wait for the agent to finish, over the text field. Nothing is drawn while there are none. */
export function ComposerQueue({ items, onEdit, onRemove, onSend, className, ...rest }: ComposerQueueProps) {
  if (items.length === 0) return null;
  return (
    <ul data-slot="composer-queue" aria-label="Waiting to be sent" className={cn("-mx-2 mt-0 mb-1 flex max-h-28 list-none flex-col overflow-y-auto border-b border-border p-0 pb-1", className)} {...rest}>
      {items.map((item, i) => (
        <li key={item.id} className="flex h-8 min-w-0 shrink-0 items-center gap-2 pr-2 pl-4 text-sm pointer-coarse:h-10">
          <span className="w-10 shrink-0 text-xs text-muted-foreground">{i === 0 ? "Next" : "Then"}</span>
          <Truncate className="flex-1 text-card-foreground">{item.text}</Truncate>
          {item.files ? <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{item.files === 1 ? "1 file" : `${item.files} files`}</span> : null}
          {i === 0 && onSend ? <Button variant="outline" size="dense" onClick={onSend}>Send now</Button> : null}
          {onEdit ? <Button variant="ghost" size="dense" iconOnly sign="edit" aria-label={`Edit ${item.text}`} title="Edit" onClick={() => onEdit(item.id)} /> : null}
          {onRemove ? <Button variant="ghost" size="dense" iconOnly sign="close" aria-label={`Do not send ${item.text}`} title="Do not send" onClick={() => onRemove(item.id)} /> : null}
        </li>
      ))}
    </ul>
  );
}

const MODES: SelectMenuProps<PermissionMode>["items"] = [
  { value: "ask", label: "Ask first", sublabel: "Reading runs; edits and commands ask" },
  { value: "scoped_auto", label: "Auto", sublabel: "Works by itself in a sandbox. Asks before it publishes, deletes or leaves the folder" },
  { value: "full_auto", label: "Full access", sublabel: "Never asks, also outside this folder. Only the project's rules still stop it", tone: "wait" },
];

export interface ComposerModeSelectProps extends Omit<SelectMenuProps<PermissionMode>, "items"> {
  /** The most it offers. Left out, it offers every mode. */
  max?: PermissionMode;
}

/** What the agent may do without asking first. */
export function ComposerModeSelect({ max = "full_auto", ...props }: ComposerModeSelectProps) {
  return (
    <SelectMenu<PermissionMode>
      aria-label="Permission mode" variant="ghost" size="dense" side="top" icon={<Sign name="security" />}
      items={MODES.slice(0, MODES.findIndex((m) => "value" in m && m.value === max) + 1)}
      // Under 512px it is down to its icon, so the model's name stays whole.
      {...props} className={cn("shrink-0 @max-lg/composer:[&_.truncate]:hidden", props.className)}
    />
  );
}
