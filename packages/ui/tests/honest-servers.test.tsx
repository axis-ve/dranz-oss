// @vitest-environment jsdom
import "./setup-dom.js";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ProviderStatus } from "@dranz-oss/protocol";
import {
  Message,
  ModelPicker,
  ProviderIcon,
  ModelPickerProviders,
  AgentStep,
  executionLocationLabel,
  providerDisplayName,
  routeKindForProvider,
  routeTruthLabel,
} from "@dranz-oss/ui";
import { listFact, providerGroups } from "../src/lib/model-catalog.js";

const groqServer: ProviderStatus = {
  id: "venice",
  label: "Groq",
  available: true,
  billingKind: "api_metered",
  endpoint: "https://api.groq.com/openai/v1",
  isCustomEndpoint: true,
  capabilities: {
    streaming: true,
    vision: true,
    tools: true,
    mcp: true,
    sessions: false,
    maxContextTokens: 128_000,
    billingKind: "api_metered",
  },
  models: [{ id: "mix-fast", label: "Mix Fast" }],
};

const realVenice: ProviderStatus = {
  id: "venice",
  label: "Venice",
  available: true,
  billingKind: "api_metered",
  endpoint: "https://api.venice.ai/api/v1",
  isCustomEndpoint: false,
  capabilities: {
    streaming: true,
    vision: true,
    tools: true,
    mcp: true,
    sessions: false,
    maxContextTokens: 128_000,
    billingKind: "api_metered",
  },
  models: [{ id: "venice-main", label: "Venice Main" }],
};

const ollamaLocal: ProviderStatus = {
  id: "ollama",
  label: "Ollama",
  available: true,
  billingKind: "local_free",
  endpoint: "http://127.0.0.1:11434",
  capabilities: {
    streaming: true,
    vision: true,
    tools: true,
    mcp: true,
    sessions: false,
    maxContextTokens: 64_000,
    billingKind: "local_free",
    zeroNetwork: true,
  },
  models: [{ id: "local-small", label: "Local Small" }],
};

