"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import type { ArtifactRef, PermissionMode, ProviderId, ProviderStatus } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { DEFAULT_DELEGATE_PRESETS, delegatePresetsFrom, type DelegatePreset } from "../lib/delegates.js";
import { findModel } from "../lib/models.js";
import { glassHues } from "../lib/provider-hues.js";
import { providerShortLabel } from "../lib/providers.js";
import { Button } from "./Button.js";
import {
  ComposerFrame, ComposerAttach, ComposerAttachments, ComposerChip, ComposerInput, ComposerQueue,
  ComposerModeSelect, ComposerSend, ComposerToolbar, type ComposerFrameProps, type QueuedMessage,
} from "./Composer.parts.js";
import { ComposerMic, type ComposerMicProps } from "./Composer.mic.js";
import { Lamp } from "./Lamp.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign, type SignName } from "./Sign.js";
import { AgentCount } from "./AgentCount.js";
import { Truncate } from "./Text.js";

export interface SlashCommandDef {
  /** What a person types: "/new". */
  command: string;
  label: string;
  description: string;
  sign?: SignName;
  onRun: () => void;
}

/** Everything but `onSubmit` is optional: a control whose props are missing is not drawn. */
export interface ComposerProps extends Omit<ComposerFrameProps, "value" | "onValueChange" | "onSubmit" | "children"> {
  /** The text. Leave it out and the composer keeps it itself, and empties after sending. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  /** Your own arrangement of the parts. Without it: the text field, and a row with Attach and Send. */
  children?: ReactNode;
  onSubmit: (text: string, delegateTarget?: DelegatePreset) => void;
  onOpenHandoff?: () => void;
  /** Shows a microphone. It gets a WAV file and gives back what was said. */
  onTranscribe?: ComposerMicProps["onTranscribe"];
  /** What is still missing before anyone can listen. The microphone opens this instead of recording. */
  voiceSetup?: ReactNode;
  /** Who answers. Only needed for the model button and for delegates. */
  activeProvider?: ProviderId;
  activeModel?: string;
  /** What the agent may do unasked. The menu shows only when this and `onPermissionModeChange` are given. */
  permissionMode?: PermissionMode;
  onPermissionModeChange?: (mode: PermissionMode) => void;
  /** The most the menu offers. Left out, it offers every mode. */
  maxPermissionMode?: PermissionMode;
  artifacts?: ArtifactRef[];
  resolveArtifactUrl?: (art: ArtifactRef) => string;
  onRemoveArtifact?: (artifactId: string) => void;
  /** Live provider lists. The agents a person can name for one message come from these. */
  providers?: ProviderStatus[];
  /** Replaces the delegates that `providers` would give. */
  delegatePresets?: DelegatePreset[];
  slashCommands?: SlashCommandDef[];
  /** The folder it works in. Gives way first when space runs out. */
  projectSlot?: ReactNode;
  /** Usually a `ModelPicker`. */
  modelSlot?: ReactNode;
  /** Where the work may run, beside the model. Shortens to its icon when space runs out. */
  routeSlot?: ReactNode;
  /** A line over the composer on a phone. */
  mobileStatusSlot?: ReactNode;
  /** Offers to rewrite the text into a clearer brief. */
  onRefinePrompt?: () => void;
  refining?: boolean;
  refinedPreview?: { refined: string; summary: string; suggestedWorkers?: number } | null;
  onAcceptRefined?: () => void;
  onLaunchRefinedSwarm?: () => void;
  onDismissRefined?: () => void;
  onToggleSwarm?: () => void;
  swarmActive?: boolean;
  /** Turns the text field into the brief for a swarm: how many agents, and what sending then does is up to `onSubmit`. */
  swarmWorkers?: number;
  onSwarmWorkersChange?: (workers: number) => void;
  /** Messages that wait until the agent is done. */
  queued?: ReadonlyArray<QueuedMessage>;
  onEditQueued?: (id: string) => void;
  onRemoveQueued?: (id: string) => void;
  /** Sends the first one now. Give it only while nothing is running. */
  onSendQueued?: () => void;
}

/**
 * Where a person writes to a model. With only `onSubmit` it is a text field with Send. Give it a model, a folder,
 * a mode, delegates or commands and each one appears. Give it children to arrange the parts yourself.
 */
