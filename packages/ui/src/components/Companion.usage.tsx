"use client";

import type { ComponentProps } from "react";
import type { PlanUsageWindow, ProviderBalance, ProviderId } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { clockText, compactText, countText, dayText, moneyText } from "../lib/format.js";
import { providerShortLabel } from "../lib/providers.js";
import { useHydrated } from "../lib/use-hydrated.js";
import { accountFacts } from "./AccountPanel.js";
import { Button } from "./Button.js";
import { Meter } from "./Meter.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Truncate } from "./Text.js";

export interface UsedModel {
  provider: ProviderId;
  /** The model's name as people know it. */
  label: string;
  tokens: number;
  /** In words: "$0.42", "In plan", "Free", "Unknown". */
  cost: string;
}

export interface UsedPlan {
  provider: ProviderId;
  /** Left out while it is being asked. Empty when the provider does not say, and `null` when it could not be read. */
  windows?: PlanUsageWindow[] | null;
}

export interface UsedBalance {
  provider: ProviderId;
  /** Left out while it is being asked. Null when it could not be read. */
  balance?: ProviderBalance | null;
  /** Dollars this app has spent there in the last 30 days. */
  monthUsd?: number;
}

export interface CompanionUsageProps extends Omit<ComponentProps<"div">, "children"> {
  /** The most used first. */
  models: UsedModel[];
  plans?: UsedPlan[];
  /** What is left on accounts that are paid by use. */
  balances?: UsedBalance[];
  /** How many models to list. */
  limit?: number;
  onShowAll?: () => void;
  showAllLabel?: string;
}

const HOUR = 60;
const DAY = 24 * HOUR;

function windowName({ minutes, label }: PlanUsageWindow): string {
  const span = !minutes ? "Used" : minutes === 7 * DAY ? "This week" : minutes % DAY === 0 ? countText(minutes / DAY, "day") : countText(Math.round(minutes / HOUR), "hour");
  return label ? `${span}, ${label}` : span;
}

function resetText(iso: string | undefined): string {
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!iso || Number.isNaN(at) || at < Date.now()) return "";
  return ` · resets ${at - Date.now() < DAY * 60_000 ? clockText(iso) : dayText(iso)}`;
}

export interface PlanMetersProps extends Omit<ComponentProps<"div">, "children"> {
  windows: PlanUsageWindow[];
}

/** How much of each limit of a plan is used, and when it starts again. */
export function PlanMeters({ windows, className, ...rest }: PlanMetersProps) {
  // When a plan starts again is said in the reader's own time, which a server does not know.
  const hydrated = useHydrated();
  return (
    <div data-slot="plan-meters" className={cn("flex flex-col gap-3", className)} {...rest}>
      {windows.map((w) => (
        <Meter
          key={windowName(w)}
          label={`${windowName(w)}${hydrated ? resetText(w.resetsAt) : ""}`}
          valueText={`${Math.round(w.usedPercent)}% used`}
          ratio={w.usedPercent / 100}
          className="gap-1"
          tone={w.usedPercent >= 100 ? "stop" : w.usedPercent >= 80 ? "wait" : undefined}
        />
      ))}
    </div>
  );
}

/** An account in the same bars as the plans above it. */
function Account({ balance, monthUsd, hydrated }: Omit<UsedBalance, "provider"> & { hydrated: boolean }) {
  if (!balance) return <p className="m-0 text-xs text-muted-foreground">{balance === null ? "The balance could not be read just now." : "Checking…"}</p>;
  const { main, others, tone, label, share, key } = accountFacts(balance, monthUsd, hydrated);
  return (
    <>
      {main ? <Meter label={`${label}${key ? ` · ${key.label.toLowerCase()} ${key.value}` : ""}`} valueText={moneyText(main.left)} ratio={share ?? (main.left > 0 ? 1 : 0)} className="gap-1" tone={tone} /> : null}
      {others.map(({ label: name, left, of, unit }) => (
        <Meter key={name} label={name} valueText={unit ? `${left}${of ? ` of ${of}` : ""}` : moneyText(left)} ratio={of ? left / of : left > 0 ? 1 : 0} className="gap-1" tone={of && left / of < 0.2 ? "wait" : undefined} />
      ))}
    </>
  );
}

/** What was spent, by model, how much of each plan is used and what is left on accounts. For a reading's `details`. */
export function CompanionUsage({ models, plans = [], balances = [], limit = 5, onShowAll, showAllLabel = "Show all", className, ...rest }: CompanionUsageProps) {
  const more = models.length - limit;
  // When a plan starts again is said in the reader's own time, which a server does not know.
  const hydrated = useHydrated();
  return (
    <div data-slot="companion-usage" className={cn("flex w-full flex-col divide-y divide-border text-sm", className)} {...rest}>
      {models.length > 0 ? (
        <div className="p-3">
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th scope="col" className="pb-1 text-left font-normal">Model</th>
                <th scope="col" className="pb-1 pl-3 text-right font-normal">Tokens</th>
                <th scope="col" className="pb-1 pl-3 text-right font-normal">Cost</th>
              </tr>
            </thead>
            <tbody>
              {models.slice(0, limit).map((m) => (
                <tr key={`${m.provider}:${m.label}:${m.cost}`} className="h-7">
                  <td className="w-full max-w-0">
                    <span className="flex min-w-0 items-center gap-2">
                      <ProviderIcon provider={m.provider} model={m.label} size={16} />
                      <Truncate className="text-foreground">{m.label}</Truncate>
                    </span>
                  </td>
                  <td className="pl-3 text-right whitespace-nowrap tabular-nums">{compactText(m.tokens)}</td>
                  <td className="pl-3 text-right whitespace-nowrap tabular-nums">{m.cost}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {more > 0 ? <p className="m-0 pt-1 text-xs text-muted-foreground">And {countText(more, "more model")}.</p> : null}
        </div>
      ) : (
        <p className="m-0 p-3 text-muted-foreground">Nothing used yet.</p>
      )}
      {plans.map((plan) => (
        <div key={plan.provider} className="flex flex-col gap-3 p-3">
          <span className="flex items-center gap-2 text-foreground">
            <ProviderIcon provider={plan.provider} size={16} />
            <span className="font-medium">{providerShortLabel(plan.provider)} plan</span>
          </span>
          {plan.windows?.length ? (
            <PlanMeters windows={plan.windows} />
          ) : (
            <p className="m-0 text-xs text-muted-foreground">{plan.windows === null ? "The plan could not be read just now." : plan.windows ? `${providerShortLabel(plan.provider)} doesn't say how much is used.` : "Checking…"}</p>
          )}
        </div>
      ))}
      {balances.map(({ provider, balance, monthUsd }) => (
        <div key={provider} className="flex flex-col gap-3 p-3">
          <span className="flex items-center gap-2 text-foreground">
            <ProviderIcon provider={provider} size={16} />
            <span className="font-medium">{providerShortLabel(provider)} account</span>
          </span>
          <Account balance={balance} monthUsd={monthUsd} hydrated={hydrated} />
        </div>
      ))}
      {onShowAll ? (
        <div className="px-3 py-2">
          <Button variant="ghost" flush="start" onClick={onShowAll}>{showAllLabel}</Button>
        </div>
      ) : null}
    </div>
  );
}
