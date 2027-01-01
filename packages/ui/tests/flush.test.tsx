// @vitest-environment jsdom
import "./setup-dom.js";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Button, Field, Input, Picks, SelectMenu } from "@dranz-oss/ui";

afterEach(cleanup);

const classes = (name: string) => screen.getByRole("button", { name }).className.split(" ");

describe("a button at the edge of a row", () => {
  it("defaults buttons to 28px (--control-compact) and reserves 32px (--control) for lg / fields", () => {
    render(
      <>
        <Button>Default</Button>
        <Button size="dense">Dense</Button>
        <Button size="lg">Primary</Button>
        <Input aria-label="Name" />
      </>,
    );
    expect(classes("Default")).toEqual(expect.arrayContaining(["h-(--control-compact)", "px-2"]));
    expect(classes("Dense")).toEqual(expect.arrayContaining(["h-(--control-compact)", "px-2"]));
    expect(classes("Primary")).toEqual(expect.arrayContaining(["h-(--control)", "px-3"]));
    expect(screen.getByRole("textbox", { name: "Name" }).className.split(" ")).toContain("h-(--control)");
  });

  it("gives back exactly the space beside its words", () => {
    render(
      <>
        <Button variant="ghost" flush="end">Default</Button>
        <Button variant="ghost" size="dense" flush="end">Dense</Button>
        <Button variant="ghost" size="lg" flush="end">Large</Button>
        <Button variant="ghost" size="lg" flush="start" sign="again">Signed</Button>
      </>,
    );
    expect(classes("Default")).toEqual(expect.arrayContaining(["px-2", "-mr-2"]));
    expect(classes("Dense")).toEqual(expect.arrayContaining(["px-2", "-mr-2"]));
    expect(classes("Large")).toEqual(expect.arrayContaining(["px-3", "-mr-3"]));
    expect(classes("Signed")).toEqual(expect.arrayContaining(["pl-2", "-ml-2"]));
    expect(classes("Signed")).not.toContain("-ml-3");
  });

  it("lines up an icon by the icon, not by the button", () => {
    render(
      <>
        <Button variant="ghost" iconOnly flush="end" sign="close" aria-label="Close" />
        <Button variant="ghost" size="dense" iconOnly flush="end" sign="close" aria-label="Close dense" />
        <Button variant="ghost" size="lg" iconOnly flush="end" sign="close" aria-label="Close large" />
      </>,
    );
    expect(classes("Close")).toEqual(expect.arrayContaining(["size-(--control-compact)", "-mr-1.5"]));
    expect(classes("Close dense")).toEqual(expect.arrayContaining(["size-(--control-compact)", "-mr-1.5"]));
    expect(classes("Close large")).toEqual(expect.arrayContaining(["size-(--control)", "-mr-2"]));
  });

  it("stands a row of choices or selector at 28px by default and 32px in a field or with size=lg", () => {
    const items = [{ value: "a", label: "A" }];
    const { container } = render(
      <>
        <Picks aria-label="Default" items={items} value="a" />
        <Picks aria-label="Large" size="lg" items={items} value="a" />
        <Field label="Field picks">
          <Picks items={items} value="a" />
        </Field>
        <SelectMenu aria-label="Standalone" items={items} value="a" />
        <Field label="Field menu">
          <SelectMenu items={items} value="a" />
        </Field>
      </>,
    );
    const picks = container.querySelectorAll("[data-slot=picks]");
    expect(picks[0]!.className).toContain("h-(--control-compact)");
    expect(picks[1]!.className).toMatch(/h-\(--control\)/);
    expect(picks[2]!.className).toMatch(/h-\(--control\)/);
    expect(picks[2]!.querySelector("button")!.className).toContain("px-3");
    expect(screen.getByRole("combobox", { name: "Standalone: A" }).className).toContain("h-(--control-compact)");
    expect(screen.getByRole("combobox", { name: "Field menu" }).className).toMatch(/h-\(--control\)/);
  });

  it("moves nothing unless asked", () => {
    render(<Button variant="ghost">Plain</Button>);
    expect(classes("Plain").filter((name) => name.startsWith("-m"))).toEqual([]);
  });

  it("works the same for a ghost menu, and leaves a bordered one alone", () => {
    render(
      <>
        <SelectMenu flush variant="ghost" aria-label="Ghost" items={[{ value: "a", label: "A" }]} value="a" />
        <SelectMenu flush aria-label="Boxed" items={[{ value: "a", label: "A" }]} value="a" />
      </>,
    );
    expect(screen.getByRole("combobox", { name: "Ghost: A" }).className).toMatch(/-mr-2 max-w-\[calc\(100%\+8px\)\]/);
    expect(screen.getByRole("combobox", { name: "Boxed: A" }).className).not.toContain("-mr-2");
  });
});
