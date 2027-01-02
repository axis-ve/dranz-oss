import { useState, type ReactNode } from "react";
import type { HandoffBrief, ProviderId, ProviderModelInfo, ProviderStatus } from "@dranz-oss/protocol";
import * as K from "../src/index.js";
import * as B from "../src/blocks/index.js";
import { APPROVALS } from "./fixtures-approvals.js";
import { BRANCHES, CONFLICT, FILE, HANDOFF, MEMORIES, REPORT, REPORT_FIRST, REPORT_TIED, SAVINGS, SWARM, SWARM_DONE, COUNCIL, TREE } from "./fixtures-parts.js";
import { MESSAGES } from "./fixtures-messages.js";

export interface Example {
  /** The component's name. One entry for each part of the kit, so nothing is left unchecked. */
  name: string;
  /** Opens over the page. The accessibility test opens it, and the page shows it on its own. */
  overlay?: boolean;
  node: ReactNode;
}

const nothing = () => {};
const { complianceReviewSample: review, incidentRoomSample: room, spendAndUsageSample: spend } = B;
const LONG = "A title that is much longer than the place it was given and has to end somewhere sensible";
const PATH = "packages/server/src/features/authentication/providers/session-token-refresh.ts";

function provider(id: ProviderId, models: ProviderModelInfo[], more: Partial<ProviderStatus> = {}): ProviderStatus {
  const billingKind = id === "venice" ? "api_metered" : id === "ollama" ? "local_free" : "subscription";
  return {
    id,
    label: id,
    available: true,
    billingKind,
    capabilities: { streaming: true, vision: true, tools: true, mcp: false, sessions: false, maxContextTokens: 1, billingKind },
    models,
    ...more,
  };
}
const MODELS: ProviderModelInfo[] = [
  { id: "alpha-3", label: "Alpha 3", isDefault: true, description: "For most work", efforts: [{ id: "low", label: "Low" }, { id: "high", label: "High", description: "Thinks for longer" }], defaultEffort: "low" },
  { id: "alpha-2", label: "Alpha 2 with a name nobody could call short", description: "Quick answers" },
  { id: "alpha-1", label: "Alpha 1", older: true },
];
export const PROVIDERS = [
  provider("claude", MODELS),
  provider("codex", [], { modelsError: "The session expired. Sign in again." }),
  provider("venice", MODELS, { available: false }),
  provider("ollama", []),
];
const NAMED: K.DelegatePreset[] = [
  { mention: "@claude", provider: "claude", model: "alpha-3", label: "Claude", modelLabel: "Alpha 3" },
  { mention: "@codex", provider: "codex", model: "beta-2", label: "Codex", modelLabel: "Beta 2 with a name nobody could call short" },
  { mention: "@grok", provider: "grok", model: "", label: "Grok Build", unavailable: "Not signed in" },
];
const FILES = [PATH, "packages/server/package.json", "src/cart.ts", "src/receipt.ts", "README.md", "package.json"];
const CHANGES = [{ path: PATH, status: "M" }, { path: "src/receipt.ts", status: "??" }];
const BRIEF: HandoffBrief = {
  goal: "Order 1042 was charged $11.34 but it should be $11.35. Find out why and fix it.", rules: ["Keep prices in whole cents"], openWork: ["The receipt still rounds each line"],
  decisions: ["Round once, after the discount"], testResults: [{ command: "npm test", exitCode: 1, status: "failed", summary: "2 of 14 failed", excerpt: "", at: "2026-12-20T10:00:00.000Z" }],
};
const ROUTE = { provider: "claude" as const, model: "alpha-3", effort: "high" };

function Hold<T>({ initial, children }: { initial: T; children: (value: T, set: (value: T) => void) => ReactNode }) {
  const [value, set] = useState(initial);
  return children(value, set);
}

/** The companion at the width it has at the foot of the rail. */
const Bird = (props: Omit<K.CompanionProps, "label" | "readings">) => (
  <K.Companion label="Cloaky" className="w-48" readings={[{ label: "Venice spent", short: "Cost", value: "$0.42" }, { label: "Saved, about", short: "Saved", value: "$1.10" }]} {...props} />
);

const PAGES: K.NavItemDef[] = [
  { id: "talk", label: "Talk", sign: "talk" },
  { id: "files", label: "Files", sign: "file", count: 12 },
  { id: "asks", label: "Approvals", sign: "security", count: 2, tone: "wait" },
];

export function Shell(props: Partial<K.AppShellProps>) {
  const [page, setPage] = useState("talk");
  return (
    <K.AppShell
      className="h-120"
      brand={<K.AppShellBrand icon={<K.Mark size={16} label="" />}>Workshop</K.AppShellBrand>}
      items={PAGES}
      value={page}
      onValueChange={setPage}
      topCenter={<K.ThreadSwitcher items={THREADS} value="t1" onValueChange={nothing} />}
      panelToggle={{ label: "Workbench", open: false, onOpenChange: nothing }}
      ground={<K.LivingGround mood="busy" className="absolute" />}
      theme="night"
      onThemeChange={nothing}
      onOpenPalette={nothing}
      onNewThread={nothing}
      hoodState="ready"
      hoodTitle="Ready"
      hoodSub="2 of 4 connected"
      {...props}
    >
      <p className="m-0 p-4 text-sm">{page}</p>
    </K.AppShell>
  );
}

