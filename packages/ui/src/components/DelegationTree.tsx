"use client";

import { useId, useMemo, useState, type ComponentProps, type CSSProperties } from "react";
import type { ProviderId, SwarmSnapshot, SwarmTask } from "@dranz-oss/protocol";
import { AgentStatusLine } from "../lib/agent-status.js";
import { agentLine, clashes, stopwatch, type AgentLine } from "../lib/agent-words.js";
import { cn } from "../lib/cn.js";
import { countText, moneyText } from "../lib/format.js";
import { providerHues } from "../lib/provider-hues.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { useNow } from "../lib/use-now.js";
import { LAMP_PRESETS, type LampPreset } from "./Lamp.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

/** One agent, and the agents it handed work to. */
export interface DelegatedAgent extends Partial<Pick<SwarmTask, "step" | "error" | "joined" | "changes" | "startedAt" | "durationMs">> {
  id: string;
  /** What it was asked to do, or the part it plays. */
  name: string;
  provider: ProviderId;
  model?: string;
  state: SwarmTask["state"];
  /** Its own cost, without the agents below it. Null when the price is not known. */
  costUsd?: number | null;
  children?: readonly DelegatedAgent[];
}

export interface DelegationTreeProps extends Omit<ComponentProps<"section">, "children"> {
  root: DelegatedAgent;
  /** Heading of the tree. */
  label?: string;
  /** Agents whose branch is folded at first. */
  defaultFolded?: readonly string[];
  /** Makes each name a button, to open that agent's conversation. */
  onOpenAgent?: (agent: DelegatedAgent) => void;
  /** A fixed time in ms, for tests and stills. Leave it out to let the clocks run. */
  now?: number;
}

interface Rollup {
  agents: number; working: number; asking: number; failed: number; cost: number;
  /** Some agent has no known price, so the cost is a lower bound. */
  more: boolean;
}

const broken = (agent: DelegatedAgent) => agent.state === "failed" || clashes(agent);

/** Every agent and everything below it, summed in a single bottom-up pass. */
function computeRollups(root: DelegatedAgent): Map<DelegatedAgent, Rollup> {
  const map = new Map<DelegatedAgent, Rollup>();
  const visit = (agent: DelegatedAgent): Rollup => {
    const total: Rollup = {
      agents: 1, working: Number(agent.state === "working"), asking: Number(agent.state === "asking"),
      failed: Number(broken(agent)), cost: agent.costUsd ?? 0, more: agent.costUsd === null,
    };
    for (const child of agent.children ?? []) {
      const part = visit(child);
      total.agents += part.agents; total.working += part.working; total.asking += part.asking;
      total.failed += part.failed; total.cost += part.cost; total.more ||= part.more;
    }
    map.set(agent, total);
    return total;
  };
  visit(root);
  return map;
}

/** Turns a swarm into a tree: the agent that split the job, and one branch per task. */
export function treeFromSwarm(snapshot: SwarmSnapshot, lead: Pick<DelegatedAgent, "provider"> & Partial<DelegatedAgent>): DelegatedAgent {
  const over = snapshot.phase === "done" || snapshot.phase === "failed" || snapshot.phase === "stopped";
  return {
    id: snapshot.swarmId,
    name: snapshot.goal.trim().split("\n")[0]!,
    state: over ? (snapshot.phase as "done" | "failed" | "stopped") : "working",
    startedAt: snapshot.startedAt,
    ...(over ? { durationMs: Date.parse(snapshot.updatedAt) - Date.parse(snapshot.startedAt) } : {}),
    // The snapshot has one price for the whole job, so it belongs to the lead.
    ...(snapshot.tokens ? { costUsd: snapshot.costUsd } : {}),
    ...lead,
    children: snapshot.tasks.map(({ id, title, ...task }) => ({ ...task, id, name: title })),
  };
}

