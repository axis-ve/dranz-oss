"use client";

import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import type { ProviderStatus } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { useShortcutLabel } from "../lib/shortcut-keys.js";
import { later } from "../lib/later.js";
import { isGone, type ModelRoute } from "../lib/model-catalog.js";
import { findModel } from "../lib/models.js";
import { isCustomServer, providerDisplayName, providerShortLabel } from "../lib/providers.js";
import { POPOVER_SURFACE } from "../lib/surfaces.js";
import { Lamp } from "./Lamp.js";
import type { ModelPickerListProps } from "./ModelPicker.list.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign } from "./Sign.js";

/** The searchable list comes when someone reaches for the button. */
const list = later(() => import("./ModelPicker.list.js"));

export interface ModelPickerProps extends Omit<ModelPickerListProps, keyof ComponentProps<"div"> | "onDone"> {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Your own button in place of the `ModelPickerTrigger`. */
  trigger?: ReactNode;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  disabled?: boolean;
  /** Goes on the button. */
  className?: string;
}

/** The model that answers, as a button that opens every model there is to choose from. */
export function ModelPicker({
  open, defaultOpen = false, onOpenChange, trigger, side = "top", align = "start", disabled, className, ...picker
}: ModelPickerProps) {
  const [shown, setShown] = useControllableState({ prop: open, defaultProp: defaultOpen, onChange: onOpenChange });
  const loaded = list.use(shown);
  const content = useRef<HTMLDivElement>(null);
  const ready = shown && loaded !== undefined;
  // Radix gives the focus to the first field there is as it opens. When the list comes later, there was none yet.
  useEffect(() => {
    if (ready && content.current && document.activeElement === content.current) content.current.querySelector("input")?.focus();
  }, [ready]);
  return (
    <Popover.Root open={shown} onOpenChange={setShown}>
      <Popover.Trigger asChild onPointerEnter={() => void list.start()} onFocus={() => void list.start()}>
        {trigger ?? <ModelPickerTrigger providers={picker.providers} value={picker.value} refreshing={picker.refreshing} shortcut={picker.shortcut} disabled={disabled} className={className} />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={content} aria-label="Choose a model" side={side} align={align} sideOffset={8} collisionPadding={12}
          className={cn(
            POPOVER_SURFACE,
            "flex max-h-[min(480px,var(--radix-popover-content-available-height,480px))] max-w-[calc(100vw-24px)] overflow-hidden",
            picker.providers.length > 1 ? "w-2xl" : "w-md",
          )}
        >
          {loaded ? <loaded.ModelPickerList {...picker} onDone={() => setShown(false)} /> : <p className="m-0 p-3 text-sm text-muted-foreground">Loading…</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface ModelPickerTriggerProps extends Omit<ComponentProps<"button">, "children" | "value"> {
  providers: ProviderStatus[];
  value: ModelRoute | null;
  refreshing?: boolean;
  shortcut?: string;
}

/** The current model by name, with its effort when one was chosen. */
export function ModelPickerTrigger({ providers, value, refreshing = false, shortcut, className, ...rest }: ModelPickerTriggerProps) {
  const status = value ? providers.find((p) => p.id === value.provider) : undefined;
  const provider = value ? (status ? providerDisplayName(status) : providerShortLabel(value.provider)) : "";
  const info = value ? findModel(providers, value.provider, value.model) : undefined;
  const gone = value ? isGone(providers, value, refreshing) : false;
  const label = info?.label ?? (gone ? value!.model : provider || "Choose a model");
  const effort = info?.efforts && value?.effort ? (info.efforts.find((e) => e.id === value.effort)?.label ?? value.effort) : undefined;
  const shortcutLabel = useShortcutLabel();
  const keys = shortcut ? ` (${shortcutLabel(shortcut)})` : "";
  const title = !value ? `Choose a model${keys}` : gone ? `${provider} no longer offers ${value.model}. Choose another model${keys}` : `${provider}, ${label}${effort ? `, ${effort} effort` : ""}. Choose a model${keys}`;

  return (
    <button
      type="button" data-slot="model-trigger" title={title}
      className={cn("inline-flex h-(--control-compact) max-w-full min-w-0 cursor-pointer rounded-md items-center gap-2 bg-transparent px-2 font-sans text-sm font-medium text-foreground transition-colors hover:bg-foreground/5 disabled:cursor-not-allowed disabled:opacity-45 data-[state=open]:bg-foreground/10", className)}
      {...rest}
    >
      {value ? <ProviderIcon provider={value.provider} icon={status?.icon} custom={status ? isCustomServer(status) : false} size={16} /> : null}
      <span className="min-w-0 truncate">{label}</span>
      {/* Beside the name only when the name leaves room for it. */}
      {effort && label.length <= 24 ? <span className="shrink-0 font-normal text-muted-foreground @max-md/composer:hidden">{effort}</span> : null}
      {gone ? <Lamp mode="on" tone="wait" label="No longer offered" /> : null}
      <Sign name="open-menu" className="-mr-0.5 -ml-1 shrink-0 text-muted-foreground @max-sm/composer:hidden" />
    </button>
  );
}
