// @vitest-environment jsdom
import "./setup-dom.js";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import * as K from "@dranz-oss/ui";

const step = (id: string, over: Partial<K.AgentStepData> = {}): K.AgentStepData => ({ id, name: "read_file", status: "completed", detail: `${id}.ts`, output: "text", ...over });
const cards: K.StepCards = { lookup_order: (order) => <p>Order for {order.customer}</p> };

it("draws what a tool returned as a card that is never folded away", () => {
  const steps = [step("a"), step("b"), step("c", { name: "lookup_order", data: { customer: "Ada" }, output: '{"customer":"Ada"}' }), step("d")];
  render(<K.Message message={{ id: "1", role: "assistant", text: "", steps }} cards={cards} />);
  expect(screen.getByText("Order for Ada")).toBeTruthy();
  expect(screen.queryByText(/"customer"/)).toBeNull();
  expect(screen.getByText("Read 2 files")).toBeTruthy();
});

it("shows a failed one as any other step", () => {
  render(<K.Message message={{ id: "1", role: "assistant", text: "", steps: [step("c", { name: "lookup_order", status: "failed" })] }} cards={cards} />);
  expect(screen.queryByText(/Order for/)).toBeNull();
});