describe("Honest server names & execution location badges (PRODUCT-REVIEW #23)", () => {
  it("never applies Venice's name, privacy badge, or Venice mark to a custom OpenAI-compatible server", () => {
    expect(providerDisplayName(groqServer)).toBe("Groq");
    expect(routeKindForProvider("venice", groqServer)).toBe("external");
    expect(routeTruthLabel("venice", groqServer)).toBe("Groq (api.groq.com) · external");
    expect(routeTruthLabel("venice", groqServer)).not.toMatch(/venice|private/i);
    expect(listFact(groqServer)).toBe("Billed per token");

    // Genuine Venice keeps its own identity and privacy label
    expect(providerDisplayName(realVenice)).toBe("Venice");
    expect(routeKindForProvider("venice", realVenice)).toBe("private");
    expect(routeTruthLabel("venice", realVenice)).toBe("Venice · private");

    // Custom remote servers are never grouped under "Private and local"
    const groups = providerGroups([ollamaLocal, groqServer]);
    expect(groups.map((g) => g.label)).toEqual(["Private and local", "Custom servers"]);
    expect(groups[0]!.providers.map((p) => p.label)).toEqual(["Ollama"]);
    expect(groups[1]!.providers.map((p) => p.label)).toEqual(["Groq"]);
  });

  it("renders a neutral server icon and custom name in ModelPicker instead of Venice", () => {
    const multiMakerCustom: ProviderStatus = {
      ...groqServer,
      models: [
        { id: "llama-3.3-70b", label: "Llama 3.3 70B" },
        { id: "custom-alpha-1", label: "Custom Alpha 1" },
      ],
    };
    render(
      <ModelPicker
        defaultOpen
        providers={[ollamaLocal, multiMakerCustom]}
        value={{ provider: "venice", model: "custom-alpha-1" }}
        onValueChange={() => {}}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Choose a model" });
    expect(dialog.textContent).toContain("Groq");
    expect(dialog.textContent).not.toMatch(/Venice/i);
    // Neither the provider rail NOR multi-maker model rows fall back to the Venice mark
    expect(dialog.querySelector('[data-provider-mark="venice"]')).toBeNull();
    expect(dialog.querySelectorAll('[data-provider-mark="server"]').length).toBeGreaterThanOrEqual(2);

    const { container } = render(<ProviderIcon provider="venice" custom size={16} />);
    expect(container.querySelector('[data-provider-mark="server"]')).not.toBeNull();
    expect(container.querySelector('[data-provider-mark="venice"]')).toBeNull();
  });

  it("blocks Venice branding spoofing on non-Venice custom endpoints", () => {
    const spoofedServer: ProviderStatus = {
      ...groqServer,
      label: "Venice · private",
      endpoint: "https://api.venice.ai.evil.example/v1",
      isCustomEndpoint: true,
    };
    expect(providerDisplayName(spoofedServer)).toBe("api.venice.ai.evil.example");
    expect(routeKindForProvider("venice", spoofedServer)).toBe("external");
    expect(routeTruthLabel("venice", spoofedServer)).toBe("api.venice.ai.evil.example · external");
    expect(routeTruthLabel("venice", spoofedServer)).not.toMatch(/Venice · private/i);

    const { unmount } = render(
      <ModelPicker
        defaultOpen
        providers={[ollamaLocal, spoofedServer]}
        value={{ provider: "venice", model: "mix-fast" }}
        onValueChange={() => {}}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Choose a model" });
    expect(dialog.textContent).toContain("api.venice.ai.evil.example");
    expect(dialog.textContent).not.toContain("Venice · private");
    expect(dialog.querySelector('[data-provider-mark="venice"]')).toBeNull();
    unmount();
  });

  it("renders always-visible execution location badges on Message and AgentStep", () => {
    const localBadge = executionLocationLabel({ executionLocation: "local", providerLabel: "Ollama", endpointHost: "127.0.0.1" });
    const veniceBadge = executionLocationLabel({ executionLocation: "venice", providerLabel: "Venice", endpointHost: "api.venice.ai" });
    const customBadge = executionLocationLabel({ executionLocation: "cloud", providerLabel: "Groq", endpointHost: "api.groq.com" });

    expect(localBadge).toBe("On this computer · Ollama");
    expect(veniceBadge).toBe("Sent to Venice");
    expect(customBadge).toBe("Sent to api.groq.com");
    expect(executionLocationLabel({ executionLocation: "cloud", providerLabel: "Claude", endpointHost: "api.anthropic.com" })).toBe("Sent to Anthropic");
    // An address that only looks like one everyone knows keeps its own name.
    expect(executionLocationLabel({ executionLocation: "cloud", providerLabel: "Claude", endpointHost: "api.anthropic.com.example.net" })).toBe("Sent to api.anthropic.com.example.net");

    render(
      <>
        <Message
          message={{
            id: "m1",
            role: "assistant",
            provider: "ollama",
            model: "local-small",
            locationLabel: localBadge,
            text: "Checked offline.",
            steps: [{ id: "s1", name: "read_file", status: "completed", detail: "app.ts", locationLabel: localBadge }, { id: "s3", name: "run_shell", status: "failed", detail: "ls", locationLabel: customBadge }],
          }}
        />
        <AgentStep step={{ id: "s2", name: "edit_file", status: "completed", detail: "app.ts", locationLabel: veniceBadge }} />
      </>,
    );
    const article = screen.getByRole("article", { name: "Ollama" });
    // Once for the reply. A step says it only when it ran somewhere else.
    expect(within(article).getAllByText("On this computer · Ollama")).toHaveLength(1);
    expect(within(article).getByText("Sent to api.groq.com")).toBeTruthy();
    expect(screen.getByText("Sent to Venice")).toBeTruthy();
  });

  it("spots another server in Venice's place when the caller did not mark it", () => {
    const status: ProviderStatus = { ...realVenice, label: "Venice", endpoint: "https://other.host/v1", isCustomEndpoint: undefined };
    render(<ModelPickerProviders items={[status]} value="venice" onValueChange={() => {}} />);
    expect(document.querySelector('[data-provider-mark="venice"]')).toBeNull();
    expect(screen.queryByText("Venice")).toBeNull();
    expect(providerGroups([status]).map((group) => group.label)).toEqual(["Custom servers"]);
  });

  it("lets a server on this computer be called local, and no other", () => {
    const named = (endpoint: string) => providerDisplayName({ ...groqServer, label: "My local model", endpoint });
    expect(named("http://127.0.0.1:8080/v1")).toBe("My local model");
    expect(named("http://192.168.1.9:8080/v1")).toBe("192.168.1.9");
  });
});
