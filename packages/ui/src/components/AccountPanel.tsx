"use client";

import type { ComponentProps, ReactNode } from "react";
import type { BalancePart, ProviderBalance } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import type { LitTone } from "../lib/faces-data.js";
import { clockText, countText, dayText, moneyText } from "../lib/format.js";
import { READING, READING_VALUE } from "../lib/surfaces.js";
import { useHydrated } from "../lib/use-hydrated.js";
import { Figure } from "./Figure.js";
import { Meter } from "./Meter.js";

const DAY_MS = 86_400_000;
/** Less than this share left is little, of a daily amount or of what is used in a month. */
const LITTLE = 0.2;
const ALMOST_NOTHING_USD = 0.1;
/** A key with fewer days than this gets a colour. */
const SOON_DAYS = 7;

const TONE_INK: Record<LitTone, string> = { wait: "text-wait-ink", ok: "text-ok-ink", stop: "text-stop-ink" };
const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const amountOf = ({ unit }: BalancePart, value: number) => (unit ? amount.format(value) : moneyText(value));
/** What is left, in pixels. The sign for the money is text, because it does not fit in five rows of them. */
function Left({ part }: { part: BalancePart }) {
  const said = amountOf(part, part.left), pixels = said.replace("$", "");
  return (
    <span role="img" aria-label={said} className="flex items-center gap-1">
      {said.includes("$") ? <span aria-hidden>$</span> : null}
      <Figure value={pixels} unit={3} aria-hidden />
    </span>
  );
}
const shareLeft = (left: number, monthUsd: number | undefined) => (monthUsd ? Math.max(0, left) / (Math.max(0, left) + monthUsd) : undefined);

/** Whether money has to be added soon: nothing may be spent, or little is left of what `monthUsd` says is used in 30 days, and there are no credits to use instead. */
export function isBalanceLow({ canSpend, parts }: ProviderBalance, monthUsd?: number): boolean {
  if (!canSpend) return true;
  return parts.length > 0 && parts.every(({ left, unit }) => (unit ? left <= 0 : left < ALMOST_NOTHING_USD || (shareLeft(left, monthUsd) ?? 1) < LITTLE));
}

/** The words, the share and the colour that every view of an account agrees on. */
export function accountFacts(balance: ProviderBalance, monthUsd: number | undefined, hydrated: boolean) {
  const [main, ...others] = balance.parts;
  const tone: LitTone | undefined = !main ? undefined : main.left < 0 || !balance.canSpend ? "stop" : isBalanceLow(balance, monthUsd) ? "wait" : undefined;
  const end = hydrated ? balance.keyExpiresAt : undefined;
  const days = end ? Math.max(0, Math.ceil((Date.parse(end) - Date.now()) / DAY_MS)) : undefined;
  return {
    main, others, tone,
    label: !main ? "" : main.left < 0 ? "Owed" : balance.canSpend ? (tone ? "Running low" : "Left to spend") : main.left > 0 ? "This key may not spend it" : "Used up",
    share: main && shareLeft(main.left, monthUsd),
    key: end && days !== undefined
      ? { label: days === 0 ? "Key ended" : "Key ends", value: days > 0 && days <= SOON_DAYS ? `in ${countText(days, "day")}` : dayText(end), tone: (days === 0 ? "stop" : days <= SOON_DAYS ? "wait" : undefined) as LitTone | undefined }
      : undefined,
  };
}

export interface AccountPanelProps extends Omit<ComponentProps<"section">, "children"> {
  /** Left out while it is being asked. Null when it could not be read. */
  balance?: ProviderBalance | null;
  /** Dollars this app has spent there in the last 30 days. The bar then shows what is left against that. */
  monthUsd?: number;
  /** Why the balance is not known. */
  problem?: string;
}

function Reading({ label, tone, className, children }: { label: string; tone?: LitTone; className?: string; children: ReactNode }) {
  return (
    <div className={cn(READING, className)}>
      <span className={cn("truncate", tone && TONE_INK[tone])}>{label}</span>
      <span className={cn(READING_VALUE, "flex h-5 items-center", tone && TONE_INK[tone])}>{children}</span>
    </div>
  );
}

/** An account that is paid by use, in the readings of the companion: what is left, how that compares with a month, and when its key ends. */
export function AccountPanel({ balance, monthUsd, problem, className, ...rest }: AccountPanelProps) {
  // Times are said in the reader's own time, which a server does not know.
  const hydrated = useHydrated();
  const { main, others, tone, label, share, key } = balance ? accountFacts(balance, monthUsd, hydrated) : accountFacts({ canSpend: true, parts: [] }, undefined, hydrated);
  const row = "grid grid-cols-2 divide-border @lg:grid-cols-[minmax(112px,auto)_minmax(0,1fr)_minmax(96px,auto)] @lg:divide-x";
  const bar = "col-span-2 px-3 py-2 @max-lg:border-t @max-lg:border-border";

  return (
    <section
      data-slot="account-panel" data-theme="night" aria-label="Account" aria-busy={balance === undefined || undefined}
      className={cn("@container w-full min-w-0 divide-y divide-border rounded-lg bg-(--hood) font-sans text-foreground", className)} {...rest}
    >
      {main ? (
        <div className={row}>
          <Reading label={label} tone={tone}><Left part={main} /></Reading>
          {share !== undefined && monthUsd !== undefined ? (
            <Meter dense className={cn(bar, "order-last @lg:order-none", key && "@lg:col-span-1")} label={`${moneyText(monthUsd)} spent in 30 days`} valueText={`${Math.round(share * 100)}% left`} ratio={share} cells={40} tone={tone} />
          ) : <span className="hidden @lg:block" />}
          {key ? <Reading label={key.label} tone={key.tone}>{key.value}</Reading> : null}
        </div>
      ) : (
        <div className={row}><Reading label={balance === undefined ? "Asking…" : (problem ?? "Could not be read just now")} className="col-span-full"><span aria-hidden className="opacity-40">–</span></Reading></div>
      )}
      {others.map((part) => {
        const left = part.of ? part.left / part.of : undefined, few = left !== undefined && left < LITTLE ? "wait" : undefined;
        return (
          <div key={part.label} className={row}>
            <Reading label={part.label} tone={few} className={left === undefined ? "col-span-full" : "col-span-2 @lg:col-span-1"}><Left part={part} /></Reading>
            {left !== undefined && part.of ? (
              <Meter dense className={bar} label={part.refillsAt && hydrated ? `Full again ${clockText(part.refillsAt)}` : "Each day"} valueText={`of ${amountOf(part, part.of)}`} ratio={left} cells={40} tone={few} />
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
