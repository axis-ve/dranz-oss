import type { ProviderStatus } from "@dranz-oss/protocol";
import { emptyText, setupText, type ModelRoute } from "../lib/model-catalog.js";
import { Button } from "./Button.js";
import { Notice } from "./Notice.js";

export interface ModelPickerHelpProps {
  providers: ProviderStatus[];
  value: Pick<ModelRoute, "provider">;
  /** Looks again, for after they fixed it. */
  onRefresh?: () => void;
  refreshing?: boolean;
  className?: string;
}

/** Says what to do when the chosen provider cannot answer yet, and nothing once it can. It takes what the ModelPicker takes. */
export function ModelPickerHelp({ providers, value, onRefresh, refreshing = false, className }: ModelPickerHelpProps) {
  const chosen = providers.find((p) => p.id === value.provider);
  if (!chosen || (chosen.available && chosen.models.length > 0)) return null;
  const { body, command } = !chosen.available ? setupText(chosen) : chosen.modelsError ? { body: chosen.modelsError, command: undefined } : emptyText(chosen);
  return (
    <Notice
      tone="wait"
      data-slot="model-help"
      className={className}
      action={
        onRefresh ? (
          <Button variant="outline" size="dense" sign="again" signLive={refreshing} disabled={refreshing} onClick={onRefresh}>
            Try again
          </Button>
        ) : undefined
      }
    >
      {body}
      {command ? <code className="mt-1 block font-mono text-xs select-all" /* mono-ok: a command to copy */>{command}</code> : null}
    </Notice>
  );
}
