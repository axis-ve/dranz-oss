"use client";

import type { ComponentProps } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import type { HandoffPacketV1, PrivacyTier } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { countText, intText } from "../lib/format.js";
import { useKeptOpen } from "../lib/kept-open.js";
import { providerShortLabel } from "../lib/providers.js";
import { Badge } from "./Badge.js";
import { MessageAttachments } from "./MessageAttachments.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export interface HandoffRuleProps extends Omit<ComponentProps<typeof Collapsible.Root>, "children"> {
  packet: HandoffPacketV1;
  /** The provider's own name for the target model. Falls back to the id. */
  targetModelLabel?: string;
  /** Turns an artifact's id into an address, so images in the packet can be shown. */
  resolveArtifactUrl?: (artifactId: string) => string;
}

const PRIVACY_LABEL: Record<PrivacyTier, string> = {
  strict_local: "Local only", venice_plus_local: "Local and Venice", team_subscriptions: "All providers",
};

/** Marks where one model handed the work to another, and what it passed on. Opens in place. */
export function HandoffRule({
  packet, targetModelLabel, resolveArtifactUrl, open, defaultOpen = false, onOpenChange, className, ...rest
}: HandoffRuleProps) {
  const [ownOpen, setOwnOpen] = useKeptOpen(`handoff:${packet.packetId}`, defaultOpen, onOpenChange);
  const { source, target, checkout, decisions, artifacts, verificationTrail } = packet;
  const setAsideCount = packet.setAsideCount ?? 0;
  // Zero of something is not a fact worth a place on the row.
  const passedOn = [
    decisions.length > 0 && countText(decisions.length, "decision"),
    verificationTrail.length > 0 && countText(verificationTrail.length, "check"),
    artifacts.length > 0 && countText(artifacts.length, "file"),
  ].filter((x): x is string => Boolean(x));
  const facts = [
    checkout.isGitRepo && `${checkout.branch} at ${checkout.headSha.slice(0, 7)}`,
    `About ${intText(packet.tokenEstimate)} tokens`,
    PRIVACY_LABEL[packet.privacy.tier],
    setAsideCount > 0 && `${countText(setAsideCount, "set-aside turn")} excluded`,
  ].filter(Boolean);
  const bulletSections: Array<[string, string[]]> = [
    ["Rules", packet.rules ?? []],
    ["Open work", packet.openWork ?? []],
  ];

  return (
    <Collapsible.Root data-slot="handoff-rule" open={open ?? ownOpen} onOpenChange={setOwnOpen} className={cn("@container/handoff w-full text-sm", className)} {...rest}>
      <Collapsible.Trigger className="group flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 text-left text-muted-foreground transition-colors hover:text-foreground">
        <ProviderIcon provider={source.provider} size={16} />
        <span className="shrink-0 font-medium text-foreground">{providerShortLabel(source.provider)}</span>
        <span className="sr-only">handed over to</span>
        <span aria-hidden="true">→</span>
        <ProviderIcon provider={target.provider} size={16} />
        <span className="shrink-0 font-medium text-foreground">{providerShortLabel(target.provider)}</span>
        <Truncate className="ml-1 text-xs">{targetModelLabel ?? target.model}</Truncate>
        <span className="h-px min-w-2 flex-1 bg-border @max-md/handoff:bg-transparent" aria-hidden="true" />
        {passedOn.length > 0 ? (
          <span className="shrink-0 text-xs whitespace-nowrap tabular-nums">
            {passedOn[0]}{passedOn[1] ? <span className="@max-md/handoff:hidden">, {passedOn[1]}</span> : null}
          </span>
        ) : null}
        <Sign name="open-row" className="group-data-[state=open]:rotate-90" />
      </Collapsible.Trigger>
      <Collapsible.Content className="mt-1 flex flex-col gap-3 rounded-lg bg-card p-3 leading-5 text-card-foreground">
        {/* What was asked at the switch comes first. The goal the thread began with is added when it is another one. */}
        <div tabIndex={0} role="group" aria-label="What was asked" className="flex max-h-60 flex-col gap-3 overflow-y-auto">
          <p className="m-0 whitespace-pre-line text-foreground wrap-break-word">{packet.request ?? packet.goal}</p>
          {packet.request && packet.request !== packet.goal ? <p className="m-0 whitespace-pre-line text-muted-foreground wrap-break-word">Goal: {packet.goal}</p> : null}
        </div>
        <Truncate className="text-xs text-muted-foreground tabular-nums">{facts.join(" · ")}</Truncate>
        {decisions.length > 0 ? (
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            {decisions.map((decision) => (
              <div key={decision.id} className="contents">
                <dt className="text-muted-foreground">{decision.scope}</dt>
                <dd className="m-0 wrap-break-word">{decision.statement}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {bulletSections.map(([heading, items]) => items.length > 0 ? (
          <div key={heading} className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">{heading}</span>
            <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-xs text-foreground">
              {items.map((item) => <li key={item} className="wrap-break-word">{item}</li>)}
            </ul>
          </div>
        ) : null)}
        {verificationTrail.length > 0 ? (
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">Recorded test runs</span>
            <div className="flex flex-col gap-2">
              {verificationTrail.map((check, i) => {
                const passed = (check.status ?? (check.exitCode === 0 ? "passed" : "failed")) === "passed";
                return (
                  <div key={`${check.command}-${check.at}-${i}`} className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge variant={passed ? "ok" : "destructive"}>{passed ? "Passed" : `Exit ${check.exitCode}`}</Badge>
                    <code className="text-foreground wrap-anywhere">{check.command}</code>
                    {check.summary ? <span className="text-muted-foreground wrap-break-word">{check.summary}</span> : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
        {artifacts.length > 0 ? (
          <MessageAttachments items={artifacts.map((art) => ({ id: art.id, label: art.label, mimeType: art.mimeType, url: resolveArtifactUrl?.(art.id) }))} />
        ) : null}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
