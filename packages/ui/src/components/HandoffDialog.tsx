"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { HandoffBrief, ProviderId, ProviderModelInfo, ProviderStatus } from "@dranz-oss/protocol";
import { countText, intText } from "../lib/format.js";
import type { ModelRoute } from "../lib/model-catalog.js";
import { defaultModel } from "../lib/models.js";
import { isCustomServer, providerDisplayName, providerShortLabel } from "../lib/providers.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { Badge } from "./Badge.js";
import { Button } from "./Button.js";
import { Dialog, type DialogProps } from "./Dialog.js";
import { Field, FormActions } from "./Field.js";
import { Textarea } from "./Input.js";
import { Notice } from "./Notice.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { SelectMenu } from "./SelectMenu.js";
import { Switch } from "./Switch.js";

export interface HandoffChoice {
  /** Who goes on with it. */
  route: ModelRoute;
  /** What it should do next. Empty to carry on with what was asked last. */
  request: string;
  /** What it gets, with what the person changed. Undefined when there was none to check yet. */
  brief?: Pick<HandoffBrief, "goal" | "rules" | "openWork" | "summary">;
  /** Begin at once, and not wait for the next message. */
  startNow: boolean;
}

export interface HandoffDialogProps extends Omit<DialogProps, "title" | "description" | "children" | "onSubmit"> {
  /** Who has the work now. Somebody else is offered first. */
  from: ProviderId;
  /** The live lists. */
  providers: ProviderStatus[];
  /** Why a provider can't take it, in a few words. Without it: one that is not connected, or lists no model. */
  whyNot?: (provider: ProviderStatus) => string | undefined;
  /** The models of a provider that may take it. Without it: all of them. */
  modelsOf?: (provider: ProviderStatus) => ProviderModelInfo[];
  /** Called with the first choice as it opens, and with each one after it: time to prepare the brief for that model. */
  onRouteChange?: (route: ModelRoute) => void;
  /** What it gets, to check and change. */
  brief?: HandoffBrief;
  /** The brief is being put together. */
  preparing?: boolean;
  /** Why it could not be. The work can still be passed on. */
  error?: string | null;
  /** About how long the brief is. */
  tokens?: number;
  /** Replies that were set aside and do not go along. */
  setAside?: number;
  /** Keys and passwords were taken out of it. */
  redacted?: boolean;
  /** What goes along, in words: "the conversation so far and 2 files". */
  gets?: string;
  onSubmit: (choice: HandoffChoice) => void;
  /** Shows "Open Settings" when nobody can take it. */
  onOpenSettings?: () => void;
}

/** The brief as it is written in the fields: one thing on each line. */
interface Written { goal: string; rules: string; openWork: string; summary: string }
const EMPTY: Written = { goal: "", rules: "", openWork: "", summary: "" };
const written = (brief: HandoffBrief): Written => ({ goal: brief.goal, rules: brief.rules.join("\n"), openWork: brief.openWork.join("\n"), summary: brief.summary ?? "" });
const linesOf = (text: string) => text.split(/\r?\n/).map((line) => line.replace(/^[-*•]\s*/, "").trim()).filter(Boolean);
const plainWhyNot = (p: ProviderStatus) => (!p.available ? "Not connected" : p.modelsError ? "Its models could not be listed" : p.models.length === 0 ? "It lists no models" : undefined);

/**
 * Passes the work to another model: who, what it should do next, and what it gets to know. It fetches nothing. It says
 * in `onRouteChange` who was chosen, and shows the `brief` you prepare for that model.
 */
