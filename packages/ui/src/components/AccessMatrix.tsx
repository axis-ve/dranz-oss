"use client";

import { Fragment, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "../lib/cn.js";
import { INK_FILL } from "../lib/surfaces.js";
import { countText } from "../lib/format.js";
import { useFocusHeir } from "../lib/use-focus-heir.js";
import { Button } from "./Button.js";
import { Card, type CardProps } from "./Card.js";
import { SelectMenu } from "./SelectMenu.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export type AccessLevel = "none" | "ask" | "allow";

export interface AccessRole {
  id: string;
  label: string;
  /** How many people have it. */
  members?: number;
}

export interface AccessPermission {
  id: string;
  label: string;
  /** Rows with the same group sit under one heading. Keep them together in the list. */
  group?: string;
}

/** Role id, then permission id. Anything left out is "none". */
export type AccessGrid = Record<string, Record<string, AccessLevel>>;

export interface AccessMatrixProps extends Omit<CardProps, "children" | "onChange"> {
  roles: AccessRole[];
  permissions: AccessPermission[];
  value: AccessGrid;
  /** Makes the cells buttons. A press moves a cell on: no, asks, yes. */
  onValueChange?: (next: AccessGrid) => void;
  /** What is in force now. Cells that differ are marked, and a bar offers to save or undo them. */
  saved?: AccessGrid;
  onSave?: () => void;
  onUndo?: () => void;
}

const WORD: Record<AccessLevel, string> = { none: "No", ask: "Asks first", allow: "Yes" };
const NEXT: Record<AccessLevel, AccessLevel> = { none: "ask", ask: "allow", allow: "none" };

function LevelMark({ level }: { level: AccessLevel }) {
  if (level === "allow") return <Sign name="tick" />;
  if (level === "ask") return <span className="text-xs">Asks</span>;
  return <span className="h-px w-2 bg-input" />;
}

const ARROWS: Record<string, [row: number, col: number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

/** Arrow keys move between cells, as in a spreadsheet. */
function moveFocus(e: KeyboardEvent<HTMLTableElement>) {
  const step = ARROWS[e.key];
  const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-cell]");
  if (!step || !cell) return;
  const [row, col] = cell.dataset.cell!.split(",").map(Number) as [number, number];
  const next = e.currentTarget.querySelector<HTMLElement>(`[data-cell="${row + step[0]},${col + step[1]}"]`);
  if (!next || next.offsetParent === null) return;
  e.preventDefault();
  next.focus();
}

/** Who may do what: one column per role, one row per permission. A narrow panel shows one role at a time. */
export function AccessMatrix({
  title = "Access", roles, permissions, value, onValueChange, saved, onSave, onUndo, ref, ...frame
}: AccessMatrixProps) {
  const [shownId, setShownId] = useState(roles[0]?.id ?? "");
  const shown = roles.find((r) => r.id === shownId) ?? roles[0];
  // The bar goes away with the last change. The focus goes back to the cell that was changed last.
  const lastCell = useRef<HTMLButtonElement>(null);
  const barLeaves = useFocusHeir(() => lastCell.current);
  const level = (grid: AccessGrid, role: string, permission: string) => grid[role]?.[permission] ?? "none";
  const changes = saved ? roles.reduce((sum, r) => sum + permissions.filter((p) => level(value, r.id, p.id) !== level(saved, r.id, p.id)).length, 0) : 0;
  const oneRole = (id: string) => (id === shown?.id ? "" : "@max-xl/panel:hidden");

  return (
    <Card ref={ref} title={title} {...frame}>
      {shown && roles.length > 1 ? (
        <div className="flex h-10 items-center border-b border-border px-3 @xl/panel:hidden">
          <SelectMenu
            aria-label="Role" className="w-full" value={shown.id} onValueChange={setShownId}
            items={roles.map((r) => ({ value: r.id, label: r.label, sublabel: r.members === undefined ? undefined : countText(r.members, "person", "people") }))}
          />
        </div>
      ) : null}
      <table className="w-full table-fixed border-collapse text-left" onKeyDown={onValueChange ? moveFocus : undefined}>
        <colgroup>
          <col />
          {roles.map((r) => <col key={r.id} className={cn("w-20 @3xl/panel:w-28", oneRole(r.id))} />)}
        </colgroup>
        <thead className="@max-xl/panel:sr-only">
          <tr className="h-12 border-b border-border align-middle text-xs text-muted-foreground">
            <th scope="col" className="px-3 font-normal">May</th>
            {roles.map((r) => (
              <th key={r.id} scope="col" className={cn("px-1 text-center font-normal", oneRole(r.id))}>
                <Truncate className="text-foreground">{r.label}</Truncate>
                {r.members === undefined ? null : <span className="tabular-nums">{countText(r.members, "person", "people")}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {permissions.map((p, row) => (
            <Fragment key={p.id}>
              {p.group && p.group !== permissions[row - 1]?.group ? (
                <tr>
                  <th scope="rowgroup" className={cn("px-3 pb-1 text-xs font-normal text-muted-foreground", row === 0 ? "pt-3" : "pt-4")}><Truncate>{p.group}</Truncate></th>
                </tr>
              ) : null}
              <tr className="h-8 transition-colors hover:bg-foreground/5">
                <th scope="row" className="px-3 font-normal"><Truncate>{p.label}</Truncate></th>
                {roles.map((r, col) => {
                  const now = level(value, r.id, p.id);
                  const changed = saved !== undefined && now !== level(saved, r.id, p.id);
                  return (
                    <td key={r.id} className={cn("p-0", oneRole(r.id))}>
                      {onValueChange ? (
                        <button
                          type="button" data-cell={`${row},${col}`}
                          aria-label={`${r.label}, ${p.label}: ${WORD[now]}${changed ? ", not saved" : ""}`}
                          className={cn("relative flex h-8 w-full cursor-pointer items-center justify-center bg-transparent transition-colors hover:bg-foreground/10 focus-visible:-outline-offset-2!", changed && "bg-foreground/10")}
                          onClick={(event) => { lastCell.current = event.currentTarget; onValueChange({ ...value, [r.id]: { ...value[r.id], [p.id]: NEXT[now] } }); }}
                        >
                          <LevelMark level={now} />
                          {changed ? <i className={cn("absolute top-1 right-1 size-1", INK_FILL)} /> : null}
                        </button>
                      ) : (
                        <span className="flex h-8 items-center justify-center">
                          <LevelMark level={now} /><span className="sr-only">{WORD[now]}</span>
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
      <div className="h-2" />
      {changes > 0 && (onSave || onUndo) ? (
        <div ref={barLeaves} className="flex items-center gap-2 border-t border-border px-3 py-3">
          <span role="status" className="min-w-0 flex-1 truncate text-muted-foreground">{countText(changes, "change")} not saved</span>
          {onUndo ? <Button variant="ghost" onClick={onUndo}>Undo</Button> : null}
          {onSave ? <Button onClick={onSave}>Save</Button> : null}
        </div>
      ) : null}
    </Card>
  );
}
