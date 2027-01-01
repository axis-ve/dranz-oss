// @vitest-environment jsdom
import "./setup-dom.js";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as K from "@dranz-oss/ui";

it("writes a WAV file that other programs can read", async () => {
  const view = new DataView(await K.wavOf(new Float32Array([0, 1, -1, 2])).arrayBuffer());
  const text = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
  expect([text(0), text(8), text(36)]).toEqual(["RIFF", "WAVE", "data"]);
  expect([view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true), view.getUint32(40, true)]).toEqual([1, 16_000, 16, 8]);
  // What is too loud is held at the loudest value, and never wraps round.
  expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 32_767, -32_767, 32_767]);
});

/** A microphone and a recorder that behave as the browser's do. `stop()` on one that has ended does nothing at all. */
function fakeMic({ broken = false, endsAfterMs = 0 } = {}) {
  const tracks: Array<{ stop: () => void; stopped: boolean }> = [];
  let current: { stop: () => void } | undefined;
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator) as Navigator, {
    mediaDevices: {
      getUserMedia: async () => {
        const track = { stopped: false, stop() { this.stopped = true; } };
        tracks.push(track);
        return { getTracks: () => [track] };
      },
    },
  }));
  vi.stubGlobal("AudioContext", class {
    createAnalyser = () => ({ fftSize: 0, getFloatTimeDomainData() {} });
    createMediaStreamSource = () => ({ connect() {} });
    decodeAudioData = async () => ({ numberOfChannels: 1, getChannelData: () => new Float32Array([0, 1]) });
    close = async () => {};
  });
  vi.stubGlobal("MediaRecorder", class {
    state = "inactive";
    mimeType = "audio/webm";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    constructor() {
      if (broken) throw new DOMException("No such format", "NotSupportedError");
      current = this;
    }
    start() { this.state = "recording"; }
    stop() {
      if (this.state === "inactive") return;
      this.state = "inactive";
      setTimeout(() => {
        const data = new Blob(["sound"]);
        // jsdom's Blob cannot be read yet.
        Object.assign(Blob.prototype, { arrayBuffer: async () => new ArrayBuffer(4) });
        this.ondataavailable?.({ data });
        this.onstop?.();
      }, endsAfterMs);
    }
  });
  return { tracks, unplug: () => current!.stop() };
}

describe("a recording", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lets the microphone go when it cannot begin, and when another one begins", async () => {
    const failing = fakeMic({ broken: true });
    const first = renderHook(() => K.useRecorder());
    await act(async () => expect(await first.result.current.start()).toBe("failed"));
    expect([first.result.current.state, failing.tracks.map((track) => track.stopped)]).toEqual(["idle", [true]]);

    const { tracks } = fakeMic();
    const { result, unmount } = renderHook(() => K.useRecorder());
    await act(async () => void (await result.current.start()));
    await act(async () => void (await result.current.start()));
    expect(tracks.map((track) => track.stopped)).toEqual([true, false]);
    unmount();
    expect(tracks.map((track) => track.stopped)).toEqual([true, true]);
  });

  it("still gives what was said when the microphone was unplugged", async () => {
    const mic = fakeMic();
    const { result } = renderHook(() => K.useRecorder());
    await act(async () => void (await result.current.start()));
    await act(async () => { mic.unplug(); await new Promise((done) => setTimeout(done, 10)); });
    let clip: Blob | null = null;
    await act(async () => { clip = await Promise.race([result.current.stop(), new Promise<null>((done) => setTimeout(done, 1_000, null))]); });
    expect(clip).toBeInstanceOf(Blob);
    expect(result.current.state).toBe("idle");
  });

  it("is written down once when the time is up just after the button was pressed", async () => {
    // The press ends it, and the limit comes before the recorder has given its last part.
    fakeMic({ endsAfterMs: 300 });
    const onTranscribe = vi.fn(async () => "hello");
    render(<K.Composer onSubmit={() => {}}><K.ComposerInput /><K.ComposerMic onTranscribe={onTranscribe} maxSeconds={0.1} /></K.Composer>);
    fireEvent.click(screen.getByRole("button", { name: "Speak" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop and write it down" }));
    await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("hello"));
    expect(onTranscribe).toHaveBeenCalledOnce();
  });

  it("tells once that the time is up", async () => {
    fakeMic();
    const onLimit = vi.fn();
    const { result } = renderHook(() => K.useRecorder({ maxSeconds: 0, onLimit }));
    await act(async () => { await result.current.start(); await new Promise((done) => setTimeout(done, 250)); });
    expect(onLimit).toHaveBeenCalledOnce();
  });
});

describe("the microphone", () => {
  it("is there only when somebody listens", () => {
    render(<K.Composer onSubmit={() => {}} />);
    expect(screen.queryByRole("button", { name: "Speak" })).toBeNull();
  });

  it("opens the setup instead of recording while something is missing", async () => {
    const onTranscribe = vi.fn();
    render(<K.Composer onSubmit={() => {}} onTranscribe={onTranscribe} voiceSetup={<button type="button">Set up voice</button>} />);
    await userEvent.click(screen.getByRole("button", { name: "Speak" }));
    expect(screen.getByRole("button", { name: "Set up voice" })).toBeTruthy();
    expect(onTranscribe).not.toHaveBeenCalled();
  });

  it("says why when the browser gives no microphone", async () => {
    render(<K.Composer onSubmit={() => {}} onTranscribe={async () => ""} />);
    await userEvent.click(screen.getByRole("button", { name: "Speak" }));
    expect((await screen.findByRole("alert")).textContent).toBe(K.MIC_WORDS.insecure);
  });
});