const AGENT_LAMPS: Partial<Record<SwarmTask["state"], LampPreset>> = { working: LAMP_PRESETS.busy, asking: LAMP_PRESETS.wait, done: LAMP_PRESETS.ok };
const lampOf = (agent: DelegatedAgent): LampPreset => (broken(agent) ? LAMP_PRESETS.stop : (AGENT_LAMPS[agent.state] ?? LAMP_PRESETS.off));

/** "3 working, 1 needs you, 1 failed" */
const standing = ({ working, asking, failed }: Rollup): string =>
  [working && `${working} working`, asking && `${asking} ${asking === 1 ? "needs" : "need"} you`, failed && `${failed} failed`].filter(Boolean).join(", ");

/** The lead has no tool of its own to show while others work for it. */
function lineFor(agent: DelegatedAgent): AgentLine {
  const waitsFor = (agent.children ?? []).filter((child) => child.state === "working" || child.state === "asking" || child.state === "waiting").length;
  return agent.state === "working" && !agent.step && waitsFor ? { words: `Waits for ${countText(waitsFor, "agent")}` } : agentLine(agent);
}

// The line to an agent is made of the same 3px squares as the drawings, one every 4px.
const DOTS = "repeating-linear-gradient(var(--way),currentColor 0 3px,transparent 3px 4px)";
// While the agent works, one bright square in four runs towards it.
const RUN = "repeating-linear-gradient(var(--way),currentColor 0 3px,transparent 3px 4px,color-mix(in srgb,currentColor 50%,transparent) 4px 7px,transparent 7px 8px,color-mix(in srgb,currentColor 50%,transparent) 8px 11px,transparent 11px 12px,color-mix(in srgb,currentColor 50%,transparent) 12px 15px,transparent 15px 16px)";

function Thread({ agent, first, last }: { agent: DelegatedAgent; first: boolean; last: boolean }) {
  const live = agent.state === "working";
  const color = broken(agent) ? "var(--stop)" : agent.state === "asking" ? "var(--wait)" : live ? providerHues(agent.provider)[0] : undefined;
  return (
    <>
      <span
        aria-hidden="true"
        className={cn("absolute -left-5.5 w-[3px] text-foreground/25", first ? "-top-3" : "top-0", last ? (first ? "h-9" : "h-6") : "bottom-0")} // scale-ok: optical, the squares stand under the icon above
        style={{ "--way": "to bottom", backgroundImage: DOTS } as CSSProperties}
      />
      <span
        aria-hidden="true"
        className={cn("absolute top-5.5 -left-4.5 h-[3px] w-[15px]", live && "motion-safe:animate-[lit-run_640ms_steps(4)_infinite]", !color && "text-foreground/25")} // scale-ok: optical, the squares meet the middle of the row
        style={{ "--way": "to right", backgroundImage: live ? RUN : DOTS, color } as CSSProperties}
      />
    </>
  );
}

interface BranchProps {
  agent: DelegatedAgent; rollups: ReadonlyMap<DelegatedAgent, Rollup>; now: number | undefined;
  folded: ReadonlySet<string>; onFold: (id: string) => void; onOpenAgent?: (agent: DelegatedAgent) => void;
  place?: { first: boolean; last: boolean };
}

