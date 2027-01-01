# dranz/types

The types and Zod schemas that all of `dranz` shares: threads, messages, handoffs, permissions, memory, models and prices. It uses only Zod, and runs in the browser too.

This folder is part of the `dranz` package:

```bash
npm install dranz
```

## Quick start

```ts
import { createModelPin, estimateCostUsd, evaluateApprovalChain, isProviderAllowed, pickDefaultModel, type ProviderModelInfo } from "dranz/types";

// Models come from an adapter's probe(). This one is made up.
const models: ProviderModelInfo[] = [
  { id: "example-model", label: "Example", isDefault: true, inputPricePerMillionUsd: 1, outputPricePerMillionUsd: 4 },
];
const model = pickDefaultModel(models)!;

console.log(createModelPin("venice", model.id));
console.log(isProviderAllowed("strict_local", "venice")); // false: that setting keeps text on this computer
console.log(estimateCostUsd("api_metered", model, 120_000, 4_000)); // 0.136, or null when no price is known

const rule = { requestedBy: "ana", steps: [{ id: "review", label: "Review", approverIds: ["ana", "ben"] }] };
const vote = { stepId: "review", personId: "ben", decision: "approve" as const, at: new Date().toISOString() };
console.log(evaluateApprovalChain(rule, [vote]).state); // "approved"
```

## What is in it

- **Providers:** `ProviderAdapter`, `ProviderTurnRequest`, `ProviderTurnResult`, `ProviderStatus`, `ProviderError`
- **Models and prices:** `pickDefaultModel`, `createModelPin`, `estimateCostUsd`, `estimateSavingsUsd`, `roughTokenEstimate`
- **Privacy:** `isProviderAllowed`, `assertProviderAllowed`, `PrivacyViolationError`
- **Handoffs:** `HandoffPacketV1Schema`, `exportHandoffPacketJsonSchema`
- **Approvals:** `evaluateApprovalChain`, `openStepFor`. One person counts once, and nobody approves their own request. They trust the names you pass, so sign people in first
- **Records:** threads, events, usage, grants and memories, each with a schema to check data from outside

MIT
