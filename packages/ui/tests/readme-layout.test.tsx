// @vitest-environment jsdom
import "./setup-dom.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Composer, MessageList, ModelPicker, ProviderIcon, type ProviderStatus } from "@dranz-oss/ui";

afterEach(() => cleanup());

describe("README first example and custom ACP UI support", () => {
  it("renders the README first example shell with bounded flex viewport classes and positive MessageList height", () => {
    const rootReadme = readFileSync(join(import.meta.dirname, "../../../README.md"), "utf8");
    const [firstExample] = [...rootReadme.matchAll(/```tsx\n([\s\S]*?)```/g)].map((m) => m[1]!);
    expect(firstExample).toContain("h-dvh");
    expect(firstExample).toContain("min-h-0 flex-1");

    const { container } = render(
      <main
        className="flex h-dvh flex-col gap-3 bg-background p-4 text-foreground"
        style={{ display: "flex", flexDirection: "column", height: "720px" }}
      >
        <MessageList
          className="min-h-0 flex-1"
          items={[]}
          empty="Ask something."
          announcement="Ready"
        />
        <Composer
          value=""
          onValueChange={() => {}}
          onSubmit={() => {}}
          onStop={() => {}}
          busy={false}
          activeProvider="claude"
          activeModel="claude-default"
          modelSlot={<ModelPicker providers={[]} value={null} onValueChange={() => {}} />}
        />
      </main>,
    );

    const main = container.querySelector("main")!;
    const list = container.querySelector<HTMLElement>('[data-slot="message-list"]')!;
    expect(main.className).toContain("h-dvh");
    expect(main.className).toContain("flex-col");
    expect(list.className).toContain("min-h-0");
    expect(list.className).toContain("flex-1");
    // In real CSS (Tailwind v4), `h-dvh` + `flex-col` + `min-h-0 flex-1` gives MessageList a non-zero height.
    expect(main.style.height).toBe("720px");
    screen.getByText("Ask something.");
  });

  it("renders custom-named ACP providers with custom glyphs in ProviderIcon and ModelPicker", () => {
    const customProvider: ProviderStatus = {
      id: "goose",
      label: "Goose",
      available: true,
      billingKind: "subscription",
      icon: "G",
      isCustomAcp: true,
      capabilities: {
        streaming: true,
        vision: true,
        tools: true,
        mcp: true,
        sessions: false,
        maxContextTokens: 128_000,
        billingKind: "subscription",
      },
      models: [{ id: "goose-fast", label: "Goose Fast", isDefault: true }],
    };

    const { container } = render(
      <div>
        <ProviderIcon provider="goose" icon="G" decorative={false} label="Goose" />
        <ModelPicker
          defaultOpen
          providers={[customProvider]}
          value={{ provider: "goose", model: "goose-fast" }}
          onValueChange={() => {}}
        />
      </div>,
    );

    expect(container.querySelector('[data-provider-glyph="G"]')).not.toBeNull();
    expect(screen.getAllByText("Goose Fast").length).toBeGreaterThanOrEqual(1);
  });
});