export function HandoffDialog({
  open = false, onOpenChange, from, providers, whyNot = plainWhyNot, modelsOf = (p) => p.models, onRouteChange, brief, preparing = false, error,
  tokens, setAside = 0, redacted = false, gets = "the conversation so far", onSubmit, onOpenSettings, maxWidth = 680, ...rest
}: HandoffDialogProps) {
  const firstOf = (p: ProviderStatus): ModelRoute => ({ provider: p.id, model: defaultModel(modelsOf(p))?.id ?? "" });
  const [route, setRoute] = useState<ModelRoute | null>(() => {
    const ready = providers.filter((p) => !whyNot(p));
    const first = ready.find((p) => p.id !== from) ?? ready[0];
    return first ? firstOf(first) : null;
  });
  const [request, setRequest] = useState("");
  const [startNow, setStartNow] = useState(true);
  const [checking, setChecking] = useState(false);
  // What a person wrote stays when they choose another model and a new brief comes.
  const [edited, setEdited] = useState<Written | null>(null);
  const fields = edited ?? (brief ? written(brief) : EMPTY);

  const target = providers.find((p) => p.id === route?.provider);
  const models = target ? modelsOf(target) : [];
  const chosen = models.find((m) => m.id === route?.model);
  const efforts = chosen?.efforts ?? [];
  const usual = efforts.find((level) => level.id === chosen?.defaultEffort)?.label;
  const { provider, model, effort } = route ?? {};

  useEffect(() => {
    if (open && provider && model) onRouteChange?.({ provider, model, ...(effort ? { effort } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new callback is no new choice
  }, [open, provider, model, effort]);

  // The next model's first turn can take minutes, so this closes at once and the thread shows how it goes.
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!route || !chosen) return;
    const { goal, rules, openWork, summary } = fields;
    onSubmit({
      route, request: request.trim(), startNow,
      ...(edited || brief ? { brief: { goal: goal.trim(), rules: linesOf(rules), openWork: linesOf(openWork), ...(summary.trim() ? { summary: summary.trim() } : {}) } } : {}),
    });
    onOpenChange?.(false);
  };
  const area = (name: keyof Written, label: string, rows: number, placeholder: string) => (
    <Field label={label}>
      <Textarea rows={rows} placeholder={placeholder} value={fields[name]} onChange={(event) => setEdited({ ...fields, [name]: event.target.value })} />
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange} maxWidth={maxWidth} title="Hand off this task" description={`Passes the work from ${providerShortLabel(from)} to another model.`} {...rest}>
      {!route ? (
        <div className="flex flex-col items-start gap-4">
          <p className="m-0 text-sm text-muted-foreground">No other provider is ready for this thread. Connect one in Settings first.</p>
          {onOpenSettings ? <Button onClick={() => { onOpenChange?.(false); onOpenSettings(); }}>Open Settings</Button> : null}
        </div>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Hand to">
              <SelectMenu<ProviderId>
                aria-label="Hand to" className="w-full" value={route.provider} onValueChange={(next) => { const p = providers.find((one) => one.id === next); if (p) setRoute(firstOf(p)); }}
                items={providers.map((p) => {
                  const why = whyNot(p);
                  return { value: p.id, label: providerDisplayName(p), sublabel: why, disabled: Boolean(why), icon: <ProviderIcon provider={p.id} icon={p.icon} custom={isCustomServer(p)} size={16} /> };
                })}
              />
            </Field>
            <Field label="Model">
              <SelectMenu
                aria-label="Model" className="w-full" value={route.model} onValueChange={(next) => setRoute({ provider: route.provider, model: next })}
                items={[...models].sort((a, b) => Number(Boolean(a.older)) - Number(Boolean(b.older))).map((m) => ({
                  value: m.id, label: m.label, sublabel: m.remoteHost ? `Remote (${m.remoteHost})` : m.older ? "Older" : undefined,
                  icon: <ProviderIcon provider={route.provider} model={m.id} icon={target?.icon} custom={Boolean(target && isCustomServer(target))} size={16} />,
                }))}
              />
            </Field>
            {efforts.length > 0 ? (
              <Field label="Thinking effort">
                <SelectMenu
                  aria-label="Thinking effort" className="w-full" value={route.effort ?? ""} onValueChange={(next) => setRoute({ provider: route.provider, model: route.model, ...(next ? { effort: next } : {}) })}
                  items={[{ value: "", label: usual ? `Default (${usual})` : "Default" }, ...efforts.map((level) => ({ value: level.id, label: level.label }))]}
                />
              </Field>
            ) : null}
          </div>

          <Field label="What should it do next?" hint={`It gets ${gets}.`}>
            <Textarea rows={2} autoFocus placeholder="Leave empty to carry on with what you asked last" value={request} onChange={(event) => setRequest(event.target.value)} />
          </Field>

          {error ? <Notice tone="wait">{error}</Notice> : null}

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="ghost" size="dense" flush="start" sign={checking ? "open-menu" : "open-row"} aria-expanded={checking} onClick={() => setChecking(!checking)}>Check or edit what it gets</Button>
              <div className="flex flex-wrap items-center gap-2">
                {preparing ? <Badge>Preparing…</Badge> : null}
                {tokens ? <Badge>{`~${intText(tokens)} tokens`}</Badge> : null}
                {setAside > 0 ? <Badge variant="wait">{`${countText(setAside, "reply", "replies")} set aside`}</Badge> : null}
                {redacted ? <Badge variant="ok">Secrets taken out</Badge> : null}
              </div>
            </div>
            {checking ? (
              <div className={`${CARD_SURFACE} flex flex-col gap-4 p-3`}>
                {area("goal", "What the thread began with", 2, "Original task goal")}
                {area("rules", "Rules, one per line", 3, "Keep public API unchanged")}
                {area("openWork", "Still to do, one per line", 3, "Remaining tasks or failing checks")}
                {area("summary", "Notes", 2, "Any extra context for the next agent")}
                <BriefList title="Decisions" empty="None pinned yet." items={brief?.decisions ?? []} />
                <BriefChecks items={brief?.testResults ?? []} />
              </div>
            ) : null}
          </div>

          <Switch checked={startNow} onCheckedChange={setStartNow} label="Start right away" />

          <FormActions>
            <Button variant="outline" size="lg" onClick={() => onOpenChange?.(false)}>Cancel</Button>
            <Button type="submit" size="lg" disabled={!chosen}>{`Hand off to ${target ? providerDisplayName(target) : providerShortLabel(route.provider)}`}</Button>
          </FormActions>
        </form>
      )}
    </Dialog>
  );
}

function BriefList({ title, empty, items }: { title: string; empty: string; items: string[] }) {
  return (
    <div className="flex flex-col gap-2 text-xs">
      <span className="font-medium text-muted-foreground">{title} ({items.length})</span>
      {items.length === 0 ? <p className="m-0 text-muted-foreground">{empty}</p> : (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-foreground">{items.map((item, i) => <li key={i} className="wrap-break-word">{item}</li>)}</ul>
      )}
    </div>
  );
}

function BriefChecks({ items }: { items: HandoffBrief["testResults"] }) {
  return (
    <div className="flex flex-col gap-2 text-xs">
      <span className="font-medium text-muted-foreground">Test runs ({items.length})</span>
      {items.length === 0 ? <p className="m-0 text-muted-foreground">No test or build commands have run in this thread yet.</p> : items.map((run, i) => {
        const passed = run.status ? run.status === "passed" : run.exitCode === 0;
        return (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Badge variant={passed ? "ok" : "destructive"}>{passed ? "Passed" : `Exit ${run.exitCode}`}</Badge>
            <code className="text-foreground wrap-anywhere">{run.command}</code>
            {run.summary ? <span className="text-muted-foreground wrap-break-word">{run.summary}</span> : null}
          </div>
        );
      })}
    </div>
  );
}
