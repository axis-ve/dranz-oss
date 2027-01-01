import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpeechApi, createWhisperCpp, downloadSpeechModel, hasSpeech, installedSpeechModels } from "@dranz-oss/providers";

const folders: string[] = [];
const folder = () => {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), "speech-test-"));
  folders.push(made);
  return made;
};
afterEach(() => {
  vi.unstubAllGlobals();
  for (const made of folders.splice(0)) fs.rmSync(made, { recursive: true, force: true });
});

/** Two seconds at 16 kHz, as loud at each moment as `loud` says. */
function wav(loud: (seconds: number) => number): Uint8Array {
  const samples = 32_000;
  const bytes = Buffer.alloc(44 + samples * 2);
  for (let i = 0; i < samples; i++) bytes.writeInt16LE(Math.round(Math.sin(i * 0.4) * loud(i / 16_000) * 32_000), 44 + i * 2);
  return bytes;
}
const voice = wav((s) => (Math.floor(s * 4) % 2 ? 0.3 : 0.001));

it("hears a voice, and neither silence nor a steady hum", () => {
  expect(hasSpeech(voice)).toBe(true);
  expect(hasSpeech(wav(() => 0))).toBe(false);
  expect(hasSpeech(wav(() => 0.1))).toBe(false);
  expect(hasSpeech(new Uint8Array(10))).toBe(false);
});

describe.skipIf(process.platform === "win32")("whisper.cpp", () => {
  const program = (script: string) => {
    const file = path.join(folder(), "whisper-cli");
    fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return file;
  };

  it("gives the words, leaves no recording behind, and never asks it about silence", async () => {
    const log = path.join(folder(), "clips");
    const binaryPath = program(`echo "$4" >> ${log}; echo " Run the tests. [BLANK_AUDIO]"`);
    const speech = createWhisperCpp({ binaryPath, modelPath: "/models/any.bin" });
    expect(await speech.transcribe(voice)).toBe("Run the tests.");
    const [clip] = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(clip).toMatch(/clip\.wav$/);
    expect(fs.existsSync(path.dirname(clip!))).toBe(false);
    expect(await speech.transcribe(wav(() => 0))).toBe("");
    expect(fs.readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("can be stopped", async () => {
    const speech = createWhisperCpp({ binaryPath: program("sleep 30"), modelPath: "/models/any.bin" });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    await expect(speech.transcribe(voice, { signal: stop.signal })).rejects.toThrow(/stopped/);
  });
});

it("keeps a model only when it is exactly the published file", async () => {
  const file = Buffer.from("a speech model");
  const list = (oid: string) => [{ path: "ggml-any.bin", size: file.length, lfs: { oid } }, { path: "README.md", size: 3 }];
  let oid = createHash("sha256").update(file).digest("hex");
  vi.stubGlobal("fetch", async (url: string) => (String(url).includes("/api/") ? Response.json(list(oid)) : new Response(file)));
  const into = folder();
  await downloadSpeechModel("ggml-any.bin", { folder: into });
  expect(installedSpeechModels(into).map((m) => m.name)).toEqual(["ggml-any.bin"]);
  oid = "0".repeat(64);
  const other = folder();
  await expect(downloadSpeechModel("ggml-any.bin", { folder: other })).rejects.toThrow(/damaged/);
  expect(fs.readdirSync(other)).toEqual([]);
  await expect(downloadSpeechModel("../../etc/passwd", { folder: other })).rejects.toThrow(/not on the list/);
});

it("sends the recording to a service in the common format, and says when the key is wrong", async () => {
  const seen: Array<{ path?: string; key?: string; body: string }> = [];
  let status = 200;
  const server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("latin1").on("data", (part) => (body += part)).on("end", () => {
      seen.push({ path: req.url, key: req.headers.authorization, body });
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ text: " Run the tests. " }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const speech = createSpeechApi({ provider: "venice", label: "Venice", baseUrl, apiKey: "test-key", model: "listens" });
  expect(speech.local).toBe(false);
  expect(await speech.transcribe(voice)).toBe("Run the tests.");
  expect(seen[0]).toMatchObject({ path: "/v1/audio/transcriptions", key: "Bearer test-key" });
  expect(seen[0]!.body).toContain('name="model"\r\n\r\nlistens');
  expect(await speech.transcribe(wav(() => 0))).toBe("");
  expect(seen).toHaveLength(1);
  status = 401;
  await expect(speech.transcribe(voice)).rejects.toThrow("Venice did not accept the key.");
  server.close();
});
