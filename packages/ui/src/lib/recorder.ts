"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** What speech models expect. */
const RATE = 16_000;
const LEVEL_MS = 60;

export type MicProblem = "blocked" | "none" | "insecure" | "failed";

export const MIC_WORDS: Record<MicProblem, string> = {
  blocked: "The microphone is blocked. Allow it for this page, then try again.",
  none: "No microphone was found.",
  insecure: "A browser gives the microphone only to pages on this computer or on https.",
  failed: "The recording did not work. Try again.",
};

/** A WAV file with one channel of 16-bit samples: the one format every speech model reads without a converter. */
export function wavOf(samples: Float32Array, rate = RATE): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, word: string) => [...word].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([view], { type: "audio/wav" });
}

/** The browser decodes its own recording, and an audio context of 16 kHz resamples it on the way. */
async function toWav(recording: Blob): Promise<Blob> {
  const audio = new AudioContext({ sampleRate: RATE });
  try {
    const decoded = await audio.decodeAudioData(await recording.arrayBuffer());
    const mono = decoded.getChannelData(0).slice();
    for (let c = 1; c < decoded.numberOfChannels; c++) decoded.getChannelData(c).forEach((s, i) => { mono[i]! += s; });
    if (decoded.numberOfChannels > 1) mono.forEach((s, i) => { mono[i] = s / decoded.numberOfChannels; });
    return wavOf(mono);
  } finally {
    void audio.close();
  }
}

interface Take {
  recorder: MediaRecorder; stream: MediaStream; audio: AudioContext; timer: ReturnType<typeof setInterval>; parts: Blob[];
  /** Resolves when the recorder has given its last part, whether it was asked to stop or the microphone went away. */
  ended: Promise<void>;
}

const letGo = (stream?: MediaStream) => stream?.getTracks().forEach((track) => track.stop());

/** Records the microphone. `levels` holds how loud the last moments were, from 0 to 1. */
export function useRecorder({ bars = 20, maxSeconds = 300, onLimit }: { bars?: number; maxSeconds?: number; onLimit?: () => void } = {}) {
  const [state, setState] = useState<"idle" | "starting" | "recording">("idle");
  const [levels, setLevels] = useState<number[]>([]);
  const [seconds, setSeconds] = useState(0);
  const take = useRef<Take | null>(null);
  const attempt = useRef(0);
  const limit = useRef(onLimit);
  limit.current = onLimit;

  /** Lets the microphone go, so the browser's recording light goes out. */
  const release = useCallback(() => {
    attempt.current++;
    const now = take.current;
    take.current = null;
    if (now) {
      clearInterval(now.timer);
      letGo(now.stream);
      void now.audio.close();
    }
    setState("idle");
    setLevels([]);
    setSeconds(0);
    return now;
  }, []);

  useEffect(() => () => void release(), [release]);

  const start = useCallback(async (): Promise<MicProblem | undefined> => {
    if (!navigator.mediaDevices) return "insecure";
    // A recording that still runs would keep the microphone with nobody left to stop it.
    release();
    const mine = ++attempt.current;
    setState("starting");
    let stream: MediaStream | undefined;
    let audio: AudioContext | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      // Cancelled while the browser was still asking.
      if (mine !== attempt.current) { letGo(stream); return undefined; }
      audio = new AudioContext();
      const ear = audio.createAnalyser();
      ear.fftSize = 1024;
      audio.createMediaStreamSource(stream).connect(ear);
      const heard = new Float32Array(ear.fftSize);
      const began = performance.now();
      const recorder = new MediaRecorder(stream);
      const parts: Blob[] = [];
      recorder.ondataavailable = (event) => { if (event.data.size > 0) parts.push(event.data); };
      const ended = new Promise<void>((done) => { recorder.onstop = () => done(); });
      let told = false;
      const timer = setInterval(() => {
        ear.getFloatTimeDomainData(heard);
        const loud = Math.sqrt(heard.reduce((sum, s) => sum + s * s, 0) / heard.length);
        // Loudness is heard in steps of the same factor, so a whisper still shows.
        const level = Math.max(0, Math.min(1, (20 * Math.log10(loud + 1e-6) + 55) / 40));
        const gone = (performance.now() - began) / 1000;
        setLevels((all) => [...all, level].slice(-bars));
        setSeconds(Math.floor(gone));
        if (gone >= maxSeconds && !told) { told = true; limit.current?.(); }
      }, LEVEL_MS);
      take.current = { recorder, stream, audio, timer, parts, ended };
      recorder.start(1_000);
      setState("recording");
      return undefined;
    } catch (err) {
      // It can fail with the microphone already open.
      letGo(stream);
      if (audio && audio !== take.current?.audio) void audio.close();
      if (mine !== attempt.current) return undefined;
      release();
      const name = err instanceof DOMException ? err.name : "";
      return name === "NotAllowedError" || name === "SecurityError" ? "blocked" : name === "NotFoundError" ? "none" : "failed";
    }
  }, [bars, maxSeconds, release]);

  /** Ends the recording and gives it as a WAV file, or null when there is none. */
  const stop = useCallback(async (): Promise<Blob | null> => {
    const now = take.current;
    if (!now) { release(); return null; }
    // One that ended by itself, with the microphone unplugged, says nothing when it is asked to stop again.
    if (now.recorder.state !== "inactive") now.recorder.stop();
    await now.ended;
    // Unless it was cancelled meanwhile, and a new one may have begun.
    if (take.current === now) release();
    return now.parts.length > 0 ? toWav(new Blob(now.parts, { type: now.recorder.mimeType })) : null;
  }, [release]);

  return { state, levels, seconds, start, stop, cancel: release };
}
