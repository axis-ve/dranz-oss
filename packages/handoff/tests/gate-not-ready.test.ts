import { expect, it, vi } from "vitest";

// As when the command reader has not started yet, or can't.
vi.mock("../src/shell-parser.js", () => ({
  gateReady: Promise.resolve(false),
  canReadCommands: () => false,
  withTree: () => { throw new Error("The command reader did not start."); },
}));
const { evaluatePermission } = await import("../src/permissions.js");

it("asks with Full access about what deletes while commands can't be read, and about nothing else", () => {
  const decide = (command: string) =>
    evaluatePermission({ toolName: "Bash", command, mode: "full_auto", privacyTier: "team_subscriptions", projectPath: import.meta.dirname, branch: "main", grants: [], repoPolicy: null, shell: "posix" }).decision;
  for (const command of ["rm -rf ~", "rm -rf .", "D=~; rm -rf $D", "find ~ -delete", "git ls-files | xargs rm"]) expect(decide(command), command).toBe("ask");
  for (const command of ["ls", "npm test", "git push --force", "npm run format"]) expect(decide(command), command).toBe("allow");
});
