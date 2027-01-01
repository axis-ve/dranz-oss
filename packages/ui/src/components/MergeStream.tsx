"use client";

import { useCallback, useRef, useState, type ComponentProps } from "react";
import type { ProviderId, SwarmSnapshot } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { countText } from "../lib/format.js";
import { CELL, PITCH } from "../lib/pixel-canvas.js";
import { providerHues } from "../lib/provider-hues.js";
import { providerShortLabel } from "../lib/providers.js";
import { CARD_SURFACE, DIVIDED_LIST } from "../lib/surfaces.js";
import { usePixelCanvas, type PixelView } from "../lib/use-pixel-canvas.js";
import { Button } from "./Button.js";
import { Lamp, LAMP_PRESETS, type LampPreset } from "./Lamp.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign } from "./Sign.js";
import { PathText, Truncate } from "./Text.js";

/** Where a branch is on its way in. `conflict` needs somebody, `skipped` was left out on purpose. */
export type MergeState = "working" | "waiting" | "checking" | "merging" | "merged" | "conflict" | "skipped";

export interface MergeBranch {
  id: string;
  /** The name of the branch, or of the task it is for. */
  name: string;
  state: MergeState;
  /** Whose work it is. Colours the branch. */
  provider?: ProviderId;
  insertions?: number;
  deletions?: number;
  /** The files that clash. */
  conflictFiles?: readonly string[];
}

export interface MergeStreamProps extends Omit<ComponentProps<"section">, "children"> {
  /** The branches in the order they go in. */
  branches: readonly MergeBranch[];
  /** Where they go. */
  into?: string;
  /** Only the drawing and what clashes, for beside a `Swarm`, which already names every task. */
  brief?: boolean;
  /** Makes each name a button, to open its changes. */
  onOpenBranch?: (branch: MergeBranch) => void;
  /** Shows Resolve beside a branch that clashes. */
  onResolve?: (branch: MergeBranch) => void;
}

/** Turns the copies a swarm worked in into branches, in the order they are joined. */
export function branchesFromSwarm(snapshot: SwarmSnapshot): MergeBranch[] {
  const next = snapshot.tasks.find((task) => task.state === "done" && !task.joined && !task.sharedFolder);
  return snapshot.tasks
    .filter((task) => !task.sharedFolder && task.joined !== "no_changes")
    .map((task) => ({
      id: task.id,
      name: task.title,
      provider: task.provider,
      insertions: task.changes?.insertions,
      deletions: task.changes?.deletions,
      conflictFiles: task.conflictFiles,
      state:
        task.joined === "applied" ? "merged"
        : task.joined === "conflict" ? "conflict"
        : task.joined === "skipped" || task.state === "failed" || task.state === "stopped" ? "skipped"
        : task.state !== "done" ? "working"
        : snapshot.phase === "joining" && task === next ? "merging"
        : "waiting",
    }));
}

const STATE_META: Record<MergeState, LampPreset & { word: string }> = {
  working: { word: "Working", ...LAMP_PRESETS.busy },
  waiting: { word: "Waiting", ...LAMP_PRESETS.off },
  checking: { word: "Running checks", ...LAMP_PRESETS.busy },
  merging: { word: "Going in", ...LAMP_PRESETS.busy },
  merged: { word: "Merged", ...LAMP_PRESETS.ok },
  conflict: { word: "Clashes", ...LAMP_PRESETS.stop },
  skipped: { word: "Left out", ...LAMP_PRESETS.off },
};
const MOVING = new Set<MergeState>(["working", "checking", "merging"]);

// More lanes than this do not fit a phone. The rows below the drawing name every branch.
const LANES = 8;
const LANE_ROWS = 3;
const gridRows = (lanes: number) => lanes + 3 + (lanes - 1) * LANE_ROWS + 1;

/**
 * Several branches going into one, drawn in small squares: each leaves the main line, runs in the
 * colour of the agent that worked on it, and joins again. What is merged stays in the main line as a
 * strand of its own, so the line grows with the work. A branch that clashes stops short of it.
 */
