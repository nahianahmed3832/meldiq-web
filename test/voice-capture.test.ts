import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceRecorder } from "../src/sync/voice";

afterEach(() => vi.unstubAllGlobals());

describe("voice capture privacy", () => {
  it("stops a microphone granted after the recording was cancelled", async () => {
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] };
    let grant!: (stream: unknown) => void;
    const permission = new Promise(resolve => { grant = resolve; });
    const mediaRecorder = vi.fn();
    vi.stubGlobal("MediaRecorder", Object.assign(mediaRecorder, { isTypeSupported: () => true }));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => permission } });
    const recorder = new VoiceRecorder(vi.fn());
    const start = recorder.start();

    recorder.cancel();
    grant(stream);
    await start;

    expect(stop).toHaveBeenCalledOnce();
    expect(mediaRecorder).not.toHaveBeenCalled();
  });

  it("releases the microphone if the browser cannot construct a recorder", async () => {
    const stop = vi.fn();
    class UnavailableRecorder {
      static isTypeSupported() { return true; }
      constructor() { throw new Error("Unable to record"); }
    }
    vi.stubGlobal("MediaRecorder", UnavailableRecorder);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } });
    const recorder = new VoiceRecorder(vi.fn());

    await expect(recorder.start()).rejects.toThrow("Unable to record");
    expect(stop).toHaveBeenCalledOnce();
  });
});
