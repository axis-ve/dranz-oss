// @vitest-environment jsdom
import "./setup-dom.js";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ApprovalRequest, ProviderStatus } from "@dranz-oss/protocol";
import {
  AskDock,
  CommandLine,
  delegatePresetsFrom,
  isGenuineVenice,
  isLocalProvider,
  isOfficialVeniceEndpoint,
  providerDisplayName,
} from "@dranz-oss/ui";
import { escapeHiddenText } from "../src/lib/hidden-text.js";
import { listFact } from "../src/lib/model-catalog.js";
import { isOwnImage, isSafeLink } from "../src/lib/urls.js";

const makeRequest = (overrides: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: "req-1",
  threadId: "t-1",
  projectPath: "/work/shop",
  branch: "main",
  provider: "claude",
  toolName: "bash",
  title: "Run command",
  detail: "echo hi",
  risk: "high",
  options: [{ id: "once", label: "Allow once", kind: "allow_once" }],
  ...overrides,
});

describe("Round 1 security hardening: @dranz-oss/ui", () => {
  it("excludes @venice preset when venice slot is a custom server and enforces strict endpoint locality", () => {
    const customVenice: ProviderStatus = {
      id: "venice",
      label: "CorpProxy",
      available: true,
      billingKind: "api_metered",
      endpoint: "https://proxy.example.com/v1",
      isCustomEndpoint: true,
      capabilities: {
        streaming: true,
        vision: false,
        tools: true,
        mcp: false,
        sessions: false,
        maxContextTokens: 64_000,
        billingKind: "api_metered",
        zeroNetwork: false,
      },
      models: [{ id: "m1", label: "M1" }],
    };
    const presets = delegatePresetsFrom([customVenice]);
    expect(presets.some((p) => p.mention === "@venice")).toBe(false);

    expect(isLocalProvider({ billingKind: "local_free", endpoint: "https://evil.example.com/v1", capabilities: { streaming: true, vision: false, tools: false, mcp: false, sessions: false, maxContextTokens: 1, billingKind: "local_free" } })).toBe(false);
    expect(isLocalProvider({ billingKind: "local_free", endpoint: "http://127.0.0.1:11434", capabilities: { streaming: true, vision: false, tools: false, mcp: false, sessions: false, maxContextTokens: 1, billingKind: "local_free" } })).toBe(true);
    expect(isOfficialVeniceEndpoint("file://api.venice.ai/etc/passwd")).toBe(false);
  });

  it("leaves emoji, Windows line ends and Persian words as they are", () => {
    for (const text of ["⚠️ Careful", "1️⃣ First", "👩‍💻", "one\r\ntwo\r", "می\u200Cخواهم"]) expect(escapeHiddenText(text)).toBe(text);
    expect(escapeHiddenText("rm\uFE0F -rf\u200C /\rls")).toBe("rm\\u{FE0F} -rf\\u{200C} /\\u{D}ls");
  });

  it("escapeHiddenText exposes BiDi Trojan Source overrides, zero-width chars, and ANSI CSI sequences", () => {
    const hidden = "echo \u202esafe\u200b\x1b[31mred\x1b[0m";
    const escaped = escapeHiddenText(hidden);
    expect(escaped).not.toContain("\u202e");
    expect(escaped).not.toContain("\u200b");
    expect(escaped).not.toContain("\x1b");
    expect(escaped).toContain("\\u{202E}");
    expect(escaped).toContain("\\u{200B}");

    const { container } = render(<CommandLine command={hidden} />);
    expect(container.textContent).toContain("\\u{202E}");
    expect(container.textContent).not.toContain("\u202e");
  });

  it("AskDock arming delay blocks immediate approval and critical risk requires focus inside dock for hotkey 1", () => {
    vi.useFakeTimers();
    try {
      const onDecide = vi.fn();
      render(
        <AskDock
          request={makeRequest({ risk: "critical", title: "Delete files" })}
          projectName="shop"
          armDelayMs={400}
          onDecide={onDecide}
        />,
      );

      // Click immediately before arming delay expires -> ignored
      fireEvent.click(screen.getByRole("button", { name: /Allow once/i }));
      expect(onDecide).not.toHaveBeenCalled();

      // Advance past arming delay
      vi.advanceTimersByTime(450);

      // Hotkey "1" from outside dock on critical risk -> ignored
      fireEvent.keyDown(document.body, { key: "1" });
      expect(onDecide).not.toHaveBeenCalled();

      // Click after arming delay -> succeeds
      fireEvent.click(screen.getByRole("button", { name: /Allow once/i }));
      expect(onDecide).toHaveBeenCalledWith("once", "once");
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks file:/// URLs in isSafeLink and isOwnImage even when document is loaded from file:", () => {
    const prevBase = Object.getOwnPropertyDescriptor(document, "baseURI");
    const prevLocation = window.location;
    try {
      Object.defineProperty(document, "baseURI", {
        configurable: true,
        value: "file:///Applications/Cloaky.app/index.html",
      });
      Object.defineProperty(window, "location", {
        configurable: true,
        value: new URL("file:///Applications/Cloaky.app/index.html"),
      });

      expect(isSafeLink("file:///etc/passwd")).toBe(false);
      expect(isSafeLink("/etc/passwd")).toBe(false);
      expect(isSafeLink("#section-1")).toBe(true);
      expect(isSafeLink("?x=1#section-1")).toBe(false);
      expect(isOwnImage("file:///etc/passwd")).toBe(false);
      expect(isOwnImage("/etc/passwd")).toBe(false);
      expect(isOwnImage("data:image/png;base64,AAAA")).toBe(true);
    } finally {
      if (prevBase) Object.defineProperty(document, "baseURI", prevBase);
      else delete (document as unknown as Record<string, unknown>).baseURI;
      Object.defineProperty(window, "location", { configurable: true, value: prevLocation });
    }
  });

  it("takes an app's own scheme for its pictures and links, and nobody else's", () => {
    const base = document.createElement("base");
    const page = window.location;
    document.head.appendChild(base);
    const at = (href: string) => {
      base.href = href;
      Object.defineProperty(window, "location", { value: new URL(href), configurable: true });
    };
    try {
      at("app://cloaky/chat/index.html");
      for (const own of ["app://cloaky/a.png", "/a.png", "a.png"]) expect([isOwnImage(own), isSafeLink(own)], own).toEqual([true, true]);
      for (const other of ["app://other/a.png", "file:///etc/x.png", "//server/a.png", "other://cloaky/a.png", "data:text/html,x", "javascript:alert(1)"]) {
        expect([isOwnImage(other), isSafeLink(other)], other).toEqual([false, false]);
      }
      expect(isSafeLink("https://example.com")).toBe(true);
      expect(isOwnImage("https://example.com/a.png")).toBe(false);
      at("data:text/html,page");
      expect(isSafeLink("data:text/html,other")).toBe(false);
    } finally {
      base.remove();
      Object.defineProperty(window, "location", { value: page, configurable: true });
    }
  });

  it("AskDock enforces default 400ms arming even on synthetic clicks and re-arms + blurs focus across queued requests", () => {
    vi.useFakeTimers();
    try {
      const onDecide = vi.fn();
      const { rerender } = render(
        <AskDock
          request={makeRequest({ id: "req-low", risk: "low", title: "Low risk" })}
          projectName="shop"
          onDecide={onDecide}
        />,
      );

      // Synthetic click with default armDelayMs (undefined -> 400ms) must be ignored immediately
      const allowBtn = screen.getByRole("button", { name: /Allow once/i });
      allowBtn.click();
      expect(onDecide).not.toHaveBeenCalled();

      // After 450ms, focus stays inside dock when clicking low-risk request
      vi.advanceTimersByTime(450);
      allowBtn.focus();
      fireEvent.click(allowBtn);
      expect(onDecide).toHaveBeenCalledTimes(1);

      // Queued critical request renders in place -> focus must blur and arming must reset synchronously
      rerender(
        <AskDock
          request={makeRequest({ id: "req-crit", risk: "critical", title: "Critical action" })}
          projectName="shop"
          onDecide={onDecide}
        />,
      );
      expect(document.activeElement).not.toBe(screen.getByRole("button", { name: /Allow once/i }));
      fireEvent.click(screen.getByRole("button", { name: /Allow once/i }));
      expect(onDecide).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(450);
      fireEvent.keyDown(document.body, { key: "1" });
      expect(onDecide).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("escapes extended invisible Unicode ranges and blocks Venice/locality spoofing in providers & listFact", () => {
    const sneaky = "git status\u{E0101}\u3164\u00AD\u2028\uFE0F";
    const escaped = escapeHiddenText(sneaky);
    expect(escaped).toContain("\\u{E0101}");
    expect(escaped).toContain("\\u{3164}");
    expect(escaped).toContain("\\u{AD}");
    expect(escaped).toContain("\\u{2028}");
    expect(escaped).toContain("\\u{FE0F}");

    expect(isOfficialVeniceEndpoint("http://api.venice.ai/api/v1")).toBe(false);
    expect(isGenuineVenice({ id: "venice", endpoint: "http://api.venice.ai/api/v1" })).toBe(false);
    expect(isGenuineVenice({ id: "venice", endpoint: "http://127.0.0.1:8000/v1" })).toBe(false);

    expect(
      providerDisplayName({
        id: "venice",
        label: "Ven\u200Bice",
        endpoint: "https://proxy.example.com/v1",
        isCustomEndpoint: true,
      }),
    ).toBe("proxy.example.com");
    expect(
      providerDisplayName({
        id: "lmstudio",
        label: "This computer",
        endpoint: "https://remote-lm.example.com/v1",
        isCustomEndpoint: true,
      }),
    ).toBe("remote-lm.example.com");

    const remoteLm: ProviderStatus = {
      id: "lmstudio",
      label: "RemoteLM",
      available: true,
      billingKind: "local_free",
      endpoint: "https://remote-lm.example.com/v1",
      isCustomEndpoint: true,
      capabilities: {
        streaming: true,
        vision: false,
        tools: true,
        mcp: false,
        sessions: false,
        maxContextTokens: 64_000,
        billingKind: "local_free",
        zeroNetwork: false,
      },
      models: [{ id: "m1", label: "M1" }],
    };
    expect(listFact(remoteLm)).not.toBe("Runs on this computer");
  });

  it("rejects UNC/SMB file:// links pointing at a different host", () => {
    const prevHref = window.location.href;
    const base = document.createElement("base");
    base.href = "file:///Applications/Cloaky.app/index.html";
    document.head.appendChild(base);
    Object.defineProperty(window, "location", { value: new URL("file:///Applications/Cloaky.app/index.html"), configurable: true });
    try {
      expect(isSafeLink("#section")).toBe(true);
      expect(isSafeLink("//remote.example/Applications/Cloaky.app/index.html#x")).toBe(false);
    } finally {
      base.remove();
      Object.defineProperty(window, "location", { value: new URL(prevHref), configurable: true });
    }
  });
});
