"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ProviderId, SwarmSnapshot, SwarmTask } from "@dranz-oss/protocol";
import { agentLine, clashes, looksLikePath } from "../lib/agent-words.js";
import { countText } from "../lib/format.js";
import { paceBetween } from "../lib/pace.js";
import { CELL, PITCH } from "../lib/pixel-canvas.js";
import { providerHues } from "../lib/provider-hues.js";
import { providerShortLabel } from "../lib/providers.js";
import { usePixelCanvas, type PixelView } from "../lib/use-pixel-canvas.js";
import { ProviderIcon } from "./ProviderIcon.js";

/** Each model once, however many agents run on it. */
function modelsOf(tasks: readonly SwarmTask[]) {
  const models = new Map<string, { provider: ProviderId; model: string; agents: number; working: boolean }>();
  for (const { provider, model, state } of tasks) {
    const one = models.get(`${provider} ${model}`) ?? { provider, model, agents: 0, working: false };
    models.set(`${provider} ${model}`, { ...one, agents: one.agents + 1, working: one.working || state === "working" });
  }
  return [...models.values()];
}

const MOST_MODELS = 4;

export type ModelLabel = (provider: ProviderId, model: string) => string;

/** Whose models are at it. A mark has its own colour while one of them works. */
export function SwarmModels({ tasks, modelLabel }: { tasks: readonly SwarmTask[]; modelLabel: ModelLabel }) {
  const models = modelsOf(tasks);
  return (
    <span className="flex shrink-0 items-center gap-2 pr-1 text-xs text-muted-foreground motion-safe:animate-[lit-on_140ms_ease-out]">
      {models.slice(0, MOST_MODELS).map(({ provider, model, agents, working }) => (
        <span key={`${provider} ${model}`} className="flex text-foreground transition-colors duration-150" title={`${countText(agents, "agent")} on ${modelLabel(provider, model)}`} style={working ? { color: providerHues(provider)[0] } : undefined}>
          <ProviderIcon provider={provider} model={model} size={20} />
        </span>
      ))}
      {models.length > MOST_MODELS ? <span className="tabular-nums">+{models.length - MOST_MODELS}</span> : null}
    </span>
  );
}

const ROWS = 8;

/** The whole run in small squares: one line for each agent, on one clock, brighter where it wrote more. Its end says how it stands. */
export function SwarmScore({ tasks, from, now, span, active }: { tasks: readonly SwarmTask[]; from: number; now: number; span: number; active: boolean }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draw = useCallback(
    ({ ctx, w, h, ink, ok, wait, stop }: PixelView, at: number) => {
      // There is room for eight lines. Of more tasks, those that began last are shown.
      const shown = tasks.length > ROWS ? tasks.filter((task) => task.startedAt).slice(-ROWS) : tasks;
      const columns = Math.floor((w + PITCH - CELL) / PITCH);
      const columnMs = Math.max(1, span) / columns;
      const gap = shown.length * 2 - 1 <= ROWS ? 1 : 0;
      const tall = Math.max(1, Math.min(3, Math.floor((ROWS - gap * (shown.length - 1)) / shown.length)));
      const top = Math.max(0, Math.floor((h - ((tall + gap) * shown.length - gap) * PITCH) / 2));
      const lit = Math.floor(at / 500) % 2 === 0;
      shown.forEach((task, index) => {
        const hues = providerHues(task.provider);
        const start = task.startedAt ? Date.parse(task.startedAt) - from : Infinity;
        const took = Number.isFinite(start) ? task.durationMs ?? Math.max(0, now - from - start) : 0;
        const first = Math.floor(start / columnMs);
        const last = Math.min(columns - 1, Math.floor((start + took) / columnMs));
        const end = clashes(task) || task.state === "failed" ? stop : task.state === "asking" ? wait : task.state === "done" ? ok : ink;
        for (let x = 0; x < columns; x++) {
          const inside = x >= first && x <= last;
          const pace = inside ? paceBetween(task.activity, task.activityMs, x * columnMs - start, (x + 1) * columnMs - start) : 0;
          const isEnd = inside && x === last && task.state !== "stopped";
          ctx.fillStyle = isEnd ? end : inside ? hues[Math.floor(x / 3) % hues.length] ?? ink : ink;
          ctx.globalAlpha = isEnd ? (task.state === "working" && !lit ? 0.35 : 1) : inside ? 0.35 + 0.65 * pace : 0.1;
          for (let y = 0; y < tall; y++) ctx.fillRect(x * PITCH, top + (index * (tall + gap) + y) * PITCH, CELL, CELL);
        }
      });
    },
    [tasks, from, now, span],
  );
  usePixelCanvas(boxRef, canvasRef, draw, active ? 500 : undefined);
  return (
    <div ref={boxRef} aria-hidden className="relative h-8 w-36 shrink-0 opacity-75 transition-opacity duration-120 group-hover/bar:opacity-100 motion-safe:animate-[lit-on_140ms_ease-out] @max-xl:hidden">
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
    </div>
  );
}

/** What the agent that moved last is doing, or the one that needs an answer. */
export function useGoingOn(tasks: readonly SwarmTask[]): string {
  const seen = useRef(new Map<string, string>());
  const [newest, setNewest] = useState<string>();
  useEffect(() => {
    for (const { id, step } of tasks) {
      const now = step ? `${step.tool} ${step.target}` : "";
      if (now && seen.current.get(id) !== now) setNewest(id);
      seen.current.set(id, now);
    }
  }, [tasks]);
  const asking = tasks.find((task) => task.state === "asking");
  if (asking) return asking.title;
  const working = tasks.filter((task) => task.state === "working");
  const task = working.find(({ id }) => id === newest) ?? working[0];
  if (!task) return "";
  const { words, target } = agentLine(task);
  // A path says more than the name of the task, a long command says less.
  const file = target?.split(", ")[0];
  return file && looksLikePath(file) ? `${words} ${file}` : `${task.title}: ${words.toLowerCase()}`;
}

/** What came of it. Tokens and cost are in the open list. */
export function SwarmStats({ snapshot, modelLabel }: { snapshot: SwarmSnapshot; modelLabel: ModelLabel }) {
  const models = modelsOf(snapshot.tasks);
  const changes = snapshot.tasks.flatMap((task) => task.changes ?? []);
  const files = new Set(changes.flatMap((change) => change.files)).size;
  const added = changes.reduce((sum, change) => sum + change.insertions, 0);
  const removed = changes.reduce((sum, change) => sum + change.deletions, 0);
  return (
    <span className="flex min-w-0 items-center gap-3 pl-1 whitespace-nowrap tabular-nums motion-safe:animate-[lit-on_180ms_ease-out]">
      <span className="min-w-0 truncate">{models.length === 1 ? modelLabel(models[0]!.provider, models[0]!.model) : countText(models.length, "model")}</span>
      {files ? (
        <span className="shrink-0 @max-md:hidden">
          {countText(files, "file")}
          <span className="sr-only">{`, ${countText(added, "line")} added, ${removed} removed`}</span>
          <span aria-hidden><span className="pl-2 text-ok-ink">+{added}</span>{removed ? <span className="pl-1 text-stop-ink">&minus;{removed}</span> : null}</span>
        </span>
      ) : null}
    </span>
  );
}

export const plainModelLabel: ModelLabel = (provider, model) => `${providerShortLabel(provider)} ${model}`;
