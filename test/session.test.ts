import { afterEach, expect, it, vi } from "vitest";
import type { ServerToBrowser } from "../server";
import { BARGE_IN_CHUNKS } from "../audio";
import { VoiceSession } from "../session";

const guard = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn() }));
vi.mock("../microphone-guard", () => ({ acquireVoiceMicrophone: guard.acquire }));
guard.acquire.mockImplementation(async () => guard.release);

const audio = vi.hoisted(() => ({
  enqueue: vi.fn(),
  interrupt: vi.fn(),
  startMic: vi.fn(),
  player: null as {
    playing: boolean;
    hasQueuedSpeech: boolean;
    onActive: (() => void) | null;
    onIdle: (() => void) | null;
  } | null,
}));

vi.mock("../audio", () => ({
  BARGE_IN_CHUNKS: 5,
  BARGE_IN_RMS: 0.04,
  startMic: audio.startMic,
  Player: class {
    readonly ready = Promise.resolve("worklet");
    playing = false;
    hasQueuedSpeech = false;
    onActive: (() => void) | null = null;
    onIdle: (() => void) | null = null;
    enqueue = audio.enqueue;
    constructor() { audio.player = this; }
    interrupt() {
      audio.interrupt();
      this.hasQueuedSpeech = false;
      if (!this.playing) return;
      this.playing = false;
      this.onIdle?.();
    }
    async close() {}
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function connect() {
  let browser!: Socket;
  class Socket {
    static OPEN = 1;
    readyState = Socket.OPEN;
    onmessage!: (event: { data: string }) => Promise<void>;
    onerror!: () => void;
    onclose!: (event: { code: number; reason: string }) => void;
    send = vi.fn();
    close() {
      this.readyState = 3;
    }
    constructor() { browser = this; }
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("window", { location: { href: "http://localhost" } });
  let mic!: (pcm: string, rms: number) => void;
  audio.startMic.mockImplementation(async (_rate, _isMuted, onChunk) => {
    mic = onChunk;
    return async () => {};
  });

  const session = new VoiceSession("thr_test");
  await session.start();
  const receive = (message: ServerToBrowser) => browser.onmessage({ data: JSON.stringify(message) });
  const close = async (code = 1000, reason = "") => {
    browser.readyState = 3;
    browser.onclose({ code, reason });
    await flush();
  };
  const say = (rms: number) => mic("input", rms);
  return { session, browser, receive, close, say };
}

async function start(speechSensitivity?: "low" | "medium" | "high") {
  const { session, receive, close, say } = await connect();
  await receive({ type: "READY", inputHz: 24000, outputHz: 24000, ...(speechSensitivity ? { speechSensitivity } : {}) });
  const playback = audio.player!;
  const activate = () => {
    playback.playing = true;
    playback.onActive?.();
  };
  const receiveAudio = (frame: string, pts?: number) => receive({ type: "AUDIO", base64Data: frame, pts });
  return { session, receive, receiveAudio, playback, activate, say, close };
}

it("reports client startup milestones without starting the mic before READY", async () => {
  const { session, browser, receive } = await connect();
  expect(audio.startMic).not.toHaveBeenCalled();
  await receive({ type: "READY", inputHz: 24000, outputHz: 24000 });
  const reports = browser.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((m) => m.type === "CONNECTION_TIMING");
  expect(reports.at(-1)?.timing).toMatchObject({ outcome: "connected", marks: {
    teardown_done: expect.any(Number), socket_start: expect.any(Number), ready: expect.any(Number),
    player_start: expect.any(Number), player_ready: expect.any(Number), mic_start: expect.any(Number),
    mic_ready: expect.any(Number), live: expect.any(Number),
  } });
  expect(reports.length).toBeLessThan(20);
  await session.stop();
});

it("does not open a voice connection when the microphone guard refuses a dictation conflict", async () => {
  guard.acquire.mockResolvedValueOnce(null);
  const { session, browser } = await connect();
  expect(browser).toBeUndefined();
  expect(session.state.phase).toBe("off");
  expect(audio.startMic).not.toHaveBeenCalled();
});

it("keeps its microphone ownership until late permission completion has released capture", async () => {
  const { session, receive } = await connect();
  let grant!: (stop: () => Promise<void>) => void;
  audio.startMic.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
  const starting = receive({ type: "READY", inputHz: 24000, outputHz: 24000 });
  await flush();
  const stopping = session.stop();
  await flush();
  expect(guard.release).not.toHaveBeenCalled();
  const stop = vi.fn(async () => {});
  grant(stop);
  await Promise.all([starting, stopping]);
  expect(stop).toHaveBeenCalledOnce();
  expect(guard.release).toHaveBeenCalledOnce();
});

it("does not let a failed telemetry send break listening or cleanup", async () => {
  const { session, browser, receive } = await connect();
  browser.send.mockImplementation((raw) => {
    if (JSON.parse(raw).type === "CONNECTION_TIMING") throw new Error("socket backpressure");
  });
  await receive({ type: "READY", inputHz: 24000, outputHz: 24000 });
  expect(session.state.phase).toBe("listening");
  await session.stop();
  expect(session.state.phase).toBe("off");
});

it("reports permission failure without including error text in timing records", async () => {
  const { session, browser, receive } = await connect();
  audio.startMic.mockRejectedValueOnce(new Error("private error details"));
  await receive({ type: "READY", inputHz: 24000, outputHz: 24000 });
  const reports = browser.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((m) => m.type === "CONNECTION_TIMING");
  expect(reports.at(-1)?.timing.outcome).toBe("error");
  expect(reports.at(-1)?.timing.marks.live).toBeUndefined();
  expect(JSON.stringify(reports)).not.toContain("private error details");
  expect(session.state.phase).toBe("error");
});

it("reports cancelled startup and ignores late permission completion, releasing its mic", async () => {
  const { session, browser, receive } = await connect();
  let grant!: (stop: () => Promise<void>) => void;
  audio.startMic.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
  const starting = receive({ type: "READY", inputHz: 24000, outputHz: 24000 });
  await flush();
  const stopping = session.stop();
  const stop = vi.fn(async () => {});
  grant(stop);
  await Promise.all([starting, stopping]);
  expect(stop).toHaveBeenCalledOnce();
  expect(session.state.phase).toBe("off");
  const reports = browser.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((m) => m.type === "CONNECTION_TIMING");
  expect(reports.at(-1)?.timing.outcome).toBe("cancelled");
  expect(reports.at(-1)?.timing.marks.live).toBeUndefined();
});

it("ignores quiet rustling and brief clicks at low sensitivity but still allows sustained speech to interrupt", async () => {
  const { session, receiveAudio, activate, say } = await start("low");
  await receiveAudio("reply");
  activate();
  for (let i = 0; i < 20; i++) say(0.05);
  expect(audio.interrupt).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) say(0.2);
  say(0);
  expect(audio.interrupt).not.toHaveBeenCalled();
  for (let i = 0; i < 8; i++) say(0.12);
  expect(audio.interrupt).toHaveBeenCalledTimes(1);
  await session.stop();
});

it("uses legacy sensitivity if a newer backend sends an unknown preset", async () => {
  const { session, receiveAudio, activate, say } = await start("future" as "high");
  await receiveAudio("reply");
  activate();
  for (let i = 0; i < BARGE_IN_CHUNKS; i++) say(0.1);
  expect(audio.interrupt).toHaveBeenCalledTimes(1);
  await session.stop();
});

it.each([["medium", 0.06, 6], ["high", 0.04, 5]] as const)(
  "uses the %s local threshold and duration",
  async (sensitivity, rms, chunks) => {
    const { session, receiveAudio, activate, say } = await start(sensitivity);
    await receiveAudio("reply");
    activate();
    for (let i = 0; i < 20; i++) say(rms - 0.001);
    expect(audio.interrupt).not.toHaveBeenCalled();
    for (let i = 0; i < chunks - 1; i++) say(rms + 0.001);
    expect(audio.interrupt).not.toHaveBeenCalled();
    say(rms + 0.001);
    expect(audio.interrupt).toHaveBeenCalledTimes(1);
    await session.stop();
  },
);

it("waits for audible output and resumes after two quiet mic chunks following barge-in", async () => {
  const { session, receiveAudio, activate, say } = await start();
  const phases: string[] = [];
  session.subscribe(() => phases.push(session.getState().phase));
  await receiveAudio("first", 480);
  expect(audio.enqueue).toHaveBeenLastCalledWith("first", 480);
  expect(session.getState().phase).toBe("listening");
  activate();
  for (let i = 0; i < BARGE_IN_CHUNKS; i++) say(0.1);
  await receiveAudio("dropped");
  say(0);
  await receiveAudio("also dropped");
  expect(audio.enqueue).toHaveBeenCalledTimes(1);
  say(0);
  await receiveAudio("next");
  expect(audio.enqueue).toHaveBeenLastCalledWith("next", undefined);
  activate();
  expect(phases).toEqual(["speaking", "listening", "speaking"]);
  await session.stop();
});

it("interrupts queued speech during quiet playback, before mic silence resets the speech count", async () => {
  const { session, receive, receiveAudio, playback, activate, say } = await start();
  await receiveAudio("later speech");
  activate();
  playback.playing = false;
  playback.onIdle?.();
  playback.hasQueuedSpeech = true;
  expect(session.getState().phase).toBe("listening");

  for (let i = 0; i < BARGE_IN_CHUNKS; i++) say(0.1);
  expect(audio.interrupt).toHaveBeenCalledTimes(1);
  expect(playback.hasQueuedSpeech).toBe(false);
  expect(session.getState().phase).toBe("listening");
  say(0);
  await receive({ type: "TRANSCRIPT", role: "user", text: "wait" });
  await receiveAudio("old reply");
  expect(audio.enqueue).toHaveBeenCalledTimes(1);
  say(0);
  await receiveAudio("new reply");
  expect(audio.enqueue).toHaveBeenLastCalledWith("new reply", undefined);
  await session.stop();
});

it("keeps dropping the interrupted reply when its transcript deltas arrive mid barge-in", async () => {
  const { session, receive, receiveAudio, activate, say } = await start();
  await receiveAudio("reply");
  activate();
  for (let i = 0; i < BARGE_IN_CHUNKS; i++) say(0.1);
  expect(audio.interrupt).toHaveBeenCalledTimes(1);
  // GPT-Live keeps streaming captions of the reply the user talked over.
  await receive({ type: "TRANSCRIPT", role: "assistant", text: "Sure, I" });
  say(0); // a dip between syllables
  await receiveAudio("rest of the old reply");
  expect(audio.enqueue).toHaveBeenCalledTimes(1);
  say(0);
  await receiveAudio("new reply");
  expect(audio.enqueue).toHaveBeenLastCalledWith("new reply", undefined);
  await session.stop();
});

it.each(["empty", "trailing silent PCM"])("does not latch barge-in for %s and keeps the next reply's first audio", async (queue) => {
  const { session, receiveAudio, playback, activate, say } = await start();
  if (queue === "trailing silent PCM") {
    activate();
    await receiveAudio("silence");
    playback.playing = false;
    playback.onIdle?.();
  }
  expect(playback.hasQueuedSpeech).toBe(false);
  for (let i = 0; i < BARGE_IN_CHUNKS; i++) say(0.1);
  expect(audio.interrupt).not.toHaveBeenCalled();
  say(0); // One quiet chunk would not release the barge-in latch.
  await receiveAudio("new reply starts");
  expect(audio.enqueue).toHaveBeenLastCalledWith("new reply starts", undefined);
  activate();
  expect(session.getState().phase).toBe("speaking");
  await session.stop();
});

it("does not flash speaking when mic speech starts while assistant audio is buffering", async () => {
  const { session, receive, receiveAudio, activate, say } = await start();
  const phases: string[] = [];
  session.subscribe(() => phases.push(session.getState().phase));
  await receiveAudio("buffering");
  for (let i = 0; i < BARGE_IN_CHUNKS; i++) say(0.1);
  activate();
  expect(phases).toEqual([]);
  await receiveAudio("dropped");
  expect(audio.enqueue).toHaveBeenCalledTimes(1);

  await receive({ type: "INTERRUPTION" });
  say(0);
  await receiveAudio("new response");
  activate();
  expect(phases).toEqual(["speaking"]);
  await session.stop();
});

it("shows an error when the websocket closes cleanly before READY", async () => {
  const { session, close } = await connect();
  await close(1000, "");
  expect(session.getState()).toMatchObject({
    phase: "error",
    caption: "Could not reach the Voice Mode backend",
  });
});

it("includes the close reason when the websocket closes before READY", async () => {
  const { session, close } = await connect();
  await close(1008, "Forbidden");
  expect(session.getState()).toMatchObject({
    phase: "error",
    caption: "Could not reach the Voice Mode backend (Forbidden)",
  });
});

it("includes a non-1000 close code when the websocket closes before READY without a reason", async () => {
  const { session, close } = await connect();
  await close(1011, "");
  expect(session.getState()).toMatchObject({
    phase: "error",
    caption: "Could not reach the Voice Mode backend (code 1011)",
  });
});

it("stays off with an empty caption after manual stop() before READY", async () => {
  const { session, close } = await connect();
  await session.stop();
  await close(1000, "");
  expect(session.getState()).toMatchObject({ phase: "off", caption: "" });
});

it("preserves a server ERROR caption when onclose fires before READY", async () => {
  const { session, receive, close } = await connect();
  await receive({ type: "ERROR", message: "Missing OpenAI API key" });
  await close(1000, "");
  expect(session.getState()).toMatchObject({
    phase: "error",
    caption: "Missing OpenAI API key",
  });
});

it("stays off when server sends ENDED before READY", async () => {
  const { session, receive, close } = await connect();
  await receive({ type: "ENDED" });
  await close(1000, "");
  expect(session.getState()).toMatchObject({ phase: "off", caption: "" });
});

it("does not overwrite ws.onerror caption when ws.onclose follows immediately", async () => {
  const { session, browser } = await connect();
  browser.onerror();
  browser.onclose({ code: 1006, reason: "" });
  await flush();
  expect(session.getState()).toMatchObject({
    phase: "error",
    caption: "Could not reach the Voice Mode backend",
  });
});

it("ends cleanly when the websocket closes after READY", async () => {
  const { session, close } = await start();
  await close(1000, "");
  expect(session.getState()).toMatchObject({ phase: "off", caption: "" });
});
