import type { ActionCheck, ProviderTurnCallbacks, RefusedBy } from "@dranz-oss/protocol";
import { NAME_OF_KIND } from "./step-names.js";

/** An ACP agent asks about "execute", and its step is called "run_shell". */
const sameName = (name: string): string => (NAME_OF_KIND[name.toLowerCase()] ?? name).toLowerCase();

/**
 * Tells a step that was refused from one that failed. An agent reports both as an error, but the gate
 * knows which actions it turned down. A refusal is matched to the step of the same name, or to the only
 * step under way, since some agents name a step and its question differently.
 */
export function markRefusedSteps(callbacks: ProviderTurnCallbacks): ProviderTurnCallbacks {
  const under = new Set<string>();
  const refused: Array<{ toolName: string; by: RefusedBy }> = [];
  const refusalOf = (name: string, id: string): RefusedBy | undefined => {
    const alone = under.size === 0 || (under.size === 1 && under.has(id));
    const at = refused.findIndex((r) => sameName(r.toolName) === sameName(name));
    const found = at >= 0 ? at : alone ? 0 : -1;
    return refused.splice(found, found < 0 ? 0 : 1)[0]?.by;
  };
  return {
    ...callbacks,
    onActionChecked: (info: ActionCheck) => {
      if (!info.allowed) refused.push({ toolName: info.toolName, by: info.refusedBy ?? "rules" });
      callbacks.onActionChecked?.(info);
    },
    onToolCall: (call) => {
      under.add(call.id);
      callbacks.onToolCall?.(call);
    },
    onToolResult: (info) => {
      const refusedBy = info.isError ? refusalOf(info.name, info.id) : undefined;
      under.delete(info.id);
      // A step that ran leaves no refusal behind to be blamed on a later one.
      if (under.size === 0) refused.length = 0;
      callbacks.onToolResult?.(refusedBy ? { ...info, refusedBy } : info);
    },
  };
}
