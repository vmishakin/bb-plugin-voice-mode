import { afterEach, expect, it, vi } from "vitest";
import { MicrophoneOwner, type OwnerEnvironment } from "../microphone-owner";

// Browser-origin fixtures: independent windows, shared storage, asynchronous
// messages and the FIFO exclusive Web Locks semantics used by the guard.
function origin(onQuery?: () => Promise<void>) {
  const data = new Map<string, string>();
  const storage = {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  } as Storage;
  const held = new Set<string>();
  const queues = new Map<string, Promise<unknown>>();
  const locks = {
    query: async () => {
      const snapshot = { held: [...held].map((name) => ({ name })), pending: [] };
      await onQuery?.();
      return snapshot;
    },
    request: (name: string, run: () => Promise<unknown>) => {
      const previous = queues.get(name) ?? Promise.resolve();
      const next = previous.catch(() => {}).then(async () => {
        held.add(name);
        try { return await run(); } finally { held.delete(name); }
      });
      queues.set(name, next);
      return next;
    },
  } as unknown as LockManager;
  const listeners = new Set<(event: MessageEvent) => void>();
  const owners: MicrophoneOwner[] = [];
  const window = (id: string) => {
    const notice = vi.fn();
    let receive: ((event: MessageEvent) => void) | null = null;
    const channel = {
      set onmessage(fn: ((event: MessageEvent) => void) | null) {
        if (receive) listeners.delete(receive);
        receive = fn;
        if (fn) listeners.add(fn);
      },
      postMessage(data: unknown) {
        for (const listener of listeners) if (listener !== receive) queueMicrotask(() => listener({ data } as MessageEvent));
      },
      close() { if (receive) listeners.delete(receive); },
    } as BroadcastChannel;
    const owner = new MicrophoneOwner({ id, storage, locks, channel, notice } satisfies OwnerEnvironment);
    owners.push(owner);
    return { owner, notice };
  };
  return { window, data, held, dispose: async () => { await Promise.all(owners.map((owner) => owner.dispose())); } };
}
const origins: ReturnType<typeof origin>[] = [];
function setup() { const value = origin(); origins.push(value); return value; }
afterEach(async () => { await Promise.all(origins.splice(0).map((value) => value.dispose())); });

it("waits for the old window to release its microphone before granting the new voice session", async () => {
  const browser = setup();
  const a = browser.window("a"), b = browser.window("b");
  let finish!: () => void;
  const stop = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const first = await a.owner.acquireVoice(stop);
  expect(first).not.toBeNull();
  let granted = false;
  const pending = b.owner.acquireVoice(async () => {}).then((release) => { granted = true; return release; });
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(granted).toBe(false);
  first?.();
  finish();
  expect(await pending).not.toBeNull();
  expect(a.notice).toHaveBeenCalledWith(expect.stringContaining("другого голосового ввода"));
});

it("clears a superseded pending claim so it cannot leave dictation permanently blocked", async () => {
  const browser = setup();
  const a = browser.window("a"), b = browser.window("b"), c = browser.window("c");
  let finish!: () => void;
  const stop = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const release = await a.owner.acquireVoice(stop);
  const pendingB = b.owner.acquireVoice(async () => {});
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  const pendingC = c.owner.acquireVoice(async () => {});
  await new Promise((resolve) => setTimeout(resolve, 5));
  release?.(); finish();
  expect(await pendingB).toBeNull();
  const releaseC = await pendingC;
  expect(releaseC).not.toBeNull();
  releaseC?.();
  expect(b.owner.hasVoice()).toBe(false);
});

it("clears a pending claim if native dictation appears during a handoff", async () => {
  const browser = setup();
  const a = browser.window("a"), b = browser.window("b"), c = browser.window("c");
  let finish!: () => void;
  const stop = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const release = await a.owner.acquireVoice(stop);
  const pending = b.owner.acquireVoice(async () => {});
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  c.owner.setDictation(true);
  release?.(); finish();
  expect(await pending).toBeNull();
  expect(b.owner.hasVoice()).toBe(false);
  c.owner.setDictation(false);
});

it("prunes a crashed window's dictation record but keeps a live window's", async () => {
  const browser = setup();
  const b = browser.window("b");
  const live = browser.window("live");
  live.owner.setDictation(true);
  await vi.waitFor(() => expect(browser.held.has("voice-mode:microphone:window:live")).toBe(true));
  browser.data.set("voice-mode:microphone:state:dead", JSON.stringify({
    id: "dead", voice: null, dictation: true, requestedAt: 0,
  }));
  expect(b.owner.hasDictation()).toBe(true);
  expect(await b.owner.hasLiveDictation()).toBe(true);
  expect(browser.data.has("voice-mode:microphone:state:dead")).toBe(false);
  expect(browser.data.has("voice-mode:microphone:state:live")).toBe(true);
  expect(live.owner.hasDictation()).toBe(true);
  live.owner.setDictation(false);
  expect(await b.owner.hasLiveDictation()).toBe(false);
});

it("does not prune an owner that appears while locks are being queried", async () => {
  let browser!: ReturnType<typeof origin>;
  let c: ReturnType<ReturnType<typeof origin>["window"]> | null = null;
  let raced = false;
  browser = origin(async () => {
    if (raced) return;
    raced = true;
    c = browser.window("c");
    c.owner.setDictation(true);
    await vi.waitFor(() => expect(browser.held.has("voice-mode:microphone:window:c")).toBe(true));
  });
  origins.push(browser);
  const b = browser.window("b");
  expect(await b.owner.hasLiveDictation()).toBe(true);
  expect(c).not.toBeNull();
  expect(c!.owner.hasDictation()).toBe(true);
  expect(browser.data.has("voice-mode:microphone:state:c")).toBe(true);
  c!.owner.setDictation(false);
});
