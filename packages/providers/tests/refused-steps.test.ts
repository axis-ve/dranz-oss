import { describe, expect, it } from "vitest";
import type { ProviderTurnCallbacks } from "@dranz-oss/protocol";
import { markRefusedSteps } from "../src/refused-steps.js";

type Result = Parameters<NonNullable<ProviderTurnCallbacks["onToolResult"]>>[0];
type Call = Parameters<NonNullable<ProviderTurnCallbacks["onToolCall"]>>[0];
type Check = Parameters<NonNullable<ProviderTurnCallbacks["onActionChecked"]>>[0];

function watch() {
  const seen: Array<[string, string | undefined]> = [];
  const marked = markRefusedSteps({ onToolResult: (info) => void seen.push([info.id, info.refusedBy]) });
  return {
    seen,
    call: (id: string, name: string) => marked.onToolCall!({ id, name, input: {} } as unknown as Call),
    check: (toolName: string, allowed: boolean, refusedBy?: string) => marked.onActionChecked!({ toolName, allowed, refusedBy } as unknown as Check),
    result: (id: string, name: string, isError: boolean) => marked.onToolResult!({ id, name, isError, output: "" } as unknown as Result),
  };
}

describe("markRefusedSteps", () => {
  it("tells a refused step from one that failed", () => {
    const w = watch();
    w.call("1", "Write");
    w.check("Write", false, "user");
    w.result("1", "Write", true);
    w.call("2", "Write");
    w.check("Write", true);
    w.result("2", "Write", true);
    expect(w.seen).toEqual([["1", "user"], ["2", undefined]]);
  });

  it("marks the right one of two steps under way", () => {
    const w = watch();
    w.call("1", "Bash");
    w.call("2", "Write");
    w.check("Write", false, "user");
    w.result("1", "Bash", true);
    w.result("2", "Write", true);
    expect(w.seen).toEqual([["1", undefined], ["2", "user"]]);
  });

  it("does not blame a later step for an old refusal", () => {
    const w = watch();
    w.call("1", "Bash");
    w.check("Bash", false, "user");
    w.result("1", "Bash", false);
    w.call("2", "Bash");
    w.result("2", "Bash", true);
    expect(w.seen).toEqual([["1", undefined], ["2", undefined]]);
  });

  it("finds the step of an ACP agent among several at once, though its question has another name", () => {
    const w = watch();
    w.call("1", "edit_file");
    w.call("2", "run_shell");
    w.check("edit", true);
    w.check("execute", false, "person");
    w.result("1", "edit_file", true);
    w.result("2", "run_shell", true);
    expect(w.seen).toEqual([["1", undefined], ["2", "person"]]);
  });
});
