"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn.js";
import { escapeHiddenText } from "../lib/hidden-text.js";
import { countText } from "../lib/format.js";
import { TABLE_HEAD_ROW } from "../lib/surfaces.js";
import { Button } from "./Button.js";
import { Input } from "./Input.js";
import { Lamp, LAMP_PRESETS, type LampPreset } from "./Lamp.js";
import { Card, CardEmpty, type CardFrameProps } from "./Card.js";
import { SelectMenu } from "./SelectMenu.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export type PolicyEffect = "allow" | "ask" | "deny";

export interface PolicyTableRule {
  id: string;
  effect: PolicyEffect;
  /** A command or path pattern, or a plain description. */
  rule: string;
  /** True when `rule` is a real pattern. It is then set as code. */
  isPattern?: boolean;
  /** What it covers: "Commands", "Branch fix/login". */
  scope?: string;
  /** Where it is set: "Policy file", "Built in", "Granted by Ana". */
  source?: string;
  /** A rule that no longer applies stays readable, but quiet. */
  ended?: "Revoked" | "Expired";
}

export interface PolicyTestResult {
  /** The command this answers. The result hides when the field says something else. */
  command: string;
  decision: PolicyEffect;
  reason: string;
  /** The rule that decided. It is marked in the table. */
  ruleId?: string;
}

export interface PolicyTableProps extends CardFrameProps {
  title?: string;
  /** In the order they are checked. */
  rules: PolicyTableRule[];
  /** Adds a field to try a command. Nothing should run: answer with `testResult`. */
  onTest?: (command: string) => void;
  testResult?: PolicyTestResult;
  defaultCommand?: string;
  /** Adds a Revoke button to the rules this returns true for. */
  canRevoke?: (rule: PolicyTableRule) => boolean;
  onRevoke?: (id: string) => void;
}

const EFFECT: Record<PolicyEffect, string> = { allow: "Allow", ask: "Ask", deny: "Block" };
const EFFECT_ITEMS = [
  { value: "all" as const, label: "All" },
  ...(Object.entries(EFFECT) as Array<[PolicyEffect, string]>).map(([value, label]) => ({ value, label })),
];

const DECISION: Record<PolicyEffect, LampPreset & { word: string }> = {
  allow: { word: "Runs without asking", ...LAMP_PRESETS.ok },
  ask: { word: "Asks first", ...LAMP_PRESETS.wait },
  deny: { word: "Blocked", ...LAMP_PRESETS.stop },
};

const COLUMNS = [
  { id: "effect", label: "Effect", className: "w-24 @max-xl/panel:w-20 pl-3 pr-2" },
  { id: "rule", label: "Rule", className: "px-2 @max-xl/panel:pr-3" },
  { id: "scope", label: "Applies to", className: "w-[34%] px-2 text-muted-foreground @max-xl/panel:hidden" },
  { id: "source", label: "Set in", className: "w-[22%] pl-2 pr-3 text-muted-foreground @max-3xl/panel:hidden" },
] as const;