export function Composer({
  value, defaultValue = "", onValueChange, onSubmit, onOpenHandoff, activeProvider, activeModel,
  permissionMode, onPermissionModeChange, maxPermissionMode, artifacts = [], resolveArtifactUrl, onRemoveArtifact,
  providers, delegatePresets: ownPresets, slashCommands = [], projectSlot, modelSlot, routeSlot, mobileStatusSlot,
  busy = false, placeholder, onRefinePrompt, refining = false, refinedPreview = null,
  onAcceptRefined, onLaunchRefinedSwarm, onDismissRefined, onToggleSwarm, swarmActive = false, swarmWorkers, onSwarmWorkersChange,
  queued = [], onEditQueued, onRemoveQueued, onSendQueued,
  menus = [], onTranscribe, voiceSetup, children, className, ...rest
}: ComposerProps) {
  const [text, setText] = useControllableState({ prop: value, defaultProp: defaultValue, onChange: onValueChange });
  const [chosen, setChosen] = useState<DelegatePreset | undefined>();
  const delegates = useMemo(() => ownPresets ?? delegatePresetsFrom(providers ?? []), [ownPresets, providers]);
  const modelLabel = activeProvider
    ? (findModel(providers ?? [], activeProvider, activeModel ?? "")?.label ?? providerShortLabel(activeProvider))
    : "the current model";

  const typed = text.trim().toLowerCase();
  /** Typed in capitals or not, and also when the task starts on the next line. */
  const names = (mention: string) => typed.startsWith(mention.toLowerCase()) && /^(?:\s|$)/.test(typed.slice(mention.length));
  const delegate = chosen ?? delegates.find((p) => names(p.mention));
  // A mention that cannot be honoured must not quietly become a turn for someone else.
  const unavailable = providers && !ownPresets && !delegate
    ? DEFAULT_DELEGATE_PRESETS.find((p) => p.provider !== activeProvider && typed !== p.mention && names(p.mention))
    : undefined;

  const submit = (sent: string) => {
    if (delegate) {
      const task = sent.toLowerCase().startsWith(delegate.mention.toLowerCase()) ? sent.slice(delegate.mention.length).trim() : sent;
      onSubmit(task || sent, delegate);
      setChosen(undefined);
    } else onSubmit(sent);
    if (value === undefined) setText("");
  };

  const swarm = swarmWorkers !== undefined;
  const hints = [delegates.length > 0 && "@", slashCommands.length > 0 && "/"].filter(Boolean);
  const wrapMobile = !children && Boolean(mobileStatusSlot);
  const frameMenus = children ? menus : [
    ...menus,
    {
      trigger: "@", label: "Ask someone else this once",
      items: delegates.map((preset) => ({
        id: preset.mention, name: preset.mention, detail: preset.modelLabel ?? preset.model,
        icon: <ProviderIcon provider={preset.provider} size={16} />, onSelect: () => setChosen(preset),
      })),
    },
    {
      trigger: "/", label: "Commands", atStart: true,
      items: slashCommands.map((command) => ({
        id: command.command, name: command.command, detail: command.description,
        icon: command.sign ? <Sign name={command.sign} /> : null, onSelect: command.onRun,
      })),
    },
  ];

  const box = (
    <ComposerFrame {...rest} className={wrapMobile ? undefined : className} value={text} onValueChange={setText} onSubmit={submit} busy={busy} menus={frameMenus} hues={rest.hues ?? glassHues(delegate?.provider ?? activeProvider)}>
      {children ?? (
        <>
          <ComposerQueue items={queued} onEdit={onEditQueued} onRemove={onRemoveQueued} onSend={onSendQueued} />
          <ComposerAttachments
            items={artifacts.map((art) => ({ id: art.id, label: art.label, mimeType: art.mimeType, url: resolveArtifactUrl?.(art) }))}
            onRemove={onRemoveArtifact}
          >
            {delegate ? (
              <ComposerChip
                icon={<ProviderIcon provider={delegate.provider} size={16} />} removeLabel="Do not delegate"
                onRemove={() => {
                  setChosen(undefined);
                  // A name typed out would bring the delegate straight back.
                  if (!chosen) setText(text.trimStart().slice(delegate.mention.length).trimStart());
                }}
              >
                {`Delegate to ${delegate.modelLabel ?? delegate.label}`}
              </ComposerChip>
            ) : null}
          </ComposerAttachments>

          {unavailable ? (
            <div className="flex gap-2 px-2 pt-2 text-xs text-foreground" role="status">
              <span className="flex h-4 shrink-0 items-center"><Lamp mode="on" tone="wait" /></span>
              {`${unavailable.label} has no models to offer right now, so this goes to ${modelLabel}.`}
            </div>
          ) : null}

          {refinedPreview ? (
            <section aria-label="Refined brief" className="-mx-2 flex flex-col gap-2 border-b border-border px-3 pt-2 pb-3">
              <div className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
                <span className="shrink-0 text-sm font-medium text-foreground">Refined brief</span>
                <Truncate className="flex-1">{refinedPreview.summary}</Truncate>
                {(refinedPreview.suggestedWorkers ?? 0) >= 2 ? <span className="shrink-0 tabular-nums">{refinedPreview.suggestedWorkers} agents</span> : null}
              </div>
              <div tabIndex={0} role="group" aria-label="The brief" className="max-h-32 overflow-y-auto leading-5 whitespace-pre-wrap text-card-foreground wrap-anywhere">
                {refinedPreview.refined}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {onAcceptRefined ? <Button variant="outline" size="dense" onClick={onAcceptRefined}>Use brief</Button> : null}
                {onLaunchRefinedSwarm ? <Button variant="outline" size="dense" onClick={onLaunchRefinedSwarm}>Start swarm</Button> : null}
                {onDismissRefined ? <Button variant="ghost" size="dense" onClick={onDismissRefined}>Keep original</Button> : null}
              </div>
            </section>
          ) : null}

          {/* Short enough for one line on a phone. */}
          <ComposerInput placeholder={swarm ? "What should they do together?" : placeholder ?? `Ask anything${hints.length > 0 ? `, or type ${hints.join(" or ")}` : ""}`} />

          <ComposerToolbar
            start={
              // When the row is full the folder gives way first, down to its icon, and the model name last.
              <>
                {modelSlot ?? (onOpenHandoff && activeProvider ? (
                  <Button
                    variant="ghost" size="dense" className="min-w-0 shrink text-foreground" onClick={onOpenHandoff}
                    title={`${providerShortLabel(activeProvider)}, ${modelLabel}. Hand the work to another model.`}
                  >
                    <ProviderIcon provider={activeProvider} size={16} />
                    <Truncate>{modelLabel}</Truncate>
                  </Button>
                ) : null)}
                {swarm ? <AgentCount size="default" value={swarmWorkers} onValueChange={onSwarmWorkersChange} /> : null}
                {routeSlot && !swarm ? <div className="flex max-w-40 min-w-8 shrink-[999]">{routeSlot}</div> : null}
                {projectSlot ? <div className="flex max-w-40 min-w-8 shrink-[9999]">{projectSlot}</div> : null}
                {permissionMode && onPermissionModeChange ? <ComposerModeSelect value={permissionMode} onValueChange={onPermissionModeChange} max={maxPermissionMode} /> : null}
              </>
            }
          >
            <ComposerAttach />
            {onTranscribe ? <ComposerMic onTranscribe={onTranscribe} setup={voiceSetup} /> : null}
            {onRefinePrompt ? (
              <Button
                // On a phone the model's name needs the room while there is nothing to refine.
                className={cn(!text.trim() && "@max-md/composer:hidden")}
                variant="ghost" size="dense" iconOnly sign="edit" signLive={refining} disabled={!text.trim() || busy || refining}
                aria-label="Refine prompt" aria-busy={refining || undefined} title={refining ? "Refining…" : "Refine prompt"} onClick={onRefinePrompt}
              />
            ) : null}
            {onToggleSwarm ? (
              <Button
                variant="ghost" size="dense" iconOnly sign="swarm" aria-label="Swarm" aria-pressed={swarmActive || swarm} title={swarm ? "Write to one agent again" : "Swarm: several agents on one job"}
                className={cn(swarmActive || swarm ? "bg-foreground/10 text-foreground" : slashCommands.some((c) => c.command === "/swarm") && "@max-md/composer:hidden")}
                onClick={onToggleSwarm}
              />
            ) : null}
            <ComposerSend aria-label={delegate ? `Delegate to ${delegate.label}` : swarm ? "Start the swarm" : "Send"} />
          </ComposerToolbar>
        </>
      )}
    </ComposerFrame>
  );
  if (!wrapMobile) return box;
  return (
    <div data-slot="composer-with-status" className={cn("flex w-full min-w-0 flex-col gap-2 font-sans text-sm", className)}>
      {/* The last fact is the model name, so it is the one that gives way. */}
      <div className="flex h-8 min-w-0 items-center gap-2 whitespace-nowrap text-muted-foreground *:shrink-0 *:last:min-w-0 *:last:shrink *:last:truncate sm:hidden">
        {mobileStatusSlot}
      </div>
      {box}
    </div>
  );
}
