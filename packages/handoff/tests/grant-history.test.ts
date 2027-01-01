import { DranzStore } from "@dranz-oss/handoff";
import { expect, it } from "vitest";

it("remembers a revoked grant: what it was, who ended it, when and why", () => {
  const store = new DranzStore(":memory:");
  const project = store.createProject({ name: "p", path: "/p" });
  const other = store.createProject({ name: "o", path: "/o" });
  const make = (scopePattern: string, projectId = project.id) => store.createGrant({ projectId, branch: "main", toolKind: "shell", scopePattern, duration: "for_project" });
  const [a, b, c, kept] = [make("make seed"), make("make test"), make("x", other.id), make("make lint")];

  expect(store.revokeGrant(a.id, { by: "Ben", reason: "No longer needed" })).toBe(true);
  expect(store.revokeGrant(a.id, { by: "Mira" })).toBe(false);
  expect(store.revokeGrant(b.id)).toBe(true);
  store.revokeGrant(c.id);

  expect(store.listGrants({ projectId: project.id })).toEqual([kept]);
  const history = store.listRevokedGrants({ projectId: project.id });
  expect(history).toEqual([
    { ...b, revokedAt: expect.any(String) },
    { ...a, revokedAt: expect.any(String), revokedBy: "Ben", reason: "No longer needed" },
  ]);
  expect(Date.parse(history[0]!.revokedAt)).toBeGreaterThan(Date.now() - 5_000);
  expect(store.listRevokedGrants()).toHaveLength(3);
  expect(store.listRevokedGrants({ limit: 1 })).toHaveLength(1);
  store.close();
});
