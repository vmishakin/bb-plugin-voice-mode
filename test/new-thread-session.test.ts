import { afterEach, expect, it, vi } from "vitest";
import type { ServerToBrowser } from "../server";
import { VoiceSession, newThreadSession, sessionFor, stopAllSessions } from "../session";

vi.mock("../audio", () => ({
  BARGE_IN_CHUNKS: 5,
  BARGE_IN_RMS: 0.04,
  startMic: vi.fn(async () => async () => {}),
  Player: class {
    readonly ready = Promise.resolve("worklet");
    playing = false;
    hasQueuedSpeech = false;
    onActive: (() => void) | null = null;
    onIdle: (() => void) | null = null;
    enqueue = vi.fn();
    interrupt = vi.fn();
    async close() {}
    level() {
      return 0;
    }
  },
}));

afterEach(async () => {
  await stopAllSessions();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const VALID = {
  projectId: "proj_1",
  environment: { type: "project-default" },
  providerId: "openai",
  model: "gpt-5",
  reasoningLevel: "high",
  permissionMode: "accept-edits",
};

function stubSocket() {
  const sockets: Array<{
    url: string;
    sent: string[];
    onopen: (() => void) | null;
    onmessage: (event: { data: string }) => Promise<void>;
    onclose: (event: { code: number; reason: string }) => void;
    onerror: () => void;
    readyState: number;
    close(): void;
  }> = [];
  class Socket {
    static OPEN = 1;
    static last: Socket | null = null;
    readyState = 1;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onmessage!: (event: { data: string }) => Promise<void>;
    onclose!: (event: { code: number; reason: string }) => void;
    onerror!: () => void;
    constructor(readonly url: string) {
      Socket.last = this;
      sockets.push(this as never);
    }
    send(data: string) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("window", { location: { href: "http://localhost" } });
  return { Socket, sockets };
}

it("refuses to open a socket without a complete new-thread selection and shows why", async () => {
  const { sockets } = stubSocket();
  const session = new VoiceSession("", true);
  await session.start({ selection: { ...VALID, model: "" } });
  expect(sockets).toHaveLength(0);
  expect(session.getState().phase).toBe("error");
  expect(session.getState().caption).toMatch(/model/i);
});

it("starts an unbound new-thread session, sends INIT, and binds the created thread", async () => {
  const { Socket } = stubSocket();
  const session = new VoiceSession("", true);
  await session.start({ selection: { ...VALID, extra: "drop me" } as never });
  const socket = Socket.last!;
  expect(socket.url).toContain("/api/v1/plugins/voice-mode/http/session");
  expect(socket.url).toContain("mode=new");
  expect(socket.url).not.toContain("threadId=");
  socket.onopen?.();
  expect(JSON.parse(socket.sent[0]!)).toEqual({ type: "INIT", selection: VALID });
  const receive = (message: ServerToBrowser) => socket.onmessage({ data: JSON.stringify(message) });
  await receive({ type: "THREAD", threadId: "thr_created" });
  expect(session.threadId).toBe("thr_created");
  expect(session.getState().threadId).toBe("thr_created");
  expect(sessionFor("thr_created")).toBe(session);
  await session.stop();
});

it("avoids opening a second socket on a double start from the new-thread screen", async () => {
  const { Socket, sockets } = stubSocket();
  const session = newThreadSession();
  const first = session.start({ selection: VALID });
  const second = session.start({ selection: VALID });
  await Promise.all([first, second]);
  expect(sockets).toHaveLength(1);
  expect(Socket.last).not.toBeNull();
  await session.stop();
});

it("releases a bound new-thread session as a regular thread session and starts fresh on the compose screen", async () => {
  const { Socket } = stubSocket();
  const session = newThreadSession();
  await session.start({ selection: VALID });
  const socket = Socket.last!;
  await socket.onmessage({ data: JSON.stringify({ type: "READY", inputHz: 24000, outputHz: 24000 }) });
  await socket.onmessage({ data: JSON.stringify({ type: "THREAD", threadId: "thr_lifecycle_1" }) });

  // The live audio socket keeps running, now under its created thread id.
  expect(session.state.phase).toBe("listening");
  expect(session.getState().threadId).toBe("thr_lifecycle_1");
  expect(sessionFor("thr_lifecycle_1")).toBe(session);

  // The next new-thread composer gets an unbound session, not the old thread.
  const fresh = newThreadSession();
  expect(fresh).not.toBe(session);
  expect(fresh.threadId).toBe("");
  expect(fresh.getState().threadId).toBeNull();

  await session.stop();
  expect(socket.readyState).toBe(3);
  expect(session.getState()).toMatchObject({ phase: "off", threadId: "thr_lifecycle_1" });

  // Restarting the created thread needs no new-thread selection and uses threadId mode.
  await session.start();
  const restarted = Socket.last!;
  expect(restarted).not.toBe(socket);
  expect(restarted.url).toContain("threadId=thr_lifecycle_1");
  expect(restarted.url).not.toContain("mode=new");
  restarted.onopen?.();
  expect(restarted.sent.some((message) => (JSON.parse(message) as { type?: string }).type === "INIT")).toBe(false);
  expect(session.getState()).toMatchObject({ phase: "connecting", threadId: "thr_lifecycle_1" });
  await session.stop();
});
