"use client";

import { useState, type ComponentProps } from "react";
import * as Popover from "@radix-ui/react-popover";
import { cn } from "../lib/cn.js";
import { glassHues, pageHue } from "../lib/provider-hues.js";
import { providerShortLabel } from "../lib/providers.js";
import { agentShares, reportLead } from "../lib/report.js";
import { POPOVER_SURFACE } from "../lib/surfaces.js";
import { ReportCardCells } from "./ReportCard.cells.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { ReportCard, type ReportCardProps } from "./ReportCard.js";

export interface ReportCardBarProps extends Omit<ComponentProps<"button">, "children">, Pick<ReportCardProps, "report" | "nameFor" | "onShowAll" | "showAllLabel"> {}

/**
 * The agents a person works with most, as ten lamps, with the grade of the one that works best for
 * them. Press it for the report card. It shows nothing before the first run. Put it where no thread
 * is open. It hides in windows under 820px, where a title needs the room, so give the card a second place.
 */
export function ReportCardBar({ report, nameFor, onShowAll, showAllLabel, className, ...rest }: ReportCardBarProps) {
  const [open, setOpen] = useState(false);
  const shares = agentShares(report);
  if (shares.length === 0) return null;
  const best = report.best && reportLead(report);
  const words = [
    shares.map((s) => `${providerShortLabel(s.provider)} ${s.percent}%`).join(", "),
    ...(best?.grade ? [`Works best for you: ${nameFor?.(best.provider, best.model) ?? best.model}, grade ${best.grade}`] : []),
  ].join(". ");
  let before = 0;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        data-slot="agent-bar"
        aria-label={`Report card. Your agents: ${words}`}
        title={`Your agents: ${words}`}
        className={cn(
          "inline-flex h-(--control-compact) shrink-0 cursor-pointer items-center gap-4 bg-transparent px-2 text-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent max-[820px]:hidden",
          className,
        )}
        {...rest}
      >
        {shares.map((s) => {
          const hues = glassHues(s.provider);
          const after = before;
          before += s.lamps;
          return (
            <span key={s.provider} className="inline-flex items-center gap-2" style={hues.length === 1 ? { color: pageHue(hues[0]!) } : undefined}>
              <ProviderIcon provider={s.provider} size={16} />
              <ReportCardCells provider={s.provider} lit={s.lamps} cells={s.lamps} after={after} />
              {best?.grade && best.provider === s.provider ? <span className="text-xs font-semibold text-foreground">{best.grade}</span> : null}
            </span>
          );
        })}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Report card"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className={cn(POPOVER_SURFACE, "max-h-(--radix-popover-content-available-height) w-100 max-w-[calc(100vw-24px)] overflow-y-auto")}
          onOpenAutoFocus={(event) => {
            // Start on the card itself: its only button is at the end.
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
        >
          <ReportCard
            flush report={report} nameFor={nameFor} limit={3} showAllLabel={showAllLabel}
            onShowAll={onShowAll && (() => { setOpen(false); onShowAll(); })}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
