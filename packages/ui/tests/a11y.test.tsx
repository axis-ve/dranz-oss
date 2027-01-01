// @vitest-environment jsdom
import "./setup-dom.js";
import { act, render } from "@testing-library/react";
import axe from "axe-core";
import { VirtuosoMockContext } from "react-virtuoso";
import { describe, expect, it } from "vitest";
import * as kit from "../src/index.js";
import { CATALOG, SCREENS } from "../gallery/catalog.js";

/** Parts that only make sense inside another one, or that `CATALOG` shows as part of another. */
const COVERED_BY: Record<string, string> = {
  AppShellBrand: "AppShell", AppShellFrame: "AppShell", AppShellHeader: "AppShell", AppShellMain: "AppShell", AppShellRail: "AppShell", AppShellRailEdge: "AppShell", AppShellRailToggle: "AppShell", AppShellTabs: "AppShell",
  ApprovalDetail: "AskDock",
  CardContent: "Card", CardDescription: "Card", CardFooter: "Card", CardHeader: "Card", CardTitle: "Card",
  ComposerAttach: "Composer", ComposerAttachments: "Composer", ComposerChip: "Composer", ComposerInput: "Composer", ComposerQueue: "Composer", AgentCount: "Swarm", ComposerModeSelect: "Composer", ComposerSend: "Composer", ComposerToolbar: "Composer",
  DranzMark: "Mark", EmptyState: "Notice", FormActions: "Field", FormError: "Field", InlineCode: "Markdown", LivingGround: "AppShell", LampStatus: "Lamp", MemoryBank: "Memory", MemoryConflict: "Memory", MemoryMark: "Memory", MemoryNote: "Memory",
  MessageActions: "Message", MessageAttachments: "Message", MessageByline: "Message", ModelPickerTrigger: "ModelPicker", PathText: "Text", Facts: "Text", PlanMeters: "CompanionUsage", PresetGrid: "PresetCard", ResizableHandle: "Resizable", ResizablePanel: "Resizable", ResizablePanelGroup: "Resizable",
  SettingsGroup: "SettingsShell", SettingsRow: "SettingsShell", Textarea: "Field", ThreadMark: "ThreadRail", AgentStepList: "AgentStep", Truncate: "Text",
};

describe("accessibility", () => {
  it("has every component of the kit in the catalogue", () => {
    const shown = new Set(CATALOG.map((example) => example.name.split(",")[0]!));
    const components = Object.entries(kit)
      .filter(([name, value]) => /^[A-Z][a-z]/.test(name) && typeof value === "function")
      .map(([name]) => name);
    expect(components.length).toBeGreaterThan(60);
    expect(components.filter((name) => !shown.has(COVERED_BY[name] ?? name))).toEqual([]);
  });

  // Colour contrast needs a real page: see contrast.test.ts for the tokens.
  it.each([...CATALOG, ...SCREENS].map((example) => [example.name, example] as const))("%s has no axe violations", async (_, example) => {
    render(
      <VirtuosoMockContext value={{ viewportHeight: 4000, itemHeight: 100 }}>
        <main>{example.node}</main>
      </VirtuosoMockContext>,
    );
    await act(async () => {});
    // Rules about a whole page are off, as is one that needs the stylesheet: a shell's rail and tabs never show together.
    const { violations } = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false }, region: { enabled: false }, "heading-order": { enabled: false }, "page-has-heading-one": { enabled: false }, "landmark-main-is-top-level": { enabled: false }, "landmark-no-duplicate-main": { enabled: false }, "landmark-unique": { enabled: false } },
    });
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).join(" | ")}`)).toEqual([]);
  });
});
