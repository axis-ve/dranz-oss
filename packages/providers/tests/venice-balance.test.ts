import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { VeniceAdapter } from "@dranz-oss/providers";

const servers: http.Server[] = [];
afterEach(() => { for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); } });

type Answer = { status?: number; body: unknown };
async function venice({ limits, account }: { limits: Answer; account?: Answer }, apiKey: string | undefined = "test-key") {
  const asked: Array<[string, string | undefined]> = [];
  const server = http.createServer((req, res) => {
    asked.push([req.url!, req.headers.authorization]);
    const { status = 200, body } = (req.url === "/api_keys/rate_limits" ? limits : account) ?? { status: 401, body: { error: "Not for this key" } };
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return { asked, adapter: new VeniceAdapter({ apiKey: () => apiKey, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }) };
}

// The examples are from Venice's own documentation.
const limits = {
  data: {
    accessPermitted: true, apiTier: { id: "paid", isCharged: true }, balances: { USD: 50.23, DIEM: 90.5, BUNDLED_CREDITS: 25 },
    keyExpiration: "2027-06-01T00:00:00.000Z", nextEpochBegins: "2027-01-01T00:00:00.000Z", rateLimits: [],
  },
};
const account = { canConsume: true, consumptionCurrency: "DIEM", balances: { diem: 90.5, usd: 25, bundledCredits: 10, earnedCredits: 5 }, diemEpochAllocation: 100 };

describe("what is left on a Venice account", () => {
  it("gives every kind of money, the day's DIEM, and when the key ends", async () => {
    const { adapter, asked } = await venice({ limits: { body: limits }, account: { body: account } });
    expect(await adapter.balance()).toEqual({
      canSpend: true,
      parts: [
        { label: "Balance", left: 50.23 },
        { label: "DIEM", unit: "DIEM", left: 90.5, of: 100, refillsAt: "2027-01-01T00:00:00.000Z" },
        { label: "Included credits", left: 25 },
        { label: "Earned credits", left: 5 },
      ],
      keyExpiresAt: "2027-06-01T00:00:00.000Z",
    });
    expect(asked.sort()).toEqual([["/api_keys/rate_limits", "Bearer test-key"], ["/billing/balance", "Bearer test-key"]]);
  });

  it("works with a key that may not see the account, and says that a key never ends", async () => {
    const { adapter } = await venice({ limits: { body: { data: { ...limits.data, balances: { USD: 3, DIEM: 0, BUNDLED_CREDITS: 0 }, keyExpiration: null } } } });
    expect(await adapter.balance()).toEqual({ canSpend: true, parts: [{ label: "Balance", left: 3 }], keyExpiresAt: null });
  });

  it.each([
    ["Venice says the account cannot pay", limits, { ...account, canConsume: false }],
    ["the key may not spend", { data: { ...limits.data, accessPermitted: false } }, account],
    ["all is used up", { data: { ...limits.data, balances: { USD: 0, DIEM: 0 } } }, undefined],
  ])("says that nothing can be spent when %s", async (_why, forKey, forAccount) => {
    const { adapter } = await venice({ limits: { body: forKey }, ...(forAccount ? { account: { body: forAccount } } : {}) });
    expect((await adapter.balance())?.canSpend).toBe(false);
  });

  it("does not call a wrong key ready, although Venice gives its model list to anyone", async () => {
    const models = { status: 200, body: { data: [{ id: "m", type: "text" }] } };
    const wrong = await venice({ limits: { status: 401, body: { error: "Authentication failed" } }, account: models });
    expect(await wrong.adapter.probe()).toMatchObject({ available: false, reason: "Venice API key was rejected", models: [{ id: "m" }] });
    const right = await venice({ limits: { body: limits }, account: models });
    expect(await right.adapter.probe()).toMatchObject({ available: true });
    // Trouble at Venice says nothing about the key.
    const broken = await venice({ limits: { status: 500, body: {} }, account: models });
    expect(await broken.adapter.probe()).toMatchObject({ available: true });
  });

  it("asks nothing without a key, and does not invent a balance when Venice refuses or answers something else", async () => {
    const none = await venice({ limits: { body: limits } }, "");
    expect(await none.adapter.balance()).toBeUndefined();
    expect(none.asked).toEqual([]);
    await expect((await venice({ limits: { status: 401, body: {} } })).adapter.balance()).rejects.toThrow();
    await expect((await venice({ limits: { body: { data: {} } } })).adapter.balance()).rejects.toThrow();
  });
});
