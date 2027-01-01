import { gateReady } from "@dranz-oss/handoff/permissions";

// Until the command reader has loaded, the gate asks about every command.
await gateReady;
