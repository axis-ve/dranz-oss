"use client";

import type { ProviderModelInfo } from "@dranz-oss/protocol";
import { SelectMenu, type SelectMenuOption, type SelectMenuProps } from "./SelectMenu.js";

export interface ModelPickerEffortProps extends Omit<SelectMenuProps, "items" | "value" | "defaultValue" | "onValueChange"> {
  /** The model whose levels are offered. */
  model: ProviderModelInfo;
  /** The chosen level. Left out while the default applies. */
  value?: string;
  /** Gets undefined when the provider's default should apply. */
  onValueChange: (effort: string | undefined) => void;
}

/** How hard the model thinks, in the provider's own levels. Nothing is drawn for a model without levels. */
export function ModelPickerEffort({ model, value, onValueChange, ...rest }: ModelPickerEffortProps) {
  const levels = model.efforts ?? [];
  if (levels.length === 0) return null;
  const items: SelectMenuOption[] = [
    // A level the model does not list stays visible and says so.
    ...(value && !levels.some((level) => level.id === value)
      ? [{ value, label: value, sublabel: "Not offered by this model", disabled: true }]
      : []),
    ...(model.defaultEffort ? [] : [{ value: "", label: "Default", sublabel: "The provider decides" }]),
    ...levels.map((level) => ({
      value: level.id,
      label: level.id === model.defaultEffort ? `${level.label} (default)` : level.label,
      sublabel: level.description,
    })),
  ];
  return (
    <SelectMenu
      aria-label="Effort"
      variant="ghost"
      size="dense"
      {...rest}
      items={items}
      value={value ?? model.defaultEffort ?? ""}
      onValueChange={(next) => onValueChange(next || undefined)}
    />
  );
}
