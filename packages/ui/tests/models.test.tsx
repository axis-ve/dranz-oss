// @vitest-environment jsdom
import "./setup-dom.js";
import { render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { pickDefaultModel, type ProviderId, type ProviderModelInfo, type ProviderStatus } from "@dranz-oss/protocol";
import { Composer, ModelPicker, ModelPickerList, delegatePresetsFrom, type ModelPickerProps } from "@dranz-oss/ui";
import { defaultModel } from "../src/lib/models.js";

const EFFORTS = [
  { id: "low", label: "Low" },
  { id: "high", label: "High", description: "Thinks for longer" },
];
const MODELS: ProviderModelInfo[] = [
  { id: "alpha-2", label: "Alpha 2", description: "Everyday work" },
  { id: "alpha-3", label: "Alpha 3", isDefault: true, efforts: EFFORTS, defaultEffort: "low" },
  { id: "alpha-1", label: "Alpha 1", older: true },
];

function status(id: ProviderId, models: ProviderModelInfo[], more: Partial<ProviderStatus> = {}): ProviderStatus {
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

function show(props: Partial<ModelPickerProps> = {}) {
  const onValueChange = vi.fn();
  const user = userEvent.setup();
  const ui = (more: Partial<ModelPickerProps>) => (
    <ModelPicker
      defaultOpen
      providers={[status("claude", MODELS)]}
      value={{ provider: "claude", model: "alpha-3" }}
      onValueChange={onValueChange}
      onRefresh={() => {}}
      {...more}
    />
  );
  const { rerender } = render(ui(props));
  return { onValueChange, user, update: (more: Partial<ModelPickerProps>) => rerender(ui(more)) };
}

const menu = () => screen.getByRole("dialog", { name: "Choose a model" });
const trigger = () => document.querySelector<HTMLElement>("[data-slot=model-trigger]")!;
const names = () =>
  within(menu())
    .queryAllByRole("option")
    .map((o) => o.querySelector(".truncate")?.textContent)
    .filter(Boolean);
const row = (name: string) => within(menu()).getAllByRole("option").find((o) => o.textContent!.includes(name))!;
const field = () => within(menu()).getByRole("combobox", { name: /^Search/ });

describe("ModelPicker", () => {
  it("shows the provider's label, the default first, and older models behind one row", async () => {
    const { user } = show();
    expect(trigger().textContent).toBe("Alpha 3");
    expect(names()).toEqual(["Alpha 3", "Alpha 2"]);
    expect(row("Alpha 3").textContent).toContain("Default");
    await user.click(row("Older models"));
    expect(names()).toEqual(["Alpha 3", "Alpha 2", "Alpha 1"]);
  });

  it("marks the row of a model that was saved under its full name", () => {
    const models = MODELS.map((m) => (m.id === "alpha-2" ? { ...m, resolvesTo: "maker-alpha-2" } : m));
    show({ providers: [status("claude", models)], value: { provider: "claude", model: "maker-alpha-2" } });
    expect(trigger().textContent).toBe("Alpha 2");
    expect(trigger().title).not.toContain("no longer");
    expect(menu().querySelector("[aria-current]")!.textContent).toContain("Alpha 2");
  });

  it("opens the older group when the current model is in it", () => {
    show({ value: { provider: "claude", model: "alpha-1" } });
    expect(menu().querySelector("[aria-current]")!.textContent).toContain("Alpha 1");
  });

  it("has no list of providers when there is one, and has one when there are two", () => {
    const { update } = show();
    expect(document.querySelector("[data-slot=provider-rail]")).toBeNull();
    expect(within(menu()).getByRole("combobox", { name: "Search models" })).toBe(field());
    update({ providers: [status("claude", MODELS), status("venice", MODELS)] });
    expect(document.querySelector("[data-slot=provider-rail]")).not.toBeNull();
  });

  it("is as high as its providers, whose rows are taller under a finger", () => {
    show({ providers: [status("claude", MODELS), status("venice", MODELS)] });
    const box = document.querySelector("[data-slot=provider-rail]")!.parentElement!;
    const row = document.querySelector("[data-slot=provider-rail] button")!;
    expect(row.className).toContain("h-(--control-compact)");
    expect(box.style.getPropertyValue("--rail")).toContain("2 * var(--control-compact)");
  });

  it("is worked with the keyboard: arrows move, Enter picks, focus goes back to the button", async () => {
    const { user, onValueChange } = show({ defaultOpen: false });
    await user.tab();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(field());
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onValueChange).toHaveBeenCalledWith({ provider: "claude", model: "alpha-2" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("goes to the next provider with the right arrow", async () => {
    const { user } = show({ providers: [status("claude", MODELS), status("venice", [{ id: "q", label: "Q Large" }])] });
    await user.click(field());
    await user.keyboard("{ArrowRight}");
    expect(names()).toEqual(["Q Large"]);
  });

  it("searches every list by label, id and maker, older models included", async () => {
    const { user } = show({
      providers: [
        status("claude", MODELS),
        status("venice", [{ id: "qwen-x", label: "Q Large", inputPricePerMillionUsd: 0.165, outputPricePerMillionUsd: 2 }]),
      ],
    });
    const search = async (text: string) => {
      await user.clear(field());
      await user.type(field(), text);
    };
    await search("alpha 1");
    expect(names()).toEqual(["Alpha 1"]);
    await search("qwen-x");
    expect(names()).toEqual(["Q Large"]);
    expect(menu().textContent).toContain("$0.165 / $2.00");
    await search("alibaba");
    expect(names()).toEqual(["Q Large"]);
    await search("a");
    expect(names()[0]).toBe("Alpha 2");
    await search("nothing like it");
    expect(menu().textContent).toContain("No model matches");
  });

  it("offers effort only when the model has levels, and starts a new model at its default", async () => {
    const { user, onValueChange, update } = show({ value: { provider: "claude", model: "alpha-3", effort: "high" } });
    expect(trigger().textContent).toBe("Alpha 3High");
    screen.getByRole("combobox", { name: /^Effort/ }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("listbox", { name: "" }).textContent).toContain("Thinks for longer");
    // Radix moves the focus a tick after the key.
    await user.keyboard("{Home}");
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain("Low"));
    await user.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenCalledOnce();
    expect(onValueChange).toHaveBeenLastCalledWith({ provider: "claude", model: "alpha-3", effort: "low" });

    await user.click(row("Alpha 2"));
    expect(onValueChange).toHaveBeenLastCalledWith({ provider: "claude", model: "alpha-2" });
    update({ value: { provider: "claude", model: "alpha-2" }, open: true });
    expect(screen.queryByRole("combobox", { name: /^Effort/ })).toBeNull();
  });

  it("says a list is being read, and does not call the current model gone meanwhile", () => {
    show({ providers: [status("claude", [])], refreshing: true });
    expect(menu().textContent).toContain("Reading models from Claude");
    expect(document.body.textContent).not.toContain("no longer offers");
    expect(trigger().textContent).toBe("Claude");
  });

  it("explains an empty list", () => {
    show({ providers: [status("ollama", [])], value: null });
    expect(trigger().textContent).toBe("Choose a model");
    expect(menu().textContent).toContain("No models yet");
    expect(menu().textContent).toContain("ollama pull <name>");
  });

  it("says what failed and offers Refresh", async () => {
    const onRefresh = vi.fn();
    const { user } = show({ providers: [status("claude", [], { modelsError: "The session expired" })], onRefresh });
    expect(menu().textContent).toContain("Could not read Claude's models");
    expect(menu().textContent).toContain("The session expired");
    await user.click(within(menu()).getByRole("button", { name: "Refresh" }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("keeps showing a model that is no longer offered and asks for another", () => {
    const { onValueChange } = show({ value: { provider: "claude", model: "alpha-0" } });
    expect(trigger().textContent).toContain("alpha-0");
    expect(menu().textContent).toContain("Claude no longer offers alpha-0. Choose another model");
    expect(menu().querySelector("[aria-current]")).toBeNull();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("lists models of an unconnected provider without letting anyone pick one", async () => {
    const onOpenSettings = vi.fn();
    const { onValueChange, user } = show({
      providers: [status("venice", MODELS, { available: false })],
      value: { provider: "venice", model: "alpha-3" },
      onOpenSettings,
    });
    expect(menu().textContent).toContain("Add your Venice API key");
    await user.click(row("Alpha 2"));
    expect(onValueChange).not.toHaveBeenCalled();
    // With the keyboard: Enter is for the button, not for the list.
    within(menu()).getByRole("button", { name: "Add key" }).focus();
    await user.keyboard("{Enter}");
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });
});

describe("Composer delegates", () => {
  const providers = [status("claude", MODELS), status("codex", []), status("venice", MODELS, { available: false })];

  it("takes each delegate's model from its live list and leaves out empty or unconnected providers", () => {
    expect(delegatePresetsFrom(providers)).toEqual([
      { mention: "@claude", provider: "claude", label: "Claude", model: "alpha-3", modelLabel: "Alpha 3" },
    ]);
    for (const list of [MODELS, MODELS.filter((m) => !m.isDefault), MODELS.filter((m) => m.older), []]) {
      expect(defaultModel(list)).toBe(pickDefaultModel(list));
    }
  });

  it("says so when a mention cannot be honoured", () => {
    const compose = (value: string) => (
      <Composer value={value} onSubmit={() => {}} providers={providers} activeProvider="claude" activeModel="alpha-3" />
    );
    const { container, rerender } = render(compose("@codex look at this"));
    expect(container.textContent).toContain("Codex has no models to offer right now, so this goes to Alpha 3.");
    rerender(compose("@claude look at this"));
    expect(container.textContent).toContain("Delegate to Alpha 3");
    expect(container.textContent).not.toContain("no models to offer");
  });

  it("sends the task without the name, together with who should do it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Composer onSubmit={onSubmit} providers={providers} />);
    await user.type(screen.getByRole("textbox"), "@cl");
    expect(screen.getByRole("listbox").textContent).toContain("@claude");
    await user.keyboard("{Enter}check the tests{Enter}");
    expect(onSubmit).toHaveBeenCalledWith("check the tests", expect.objectContaining({ provider: "claude", model: "alpha-3" }), { typed: "@claude check the tests" });
  });

  const four = [status("claude", MODELS), status("codex", MODELS), status("agy", MODELS), status("grok", [], { available: false, reason: "Grok is not signed in" })];
  const field = () => screen.getByRole("textbox") as HTMLTextAreaElement;

  it("hears names anywhere in the text, and no address, path or code for one", async () => {
    const onSubmit = vi.fn();
    const compose = (value: string) => <Composer value={value} councils onSubmit={onSubmit} providers={four} />;
    const { rerender } = render(compose("Please have @gemini look."));
    await userEvent.setup().type(field(), "{Enter}");
    expect(onSubmit).toHaveBeenLastCalledWith("Please have Antigravity look.", expect.objectContaining({ provider: "agy" }), { typed: "Please have @gemini look." });
    for (const text of ["me@codex.dev", "src/@codex/a.ts", "`@codex`", "@codexes", "npm i @codex/cli"]) {
      rerender(compose(text));
      expect(screen.queryByText(/Delegate to/)).toBeNull();
    }
  });

  it("makes a council of two or more, says what it costs, and keeps one out that can't answer", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Composer councils onSubmit={onSubmit} providers={four} swarmWorkers={3} />);
    expect(screen.getByText("3 agents")).toBeTruthy();
    await user.type(field(), "@anti");
    await user.keyboard("{Enter}");
    expect(field().value).toBe("@agy ");
    await user.keyboard("and @grok: find the bug");
    expect(screen.queryByText("3 agents")).toBeNull();
    expect(screen.getByText("Not signed in")).toBeTruthy();
    // One alone has nobody to compare with.
    expect(screen.getByRole("status").textContent).toBe("Two have to be ready before they can compare.");
    await user.keyboard("{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();

    await user.keyboard(" @claude @codex");
    expect(screen.getByRole("status").textContent).toBe("3 answer, then compare: 7 turns");
    await user.click(screen.getByRole("button", { name: "Leave Codex out" }));
    expect(field().value).toBe("@agy and @grok: find the bug @claude ");
    await user.click(screen.getByRole("button", { name: "Ask all 2" }));
    expect(onSubmit).toHaveBeenCalledWith("find the bug Claude", undefined, {
      typed: "@agy and @grok: find the bug @claude",
      council: [expect.objectContaining({ provider: "agy" }), expect.objectContaining({ provider: "grok", model: "", unavailable: "Not signed in" }), expect.objectContaining({ provider: "claude" })],
    });
    expect(field().value).toBe("");
  });

  it("lets the chosen agent join the one that is named, with one press", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Composer councils onSubmit={onSubmit} providers={four} activeProvider="claude" activeModel="alpha-3" />);
    await user.type(field(), "@codex why?");
    await user.click(screen.getByRole("button", { name: "With Claude too" }));
    expect(screen.queryByRole("button", { name: /^With/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ask all 2" }));
    expect(onSubmit).toHaveBeenCalledWith("why?", undefined, { typed: "@claude @codex why?", council: [expect.objectContaining({ provider: "claude" }), expect.objectContaining({ provider: "codex" })] });
    // Named alone, the chosen one has nobody to join.
    await user.type(field(), "@claude why?");
    expect(screen.queryByRole("button", { name: /^With/ })).toBeNull();
  });
});

it("hears a name however it is typed, and never sends the task to someone else instead", async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn();
  const reviewer = { mention: "@Reviewer", provider: "claude" as const, model: "alpha-3", label: "Reviewer" };
  render(<Composer onSubmit={onSubmit} delegatePresets={[reviewer]} />);
  await user.type(screen.getByRole("textbox"), "@Reviewer look at this{Enter}");
  await user.type(screen.getByRole("textbox"), "@reviewer{Shift>}{Enter}{/Shift}and at this{Enter}");
  expect(onSubmit.mock.calls).toEqual([["look at this", reviewer, { typed: "@Reviewer look at this" }], ["and at this", reviewer, { typed: "@reviewer\nand at this" }]]);
});

it("puts the focus in the search when the list arrives after it was opened", async () => {
  // A module of its own, so that its list is not there yet.
  vi.resetModules();
  const fresh = await import("../src/components/ModelPicker.js");
  render(<fresh.ModelPicker defaultOpen providers={[status("claude", MODELS)]} value={null} onValueChange={() => {}} />);
  expect(screen.getByRole("dialog").textContent).toBe("Loading…");
  const search = await screen.findByPlaceholderText("Search models", {}, { timeout: 10_000 });
  await waitFor(() => expect(document.activeElement).toBe(search));
});

describe("ModelPickerList in a page", () => {
  it("scrolls its own list and never the page around it", async () => {
    const page = vi.spyOn(Element.prototype, "scrollIntoView");
    const user = userEvent.setup();
    render(<ModelPickerList providers={[status("claude", MODELS)]} value={{ provider: "claude", model: "alpha-3" }} onValueChange={() => {}} />);
    await user.type(screen.getByPlaceholderText("Search models"), "{ArrowUp}{ArrowDown}");
    expect(page).not.toHaveBeenCalled();
    page.mockRestore();
  });
});
