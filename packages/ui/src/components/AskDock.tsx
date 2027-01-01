"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { ApprovalRequest, RiskLevel } from "@dranz-oss/protocol";
import { approvalReason, approvalTitle, approvalView } from "../lib/approval-detail.js";
import { cn } from "../lib/cn.js";
import { escapeHiddenText } from "../lib/hidden-text.js";
import { useBothRefs } from "../lib/use-both-refs.js";
import { Button } from "./Button.js";
import { DiffView } from "./DiffView.js";
import { Figure } from "./Figure.js";
import { Lamp } from "./Lamp.js";
import { Truncate } from "./Text.js";

/** Scrolls past a certain height, and says so while the end is out of sight: what is unread would be allowed too. */
function Well({ children }: { children: ReactNode }) {
  const end = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const mark = end.current;
    if (!mark || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver(([entry]) => setMore(!entry!.isIntersecting), { root: mark.parentElement });
    seen.observe(mark);
    return () => seen.disconnect();
  }, []);
  return (
    <div className="relative min-w-0 overflow-clip rounded-md border border-border bg-secondary">
      <div tabIndex={0} role="group" aria-label="Request" className="max-h-72 overflow-y-auto">
        {children}
        <div ref={end} className="h-px" />
      </div>
      {more ? (
        // Over the box, not under it, so the buttons never move while someone reaches for one.
        <p aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 m-0 border-t border-border bg-secondary px-3 py-1 text-xs text-muted-foreground">
          More below
        </p>
      ) : null}
    </div>
  );
}

export interface ApprovalDetailProps extends Omit<ComponentProps<"div">, "children"> {
  request: ApprovalRequest;
}

/** What is asked for, ready to judge: a command in full, an edit as a diff, anything else as named values. */
export function ApprovalDetail({ request, className, ...rest }: ApprovalDetailProps) {
  const view = useMemo(() => approvalView(request), [request]);
  return (
    <div data-slot="approval-detail" className={cn("@container/ask flex w-full min-w-0 flex-col gap-2", className)} {...rest}>
      {view.kind === "text" ? (
        <Well>
          {/* The exact command wraps in full: it has to be read before it is allowed. */}
          <pre className="m-0 p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground wrap-anywhere">{/* mono-ok: command */ escapeHiddenText(view.text)}</pre>
        </Well>
      ) : view.kind === "files" ? (
        <Well>
          {view.files.map((file, i) => (
            <DiffView
              key={`${file.path}:${i}`} flush title={escapeHiddenText(file.path)} summary={file.summary} diffText={file.diffText} lines={file.lines}
              // The path stays in sight while its lines scroll under it.
              className="not-first:border-t not-first:border-border [&>:first-child]:sticky [&>:first-child]:top-0 [&>:first-child]:z-1 [&>:first-child]:h-8 [&>:first-child]:bg-secondary"
            />
          ))}
        </Well>
      ) : (
        <Well>
          <dl className="m-0 flex flex-col divide-y divide-border px-3 text-xs">
            {view.fields.map((field, i) => (
              <div key={i} className="flex gap-3 py-2 @max-md/ask:flex-col @max-md/ask:gap-1">
                <dt className="w-32 shrink-0 text-muted-foreground wrap-anywhere">{escapeHiddenText(field.name)}</dt>
                <dd className="m-0 min-w-0 flex-1 whitespace-pre-wrap text-foreground wrap-anywhere">{escapeHiddenText(field.value)}</dd>
              </div>
            ))}
          </dl>
        </Well>
      )}
      {view.kind !== "text" && view.cut ? <p className="m-0 text-xs text-stop-ink">This is too long to show in full. What is missing here would be allowed too.</p> : null}
    </div>
  );
}

