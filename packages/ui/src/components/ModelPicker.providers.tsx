"use client";

import { useMemo, type ComponentProps } from "react";
import type { ProviderId, ProviderStatus } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { providerGroups, providerState, stateLabel } from "../lib/model-catalog.js";
import { isCustomServer, providerDisplayName } from "../lib/providers.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Truncate } from "./Text.js";

export interface ModelPickerProvidersProps extends Omit<ComponentProps<"nav">, "children"> {
  items: ProviderStatus[];
  /** The provider whose models are on show. */
  value?: ProviderId;
  onValueChange: (id: ProviderId) => void;
  /** The provider that answers now. */
  inUse?: ProviderId;
  /** Their lists are being read. */
  refreshing?: boolean;
}

/** Every provider and how it stands: how many models it has, or what is missing. A column, and a grid in a narrow `ModelPickerList`. */
export function ModelPickerProviders({ items, value, onValueChange, inUse, refreshing = false, className, ...rest }: ModelPickerProvidersProps) {
  const groups = useMemo(() => providerGroups(items), [items]);
  return (
    <nav
      data-slot="provider-rail"
      aria-label="Providers"
      className={cn(
        "flex shrink-0 flex-col overflow-y-auto border-border bg-secondary @max-xl/picker:grid @max-xl/picker:grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] @max-xl/picker:border-b w-48 border-r pb-1 @max-xl/picker:w-full @max-xl/picker:border-r-0 @max-xl/picker:pb-0",
        className,
      )}
      {...rest}
    >
      {groups.map((group) => (
        <div key={group.label} role="group" aria-label={group.label} className="flex flex-col @max-xl/picker:contents">
          <div className="flex h-8 items-center px-3 text-xs text-muted-foreground @max-xl/picker:hidden">{group.label}</div>
          {group.providers.map((p) => {
            const state = providerState(p, refreshing);
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={p.id === value}
                className={cn(
                  "mx-(--inset) @max-xl/picker:my-(--inset) flex h-(--control-compact) cursor-pointer rounded-sm items-center gap-2 px-[calc(12px-var(--inset,0px))] text-left text-sm whitespace-nowrap transition-colors hover:bg-foreground/5 focus-visible:-outline-offset-2 aria-pressed:bg-foreground/10 aria-pressed:font-medium @max-xl/picker:aria-pressed:bg-popover",
                  state === "ready" ? "text-popover-foreground" : "text-muted-foreground",
                )}
                onClick={() => onValueChange(p.id)}
              >
                <ProviderIcon provider={p.id} icon={p.icon} custom={isCustomServer(p)} size={16} />
                <Truncate className="flex-1">{providerDisplayName(p)}</Truncate>
                {p.id === inUse ? <span className="sr-only">In use</span> : null}
                <span className="text-xs font-normal text-muted-foreground tabular-nums @max-xl/picker:hidden">{stateLabel(p, state)}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