export function MergeStream({ branches, into = "main", brief = false, onOpenBranch, onResolve, className, ...rest }: MergeStreamProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pointed, setPointed] = useState<string | null>(null);
  const lanes = branches.filter((branch) => branch.state !== "skipped").slice(0, LANES);
  // The same drawing for the same branches, however often a parent renders.
  const key = JSON.stringify(lanes.map(({ id, provider, state }) => [id, provider, state]));

  const draw = useCallback(
    ({ ctx, w, ink, stop }: PixelView, time: number) => {
      const drawn = JSON.parse(key) as Array<[string, ProviderId | undefined, MergeState]>;
      const n = drawn.length;
      const columns = Math.floor((w + PITCH - CELL) / PITCH);
      const beat = Math.floor(time / 90);
      const dot = (x: number, y: number, color: string, alpha: number) => {
        if (x < 0 || x >= columns) return;
        ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.fillRect(x * PITCH, y * PITCH, CELL, CELL);
      };
      for (let x = 0; x < columns; x++) dot(x, 0, ink, 1);

      // Lanes lie inside each other, so no line crosses another: the first to go in is the nearest.
      const lane = (i: number) => n + 3 + i * LANE_ROWS;
      const fork = (i: number) => 2 + (n - 1 - i) * LANE_ROWS;
      const soonest = fork(0) + 2 * lane(0) + 4;
      const latest = Math.max(soonest + n * 2, columns - Math.max(8, Math.round(columns * 0.12)));
      const joinAt = (i: number) => (n === 1 ? Math.round((soonest + latest) / 2) : Math.round(soonest + ((latest - soonest) * i) / (n - 1)));

      drawn.forEach(([id, provider, state], i) => {
        const hues = providerHues(provider);
        const dim = pointed !== null && pointed !== id ? 0.25 : 1;
        // A branch that clashes leaves no strand, so the next one takes its place.
        const strand = 1 + drawn.slice(0, i).filter(([, , before]) => before !== "conflict").length;
        const path: Array<[number, number]> = [];
        for (let y = 1; y < lane(i); y++) path.push([fork(i) + y, y]);
        const landing = joinAt(i);
        const turn = landing - (lane(i) - strand);
        for (let x = fork(i) + lane(i); x < turn; x++) path.push([x, lane(i)]);
        const rise = path.length;
        for (let y = lane(i); y > strand; y--) path.push([landing - (y - strand), y]);
        const joined = path.length;
        for (let x = landing; x < columns; x++) path.push([x, strand]);

        const reach =
          state === "merged" ? path.length : state === "merging" ? joined : state === "conflict" ? Math.round((rise + joined) / 2)
          : state === "working" ? Math.round(lane(i) + (rise - lane(i)) * 0.6) : rise;
        path.forEach(([x, y], at) => {
          const color = hues.length ? hues[Math.floor(at / 3) % hues.length]! : ink;
          if (at >= reach) {
            // Where it will go, once it does.
            if (at < joined && at % 2 === 0) dot(x, y, ink, 0.18 * dim);
            return;
          }
          dot(x, y, color, (MOVING.has(state) && (at - beat + 1_000_000) % 6 === 0 ? 0.35 : 1) * dim);
        });
        if (state === "conflict") {
          const [x, y] = path[reach]!;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) dot(x + dx, y + dy, stop, dim);
        }
      });
    },
    [key, pointed],
  );
  usePixelCanvas(boxRef, canvasRef, draw, lanes.some((branch) => MOVING.has(branch.state)) ? 90 : undefined);

  const counts = { merged: 0, conflict: 0, skipped: 0 };
  for (const b of branches) if (b.state in counts) counts[b.state as keyof typeof counts]++;
  const planned = branches.length - counts.skipped;
  const { merged, conflict: clashing } = counts;
  const rows = brief ? branches.filter((branch) => branch.state === "conflict") : branches;

  return (
    <section
      data-slot="merge-stream" aria-label={`Branches going into ${into}`}
      className={cn("@container flex w-full min-w-0 flex-col font-sans text-sm text-foreground", CARD_SURFACE, className)}
      {...rest}
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3 last:border-b-0">
        <Sign name="branch" className="text-muted-foreground" />
        <Truncate className="min-w-0 flex-1 font-medium">{into}</Truncate>
        <span role="status" className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
          {clashing ? <Lamp {...STATE_META.conflict} /> : planned && merged === planned ? <Lamp {...STATE_META.merged} /> : null}
          {branches.length ? `${merged} of ${planned} merged${clashing ? `, ${clashing} ${clashing === 1 ? "clashes" : "clash"}` : ""}` : "Nothing to merge"}
        </span>
      </header>
      {lanes.length ? (
        <div className="px-3 py-4">
          <div ref={boxRef} aria-hidden="true" className="relative w-full" style={{ height: gridRows(lanes.length) * PITCH - (PITCH - CELL) }}>
            <canvas ref={canvasRef} className="absolute inset-0 size-full" />
          </div>
        </div>
      ) : null}
      {rows.length ? (
        <ol className={cn(DIVIDED_LIST, lanes.length > 0 && "border-t border-border")}>
          {rows.map((branch) => {
            const clash = branch.state === "conflict";
            const meta = STATE_META[branch.state];
            const name = <Truncate className={cn("font-medium", branch.state === "skipped" && "text-muted-foreground")}>{branch.name}</Truncate>;
            const files = clash ? branch.conflictFiles ?? [] : [];
            return (
              <li
                key={branch.id} data-state={branch.state}
                className="flex h-10 min-w-0 items-center gap-3 px-3 transition-colors hover:bg-foreground/5"
                onPointerEnter={() => setPointed(branch.state === "skipped" ? null : branch.id)}
                onPointerLeave={() => setPointed(null)}
              >
                {branch.provider ? <ProviderIcon provider={branch.provider} size={16} label={providerShortLabel(branch.provider)} className="shrink-0" /> : <Sign name="branch" />}
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  {onOpenBranch ? <button type="button" className="min-w-0 cursor-pointer text-left decoration-1 underline-offset-4 hover:underline" onClick={() => onOpenBranch(branch)}>{name}</button> : name}
                  {files[0] ? <PathText path={files[0]} className="hidden min-w-0 shrink-[4] text-xs text-muted-foreground @2xl:flex" /> : null}
                  {files.length > 1 ? <span className="hidden shrink-0 text-xs text-muted-foreground @2xl:inline">and {files.length - 1} more</span> : null}
                </span>
                {branch.insertions || branch.deletions ? (
                  <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground @sm:block">
                    <span className="sr-only">{`${countText(branch.insertions ?? 0, "line")} added, ${branch.deletions ?? 0} removed`}</span>
                    <span aria-hidden="true">+{branch.insertions ?? 0} &minus;{branch.deletions ?? 0}</span>
                  </span>
                ) : null}
                <span className={cn("flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-muted-foreground", !(clash && onResolve) && "w-26", clash && "text-stop-ink")}>
                  <Lamp mode={meta.mode} tone={meta.tone} />
                  {meta.word}
                </span>
                {clash && onResolve ? <Button variant="outline" size="dense" aria-label={`Resolve ${branch.name}`} onClick={() => onResolve(branch)}>Resolve</Button> : null}
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}
