import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ProviderError, type ProviderId } from "@dranz-oss/protocol";
import { modelKey, withoutModelKeys } from "./model-keys.js";
import { findWhisper } from "./discovery.js";
import { runProgram } from "./process.js";
import { withoutSecrets } from "./sandbox-env.js";

/** Turns a recording into text. */
export interface SpeechToText {
  /** Who hears it: "This computer", "Venice". */
  readonly label: string;
  /** The recording stays on this computer. */
  readonly local: boolean;
  /** Undefined when it can listen, or what is missing. */
  missing(): Promise<"program" | "model" | "key" | undefined>;
  /** Takes a WAV file: 16 kHz, one channel, 16 bits. Gives an empty text when nobody spoke. */
  transcribe(wav: Uint8Array, opts?: { signal?: AbortSignal }): Promise<string>;
}

export interface SpeechModel {
  /** The file's name. */
  name: string;
  bytes: number;
  /** Where it is, once it is on this computer. */
  path?: string;
}

/** Ten minutes of 16 kHz speech, with some room. */
export const MAX_SPEECH_BYTES = 20 * 1024 * 1024;

const MODEL_LIST = "https://huggingface.co/api/models/ggerganov/whisper.cpp/tree/main";
const MODEL_FILES = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";
const MODEL_FILE = /^ggml-[\w.-]+\.bin$/;
const LIST_TIMEOUT_MS = 10_000;
/** The first run after an install prepares the graphics chip, which takes a while once. */
const WHISPER_TIMEOUT_MS = 120_000;
const API_TIMEOUT_MS = 60_000;

/** Where the models for whisper.cpp are kept. */
export const speechModelFolder = (env: NodeJS.ProcessEnv = process.env): string =>
  env.WHISPER_MODELS ?? path.join(env.HOME ?? os.homedir(), ".cache", "whisper.cpp");

/** The models on this computer, the largest and most exact first. */
export function installedSpeechModels(folder = speechModelFolder()): SpeechModel[] {
  const names = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  return names
    .filter((name) => MODEL_FILE.test(name))
    .map((name) => ({ name, path: path.join(folder, name), bytes: fs.statSync(path.join(folder, name)).size }))
    .sort((a, b) => b.bytes - a.bytes);
}

type RemoteFile = { path?: string; size?: number; lfs?: { oid?: string } | null };
async function remoteModels(): Promise<Array<{ name: string; bytes: number; sha256: string }>> {
  const res = await fetch(MODEL_LIST, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`The list of speech models could not be read (HTTP ${res.status}).`);
  return ((await res.json()) as RemoteFile[]).flatMap((f) =>
    f.path && MODEL_FILE.test(f.path) && f.size && f.lfs?.oid ? [{ name: f.path, bytes: f.size, sha256: f.lfs.oid }] : [],
  );
}

/** The models whisper.cpp publishes, smallest first, as they are listed now. */
export async function availableSpeechModels(): Promise<SpeechModel[]> {
  return (await remoteModels()).map(({ name, bytes }) => ({ name, bytes })).sort((a, b) => a.bytes - b.bytes);
}

/** Fetches one of the listed models, and keeps it only when it is exactly the published file. */
export async function downloadSpeechModel(
  name: string,
  opts: { folder?: string; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<SpeechModel> {
  const listed = (await remoteModels()).find((m) => m.name === name);
  if (!listed) throw new Error("That speech model is not on the list.");
  const folder = opts.folder ?? speechModelFolder();
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  const part = `${file}.${process.pid}.part`;
  const res = await fetch(MODEL_FILES + name, { signal: opts.signal });
  if (!res.ok || !res.body) throw new Error(`The speech model could not be downloaded (HTTP ${res.status}).`);
  const hash = createHash("sha256");
  let done = 0;
  try {
    const body = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]).on("data", (chunk: Buffer) => {
      hash.update(chunk);
      done += chunk.length;
      opts.onProgress?.(done, listed.bytes);
    });
    await pipeline(body, fs.createWriteStream(part), { signal: opts.signal });
    if (hash.digest("hex") !== listed.sha256) throw new Error("The speech model arrived damaged. Try again.");
    fs.renameSync(part, file);
  } finally {
    fs.rmSync(part, { force: true });
  }
  return { name, path: file, bytes: listed.bytes };
}

const FRAME = 480; // 30 ms at 16 kHz

