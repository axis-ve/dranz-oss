"use client";

import type { ModelReport, ProviderId, ReportCard as ReportCardData } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { glassHues, pageHue } from "../lib/provider-hues.js";
import { providerShortLabel } from "../lib/providers.js";
import { reportHeadline, reportLead, reportLosses, typicalTime } from "../lib/report.js";
import { TABLE_HEAD_ROW } from "../lib/surfaces.js";
import { ReportCardCells } from "./ReportCard.cells.js";
import { Button } from "./Button.js";
import { CompanionPortrait } from "./CompanionPortrait.js";
import { Card, type CardFrameProps } from "./Card.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Truncate } from "./Text.js";

export interface ReportCardProps extends Omit<CardFrameProps, "title"> {
  report: ReportCardData;
  /** A friendlier name for a model than its id. */
  nameFor?: (provider: ProviderId, model: string) => string;
  /** How many models to list under the first. */
  limit?: number;
  /** Shows a button that leads to the whole list. */
  onShowAll?: () => void;
  /** Words on that button when nothing is left out, for example the name of the page it opens. */
  showAllLabel?: string;
  /** Also says how long a run takes, and how many were undone or failed. It needs 576px. */
  detailed?: boolean;
}

const WIDE_ONLY = "@max-xl/panel:hidden";

/** The mark of the one who does the work, in its colour. */
function Agent({ provider }: { provider: ProviderId }) {
  const hues = glassHues(provider);
  return (
    <span className="flex shrink-0" style={hues.length === 1 ? { color: pageHue(hues[0]!) } : undefined}>
      <ProviderIcon provider={provider} size={16} />
      <span className="sr-only">{`${providerShortLabel(provider)} `}</span>
    </span>
  );
}

function Row({ m, name, detailed }: { m: ModelReport; name: string; detailed: boolean }) {
  const part = m.graded ? m.kept / m.graded : 0;
  return (
    <tr className="h-8">
      <th scope="row" className="pr-2 pl-3 text-left font-normal">
        <span className="flex min-w-0 items-center gap-2">
          <Agent provider={m.provider} />
          <Truncate>{name}</Truncate>
        </span>
      </th>
      <td className="px-2 text-right text-muted-foreground">{m.runs.toLocaleString("en-US")}</td>
      <td className="px-2">
        <span className="flex items-center justify-end gap-2">
          <ReportCardCells provider={m.provider} lit={Math.floor(part * 10 + 1e-9)} dim={!m.grade} className="@max-sm/panel:hidden" />
          {/* Rounded down, so 100% means every one. */}
          <span className={cn("w-9 text-right", !m.grade && "text-muted-foreground")}>{m.graded ? `${Math.floor(part * 100)}%` : "–"}</span>
        </span>
      </td>
      {detailed ? (
        <>
          <td className={cn("px-2 text-right text-muted-foreground", WIDE_ONLY)}>{m.typicalMs === undefined ? "–" : typicalTime(m.typicalMs)}</td>
          {/* Only what lowers the grade. Stops and refusals are there on hover. */}
          <td title={reportLosses(m).join(", ")} className={cn("pr-2 pl-6 text-xs whitespace-nowrap text-muted-foreground", WIDE_ONLY)}>
            {reportLosses({ ...m, stopped: 0, blocked: 0 }).join(", ") || "–"}
          </td>
        </>
      ) : null}
      <td className="pr-3 pl-2 text-right">
        {m.grade ? <span className="font-semibold"><span className="sr-only">Grade </span>{m.grade}</span> : <span className="text-xs whitespace-nowrap text-muted-foreground">{m.toGo} to go</span>}
      </td>
    </tr>
  );
}

/**
 * How each model has done on this person's own work: who works best for them, then one row a model
 * to compare. The companion presents it in the colour of the model at the top.
 */
export function ReportCard({ report, nameFor, limit, onShowAll, showAllLabel = "Open the full list", detailed = false, ...frame }: ReportCardProps) {
  const name = (m: ModelReport) => nameFor?.(m.provider, m.model) ?? m.model;
  const lead = reportLead(report);
  const models = lead ? [lead, ...report.models.filter((m) => m !== lead)] : report.models;
  const shown = models.slice(0, limit === undefined ? models.length : limit + (lead ? 1 : 0));
  const hidden = models.length - shown.length;

  return (
    <Card data-slot="report-card" aria-label="Report card" {...frame}>
      <div className="flex h-16 shrink-0 items-center gap-4 pr-3">
        <CompanionPortrait aria-hidden state="ready" cols={32} live={false} hues={glassHues(lead?.provider)} className="size-16 shrink-0 rounded-none" />
        <div className="min-w-0 flex-1">
          {report.best && lead ? (
            <>
              <p className="m-0 text-xs text-muted-foreground">{reportHeadline(report)}</p>
              <p className="m-0 mt-0.5 text-sm font-semibold"><Truncate>{name(lead)}</Truncate></p>
            </>
          ) : <p className="m-0">{reportHeadline(report)}</p>}
        </div>
      </div>
      {shown.length > 0 ? (
        <table className="w-full table-fixed border-collapse border-t border-border tabular-nums">
          <thead>
            <tr className={cn(TABLE_HEAD_ROW, "*:font-normal")}>
              <th scope="col" className="pr-2 pl-3 text-left">Model</th>
              <th scope="col" className="w-14 px-2 text-right">Runs</th>
              <th scope="col" className="w-16 px-2 text-right @sm/panel:w-28">Kept</th>
              {detailed ? (
                <>
                  <th scope="col" className={cn("w-20 px-2 text-right", WIDE_ONLY)}>Usual time</th>
                  <th scope="col" className={cn("w-38 pr-2 pl-6 text-left", WIDE_ONLY)}>Not kept</th>
                </>
              ) : null}
              <th scope="col" className="w-18 pr-3 pl-2 text-right">Grade</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {shown.map((m) => <Row key={`${m.provider}/${m.model}`} m={m} name={name(m)} detailed={detailed} />)}
          </tbody>
        </table>
      ) : null}
      <div className="flex min-h-10 items-center justify-between gap-4 border-t border-border py-1 pr-2 pl-3">
        <p className="m-0 text-xs text-muted-foreground">Graded on the work you kept.{detailed ? " Stops, refusals and limits don’t count." : ""}</p>
        {onShowAll ? <Button variant="ghost" size="dense" onClick={onShowAll}>{hidden > 0 ? `See ${hidden} more` : showAllLabel}</Button> : null}
      </div>
    </Card>
  );
}