export interface AskDockProps extends ComponentProps<"div"> {
  request: ApprovalRequest;
  /** Shown in place of what the request holds, such as a field to change it before the yes. */
  children?: ReactNode;
  /** Defaults to the name of the request's folder. Give it when that is a temporary copy. */
  projectName?: string;
  /** Both default to what the request itself carries. */
  risk?: RiskLevel;
  reason?: string;
  onDecide: (decision: "once" | "branch" | "deny", optionId?: string) => void;
  /** Other words on the buttons, such as `{ once: "Allow" }`. Left out, they say what the request's own options say. */
  labels?: { once?: string; branch?: string; deny?: string };
  /** False leaves out the choice to allow it for good on this branch. */
  allowBranch?: boolean;
  /**
   * 1 allows it once, 2 allows it on this branch when that is offered, and 0 denies it. They work from anywhere on the
   * page but a text field, a list, a menu or a dialog. Of several docks the one with the focus answers, else the first.
   */
  hotkeys?: boolean;
  /** How long a new request ignores a yes, by key or by button, in ms: a press meant for something else is no answer. Defaults to 400. */
  armDelayMs?: number;
}

const KeyHint = ({ value }: { value: string }) => <kbd className="flex opacity-60 @max-md/ask:hidden" aria-hidden="true"><Figure value={value} /></kbd>;

/** What takes keys of its own. A digit typed there is not an answer. */
const OWN_KEYS =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role=textbox], [role=combobox], [role=listbox], [role=menu], [role=dialog], [role=alertdialog]";

/** Every dock on the page that listens for keys. */
const listening = new Set<HTMLElement>();
const canBeSeen = (dock: HTMLElement) => dock.checkVisibility?.({ visibilityProperty: true }) !== false && !dock.closest("[inert]");
/**
 * The one dock that a key is for. A dock that is not ready for the key lets it drop: passing it on would allow
 * something the person was not looking at.
 */
function dockFor(target: Element | null): HTMLElement | undefined {
  const docks = [...listening].filter(canBeSeen);
  return docks.find((dock) => dock.contains(target)) ?? docks.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0];
}

