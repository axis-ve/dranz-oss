"use client";

import { useEffect, useState } from "react";
import { AccessMatrix, type AccessGrid, type AccessPermission, type AccessRole } from "../components/AccessMatrix.js";
import { AuditLog, type AuditChainState, type AuditLogEntry } from "../components/AuditLog.js";
import { Button } from "../components/Button.js";
import { DataBoundary, type DataBoundaryProps } from "../components/DataBoundary.js";
import { EvidenceExport, type EvidenceExportProps } from "../components/EvidenceExport.js";
import { Lamp, type LampProps } from "../components/Lamp.js";
import { PolicyTable, type PolicyTableRule, type PolicyTestResult } from "../components/PolicyTable.js";
import { Truncate } from "../components/Text.js";
import { cn } from "../lib/cn.js";
import { SCREEN_FRAME } from "../lib/surfaces.js";

export interface ComplianceReviewProps {
  title: string;
  /** What is under review: a project, a team, a period. */
  subject: string;
  /** The answers a reviewer wants first. Four fit on one row. */
  facts: Array<{ label: string; value: string; lamp?: Pick<LampProps, "mode" | "tone"> }>;
  boundary: Pick<DataBoundaryProps, "zones" | "flows" | "basis">;
  rules: PolicyTableRule[];
  testResult?: PolicyTestResult;
  onTest?: (command: string) => void;
  canRevoke?: (rule: PolicyTableRule) => boolean;
  onRevoke?: (id: string) => void;
  entries: AuditLogEntry[];
  chain?: AuditChainState;
  onCheckChain?: () => void;
  roles: AccessRole[];
  permissions: AccessPermission[];
  /** Access as it is in force. */
  access: AccessGrid;
  /** Makes access editable. Called with the whole grid when someone presses Save. */
  onSaveAccess?: (next: AccessGrid) => void;
  evidence: Pick<EvidenceExportProps, "periods" | "formats" | "parts" | "proves" | "status" | "onExport" | "onPeriodChange">;
  timeZone?: string;
  className?: string;
}

/** One screen for a reviewer: where data goes, which rules hold, who may do what, and the record to export. */
export function ComplianceReview({
  title, subject, facts, boundary, rules, testResult, onTest, canRevoke, onRevoke,
  entries, chain, onCheckChain, roles, permissions, access, onSaveAccess, evidence, timeZone, className,
}: ComplianceReviewProps) {
  const [exporting, setExporting] = useState(false);
  const [draft, setDraft] = useState(access);
  // Starts over when what is in force really changed. The same grid in a new object must not take someone's edits away.
  const inForce = JSON.stringify(access);
  useEffect(() => { setDraft(access); }, [inForce]);

  return (
    <div className={cn(SCREEN_FRAME, className)}>
      <header className="flex items-center gap-4 border-b border-border px-3 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0 text-xl leading-6 font-medium"><Truncate>{title}</Truncate></h1>
          <Truncate className="text-xs text-muted-foreground">{subject}</Truncate>
        </div>
        <Button size="lg" onClick={() => setExporting(true)}>Export evidence</Button>
      </header>

      <dl className="m-0 grid grid-cols-2 border-b border-border lg:grid-cols-4">
        {facts.map((fact) => (
          <div key={fact.label} className="flex min-w-0 flex-col gap-1 border-border px-3 py-3 even:border-l lg:not-first:border-l max-lg:nth-[n+3]:border-t">
            <dt className="truncate text-xs text-muted-foreground">{fact.label}</dt>
            <dd className="m-0 flex min-w-0 items-center gap-2 font-medium">
              {fact.lamp ? <Lamp {...fact.lamp} /> : null}
              <Truncate>{fact.value}</Truncate>
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid flex-1 grid-cols-1 divide-border max-lg:divide-y lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:divide-x">
        <div className="min-w-0 divide-y divide-border">
          <DataBoundary flush {...boundary} />
          <AccessMatrix
            flush roles={roles} permissions={permissions} value={onSaveAccess ? draft : access}
            {...(onSaveAccess ? { saved: access, onValueChange: setDraft, onUndo: () => setDraft(access), onSave: () => onSaveAccess(draft) } : {})}
          />
        </div>
        <div className="flex min-w-0 flex-col divide-y divide-border">
          <PolicyTable flush rules={rules} onTest={onTest} testResult={testResult} canRevoke={canRevoke} onRevoke={onRevoke} />
          <AuditLog flush entries={entries} chain={chain} onCheckChain={onCheckChain} timeZone={timeZone} maxHeight={400} />
        </div>
      </div>

      <EvidenceExport open={exporting} onOpenChange={setExporting} {...evidence} />
    </div>
  );
}
