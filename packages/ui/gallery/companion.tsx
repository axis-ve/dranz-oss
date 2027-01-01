import { useEffect, useState } from "react";
import { ReportCardBar, Companion, useCompanionState, type CompanionProps } from "../src/index.js";
import { Shell } from "./catalog.js";
import { REPORT } from "./fixtures-parts.js";

/** `?view=companion`: the companion at the foot of a rail and the agents in the top bar. In the console, `tell({ state: "writing", title: "Writing" })` changes what happens. */
export function CompanionScreen() {
  const [now, setNow] = useState<CompanionProps>({ state: "thinking", title: "Thinking", provider: "claude" });
  const state = useCompanionState(now.state);
  useEffect(() => {
    Object.assign(window, { tell: (next: Partial<CompanionProps>) => setNow((old) => ({ ...old, ...next })) });
  }, []);
  return (
    <Shell
      className="h-dvh"
      topRight={<ReportCardBar report={REPORT} onShowAll={() => {}} />}
      railFooter={<Companion label="Cloaky" readings={[{ label: "Venice spent", short: "Cost", value: "$0.42" }, { label: "Saved, about", short: "Saved", value: "$1.10" }]} {...now} state={state} />}
    />
  );
}