/** Asks a person before an agent acts: what it wants to do, how risky it is, and the choices the request allows. */
export function AskDock({
  request, projectName = request.projectPath.split(/[\\/]/).filter(Boolean).pop() ?? request.projectPath,
  risk = request.risk ?? "medium", reason: given, onDecide, labels, allowBranch = true, hotkeys = true, armDelayMs, className, children, ref, ...rest
}: AskDockProps) {
  const dock = useRef<HTMLDivElement | null>(null);
  const bothRefs = useBothRefs(dock, ref);
  const seenRequestId = useRef<string | undefined>(undefined);
  const armedAt = useRef<number>(0);
  const focusedBefore = useRef<Element | null>(null);
  const critical = risk === "critical";
  // With children, the app asks in its own words: "Book this visit?" needs no branch and no "medium risk" beside it.
  const ownWords = children != null && (risk === "low" || risk === "medium");
  const reason = given ?? (ownWords ? undefined : approvalReason(request.reason));
  const once = request.options.find((o) => o.kind === "allow_once");
  const onceId = once?.id;
  // Only offer a branch grant when the request does: without one, the choice would do nothing.
  const branchOption = critical || !allowBranch ? undefined : request.options.find((o) => o.kind === "allow_always");
  const effectiveArmDelay = armDelayMs ?? 400;

  // Arm synchronously on mount and on every request.id transition so there is zero passive-effect race window.
  if (seenRequestId.current !== request.id) {
    seenRequestId.current = request.id;
    armedAt.current = Date.now() + effectiveArmDelay;
    if (typeof document !== "undefined") focusedBefore.current = document.activeElement;
  }

  // A yes that comes too early is ignored. The button says so, for screen readers and for programs that press it.
  const [armed, setArmed] = useState<string>();
  useEffect(() => {
    const timer = setTimeout(() => setArmed(request.id), effectiveArmDelay);
    return () => clearTimeout(timer);
  }, [request.id, effectiveArmDelay]);
  const early = effectiveArmDelay > 0 && armed !== request.id ? true : undefined;

  const isArmed = () => effectiveArmDelay <= 0 || Date.now() >= armedAt.current;

  useLayoutEffect(() => {
    // Clear retained focus inside the dock whenever a queued approval transitions in place, so critical-risk
    // approvals cannot inherit focus from a previously approved low-risk request. A field that has just asked for
    // the focus itself keeps it.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active === focusedBefore.current && dock.current?.contains(active)) {
      active.blur();
    }
  }, [request.id]);

  useEffect(() => {
    const own = dock.current;
    if (!hotkeys || !own) return;
    listening.add(own);
    return () => void listening.delete(own);
  }, [hotkeys]);

  useEffect(() => {
    if (!hotkeys) return;
    const onKey = (event: KeyboardEvent) => {
      // A held key, or a browser shortcut such as Command and 1, is not an answer.
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(OWN_KEYS)) return;
      const inside = dock.current?.contains(target) ?? false;
      if (!["0", "1", "2"].includes(event.key) && !(event.key === "Escape" && inside)) return;
      if (dockFor(target) !== dock.current) return;
      // Also tells the other docks that this key is spent: by the time they hear it, this one may be gone.
      event.preventDefault();
      if (event.key === "0" || event.key === "Escape") {
        onDecide("deny");
        return;
      }
      // Enforce post-mount arming delay on approve hotkeys so a coincident keypress never auto-approves.
      if (!isArmed()) return;
      if (event.key === "1") {
        // Destructive requests require explicit focus inside the dock (or button click) before "1" approves.
        if (critical && !inside) return;
        onDecide("once", onceId);
      } else if (event.key === "2" && branchOption) {
        onDecide("branch", branchOption.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkeys, branchOption, onceId, onDecide, critical, effectiveArmDelay]);

  const safeTitle = escapeHiddenText(request.title);
  const safeReason = reason ? escapeHiddenText(reason) : undefined;
  const safeBranch = escapeHiddenText(request.branch);
  const safeProject = escapeHiddenText(projectName);
  const safeTask = request.task ? escapeHiddenText(request.task) : undefined;
  const safeScope = escapeHiddenText(request.grant?.scopePattern ?? request.toolName);

  return (
    <div
      data-slot="ask-dock" ref={bothRefs} role="group" aria-label={safeTitle}
      className={cn("@container/ask flex w-full flex-col gap-3 rounded-lg border border-input/60 bg-card p-3 font-sans text-sm text-card-foreground", className)}
      {...rest}
    >
      <p role="alert" className="sr-only">{`Needs your answer: ${safeTitle}`}</p>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-2 font-medium text-foreground">
          <Lamp mode={critical ? "hollow" : "on"} tone={critical ? "stop" : "wait"} />
          <Truncate>{escapeHiddenText(approvalTitle(request))}</Truncate>
        </div>
        {ownWords ? null : (
          <span className={cn("shrink-0 text-xs leading-5 first-letter:uppercase", critical ? "font-medium text-stop-ink" : "text-muted-foreground")}>
            {critical ? "Destructive" : `${risk} risk`}
          </span>
        )}
      </div>

      {safeReason ? <p className="m-0 wrap-anywhere">{safeReason}</p> : null}
      {children ?? <ApprovalDetail request={request} />}

      <div className={cn("flex items-center gap-2 @max-md/ask:grid", branchOption ? "@max-md/ask:grid-cols-3" : "@max-md/ask:grid-cols-2")}>
        <Button size="dense" variant={critical ? "destructive" : "default"} aria-disabled={early} onClick={() => { if (isArmed()) onDecide("once", onceId); }}>
          {hotkeys && !critical ? <KeyHint value="1" /> : null}{labels?.once ?? once?.label ?? "Allow once"}
        </Button>
        {branchOption ? (
          <Button size="dense" variant="outline" aria-disabled={early} className="min-w-0 shrink" title={`Allow ${safeScope} on ${safeBranch}`} onClick={() => { if (isArmed()) onDecide("branch", branchOption.id); }}>
            {hotkeys ? <KeyHint value="2" /> : null}
            <span className="truncate @max-md/ask:hidden">{labels?.branch ?? `Allow on ${safeBranch}`}</span>
            <span className="@md/ask:hidden">{labels?.branch ?? "On branch"}</span>
          </Button>
        ) : null}
        <Button size="dense" variant="outline" onClick={() => onDecide("deny")}>
          {hotkeys ? <KeyHint value="0" /> : null}{labels?.deny ?? request.options.find((o) => o.kind === "deny")?.label ?? "Deny"}
        </Button>
        <Truncate className="min-w-0 flex-1 text-right text-xs text-muted-foreground @max-md/ask:order-first @max-md/ask:col-span-full @max-md/ask:text-left">
          {safeTask ?? (ownWords ? "" : [safeProject, safeBranch].filter(Boolean).join(" · "))}
        </Truncate>
      </div>
    </div>
  );
}
