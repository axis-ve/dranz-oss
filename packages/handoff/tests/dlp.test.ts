import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HandoffCompiler, redactSecrets } from "@dranz-oss/handoff";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe("Local DLP redactSecrets & HandoffCompiler egress scrubbing", () => {
  it("redacts high-confidence secrets while leaving normal TypeScript untouched", () => {
    const clean = `export function retry(attempt: number) { return Math.min(1000, 100 * 2 ** attempt); }`;
    const cleanRes = redactSecrets(clean);
    expect(cleanRes.redactionCount).toBe(0);
    expect(cleanRes.text).toBe(clean);

    const sample = [
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
      "AWS=AKIA1234567890ABCDEF",
      "gh=ghp_1234567890abcdefghijklmnopqrstuvwxyz",
      "ant=sk-ant-api03-abcdefghijklmnopqrstuvwx",
      "oai=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      ["str=", "sk", "_live_", "1234567890abcdefghij"].join(""),
      ["gcp=", "AIza", "SyA1234567890abcdefghijklmnopqrstuv"].join(""),
      ["jwt=", "eyJhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", "abcdefghijklmnop"].join(""),
      "Authorization: Bearer super_secret_bearer_token_12345",
      'VENICE_API_KEY="vk_super_secret_987654321"',
    ].join("\n");

    const res = redactSecrets(sample);
    expect(res.redactionCount).toBeGreaterThanOrEqual(9);
    expect(res.rulesHit).toContain("pem-private-key");
    expect(res.rulesHit).toContain("aws-access-key");
    expect(res.rulesHit).toContain("github-token");
    expect(res.rulesHit).toContain("anthropic-key");
    expect(res.rulesHit).toContain("openai-key");
    expect(res.rulesHit).toContain("stripe-key");
    expect(res.rulesHit).toContain("google-api-key");
    expect(res.rulesHit).toContain("jwt-token");
    expect(res.rulesHit).toContain("bearer-header");
    expect(res.rulesHit).toContain("env-secret-assign");
    expect(res.text).not.toContain("AKIA1234567890ABCDEF");
    expect(res.text).not.toContain("vk_super_secret_987654321");
    expect(res.text).not.toContain("MIIEowIBAAKCAQEA");
  });

  it("scrubs secrets automatically in HandoffCompiler for cloud targets and sets redactionApplied", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-dlp-"));
    tmpDirs.push(dir);
    const compiler = new HandoffCompiler();
    const packet = await compiler.compile({
      mode: "handoff",
      source: { provider: "claude", model: "opus", threadId: "t1" },
      targetProvider: "venice",
      targetModel: "llama-3.3-70b",
      targetCapabilities: {
        streaming: true,
        vision: false,
        tools: true,
        mcp: true,
        sessions: false,
        maxContextTokens: 128_000,
        billingKind: "api_metered",
      },
      privacyTier: "team_subscriptions",
      projectPath: dir,
      goal: "Debug auth error with key sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      turns: [{ role: "user", content: "Here is my token: ghp_1234567890abcdefghijklmnopqrstuvwxyz" }],
    });

    expect(packet.privacy.redactionApplied).toBe(true);
    expect(packet.goal).toContain("[REDACTED:openai-key]");
    expect(packet.conversationDigest.recentTurns[0]?.content).toContain("[REDACTED:github-token]");
  });
});
