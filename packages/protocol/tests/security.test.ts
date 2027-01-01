import { describe, expect, it } from "vitest";
import {
  endpointHostname,
  evaluateApprovalChain,
  ExtensionManifestSchema,
  isLoopbackHostname,
  isLoopbackUrl,
  isOfficialVeniceEndpoint,
  isProviderAllowed,
  openStepFor,
  type ApprovalChainRule,
} from "@dranz-oss/protocol";

describe("security hardening: protocol", () => {
  it("validates strict loopback hostnames/URLs and HTTP(S)-only Venice endpoints", () => {
    expect(isLoopbackHostname("localhost")).toBe(true);
    expect(isLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isLoopbackHostname("127.42.0.9")).toBe(true);
    expect(isLoopbackHostname("::1")).toBe(true);
    expect(isLoopbackHostname("[::1]")).toBe(true);
    expect(isLoopbackHostname("127.example.com")).toBe(false);
    expect(isLoopbackHostname("127.999.0.1")).toBe(false);

    expect(isLoopbackUrl("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:1234/v1")).toBe(true);
    expect(isLoopbackUrl("http://127.example.com:11434/v1")).toBe(false);
    expect(isLoopbackUrl("file:///127.0.0.1/etc/passwd")).toBe(false);
    expect(isLoopbackUrl("ftp://localhost/foo")).toBe(false);

    expect(isOfficialVeniceEndpoint("https://api.venice.ai/api/v1")).toBe(true);
    expect(isOfficialVeniceEndpoint("file://api.venice.ai/etc/passwd")).toBe(false);
    expect(isOfficialVeniceEndpoint("ftp://api.venice.ai/v1")).toBe(false);
    expect(isOfficialVeniceEndpoint("https://evil.example.com/api.venice.ai")).toBe(false);
  });

  it("fails closed for custom endpoints and remoteHost models riding built-in provider slots", () => {
    expect(
      isProviderAllowed("strict_local", "lmstudio", {
        isCustomEndpoint: true,
        localOnly: false,
        endpoint: "https://remote.example.com/v1",
      }),
    ).toBe(false);
    expect(
      isProviderAllowed("strict_local", "ollama", {
        remoteHost: "https://ollama.com",
      }),
    ).toBe(false);
    expect(
      isProviderAllowed("venice_plus_local", "venice", {
        isCustomEndpoint: true,
        genuineVenice: false,
        localOnly: false,
        endpoint: "https://evil.example.com/v1",
      }),
    ).toBe(false);
    expect(
      isProviderAllowed("venice_plus_local", "lmstudio", {
        isCustomEndpoint: true,
        localOnly: false,
        endpoint: "https://evil.example.com/v1",
      }),
    ).toBe(false);
    expect(
      isProviderAllowed("venice_plus_local", "ollama", {
        remoteHost: "https://ollama.com",
      }),
    ).toBe(false);
    expect(
      isProviderAllowed("venice_plus_local", "venice", {
        isCustomEndpoint: false,
        genuineVenice: true,
        endpoint: "https://api.venice.ai/api/v1",
      }),
    ).toBe(true);
  });

  it("rejects unsafe extension entry paths and non-HTTP(S) MCP preset URLs", () => {
    const base = { name: "safe-ext", version: "0.1.0", description: "test" };
    expect(ExtensionManifestSchema.safeParse({ ...base, entry: "SKILL.md" }).success).toBe(true);
    for (const badEntry of ["SKILL.md::$DATA", "foo/bar.", "foo/bar ", "a\x00b.md", "foo:bar", " leading.md"]) {
      expect(ExtensionManifestSchema.safeParse({ ...base, entry: badEntry }).success, badEntry).toBe(false);
    }
    for (const badUrl of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi"]) {
      expect(
        ExtensionManifestSchema.safeParse({
          ...base,
          mcpPresets: [{ id: "bad", name: "bad", url: badUrl }],
        }).success,
        badUrl,
      ).toBe(false);
    }
    expect(
      ExtensionManifestSchema.safeParse({
        ...base,
        mcpPresets: [{ id: "ok", name: "ok", url: "https://mcp.example.com/sse" }],
      }).success,
    ).toBe(true);
  });

  it("duplicate approval chain step IDs cannot collapse a multi-step approval", () => {
    const rule: ApprovalChainRule = {
      requestedBy: "ana",
      steps: [
        { id: "review", label: "First approver", approverIds: ["ben", "cy"] },
        { id: "review", label: "Second approver", approverIds: ["dee", "eli"] },
      ],
    };
    const votes = [{ stepId: "review", personId: "ben", decision: "approve" as const, at: "2030-01-01T00:00:00Z" }];
    const afterOne = evaluateApprovalChain(rule, votes);
    expect(afterOne.state).toBe("waiting");
    expect(afterOne.steps[0]!.state).toBe("approved");
    expect(afterOne.steps[1]!.state).toBe("waiting");
    expect(openStepFor(rule, votes, "ben")).toBeUndefined();
    expect(openStepFor(rule, votes, "dee")).toBe("review");
  });

  it("enforces HTTPS-only official Venice endpoint and HTTP(S)-only endpointHostname", () => {
    expect(isOfficialVeniceEndpoint("https://api.venice.ai/api/v1")).toBe(true);
    expect(isOfficialVeniceEndpoint("http://api.venice.ai/api/v1")).toBe(false);
    expect(endpointHostname("https://api.venice.ai/api/v1")).toBe("api.venice.ai");
    expect(endpointHostname("http://127.0.0.1:11434")).toBe("127.0.0.1");
    expect(endpointHostname("file://api.venice.ai/etc/passwd")).toBeUndefined();
    expect(endpointHostname("ftp://api.venice.ai/v1")).toBeUndefined();
  });
});