/**
 * Whether somebody speaks in a 16 kHz WAV file. A speech model writes words even for silence and noise, so it is asked
 * only when there is something to hear: a voice is loud and quiet by turns, a fan or a hiss is not.
 */
export function hasSpeech(wav: Uint8Array): boolean {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const loudness: number[] = [];
  for (let at = 44; at + FRAME * 2 <= wav.byteLength; at += FRAME * 2) {
    let sum = 0;
    for (let i = 0; i < FRAME; i++) sum += (view.getInt16(at + i * 2, true) / 0x8000) ** 2;
    loudness.push(Math.sqrt(sum / FRAME));
  }
  const quiet = [...loudness].sort((a, b) => a - b)[Math.floor(loudness.length * 0.1)] ?? 0;
  return loudness.filter((l) => l > Math.max(0.006, quiet * 2.5)).length >= 5;
}

/** What whisper writes for silence and noise: "[BLANK_AUDIO]", "(wind blowing)", "♪". */
const NOT_SPEECH = /\[[^\]]*\]|\([^)]*\)|♪+/g;
const spokenText = (text: string) => (text.replace(NOT_SPEECH, "").trim() ? text.replace(/\[BLANK_AUDIO\]/g, "") : "").replace(/\s+/g, " ").trim();

export interface WhisperCppOptions {
  /** `whisper-cli`. Found by itself when it is installed. */
  binaryPath?: string;
  /** A model file. Left out, the largest one in `speechModelFolder()`. */
  modelPath?: string | (() => string | undefined);
}

/** Listens on this computer with whisper.cpp. Each recording is one short run, so nothing stays open in between. */
export function createWhisperCpp(opts: WhisperCppOptions = {}): SpeechToText {
  const model = () => (typeof opts.modelPath === "function" ? opts.modelPath() : opts.modelPath) ?? installedSpeechModels()[0]?.path;
  const program = async () => opts.binaryPath ?? (await findWhisper())?.path;
  return {
    label: "This computer",
    local: true,
    async missing() {
      if (!(await program())) return "program";
      return model() ? undefined : "model";
    },
    async transcribe(wav, { signal } = {}) {
      if (!hasSpeech(wav)) return "";
      const [bin, file] = [await program(), model()];
      if (!bin) throw new Error("whisper.cpp is not installed.");
      if (!file) throw new Error("There is no speech model on this computer yet.");
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-speech-"));
      try {
        const clip = path.join(folder, "clip.wav");
        fs.writeFileSync(clip, wav, { mode: 0o600 });
        const { stdout } = await runProgram(bin, ["-m", file, "-f", clip, "-l", "auto", "-nt", "-np", "-sns"], {
          env: withoutModelKeys(withoutSecrets(process.env)),
          timeoutMs: WHISPER_TIMEOUT_MS,
          signal,
        });
        return spokenText(stdout);
      } finally {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}

export interface SpeechApiOptions {
  provider: ProviderId;
  label: string;
  /** Up to and with `/v1`. */
  baseUrl: string;
  apiKey: string | undefined | (() => string | undefined);
  /** The model's id, or a way to read one from the server's own list. */
  model: string | (() => Promise<string>);
}

/** Sends the recording to any server with OpenAI's `/audio/transcriptions`, such as Venice. It leaves this computer. */
export function createSpeechApi(opts: SpeechApiOptions): SpeechToText {
  if (typeof opts.apiKey === "string") modelKey(opts.apiKey);
  const key = () => modelKey(typeof opts.apiKey === "function" ? opts.apiKey() : opts.apiKey);
  return {
    label: opts.label,
    local: false,
    missing: async () => (key() ? undefined : "key"),
    async transcribe(wav, { signal } = {}) {
      if (!hasSpeech(wav)) return "";
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "clip.wav");
      form.set("model", typeof opts.model === "string" ? opts.model : await opts.model());
      form.set("response_format", "json");
      const limit = AbortSignal.timeout(API_TIMEOUT_MS);
      const res = await fetch(`${opts.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`, {
        method: "POST", headers: { Authorization: `Bearer ${key() ?? ""}` }, body: form, signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      if (!res.ok) {
        throw new ProviderError(res.status === 401 ? `${opts.label} did not accept the key.` : `${opts.label} could not read the recording (HTTP ${res.status}).`, {
          code: res.status === 401 ? "auth_failed" : "provider_error", provider: opts.provider, status: res.status, retryable: res.status >= 500,
        });
      }
      return spokenText(String(((await res.json()) as { text?: unknown }).text ?? ""));
    },
  };
}