function Branch({ agent, rollups, now, folded, onFold, onOpenAgent, place }: BranchProps) {
  const listId = useId();
  const below = agent.children?.length ? agent.children : null;
  const shut = below !== null && folded.has(agent.id);
  const sum = rollups.get(agent)!;
  const start = agent.startedAt ? Date.parse(agent.startedAt) : undefined;
  const took = agent.durationMs ?? (start === undefined || now === undefined ? undefined : Math.max(0, now - start));
  const idle = agent.state === "waiting" || agent.state === "stopped";
  // A folded branch still says what is going on inside it.
  const inside = shut
    ? [`${countText(sum.agents - 1, "agent")} below`, standing({ ...sum, working: 0, asking: sum.asking - Number(agent.state === "asking"), failed: sum.failed - Number(broken(agent)) })].filter(Boolean).join(", ")
    : null;
  const name = <Truncate className={cn("font-medium", idle && "text-muted-foreground")}>{agent.name}</Truncate>;

  return (
    <li className="relative min-w-0" data-agent={agent.id} data-state={agent.state}>
      {place ? <Thread agent={agent} {...place} /> : null}
      <div className="flex h-12 min-w-0 items-center gap-3">
        <ProviderIcon provider={agent.provider} size={16} className={cn("shrink-0", idle && "opacity-50")} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            {onOpenAgent ? <button type="button" className="min-w-0 cursor-pointer text-left decoration-1 underline-offset-4 hover:underline" onClick={() => onOpenAgent(agent)}>{name}</button> : name}
            {agent.model ? <Truncate className="hidden min-w-0 shrink-[4] text-xs text-muted-foreground @lg:block">{agent.model}</Truncate> : null}
          </div>
          <AgentStatusLine line={lineFor(agent)} lamp={lampOf(agent)} detail={inside} />
        </div>
        <div className="flex shrink-0 items-center gap-3 text-xs tabular-nums text-muted-foreground">
          <span className="hidden w-14 text-right @md:block" title={sum.more ? "At least this much. Some agents have no known price." : undefined}>
            {sum.cost ? `${moneyText(sum.cost)}${sum.more ? "+" : ""}` : ""}
          </span>
          <span className="w-10 text-right">{took === undefined ? "" : stopwatch(took)}</span>
          {below ? (
            <button
              type="button" aria-expanded={!shut} aria-controls={listId} aria-label={`Agents under ${agent.name}`}
              className="-mr-1.5 grid size-6 cursor-pointer place-items-center rounded-sm transition-colors hover:bg-foreground/5 hover:text-foreground" // scale-ok: half of what is left beside a 12px icon
              onClick={() => onFold(agent.id)}
            >
              <Sign name="open-menu" className={cn("size-3", !shut && "rotate-180")} />
            </button>
          ) : <span className="-mr-1.5 w-6" /* scale-ok: optical */ />}
        </div>
      </div>
      {below ? (
        <ul id={listId} hidden={shut} className="m-0 list-none p-0 pl-7 [&[hidden]]:hidden">{/* scale-ok: the icon and the gap after it, so an agent stands under the name above */}
          {below.map((child, i) => (
            <Branch key={child.id} agent={child} rollups={rollups} now={now} folded={folded} onFold={onFold} onOpenAgent={onOpenAgent} place={{ first: i === 0, last: i === below.length - 1 }} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

const running = (agent: DelegatedAgent): boolean => (agent.durationMs === undefined && agent.startedAt !== undefined) || (agent.children ?? []).some(running);

/**
 * Who handed work to whom, as deep as it goes. Each row says what that agent does now, and its cost
 * includes everyone below it. A folded branch still tells when somebody inside needs you or failed.
 * For one level of agents with their output, use `Swarm`.
 */
export function DelegationTree({ root, label = "Agents", defaultFolded, onOpenAgent, now: fixedNow, className, ...rest }: DelegationTreeProps) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set(defaultFolded));
  const clock = useNow(1_000, fixedNow ?? (running(root) ? undefined : 0));
  const rollups = useMemo(() => computeRollups(root), [root]);
  const sum = rollups.get(root)!;
  const fold = (id: string) => setFolded((before) => { const next = new Set(before); if (!next.delete(id)) next.add(id); return next; });

  return (
    <section data-slot="delegation-tree" aria-label={label} className={cn("@container w-full min-w-0 font-sans text-sm text-foreground", CARD_SURFACE, className)} {...rest}>
      <header className="flex h-10 items-center gap-3 border-b border-border px-3">
        <h3 className="m-0 shrink-0 text-sm font-medium">{label}</h3>
        <Truncate role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
          {[countText(sum.agents, "agent"), standing(sum)].filter(Boolean).join(", ")}
        </Truncate>
      </header>
      <ul className="m-0 list-none px-3 py-1">
        <Branch agent={root} rollups={rollups} now={clock} folded={folded} onFold={fold} onOpenAgent={onOpenAgent} />
      </ul>
    </section>
  );
}
