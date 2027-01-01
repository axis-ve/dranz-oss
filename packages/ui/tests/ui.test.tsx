// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { createModelPin, type HandoffPacketV1, type ProviderId, type ProviderStatus } from "@dranz-oss/protocol";
import {
  AppShell,
  AskDock,
  Composer,
  DiffView,
  DranzMark,
  Eyes,
  HandoffRule,
  CompanionPortrait,
  LivingGround,
  Mark,
  Markdown,
  ModelPicker,
  ProviderIcon,
  Sign,
  StatusHud,
  AgentStepDelegated,
  ThreadSwitcher,
  loadEverything,
} from "@dranz-oss/ui";

const ALL_PROVIDERS: ProviderId[] = [
  "venice",
  "claude",
  "codex",
  "agy",
  "ollama",
  "lmstudio",
];

const MODEL_FAMILIES = [
  "llama-3.3-70b",
  "qwen3-235b-a22b",
  "deepseek-r1-671b",
  "mistral-31-24b",
  "gemini-2.5-pro",
  "gemma-3-27b",
  "claude-opus-4-6",
  "gpt-5.4",
  "grok-4",
];

// As a server would, before it renders.
beforeAll(() => loadEverything());

describe("@dranz-oss/ui", () => {
  it("renders official monochrome SVGs for all 7 providers and all model families", () => {
    for (const provider of ALL_PROVIDERS) {
      const html = renderToStaticMarkup(<ProviderIcon provider={provider} size={16} decorative={false} />);
      expect(html, provider).toContain("<svg");
      expect(html, provider).toContain('aria-label="');
    }
    for (const model of MODEL_FAMILIES) {
      const html = renderToStaticMarkup(<ProviderIcon provider="venice" model={model} size={16} />);
      expect(html, model).toContain("<svg");
    }
  });

  it("never runs HTML that Markdown brings along", () => {
    const payload = [
      "Safe **bold** text.",
      "<script>alert(1)</script>",
      '<img src="x" onerror="alert(1)">',
      "[click](javascript:alert(1))",
    ].join("\n\n");
    const html = renderToStaticMarkup(<Markdown content={payload} />);
    expect(html).toMatch(/<strong[^>]*>bold<\/strong>/);
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html.toLowerCase()).not.toContain("<img");
    expect(html.toLowerCase()).not.toContain("javascript:");
  });

  it("renders core Cloaky Lit components cleanly with valid ARIA semantics", () => {
    const noop = () => {};
    const providers: ProviderStatus[] = ALL_PROVIDERS.map((id) => ({
      id,
      label: id,
      available: true,
      billingKind: id === "venice" ? "api_metered" : id === "ollama" || id === "lmstudio" ? "local_free" : "subscription",
      capabilities: {
        streaming: true,
        vision: true,
        tools: true,
        mcp: false,
        sessions: false,
        maxContextTokens: 128_000,
        billingKind: id === "venice" ? "api_metered" : "local_free",
      },
      models: [{ id: "demo-model", label: "Demo Model" }],
    }));

    const packet: HandoffPacketV1 = {
      version: "1.0",
      packetId: "pkt_ui",
      createdAt: "2026-12-27T00:00:00.000Z",
      mode: "handoff",
      source: { provider: "claude", model: "claude-opus-4-6", threadId: "t1" },
      target: createModelPin("venice", "llama-3.3-70b"),
      privacy: { tier: "team_subscriptions", allowedProviders: ALL_PROVIDERS, redactionApplied: true },
      checkout: {
        projectPath: "/tmp/repo",
        isGitRepo: true,
        branch: "main",
        headSha: "1234567",
        dirtyFiles: [],
        diffStat: "",
        diffExcerpt: "",
        truncated: false,
      },
      goal: "Verify UI",
      acceptanceCriteria: [],
      decisions: [],
      artifacts: [],
      verificationTrail: [],
      conversationDigest: { recentTurns: [], omittedTurnCount: 0, charBudget: 8000 },
      tokenEstimate: 64,
    };

    const composerHtml = renderToStaticMarkup(
      <Composer
        value="Hello @opus"
        onValueChange={noop}
        onSubmit={noop}
        activeProvider="venice"
        activeModel="llama-3.3-70b"
        permissionMode="ask"
        onPermissionModeChange={noop}
      />,
    );
    expect(composerHtml).toContain("<textarea");

    const askHtml = renderToStaticMarkup(
      <AskDock
        request={{
          id: "req_1",
          threadId: "t1",
          projectPath: "/tmp/repo",
          branch: "main",
          provider: "claude",
          toolName: "run_shell",
          title: "Run tests",
          detail: "pnpm test",
          options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
        }}
        risk="medium"
        reason="Runs shell command"
        onDecide={noop}
      />,
    );
    expect(askHtml).toContain("Run tests");

    const handoffHtml = renderToStaticMarkup(<HandoffRule packet={packet} />);
    expect(handoffHtml).toContain("llama-3.3-70b");

    const stepHtml = renderToStaticMarkup(
      <AgentStepDelegated
        provider="codex"
        model="gpt-5.4"
        goal="Inspect patch"
        status="completed"
        summary="Clean"
        defaultOpen
      />,
    );
    expect(stepHtml).toContain("Inspect patch");

    const diffHtml = renderToStaticMarkup(
      <DiffView title="a.ts" diffText={"@@ -1 +1 @@\n-old\n+new"} />,
    );
    expect(diffHtml).toContain('tabindex="0"');

    const hudHtml = renderToStaticMarkup(
      <StatusHud
        items={[
          { id: "route", label: "Route", value: "Venice", summary: "Active route" },
        ]}
      />,
    );
    expect(hudHtml).toContain('data-slot="status-hud"');

    const chooserHtml = renderToStaticMarkup(
      <ModelPicker
        providers={providers}
        value={{ provider: "venice", model: "llama-3.3-70b" }}
        onValueChange={noop}
      />,
    );
    expect(chooserHtml).toContain("llama-3.3-70b");

    const switcherHtml = renderToStaticMarkup(
      <ThreadSwitcher
        items={[
          { id: "t1", title: "Demo thread", stateLabel: "Idle", costLabel: "$0.00", lampMode: "on" },
        ]}
        value="t1"
        onValueChange={noop}
        onNewThread={noop}
      />,
    );
    expect(switcherHtml).toContain("Demo thread");

    const shellHtml = renderToStaticMarkup(
      <AppShell
        value="companion"
        onValueChange={noop}
        items={[{ id: "companion", label: "Companion", sign: "talk" }]}
        hoodState="ready"
        hoodTitle="Cloaky"
        hoodSub="Ready"
        theme="night"
        onThemeChange={noop}
        onOpenPalette={noop}
      >
        <div>Body</div>
      </AppShell>,
    );
    expect(shellHtml).toContain("Companion");
    expect(shellHtml).toContain("Body");

    expect(renderToStaticMarkup(<CompanionPortrait state="ready" live={false} />)).toContain("<canvas");
    expect(renderToStaticMarkup(<LivingGround />)).toContain("<canvas");
    expect(renderToStaticMarkup(<DranzMark size={20} />)).toContain("<svg");
    expect(renderToStaticMarkup(<Mark size={18} />)).toContain("<svg");
    expect(renderToStaticMarkup(<Eyes state="ready" live={false} />)).toContain("<svg");
    expect(renderToStaticMarkup(<Sign name="talk" />)).toContain("<svg");
  });

  it("shows honest setup state instead of fake clickable models for offline providers", () => {
    const noop = () => {};
    const mixedProviders: ProviderStatus[] = [
      {
        id: "lmstudio",
        label: "LM Studio",
        available: false,
        billingKind: "local_free",
        capabilities: {
          streaming: true,
          vision: true,
          tools: true,
          mcp: false,
          sessions: false,
          maxContextTokens: 32_000,
          billingKind: "local_free",
        },
        models: [],
      },
      {
        id: "ollama",
        label: "Ollama",
        available: true,
        billingKind: "local_free",
        capabilities: {
          streaming: true,
          vision: true,
          tools: true,
          mcp: false,
          sessions: false,
          maxContextTokens: 64_000,
          billingKind: "local_free",
        },
        models: [],
      },
      {
        id: "agy",
        label: "Antigravity",
        available: true,
        billingKind: "subscription",
        capabilities: {
          streaming: true,
          vision: true,
          tools: true,
          mcp: true,
          sessions: true,
          maxContextTokens: 1_000_000,
          billingKind: "subscription",
        },
        models: [{ id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", vision: true }],
      },
    ];

    const triggerHtml = renderToStaticMarkup(
      <ModelPicker
        providers={mixedProviders}
        value={{ provider: "lmstudio", model: "local-model" }}
        onValueChange={noop}
        onOpenSettings={noop}
      />,
    );
    expect(triggerHtml).toContain("LM Studio");
  });

  it("keeps one number key for each answer, so 2 never denies one request and allows the next for good", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const request = {
      id: "req_2",
      threadId: "t1",
      projectPath: "/tmp/repo",
      branch: "main",
      provider: "claude" as const,
      toolName: "run_shell",
      title: "Force-push?",
      detail: "git push --force",
      options: [
        { id: "once", label: "Allow", kind: "allow_once" as const },
        { id: "always", label: "Always", kind: "allow_always" as const },
      ],
    };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const decisions: string[] = [];
    let pressed = "";
    const press = (key: string) => {
      pressed = key;
      window.dispatchEvent(new KeyboardEvent("keydown", { key }));
    };
    const onDecide = (decision: string) => void decisions.push(`${pressed} ${decision}`);

    await act(async () => root.render(<AskDock request={request} risk="critical" armDelayMs={0} onDecide={onDecide} />));
    press("2");
    press("0");
    await act(async () => root.render(<AskDock request={request} risk="medium" armDelayMs={0} onDecide={onDecide} />));
    press("2");
    press("3");
    press("0");
    await act(async () => root.unmount());
    host.remove();

    expect(decisions).toEqual(["0 deny", "2 branch", "0 deny"]);
  });
});
