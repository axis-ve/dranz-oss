import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ModelPickerHelp, type ProviderStatus } from "../src/index.js";

const shown = (over: Partial<ProviderStatus>) =>
  renderToStaticMarkup(
    <ModelPickerHelp value={{ provider: "ollama" }} providers={[{ id: "ollama", label: "Ollama", available: true, models: [], ...over } as ProviderStatus]} />,
  );

describe("ModelPickerHelp", () => {
  it("tells apart a server that is off, one without models, and one that is ready", () => {
    expect(shown({ available: false })).toContain("ollama serve");
    expect(shown({})).toContain("ollama pull");
    expect(shown({ models: [{ id: "a", label: "A" }] })).toBe("");
  });
});
