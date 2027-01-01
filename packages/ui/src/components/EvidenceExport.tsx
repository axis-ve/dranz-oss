"use client";

import { useState } from "react";
import { cn } from "../lib/cn.js";
import { countText } from "../lib/format.js";
import { DIVIDED_LIST } from "../lib/surfaces.js";
import { Button } from "./Button.js";
import { CommandLine } from "./CommandLine.js";
import { Dialog } from "./Dialog.js";
import { FormError } from "./Field.js";
import { LampStatus } from "./Lamp.js";
import { Picks } from "./Picks.js";
import { SelectMenu } from "./SelectMenu.js";
import { Switch } from "./Switch.js";
import { Truncate } from "./Text.js";

export interface EvidencePart {
  id: string;
  label: string;
  /** How many records it holds for the chosen period. */
  count?: number;
  /** Always in the file. */
  required?: boolean;
  /** Off until chosen. */
  startsOff?: boolean;
}

export interface EvidenceRequest {
  period: string;
  format: string;
  parts: string[];
}

export type EvidenceExportStatus =
  | { state: "idle" }
  | { state: "working" }
  | { state: "failed"; reason: string }
  | { state: "done"; fileName: string; size?: string; sha256?: string };

export interface EvidenceExportProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  description?: string;
  periods: Array<{ id: string; label: string }>;
  formats: Array<{ id: string; label: string }>;
  parts: EvidencePart[];
  /** What the file can and cannot show, in a sentence. People read it as proof. */
  proves?: string;
  status?: EvidenceExportStatus;
  onExport: (request: EvidenceRequest) => void;
  /** Lets the counts follow the period. */
  onPeriodChange?: (id: string) => void;
}

/** Picks a period, a format and what goes in, then shows the file and its checksum. */
export function EvidenceExport({
  open, onOpenChange, title = "Export evidence", description, periods, formats, parts, proves,
  status = { state: "idle" }, onExport, onPeriodChange,
}: EvidenceExportProps) {
  // Only what a person picked is kept. The rest follows the props, which may arrive after this is on the page.
  const [pickedPeriod, setPeriod] = useState<string>();
  const [pickedFormat, setFormat] = useState<string>();
  const [switched, setSwitched] = useState<Record<string, boolean>>({});
  const idOf = (list: Array<{ id: string }>, picked?: string) => (list.find((item) => item.id === picked) ?? list[0])?.id ?? "";
  const period = idOf(periods, pickedPeriod);
  const format = idOf(formats, pickedFormat);
  const isIn = (part: EvidencePart) => part.required || (switched[part.id] ?? !part.startsOff);
  const working = status.state === "working";
  const ids = parts.filter(isIn).map((p) => p.id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} description={description}>
      {status.state === "done" ? (
        <>
          <div className="flex flex-col gap-1">
            <Truncate className="font-medium text-foreground">{status.fileName}</Truncate>
            <LampStatus tone="ok">{status.size ? `Saved, ${status.size}` : "Saved"}</LampStatus>
          </div>
          {status.sha256 ? (
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              SHA-256 of the file. Keep it somewhere else, so a later change shows.
              <CommandLine command={status.sha256} className="rounded-md bg-secondary pr-2 pl-3" />
            </div>
          ) : null}
          <div className="flex justify-end"><Button onClick={() => onOpenChange(false)}>Close</Button></div>
        </>
      ) : (
        <form
          className="flex flex-col gap-4 text-sm"
          onSubmit={(e) => { e.preventDefault(); onExport({ period, format, parts: ids }); }}
        >
          <div className="flex flex-wrap gap-2">
            <SelectMenu
              aria-label="Period" size="dense" className="min-w-40 flex-1" value={period}
              onValueChange={(id) => { setPeriod(id); onPeriodChange?.(id); }}
              items={periods.map((p) => ({ value: p.id, label: p.label }))}
            />
            {formats.length > 1 ? <Picks aria-label="Format" value={format} onValueChange={setFormat} items={formats.map((f) => ({ value: f.id, label: f.label }))} /> : null}
          </div>

          <ul className={cn(DIVIDED_LIST, "border-y border-border")}>
            {parts.map((part) => (
              <li key={part.id} className="flex min-h-8 items-center gap-3 py-1">
                <Switch
                  className="min-w-0 flex-1" checked={isIn(part)} disabled={part.required || working} label={part.label}
                  onCheckedChange={(on) => setSwitched((all) => ({ ...all, [part.id]: on }))}
                />
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {[part.count === undefined ? undefined : countText(part.count, "record"), part.required && "always"].filter(Boolean).join(", ")}
                </span>
              </li>
            ))}
          </ul>

          {proves ? <p className="m-0 text-xs leading-5 text-muted-foreground">{proves}</p> : null}
          {status.state === "failed" ? <FormError>{status.reason}</FormError> : null}
          <div className="flex items-center justify-end gap-2">
            {working ? <LampStatus mode="busy" className="mr-auto">Writing the file</LampStatus> : null}
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={working || ids.length === 0}>Export</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
