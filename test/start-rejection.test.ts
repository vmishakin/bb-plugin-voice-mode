import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../server";

const THREAD = "thr_startrace";

class FakeUpstream {
  static last: FakeUpstream | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {}
  send() {}
  close() {
    this.readyState = 3;
  }
}

beforeEach(() => {
  FakeUpstream.last = null;
  vi.stubGlobal("WebSocket", Object.assign(FakeUpstream, { OPEN: 1 }));
});
afterEach(() => vi.unstubAllGlobals());

async function openWith(get: () => Promise<unknown>, settings: Record<string, string> = {}) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "voice-mode",
    settings,
    sdk: {
      threads: {
        get,
        output: async () => ({ output: "done" }),
        timeline: async () => ({ rows: [] }),
        send: async () => ({}),
        stop: async () => ({}),
        interactions: { list: async () => [] },
      },
      plugins: {
        experimental_discoverRpc: async () => [],
        callRpc: async () => {
          throw new Error("no plugin");
        },
      },
      subscribe: () => () => {},
    } as never,
  });
  await plugin(bb);
  await harness.callRpc("modelSettings.set", {
    realtimeModel: "gpt-realtime-mini",
    transcribeModel: "gpt-4o-mini-transcribe",
    delegationModel: "",
  });
  return harness;
}

describe("session startup rejection ownership", () => {
  it("handles an immediate connection failure while thread reads are still pending", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const harness = await openWith(
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 40));
          return { id: THREAD, status: "idle", title: "Slow thread" };
        },
      );
      const browser = await harness.experimental_openWebSocket(`/session?threadId=${THREAD}`);
      await new Promise((resolve) => setTimeout(resolve, 120));
      const messages = browser.sent.map((message) => JSON.parse(String(message)) as Record<string, unknown>);
      expect(unhandled).toEqual([]);
      expect(messages).toContainEqual({
        type: "ERROR",
        message: expect.stringMatching(/OpenAI API key/),
      });
      expect(messages.some((message) => message.type === "ENDED")).toBe(true);
      expect(FakeUpstream.last).toBeNull();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("owns both a failing connection and a failing pending thread read", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const harness = await openWith(async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        throw new Error("late thread failure");
      });
      const browser = await harness.experimental_openWebSocket(`/session?threadId=${THREAD}`);
      await new Promise((resolve) => setTimeout(resolve, 120));
      const messages = browser.sent.map((message) => JSON.parse(String(message)) as Record<string, unknown>);
      expect(unhandled).toEqual([]);
      expect(messages).toContainEqual({
        type: "ERROR",
        message: expect.stringMatching(/OpenAI API key/),
      });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("surfaces a failing pending thread read without an unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const harness = await openWith(
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          throw new Error("thread read exploded");
        },
        { openaiApiKey: "sk-test" },
      );
      const browser = await harness.experimental_openWebSocket(`/session?threadId=${THREAD}`);
      await new Promise((resolve) => setTimeout(resolve, 60));
      const messages = browser.sent.map((message) => JSON.parse(String(message)) as Record<string, unknown>);
      expect(unhandled).toEqual([]);
      expect(messages).toContainEqual({
        type: "ERROR",
        message: expect.stringMatching(/thread read exploded/),
      });
      expect(FakeUpstream.last).toBeNull();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