const THREADS: K.ThreadListItem[] = [
  { id: "t1", title: LONG, stateLabel: "Working", lampMode: "busy" },
  { id: "t2", title: "Fix the login test", stateLabel: "Waits for you", lampMode: "on", tone: "wait" },
  { id: "t3", title: "Fix the login test", stateLabel: "Done", lampMode: "off" },
];

const COMMANDS: K.CommandItemDef[] = [
  { id: "new", group: "Threads", label: "New thread", sign: "plus", hint: "⌘N", onSelect: nothing },
  { id: "long", group: "Threads", label: LONG, hint: "Two days ago", onSelect: nothing },
  { id: "settings", group: "App", label: "Settings", sign: "settings", onSelect: nothing },
];

/** Every part of the kit in the states that tend to go wrong. The page shows it and the tests check it. */
export const CATALOG: Example[] = [
  {
    name: "Button",
    node: (
      <div className="flex flex-wrap items-center gap-2">
        <K.Button>Save</K.Button>
        <K.Button size="lg">Primary CTA</K.Button>
        <K.Button variant="outline" sign="copy">Copy</K.Button>
        <K.Button variant="secondary">Later</K.Button>
        <K.Button variant="ghost">Cancel</K.Button>
        <K.Button variant="destructive">Delete</K.Button>
        <K.Button disabled>Not now</K.Button>
        <K.Button sign="again" signLive>Checking</K.Button>
        <K.Button iconOnly sign="close" aria-label="Close" />
        <K.Button asChild variant="outline"><a href="#top">A link</a></K.Button>
      </div>
    ),
  },
  { name: "CopyButton", node: <div><K.CopyButton value="hello" label="Copy greeting" /></div> },
  {
    name: "Badge",
    node: (
      <div className="flex flex-wrap gap-2">
        {(["default", "secondary", "outline", "ok", "wait", "destructive"] as const).map((variant) => (
          <K.Badge key={variant} variant={variant}>{variant}</K.Badge>
        ))}
      </div>
    ),
  },
  {
    name: "Card",
    node: (
      <K.Card>
        <K.CardHeader>
          <K.CardTitle>{LONG}</K.CardTitle>
          <K.CardDescription>What the card is about, in a sentence.</K.CardDescription>
        </K.CardHeader>
        <K.CardContent>The content.</K.CardContent>
        <K.CardFooter><K.Button>Open</K.Button></K.CardFooter>
      </K.Card>
    ),
  },
  {
    name: "Field",
    node: (
      <div className="grid gap-4 sm:grid-cols-2">
        <K.Field label="Name" hint="Shown to your team."><K.Input defaultValue="Workshop" /></K.Field>
        <K.Field label="Address" error="This address does not answer. Check the port."><K.Input defaultValue="http://localhost:1" /></K.Field>
        <K.Field label="Region"><K.SelectMenu className="w-full" items={[{ value: "a", label: "Here" }, { value: "b", label: LONG }]} defaultValue="b" /></K.Field>
        <K.Field label="Notes"><K.Textarea placeholder="Anything to add?" /></K.Field>
        <K.Field label="Locked"><K.Input disabled defaultValue="You can not change this" /></K.Field>
        <K.FormError>Could not save. The disk is full.</K.FormError>
        <K.FormActions><K.Button>Save</K.Button><K.Button variant="ghost">Cancel</K.Button></K.FormActions>
      </div>
    ),
  },
  { name: "Input", node: <K.Input aria-label="Find" placeholder="Find a file" type="search" /> },
  {
    name: "SelectMenu",
    node: (
      <div className="flex flex-wrap gap-2">
        <K.SelectMenu aria-label="Sort" prefix="Sort" defaultValue="new" items={[{ value: "new", label: "Newest", sublabel: "By last change" }, { value: "old", label: "Oldest" }]} />
        <K.SelectMenu aria-label="Nothing yet" items={[]} placeholder="Nothing yet" />
        <K.SelectMenu aria-label="Off" disabled defaultValue="x" items={[{ value: "x", label: "Disabled" }]} />
      </div>
    ),
  },
  { name: "SelectMenu, open", overlay: true, node: <K.SelectMenu defaultOpen aria-label="Sort" defaultValue="new" items={[{ value: "new", label: "Newest", sublabel: "By last change" }, { value: "old", label: LONG }, { value: "no", label: "Not here", disabled: true }]} /> },
  { name: "Thinking", node: <div className="flex w-full flex-col gap-4"><K.Thinking running name="live" text={"**Checking how receipts round**\n\nEach line rounds by itself, so three books at 15% off print 11.34 while the cart says 11.35."} /><K.Thinking name="done" ms={12_400} text={"**Comparing the two totals**\n\nThe cart rounds once."} /><K.Thinking running name="quiet" /></div> },
  { name: "Resizable", node: (
    <K.ResizablePanelGroup className="h-60! border border-border">
      <K.ResizablePanel id="files" defaultSize={160} minSize={120} maxSize={280} collapsible collapsedSize={40} groupResizeBehavior="preserve-pixel-size" className="p-3">Files</K.ResizablePanel>
      <K.ResizableHandle />
      <K.ResizablePanel id="work" minSize={160}>
        <K.ResizablePanelGroup orientation="vertical">
          <K.ResizablePanel id="page" defaultSize="60%" minSize="30%" className="p-3">{LONG}</K.ResizablePanel>
          <K.ResizableHandle grip />
          <K.ResizablePanel id="shell" minSize="20%" className="p-3">Terminal</K.ResizablePanel>
        </K.ResizablePanelGroup>
      </K.ResizablePanel>
    </K.ResizablePanelGroup>
  ) },
  { name: "Picks", node: <K.Picks aria-label="Range" defaultValue="week" items={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }]} /> },
  { name: "Switch", node: <div className="flex flex-wrap gap-4"><K.Switch label="Send updates" defaultChecked /><K.Switch label="Off" /><K.Switch label="Locked" disabled /></div> },
  {
    name: "Dialog",
    overlay: true,
    node: (
      <K.Dialog defaultOpen title="Rename the thread" description="The old name is not kept." trigger={<K.Button>Rename</K.Button>}>
        <K.Field label="Name"><K.Input defaultValue={LONG} /></K.Field>
      </K.Dialog>
    ),
  },
  { name: "ConfirmDialog", overlay: true, node: <K.ConfirmDialog defaultOpen destructive title="Delete this branch?" description="Its 3 commits are only here. This cannot be undone." confirmLabel="Delete branch" onConfirm={() => Promise.reject(new Error("The branch is protected."))} /> },
  { name: "CommandPalette", overlay: true, node: <K.CommandPalette defaultOpen items={COMMANDS} /> },
  {
    name: "Notice",
    node: (
      <div className="flex flex-col gap-2">
        <K.Notice>Your settings are kept on this computer.</K.Notice>
        <K.Notice tone="wait" action={<K.Button size="dense" variant="outline">Sign in</K.Button>}>The session ran out. Sign in to go on with this thread.</K.Notice>
        <K.Notice tone="stop" onDismiss={nothing}>Could not reach the server at http://localhost:4000/a/rather/long/address/that/does/not/break.</K.Notice>
        <K.EmptyState title="No threads yet" actions={<K.Button size="lg">New thread</K.Button>}>Start one to see it here.</K.EmptyState>
      </div>
    ),
  },
  {
    name: "SettingsShell",
    node: (
      <Hold initial="general">
        {(value, set) => (
          <K.SettingsShell header={<div className="flex items-start justify-between gap-3"><div><h2 className="m-0 text-xl">Settings</h2><p className="m-0 text-sm text-muted-foreground">Kept on this computer.</p></div><K.Button variant="outline" size="dense">Export</K.Button></div>} value={value} onValueChange={set} items={[{ id: "general", label: "General" }, { id: "models", label: "Models", count: 4 }, { id: "notes", label: "Notes and what models remember" }]} query="" onQueryChange={nothing}>
            <K.SettingsGroup title="Look" description="Only on this device." action={<K.Button size="dense" variant="ghost">Reset</K.Button>}>
              <K.SettingsRow title="Theme" description="Follows the system unless you choose one." htmlFor="theme" control={<K.SelectMenu id="theme" aria-label="Theme" defaultValue="night" items={[{ value: "night", label: "Night" }, { value: "paper", label: "Paper" }]} />} />
              <K.SettingsRow title="Local server" description={LONG} status={<K.LampStatus mode="on" tone="ok">Running</K.LampStatus>} details="Port 11434" control={<K.Button size="dense" variant="outline">Stop</K.Button>} />
            </K.SettingsGroup>
          </K.SettingsShell>
        )}
      </Hold>
    ),
  },
  {
    name: "SettingsShell, rail",
    node: (
      <K.SettingsShell layout="rail" value="a" onValueChange={nothing} items={[{ id: "a", label: "General" }, { id: "b", label: "Models" }]}>
        <K.SettingsGroup title="Empty"><K.EmptyState>Nothing to set here.</K.EmptyState></K.SettingsGroup>
      </K.SettingsShell>
    ),
  },
  { name: "Lamp", node: <div className="flex flex-wrap gap-4">{(["on", "off", "busy", "hollow", "todo"] as const).map((mode) => <K.LampStatus key={mode} mode={mode} tone={mode === "hollow" ? "stop" : mode === "on" ? "ok" : undefined}>{mode}</K.LampStatus>)}</div> },
  { name: "Meter", node: <div className="flex max-w-sm flex-col gap-3"><K.Meter label="This month" valueText="$4.20 of $10" ratio={0.42} /><K.Meter label="Today" valueText="$9.80 of $10" ratio={0.98} tone="wait" /><K.Meter label="Nothing yet" valueText="0" ratio={0} /></div> },
  { name: "FactList", node: <div className="w-80"><K.FactList items={[{ label: "Models", value: LONG }, { label: "Program", value: PATH }, { label: "Key", value: "sk-1…9xQ", action: <K.Button variant="outline" size="dense">Change</K.Button> }]} /></div> },
  { name: "Figure", node: <K.Figure value="42" /> },
  { name: "Sign", node: <div className="flex flex-wrap gap-3">{Object.keys(K.SIGNS).map((name) => <K.Sign key={name} name={name as K.SignName} />)}</div> },
  { name: "ProviderIcon", node: <div className="flex gap-3">{(["claude", "codex", "agy", "venice", "ollama", "lmstudio"] as const).map((id) => <K.ProviderIcon key={id} provider={id} size={20} decorative={false} />)}</div> },
  { name: "Mark", node: <div className="flex items-center gap-3"><K.Mark size={24} /><K.Mark size={16} label="" /></div> },
  { name: "DranzMark", node: <K.DranzMark size={24} /> },
  { name: "LivingGround", node: <div className="relative h-24"><K.LivingGround mood="busy" pulseKey={1} className="absolute" /></div> },
  { name: "AgentCount", node: <div className="flex items-center gap-3 text-sm"><Hold initial={3}>{(agents, set) => <K.AgentCount value={agents} onValueChange={set} />}</Hold><K.AgentCount size="default" value={K.MOST_AGENTS} onValueChange={nothing} /></div> },
  { name: "Eyes", node: <div className="flex gap-4"><K.Eyes state="ready" /><K.Eyes state="thinking" live /><K.Eyes state="failed" /></div> },
  { name: "CompanionPortrait", node: <div className="size-36"><K.CompanionPortrait state="thinking" /></div> },
  {
    name: "Companion",
    node: (
      <div className="flex flex-wrap items-end gap-4">
        <Bird state="thinking" title="Thinking" provider="claude" />
        <Bird state="approval" title="Needs you" note="run_shell asks first" provider="codex" />
        <Bird state="running" title="Running tests" provider="agy" defaultOpen={false} />
        <Bird state="done" title="Done" note="Earned an A" provider="claude" defaultOpen={false} />
      </div>
    ),
  },
  {
    name: "CompanionUsage",
    node: (
      <div className="w-80 rounded-lg border border-border bg-popover">
        <K.CompanionUsage
          models={[{ provider: "claude", label: "Claude Sonnet", tokens: 1_240_000, cost: "In plan" }, { provider: "venice", label: "DeepSeek", tokens: 86_000, cost: "$0.42" }, { provider: "ollama", label: "Local model", tokens: 12_400, cost: "Free" }]}
          plans={[{ provider: "claude", windows: [{ minutes: 300, usedPercent: 41 }, { minutes: 10_080, usedPercent: 86 }] }]}
          balances={[{ provider: "venice", balance: { canSpend: true, parts: [{ label: "Balance", left: 12.5 }, { label: "DIEM", unit: "DIEM", left: 90.5, of: 100, refillsAt: "2027-01-01T00:00:00Z" }], keyExpiresAt: "2027-06-01T00:00:00Z" } }]}
        />
      </div>
    ),
  },
  {
    name: "AccountPanel",
    node: (
      <div className="flex max-w-2xl flex-col gap-4">
        <K.AccountPanel monthUsd={0.21} balance={{ canSpend: true, parts: [{ label: "Balance", left: 0.79 }], keyExpiresAt: "2027-01-30T00:00:00Z" }} />
        <K.AccountPanel monthUsd={7.5} aria-label="Account with credits" balance={{ canSpend: true, parts: [{ label: "Balance", left: 42.5 }, { label: "DIEM", unit: "DIEM", left: 8.4, of: 10 }, { label: "Included credits", left: 10 }], keyExpiresAt: null }} />
        <K.AccountPanel aria-label="Account that is used up" balance={{ canSpend: false, parts: [{ label: "Balance", left: 0 }] }} />
      </div>
    ),
  },
  { name: "CompanionPager", node: <div className="flex max-w-60 flex-col gap-2" data-theme="night"><K.CompanionPager lines={["Reading a rather long_file_name.ts"]} state="reading" hood hues={K.glassHues("agy")} /><K.CompanionPager lines={["Failed"]} state="failed" /></div> },
  { name: "ReportCard", node: <div className="flex max-w-2xl flex-col gap-4"><K.ReportCard report={REPORT} detailed onShowAll={nothing} /><K.ReportCard report={REPORT_FIRST} aria-label="Report card, first runs" /><K.ReportCard report={REPORT_TIED} aria-label="Report card, tied" /><K.ReportCard report={{ models: [], runsToGrade: 10, tied: false }} aria-label="Report card, empty" /></div> },
  { name: "ReportCardBar", node: <K.ReportCardBar report={REPORT} onShowAll={nothing} /> },
  { name: "ReportCardCells", node: <div className="flex w-fit flex-col gap-2">{(["claude", "codex", "venice", "agy", "ollama"] as const).map((id, i) => <K.ReportCardCells key={id} provider={id} lit={10 - i} dim={id === "venice"} />)}</div> },
  { name: "ReportCardGrade", node: <div className="flex flex-wrap items-center gap-3">{(["A", "B", "C", "D"] as const).map((grade) => <K.ReportCardGrade key={grade} grade={grade} size="large" />)}<K.ReportCardGrade grade="A" /></div> },
  { name: "Text", node: <div className="flex max-w-60 flex-col gap-1 text-sm"><K.Truncate>{LONG}</K.Truncate><K.PathText path={PATH} /><K.Facts items={["62 runs", "96% kept", "usually 38 s", "2 stopped by you"]} /></div> },
  { name: "FileBrowser", node: (
    <div className="grid max-w-3xl gap-6 sm:grid-cols-2">
      <K.FileBrowser files={FILES} changes={CHANGES} more />
      <K.FileBrowser files={FILES} changes={CHANGES} value={{ path: PATH }} text={"export const answer = 42; // the only one\n"} onShowChanges={nothing} onMention={nothing} />
      <K.FileBrowser files={FILES} value={{ path: "README.md" }} text={"# Bookshop\n\nRun it with `npm test`."} onMention={nothing} />
      <div className="flex flex-col gap-6"><K.FileBrowser failed onRetry={nothing} /><K.FileBrowser files={[]} /><K.FileBrowser value={{ path: "data.bin" }} error="This file is not text." /></div>
    </div>
  ) },
  { name: "CommandLine", node: <div className="flex flex-col gap-2"><K.CommandLine command={`pnpm --dir packages/ui exec vitest run ${PATH}`} /><K.CommandLine wrap command={`pnpm --dir packages/ui exec vitest run ${PATH}`} /></div> },
  { name: "ShellWindow", node: <K.ShellWindow items={["pnpm install", `cat ${PATH}`]} /> },
  { name: "CodeBlock", node: <K.CodeBlock language="ts" code={'export const answer = 42; // the only one\nconst path = "' + PATH + '";'} /> },
  { name: "Markdown", node: <K.Markdown content={"## A heading\n\nWords with `code`, a [link](https://example.com) and **weight**.\n\n- one\n- two\n\n| Name | Value |\n| --- | --- |\n| a | 1 |\n\n```bash\npnpm test\n```"} /> },
  { name: "DiffView", node: <K.DiffView title={PATH} diffText={"@@ -1,3 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n const c = 4;"} /> },
  { name: "AgentStep", node: <K.AgentStepList items={[{ id: "1", name: "Bash", status: "completed", detail: "pnpm test", output: "12 passed" }, { id: "2", name: "read_file", status: "running", detail: PATH }, { id: "3", name: "Edit", status: "failed", detail: "src/a.ts", output: "The text was not found." }, { id: "4", name: "Write", status: "refused", detail: "src/b.ts" }]} /> },
  { name: "Message", node: <div>{MESSAGES.slice(0, 4).map((message) => <K.Message key={message.id} message={message} />)}</div> },
  { name: "MessageList", node: <div className="h-80"><K.MessageList items={MESSAGES} /></div> },
  { name: "AskDock", node: <div className="flex flex-col gap-4">{APPROVALS.slice(0, 3).map((request) => <K.AskDock key={request.id} request={request} hotkeys={false} onDecide={nothing} />)}</div> },
  { name: "AgentStepDelegated", node: <div className="flex w-full min-w-0 flex-col gap-2"><K.AgentStepDelegated provider="codex" model="alpha-3" goal={LONG} status="running" /><K.AgentStepDelegated provider="claude" model="alpha-3" goal="Check the patch" status="completed" summary="It is **fine**." decisionCount={1} artifactCount={2} defaultOpen /><K.AgentStepDelegated provider="claude" model="alpha-3" goal="Push" status="failed" error="The remote said no." /><K.AgentStepDelegated provider="claude" model="alpha-3" goal="Fix the failing test" status="refused" refusedBy="person" summary="I could not edit `app.ts`." defaultOpen /><K.AgentStepDelegated provider="claude" model="alpha-3" goal="Look for other callers" status="stopped" /></div> },
  { name: "HandoffRule", node: <div className="flex flex-col gap-4"><K.HandoffRule packet={HANDOFF} targetModelLabel="Alpha 3" /><K.HandoffRule packet={HANDOFF} defaultOpen /></div> },
  { name: "HandoffDialog", overlay: true, node: <K.HandoffDialog open from="ollama" providers={PROVIDERS} brief={BRIEF} tokens={1_210} setAside={2} redacted gets="the conversation so far, 2 active decisions and 1 file" onSubmit={nothing} onOpenSettings={nothing} /> },
  { name: "HandoffDialog, nobody ready", overlay: true, node: <K.HandoffDialog open from="claude" providers={[PROVIDERS[3]!]} onSubmit={nothing} onOpenSettings={nothing} /> },
  { name: "CheckpointBar", node: <K.CheckpointBar branch="feature/a-branch-with-a-long-name" statusLabel="3 files changed" hasChanges extraActions={<K.Button variant="ghost" size="dense" iconOnly sign="again" aria-label="Refresh" title="Refresh" />} items={[{ id: "a", label: "Before the refactor", sublabel: "2 minutes ago" }, { id: "b", label: "Start" }]} onRevert={nothing} onDiffOpenChange={nothing} onCommit={nothing} onPush={nothing} onCreatePr={nothing} /> },
  { name: "PresetCard", node: <K.PresetGrid><K.PresetCard title="Files" description="Reads and writes files in one folder." statusLabel="Connected" statusTone="ok" meta="Official" commandPreview="npx server-files ." tags={["local"]} defaultOpen onPrimaryAction={nothing}><K.Field label="Folder"><K.Input defaultValue="~/code" /></K.Field></K.PresetCard><K.PresetCard title={LONG} description="Nothing to set." onPrimaryAction={nothing} /></K.PresetGrid> },
  { name: "FlightCheck", node: <K.FlightCheck title="Before you start" items={[{ id: "a", label: "Git", status: "ok", version: "2.50" }, { id: "b", label: "A signed-in provider", status: "missing", detail: "None is connected yet.", command: "claude login" }, { id: "c", label: "Sandbox", status: "warn", detail: LONG, actionLabel: "Set up", onAction: nothing }]} headerAction={<K.Button size="dense" variant="outline">Check again</K.Button>} /> },
  { name: "MayWindow", node: <K.MayWindow items={[{ label: "Read files in the project", rule: "Runs", free: true }, { label: "Change files", rule: "Asks first", free: false }]} /> },
  { name: "StatusHud", node: <K.StatusHud items={[{ id: "a", label: "Branch", value: "main", summary: "Two files changed.", facts: [["Ahead", "1"]] }, { id: "b", label: "Context", value: "42%", ratio: 0.42, summary: "Room for about 80 more turns." }, { id: "c", label: "Cost", value: "$0.02", summary: "Since the start of the thread.", alignEnd: true }]} /> },
  { name: "ContextSavingsStrip", node: <K.ContextSavingsStrip telemetry={SAVINGS} /> },
  { name: "Memory", node: <Hold initial={false}>{(checking, set) => <K.Memory defaultFilter="all" items={MEMORIES} conflicts={[CONFLICT]} staleById={{ stale: { state: "stale", changedFiles: [PATH], missingFiles: ["src/old.ts"] } }} onApprove={nothing} onBlock={nothing} onRemove={nothing} onRelease={nothing} onResolveConflict={nothing} onLoadHistory={nothing} checking={checking} onCheck={() => set(true)} />}</Hold> },
  { name: "Memory, empty", node: <K.Memory items={[]} /> },
  { name: "ComposerMic", node: <K.Composer defaultValue="Press the microphone and talk" onTranscribe={async () => "what you said"} onSubmit={nothing} /> },
  { name: "Composer", node: <div className="flex flex-col gap-4"><K.Composer onSubmit={nothing} /><K.Composer busy sendWhileBusy onStop={nothing} defaultValue="And the receipt" queued={[{ id: "1", text: LONG, files: 2 }, { id: "2", text: "Then run the tests" }]} onEditQueued={nothing} onRemoveQueued={nothing} onSubmit={nothing} /><K.Composer swarmWorkers={3} onSwarmWorkersChange={nothing} onToggleSwarm={nothing} onSubmit={nothing} /><K.Composer disabled defaultValue="Can not be sent now" onSubmit={nothing} /><K.Composer busy onStop={nothing} defaultValue="Next question" onAttachFiles={nothing} onSubmit={nothing} /></div> },
  {
    name: "Composer",
    node: (
      <Hold<K.ModelRoute> initial={ROUTE}>
        {(route, set) => (
          <K.Composer
            onSubmit={nothing}
            onAttachFiles={nothing}
            providers={PROVIDERS}
            activeProvider={route.provider}
            activeModel={route.model}
            permissionMode="ask"
            onPermissionModeChange={nothing}
            artifacts={[FILE]}
            onRemoveArtifact={nothing}
            slashCommands={[{ command: "/new", label: "New", description: "Start a new thread", sign: "plus", onRun: nothing }]}
            modelSlot={<K.ModelPicker providers={PROVIDERS} value={route} onValueChange={set} onOpenSettings={nothing} onRefresh={nothing} />}
            refinedPreview={{ refined: "Fix the login test.\n\nDone when it passes three times.", summary: "Names the test and when it is done.", suggestedWorkers: 2 }}
            onRefinePrompt={nothing}
            onAcceptRefined={nothing}
            onLaunchRefinedSwarm={nothing}
            onDismissRefined={nothing}
            onToggleSwarm={nothing}
          />
        )}
      </Hold>
    ),
  },
  {
    name: "Composer, with names",
    node: (
      <div className="flex flex-col gap-4">
        <K.Composer councils defaultValue="@claude @codex @grok is the cache worth it" delegatePresets={NAMED} onSubmit={nothing} />
        <K.Composer councils defaultValue="@claude @grok is the cache worth it" delegatePresets={NAMED} onSubmit={nothing} />
        <K.Composer defaultValue="@codex check the patch" delegatePresets={NAMED} onSubmit={nothing} />
      </div>
    ),
  },
  { name: "ModelPicker", overlay: true, node: <K.ModelPicker defaultOpen side="bottom" providers={PROVIDERS} value={ROUTE} onValueChange={nothing} onRefresh={nothing} onOpenSettings={nothing} onOpenHandoff={nothing} /> },
  { name: "ModelPickerList", node: <div className="w-full max-w-md overflow-clip rounded-lg border border-border"><K.ModelPickerList providers={PROVIDERS.slice(0, 1)} value={ROUTE} onValueChange={nothing} /></div> },
  { name: "ModelPickerProviders", node: <div className="flex h-60"><K.ModelPickerProviders items={PROVIDERS} value="claude" inUse="claude" onValueChange={nothing} /></div> },
  { name: "ModelPickerHelp", node: <K.ModelPickerHelp providers={[{ ...PROVIDERS[0]!, id: "ollama", label: "Ollama", available: false, models: [] }]} value={{ provider: "ollama" }} onRefresh={nothing} /> },
  { name: "ModelPickerEffort", node: <K.ModelPickerEffort model={MODELS[0]!} value="high" onValueChange={nothing} /> },
  { name: "ThreadRail", node: <div className="w-52"><K.ThreadRail value="a" onValueChange={nothing} items={[
    { id: "b", title: LONG, stateLabel: "Needs you", place: "bookshop", lampMode: "on", tone: "wait" },
    { id: "c", title: "Import", stateLabel: "Failed", place: "a-project-with-a-rather-long-name", lampMode: "hollow", tone: "stop" },
    { id: "d", title: "Docs", stateLabel: "Done", place: "bookshop", lampMode: "on", tone: "ok" },
    { id: "e", title: "Tests", stateLabel: "Working", lampMode: "busy" },
    { id: "a", title: "Prices", stateLabel: "Claude", provider: "claude" },
  ]} /></div> },
  {
    name: "ThreadInbox",
    node: (
      <div className="flex flex-col gap-6">
        <div className="w-52">
          <K.ThreadInbox
            value="b"
            onValueChange={nothing}
            onSettle={nothing}
            onReopen={nothing}
            onTogglePin={nothing}
            onMarkUnread={nothing}
            onSettleAll={nothing}
            defaultSettledOpen
            items={[
              { id: "b", title: LONG, stateLabel: "Needs you", place: "bookshop", lampMode: "on", tone: "wait" },
              { id: "e", title: "Tests", stateLabel: "Working", place: "api", lampMode: "busy" },
              { id: "p", title: "Release checklist", stateLabel: "Claude", place: "bookshop", provider: "claude", pinned: true },
              { id: "d", title: "Docs", stateLabel: "Done", place: "bookshop", lampMode: "on", tone: "ok" },
              { id: "s1", title: "Old migration", stateLabel: "Claude", place: "api", provider: "claude", settled: true },
            ]}
          />
        </div>
        <div className="w-52">
          <K.ThreadInbox
            value={null}
            onValueChange={nothing}
            items={[{ id: "s2", title: "Finished yesterday", stateLabel: "Codex", provider: "codex", settled: true }]}
          />
        </div>
      </div>
    ),
  },
  { name: "ThreadSwitcher", overlay: true, node: <K.ThreadSwitcher defaultOpen items={THREADS} value="t1" onValueChange={nothing} onNewThread={nothing} newThreadKeys="⌘N" onRename={nothing} onDelete={nothing} /> },
  { name: "Card", node: <K.Card title={LONG} note="3 of 12" actions={<K.Button variant="ghost" size="dense">Add</K.Button>}><p className="m-0 px-4 py-3">What the panel holds.</p></K.Card> },
  { name: "AccessMatrix", node: <Hold initial={review.access}>{(access, set) => <K.AccessMatrix roles={review.roles} permissions={review.permissions} value={access} saved={review.access} onValueChange={set} onSave={nothing} onUndo={() => set(review.access)} />}</Hold> },
  { name: "PolicyTable", node: <div className="flex flex-col gap-4"><Hold<K.PolicyTestResult | undefined> initial={undefined}>{(result, set) => <K.PolicyTable rules={review.rules} testResult={result} onTest={(command) => set(B.samplePolicyTest(command))} canRevoke={() => true} onRevoke={nothing} />}</Hold><K.PolicyTable rules={[]} /></div> },
  { name: "AuditLog", node: <div className="flex flex-col gap-4"><K.AuditLog entries={review.entries} chain={{ state: "broken", brokenAt: review.entries[1]!.id }} defaultOpenId={review.entries[0]!.id} timeZone="UTC" maxHeight={240} /><K.AuditLog entries={[]} chain={{ state: "unchecked" }} onCheckChain={nothing} maxHeight={80} /></div> },
  { name: "DataBoundary", node: <K.DataBoundary {...review.boundary} /> },
  { name: "EvidenceExport", overlay: true, node: <K.EvidenceExport open onOpenChange={nothing} {...review.evidence} status={{ state: "failed", reason: "The disk is full." }} /> },
  { name: "ApprovalChain", node: <K.ApprovalChain {...room.approval!} onDecide={nothing} timeZone="UTC" now={room.now} /> },
  { name: "ConnectionList", node: <div className="flex flex-col gap-4"><K.ConnectionList connections={room.connections!} onAction={nothing} onDisconnect={nothing} now={room.now} /><K.ConnectionList connections={[]} /></div> },
  { name: "IncidentTimeline", node: <div className="flex flex-col gap-4"><K.IncidentTimeline events={room.timeline} timeZone="UTC" /><K.IncidentTimeline events={[]} /></div> },
  { name: "RunQueue", node: <div className="flex flex-col gap-4"><K.RunQueue runs={room.runs} slots={room.slots} onRunNext={nothing} onCancel={nothing} onOpen={nothing} now={room.now} /><K.RunQueue runs={[]} /></div> },
  { name: "SpendPanel", node: <div className="flex flex-col gap-4"><K.SpendPanel groups={spend.groups} capUsd={spend.capUsd} period="April" onSelectRow={nothing} /><K.SpendPanel period="May" groups={[{ id: "a", label: "Provider", rows: [] }]} /></div> },
  { name: "SpendByDay", node: <K.SpendByDay days={spend.days} /> },
  { name: "ActivityTrace", node: <K.ActivityTrace activity={SWARM.tasks[0]!.activity} activityMs={1_000} provider="claude" end="live" /> },
  { name: "Page", node: <div className="h-60 border border-border"><K.Page><K.PageHeader title="Work" description="Your threads and the folders they work in." /><K.Card><p className="m-0 px-3 py-3">{LONG}</p></K.Card><p className="m-0 h-60 text-sm text-muted-foreground">It goes on under this.</p></K.Page></div> },
  { name: "StartScreen", node: (
    <div className="flex flex-col gap-4">
      <K.PageScroll className="h-72 border border-border"><K.StartScreen title="What should we do in bookshop?" onPick={nothing} prompts={[{ id: "a", sign: "send", text: "Review my 2 uncommitted changes" }, { id: "b", sign: "talk", text: "@codex give my changes a second look, and say which of them could break what people have already saved" }, { id: "c", text: "Run the tests and explain any failures" }]} /></K.PageScroll>
      <K.PageScroll className="h-60 border border-border"><K.StartScreen title="Choose a folder to work in" description="Then ask any model to work on it, and pass the job on when you like."><div><K.Button size="lg" sign="folder">Add a folder</K.Button></div></K.StartScreen></K.PageScroll>
    </div>
  ) },
  { name: "PageHeader", node: <K.PageHeader title="Settings" description="Keys and settings are kept on this computer." actions={<K.Button variant="outline">Export</K.Button>} /> },
  { name: "MemoryBank", node: <Hold<string | null> initial={null}>{(id, set) => <K.MemoryBank items={MEMORIES} selectedId={id} onSelect={set} />}</Hold> },
  { name: "MemoryNote", node: <ul className="m-0 w-full p-0"><K.MemoryNote memory={{ ...MEMORIES[0]!, sourceThreadId: "t1" }} onApprove={nothing} onBlock={nothing} onRemove={nothing} onRelease={nothing} onOpenSource={nothing} /></ul> },
  { name: "MemoryConflict", node: <K.MemoryConflict conflict={CONFLICT} onResolve={nothing} /> },
  { name: "MessageAttachments", node: <K.MessageAttachments items={[{ id: "1", label: LONG, mimeType: "text/plain" }, { id: "2", label: "notes.txt" }]} onOpen={nothing} /> },
  {
    name: "Swarm",
    node: (
      <div className="flex w-full flex-col gap-4">
        <K.Swarm snapshot={SWARM} maxWorkers={4} onStop={nothing} onClose={nothing} now={Date.parse(SWARM.updatedAt)} />
        <K.Swarm snapshot={SWARM} maxWorkers={4} onStop={nothing} onClose={nothing} folded onFoldedChange={nothing} now={Date.parse(SWARM.updatedAt)} />
        <K.Swarm snapshot={{ ...SWARM, tasks: SWARM.tasks.filter((task) => task.state === "working" || task.state === "done") }} maxWorkers={4} onStop={nothing} onClose={nothing} folded onFoldedChange={nothing} now={Date.parse(SWARM.updatedAt)} />
        <K.Swarm snapshot={SWARM_DONE} maxWorkers={4} onClose={nothing} folded onFoldedChange={nothing} />
        <K.Swarm snapshot={SWARM_DONE} maxWorkers={4} onMaxWorkersChange={nothing} onStart={nothing} defaultOpenId="3" />
        <K.Swarm snapshot={{ ...SWARM, phase: "planning", tasks: [], tokens: 0, costUsd: 0, updatedAt: SWARM.startedAt }} maxWorkers={4} onStop={nothing} now={Date.parse(SWARM.startedAt) + 3_000} />
        <K.Swarm snapshot={null} maxWorkers={4} onMaxWorkersChange={nothing} onStart={nothing} />
        <K.Swarm snapshot={COUNCIL} maxWorkers={4} defaultFolded={false} defaultOpenId="claude" />
        <K.Swarm snapshot={{ ...COUNCIL, phase: "stopped", tasks: COUNCIL.tasks.map((task, i) => (i === 1 ? { ...task, state: "stopped", summary: undefined, reply: undefined } : task)) }} maxWorkers={4} defaultFolded onGoOn={nothing} />
      </div>
    ),
  },
  {
    name: "DelegationTree",
    node: (
      <div className="flex w-full flex-col gap-4">
        <K.DelegationTree root={TREE} onOpenAgent={nothing} now={Date.parse(TREE.startedAt!) + 56_000} />
        <K.DelegationTree root={TREE} defaultFolded={["server", "tests"]} now={Date.parse(TREE.startedAt!) + 56_000} />
        <K.DelegationTree root={K.treeFromSwarm(SWARM_DONE, { provider: "claude", model: "alpha-3" })} label="Swarm" />
      </div>
    ),
  },
  {
    name: "MergeStream",
    node: (
      <div className="flex w-full flex-col gap-4">
        <K.MergeStream branches={BRANCHES} onOpenBranch={nothing} onResolve={nothing} />
        <K.MergeStream branches={K.branchesFromSwarm(SWARM_DONE)} into="feature/router" />
        <K.MergeStream branches={[BRANCHES[0]!]} />
        <K.MergeStream branches={Array.from({ length: 9 }, (_, i) => ({ ...BRANCHES[i % 3]!, id: String(i), name: `${BRANCHES[i % 3]!.name} ${i + 1}`, state: i < 5 ? "merged" as const : "waiting" as const }))} />
        <K.MergeStream branches={[]} />
      </div>
    ),
  },
  { name: "Toaster", overlay: true, node: <><K.Toaster /><K.Button onClick={() => K.toast("Saved.", { action: { label: "Undo", onClick: nothing } })}>Show a message</K.Button></> },
  { name: "AppShell", node: <Shell /> },
];

/** The whole screens from `@dranz-oss/ui/blocks`, each on a page of its own. */
export const SCREENS: Example[] = [
  { name: "IncidentRoom", node: <B.IncidentRoom {...room} onNote={nothing} onDecide={nothing} onRunNext={nothing} onCancelRun={nothing} onConnectionAction={nothing} /> },
  { name: "ComplianceReview", node: <B.ComplianceReview {...review} onSaveAccess={nothing} onTest={nothing} onCheckChain={nothing} /> },
  { name: "SpendAndUsage", node: <B.SpendAndUsage {...spend} onDecide={nothing} onRunNext={nothing} onCancelRun={nothing} /> },
];
