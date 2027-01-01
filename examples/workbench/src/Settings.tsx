import { useGrants, useModels } from "dranz/react";
import {
  Button,
  Dialog,
  Picks,
  SettingsGroup,
  SettingsRow,
} from "dranz/ui";
import type { Theme } from "./theme";

interface SettingsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
}

export function Settings({
  open,
  onOpenChange,
  theme,
  onThemeChange,
}: SettingsProps) {
  const { providers, onRefresh, refreshing } = useModels();
  const { grants, revoke } = useGrants();

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Settings">
      <div className="flex flex-col gap-6">
        <SettingsGroup title="Look">
          <SettingsRow
            title="Theme"
            control={
              <Picks
                aria-label="Theme"
                value={theme}
                onValueChange={onThemeChange}
                items={[
                  { value: "system", label: "System" },
                  { value: "night", label: "Night" },
                  { value: "paper", label: "Paper" },
                ]}
              />
            }
          />
        </SettingsGroup>

        <SettingsGroup
          title="Providers"
          action={
            <Button
              variant="ghost"
              size="dense"
              flush="end"
              onClick={onRefresh}
              disabled={refreshing}
            >
              {refreshing ? "Checking" : "Check again"}
            </Button>
          }
        >
          {providers.map((p) => (
            <SettingsRow
              key={p.id}
              title={p.label}
              description={
                p.available
                  ? (p.modelsError ?? `${p.models.length} models`)
                  : (p.reason ?? "Not found")
              }
            />
          ))}
        </SettingsGroup>

        <SettingsGroup
          title="Always allowed"
          description="What you allowed for a whole branch."
        >
          {grants.length === 0 ? (
            <SettingsRow title="Nothing yet" />
          ) : null}
          {grants.map((g) => (
            <SettingsRow
              key={g.id}
              title={g.scopePattern}
              description={`${g.toolKind} on ${g.branch}`}
              control={
                <Button variant="outline" onClick={() => revoke(g.id)}>
                  Ask again
                </Button>
              }
            />
          ))}
        </SettingsGroup>
      </div>
    </Dialog>
  );
}