/** The rules an agent works under, in the order they are checked, with a field to see what a command would do. */
export function PolicyTable({ title = "Policy", rules, onTest, testResult, defaultCommand = "", canRevoke, onRevoke, ref, ...frame }: PolicyTableProps) {
  const [effect, setEffect] = useState<PolicyEffect | "all">("all");
  const [command, setCommand] = useState(defaultCommand);
  const visible = effect === "all" ? rules : rules.filter((r) => r.effect === effect);
  const result = testResult && testResult.command === command.trim() ? testResult : undefined;
  const decision = result ? DECISION[result.decision] : undefined;
  const active = rules.filter((r) => !r.ended).length;

  const matched = useRef<HTMLTableRowElement>(null);
  // Only an answer someone here asked for may move the page, not one that was there from the start.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current && result?.ruleId) matched.current?.scrollIntoView?.({ block: "nearest" });
  }, [result?.ruleId]);

  return (
    <Card
      ref={ref} title={title} note={`${countText(active, "rule")}, first match decides`}
      actions={<SelectMenu<PolicyEffect | "all"> aria-label="Effect" variant="ghost" size="dense" flush align="end" value={effect} onValueChange={setEffect} items={EFFECT_ITEMS} />}
      {...frame}
    >
      {onTest ? (
        <form
          className="flex flex-col gap-2 border-b border-border px-3 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!command.trim()) return;
            // The rule that decides has to be on screen to be marked.
            setEffect("all"); asked.current = true; onTest(command.trim());
          }}
        >
          <div className="flex gap-2">
            <Input
              aria-label="Command to test" placeholder="Test a command. It does not run." value={command}
              spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setCommand(e.target.value)}
              className="min-w-0 flex-1 font-mono text-xs! placeholder:font-sans placeholder:text-sm" // mono-ok: a command
            />
            <Button type="submit" variant="outline" size="lg" disabled={!command.trim()}>Test</Button>
          </div>
          <div role="status" className={cn("flex min-w-0 items-start gap-2 text-xs", !result && "hidden")}>
            {result && decision ? (
              <>
                <span className="flex h-4 items-center"><Lamp mode={decision.mode} tone={decision.tone} /></span>
                <p className="m-0 min-w-0 text-muted-foreground wrap-break-word"><span className="font-medium text-foreground">{decision.word}.</span> {result.reason}</p>
              </>
            ) : null}
          </div>
        </form>
      ) : null}

      <table className="w-full table-fixed border-collapse text-left">
        <thead>
          <tr className={TABLE_HEAD_ROW}>
            {COLUMNS.map((col) => <th key={col.id} scope="col" className={cn("font-normal", col.className)}>{col.label}</th>)}
            {onRevoke ? <th className="w-22 pr-3 @max-xl/panel:w-12"><span className="sr-only">Actions</span></th> : null}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {visible.map((rule) => {
            const hit = result?.ruleId === rule.id;
            return (
              <tr
                key={rule.id} ref={hit ? matched : undefined} aria-current={hit || undefined}
                className={cn("h-8 transition-colors", rule.ended && "text-muted-foreground", hit ? "bg-foreground/10" : "hover:bg-foreground/5")}
              >
                <td className={cn("py-0", COLUMNS[0].className)}>
                  <span className={cn("shrink-0", rule.effect === "deny" && !rule.ended && "font-medium")}>{rule.ended ?? EFFECT[rule.effect]}</span>
                </td>
                <td className={cn("py-0", COLUMNS[1].className)}>
                  {rule.isPattern ? (
                    <code className="block tracking-normal" /* mono-ok: a command or path pattern */><Truncate>{escapeHiddenText(rule.rule)}</Truncate></code>
                  ) : <Truncate>{escapeHiddenText(rule.rule)}</Truncate>}
                </td>
                <td className={cn("py-0", COLUMNS[2].className)}><Truncate>{escapeHiddenText(rule.scope ?? "")}</Truncate></td>
                <td className={cn("py-0", COLUMNS[3].className)}><Truncate>{escapeHiddenText(rule.source ?? "")}</Truncate></td>
                {onRevoke ? (
                  <td className="py-0 pr-2 text-right">
                    {!rule.ended && canRevoke?.(rule) ? (
                      <Button variant="ghost" size="dense" title="Revoke" aria-label={`Revoke ${escapeHiddenText(rule.rule)}`} onClick={() => onRevoke(rule.id)}>
                        <span className="@max-xl/panel:hidden">Revoke</span>
                        <Sign name="close" className="@xl/panel:hidden" />
                      </Button>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      {visible.length === 0 ? <CardEmpty>{rules.length === 0 ? "There are no rules yet." : "No rule has this effect."}</CardEmpty> : null}
    </Card>
  );
}
