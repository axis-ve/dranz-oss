import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { probeOllama } from "@dranz-oss/providers";

it("lists the models that can search by meaning, and says nothing when an older Ollama does not tell", async () => {
  let models: object[] = [
    { name: "talks", capabilities: ["completion", "tools"] },
    { name: "embeds", capabilities: ["embedding"] },
  ];
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ models })));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  expect(await probeOllama(at)).toMatchObject({ models: ["talks", "embeds"], embeddingModels: ["embeds"] });
  models = [{ name: "talks" }];
  expect((await probeOllama(at)).embeddingModels).toBeUndefined();
  server.close();
});
