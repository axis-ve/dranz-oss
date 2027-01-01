import { AskDock, Composer } from "../src/index";

const request = {
  id: "1", threadId: "t", projectPath: "/bakery", branch: "main", provider: "claude", toolName: "order", title: "Order two loaves?", detail: JSON.stringify({ bread: "Rye", count: 2 }),
  options: [{ id: "a", label: "Order", kind: "allow_once" as const }, { id: "d", label: "Not now", kind: "deny" as const }],
};

export const Assistant = () => (
  <div className="grid gap-4">
    <Composer placeholder="Ask about bread" onSubmit={() => {}} />
    <AskDock request={request} onDecide={() => {}} />
  </div>
);
