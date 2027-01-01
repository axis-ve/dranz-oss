import { expect, it } from "vitest";
import * as protocol from "@dranz-oss/protocol";
import { moneyText } from "../src/lib/format.js";

// The kit keeps its own copy, because people copy that file into projects that have only the protocol's types.
it.each([0, 0.000001, 0.0099, 0.01, 0.42, 1, 1240.5, 1_000_000])("writes %d dollars as the agents' reports do", (usd) => {
  expect(moneyText(usd)).toBe(protocol.moneyText(usd));
});
