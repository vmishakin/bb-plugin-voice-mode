// @vitest-environment jsdom
// The connect / disconnect cues: a warm rising two-note bloop (sine), a
// quieter falling triangle exit, and the on/off setting; no-ops without Web Audio.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeParam {
  events: Array<[string, number]> = [];
  setValueAtTime(value: number, _time: number) {
    this.events.push(["set", value]);
  }
  exponentialRampToValueAtTime(value: number, _time: number) {
    this.events.push(["ramp", value]);
  }
}
class FakeOscillator {
  type = "";
  frequency = new FakeParam();
  connected: unknown = null;
  start() {}
  stop() {}
  connect(dest: unknown) {
    this.connected = dest;
    return dest;
  }
}
class FakeGain {
  gain = new FakeParam();
  connect(dest: unknown) {
    return dest;
  }
}
class FakeFilter {
  type = "";
  frequency = new FakeParam();
  connect(dest: unknown) {
    return dest;
  }
}

let oscillators: FakeOscillator[] = [];
let filters: FakeFilter[] = [];
let gains: FakeGain[] = [];
let contexts = 0;

class FakeAudioContext {
  currentTime = 0;
  state = "running";
  destination = {};
  constructor() {
    contexts++;
  }
  resume() {
    return Promise.resolve();
  }
  createOscillator() {
    const osc = new FakeOscillator();
    oscillators.push(osc);
    return osc;
  }
  createGain() {
    const gain = new FakeGain();
    gains.push(gain);
    return gain;
  }
  createBiquadFilter() {
    const filter = new FakeFilter();
    filters.push(filter);
    return filter;
  }
}

beforeEach(() => {
  oscillators = [];
  filters = [];
  gains = [];
  contexts = 0;
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sound cues", () => {
  it("plays a warm rising two-note connect and a darker falling disconnect", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    const cues = await import("../sounds");

    cues.playConnectCue();
    expect(oscillators).toHaveLength(2);
    expect(oscillators.every((o) => o.type === "sine")).toBe(true);
    expect(oscillators[0]!.frequency.events).toEqual([
      ["set", 523.25],
      ["ramp", 554],
    ]);
    expect(oscillators[1]!.frequency.events).toEqual([
      ["set", 783.99],
      ["ramp", 831],
    ]);
    expect(filters[0]!.type).toBe("lowpass");
    expect((filters[0] as unknown as { frequency: { value: number } }).frequency.value).toBe(3200);
    expect(gains.some((g) => g.gain.events.some(([, v]) => v === 0.05))).toBe(true);

    oscillators = [];
    filters = [];
    gains = [];
    cues.playDisconnectCue();
    expect(oscillators).toHaveLength(2);
    expect(oscillators.every((o) => o.type === "triangle")).toBe(true);
    expect(oscillators[0]!.frequency.events).toEqual([
      ["set", 659.25],
      ["ramp", 540],
    ]);
    expect((filters[0] as unknown as { frequency: { value: number } }).frequency.value).toBe(1900);
    // The exit is quieter than the entry.
    expect(gains.some((g) => g.gain.events.some(([, v]) => v === 0.04))).toBe(true);
    expect(gains.some((g) => g.gain.events.some(([, v]) => v === 0.05))).toBe(false);
  });

  it("waits for interrupted audio to resume and uses the resumed clock", async () => {
    let release!: () => void;
    class Interrupted extends FakeAudioContext {
      state = "interrupted";
      resume() {
        return new Promise<void>(resolve => { release = () => { this.state = "running"; this.currentTime = 50; resolve(); }; });
      }
    }
    vi.stubGlobal("AudioContext", Interrupted);
    const cues = await import("../sounds");
    cues.primeCues();
    cues.playDisconnectCue();
    expect(oscillators).toHaveLength(0);
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(oscillators).toHaveLength(2);
    expect(oscillators[0]!.type).toBe("triangle");
  });

  it("drops an obsolete connect cue if disconnect was requested while resuming", async () => {
    let release!: () => void;
    class Suspended extends FakeAudioContext {
      state = "suspended";
      resume() { return new Promise<void>(resolve => { release = () => { this.state = "running"; resolve(); }; }); }
    }
    vi.stubGlobal("AudioContext", Suspended);
    const cues = await import("../sounds");
    cues.playConnectCue();
    cues.playDisconnectCue();
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(oscillators).toHaveLength(2);
    expect(oscillators.every(o => o.type === "triangle")).toBe(true);
  });

  it("recreates a closed context instead of scheduling into it", async () => {
    let current!: FakeAudioContext;
    class Closeable extends FakeAudioContext { constructor() { super(); current = this; } }
    vi.stubGlobal("AudioContext", Closeable);
    const cues = await import("../sounds");
    cues.primeCues();
    current.state = "closed";
    cues.playDisconnectCue();
    expect(contexts).toBe(2);
    expect(oscillators).toHaveLength(2);
  });

  it("turns off with the Sound cues setting", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    const cues = await import("../sounds");
    cues.setCuesEnabled(false);
    cues.primeCues();
    cues.playConnectCue();
    cues.playDisconnectCue();
    expect(contexts).toBe(0);
    expect(oscillators).toHaveLength(0);
  });

  it("primes the context on the start click and is silent without Web Audio", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    let cues = await import("../sounds");
    cues.primeCues();
    expect(contexts).toBe(1);

    vi.resetModules();
    vi.stubGlobal("AudioContext", undefined);
    cues = await import("../sounds");
    expect(() => {
      cues.primeCues();
      cues.playConnectCue();
      cues.playDisconnectCue();
    }).not.toThrow();
  });
});
