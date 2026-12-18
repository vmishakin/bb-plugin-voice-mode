import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../server";

const NEW_THREAD = "thr_created1";
const SELECTION = {
  projectId: "proj_1",
  environment: { type: "project-default" },
  providerId: "openai",
  model: "gpt-5",
  reasoningLevel: "high",
  permissionMode: "accept-edits",
};

class FakeUpstream {
  static last: FakeUpstream | null = null;
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string, readonly init?: unknown) {
    FakeUpstream.last = this;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  emit(event: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
  ofType(type: string) {
    return this.sent.filter((message) => message.type === type);
  }
}

beforeEach(() => {
  FakeUpstream.last = null;
  vi.stubGlobal("WebSocket", Object.assign(FakeUpstream, { OPEN: 1 }));
});
afterEach(() => vi.unstubAllGlobals());

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
async function ticks(n = 6) {
  for (let i = 0; i < n; i++) await flush();
}

function say(upstream: FakeUpstream, itemId: string, transcript: string) {
  upstream.emit({ type: "input_audio_buffer.speech_started" });
  upstream.emit({ type: "input_audio_buffer.committed", item_id: itemId });
  upstream.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript });
}

interface HostOptions {
  spawnImpl?: (args: Record<string, unknown>) => Promise<unknown>;
}
async function createHost(options: HostOptions = {}) {
  const spawnCalls: Record<string, unknown>[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "voice-mode",
    settings: { openaiApiKey: "sk-test" },
    sdk: {
      threads: {
        get: async () => makeThreadResponse({ id: NEW_THREAD, status: "active" }),
        output: async () => ({ output: null }),
        timeline: async () => ({ rows: [] }),
        send: async () => ({}),
        stop: async () => ({}),
        interactions: { list: async () => [] },
        spawn: async (args: Record<string, unknown>) => {
          spawnCalls.push(args);
          if (options.spawnImpl) return options.spawnImpl(args);
          return makeThreadResponse({ id: NEW_THREAD, status: "active" });
        },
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
  return { bb, harness, spawnCalls };
}

async function openNewSession(options: HostOptions & { selection?: unknown } = {}) {
  const host = await createHost(options);
  const browser = await host.harness.experimental_openWebSocket("/session?mode=new");
  await browser.receive(
    JSON.stringify({ type: "INIT", selection: "selection" in options ? options.selection : SELECTION }),
  );
  for (let i = 0; i < 50 && !FakeUpstream.last; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  return { ...host, browser };
}

async function liveNewSession(options: HostOptions & { selection?: unknown } = {}) {
  const session = await openNewSession(options);
  const upstream = FakeUpstream.last!;
  upstream.open();
  upstream.emit({ type: "session.updated" });
  await ticks(2);
  return { ...session, upstream };
}

const sentTexts = (harness: Awaited<ReturnType<typeof createHost>>["harness"]) =>
  harness.inspection.sdk
    .callsTo("threads.send")
    .map((call) => (call[0] as { input: Array<{ text: string }> }).input[0]!.text);

const browserMessages = (browser: { sent: readonly unknown[] }) =>
  browser.sent.map((m) => JSON.parse(String(m)) as Record<string, unknown>);

describe("voice chat from the new-thread compose screen", () => {
  it("starts a local voice session without creating a thread or a fake hello turn", async () => {
    const { harness, spawnCalls, upstream, browser } = await liveNewSession();
    expect(spawnCalls).toHaveLength(0);
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
    const context = (upstream.ofType("conversation.item.create")[0] as any).item.content[0].text as string;
    expect(context).toContain('"currentThread":null');
    expect(context).toContain("proj_1");
    expect(context).toContain("gpt-5");
    expect(browserMessages(browser).some((m) => m.type === "THREAD")).toBe(false);
  });

  it("keeps provider environment inputs out of upstream context but preserves them for spawn", async () => {
    const secret = "SECRET-ENV-INPUT-SENTINEL-42";
    const selection = {
      ...SELECTION,
      environment: {
        type: "provider",
        environmentProviderId: "prov_1",
        inputs: { token: secret, workspacePath: "/home/private/secret-repo" },
        machine: { type: "new", machineProviderId: "mp_1", inputs: { key: "SECRET-MACHINE-42" } },
      },
    };
    const { spawnCalls, upstream } = await liveNewSession({ selection });
    const context = (upstream.ofType("conversation.item.create")[0] as any).item.content[0].text as string;
    expect(context).not.toContain(secret);
    expect(context).not.toContain("SECRET-MACHINE-42");
    expect(context).not.toContain("/home/private");
    expect(context).not.toContain("\"inputs\"");
    expect(context).not.toContain("\"machine\"");
    expect(context).not.toContain("\"path\"");
    say(upstream, "u1", "Run the tests");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    expect(spawnCalls[0]).toMatchObject({
      environment: {
        type: "provider",
        environmentProviderId: "prov_1",
        inputs: { token: secret },
        machine: { type: "new", machineProviderId: "mp_1", inputs: { key: "SECRET-MACHINE-42" } },
      },
    });
  });

  it("starts a non-reasoning provider without reasoning or permission fields and preserves explicit ones", async () => {
    const { reasoningLevel: _reasoning, permissionMode: _permission, ...selection } = SELECTION;
    const { spawnCalls, upstream } = await liveNewSession({ selection });
    say(upstream, "u1", "Run the tests");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    expect(spawnCalls).toHaveLength(1);
    const call = spawnCalls[0] as Record<string, unknown>;
    expect(call).not.toHaveProperty("reasoningLevel");
    expect(call).not.toHaveProperty("permissionMode");
    expect(call.executionInputSources).toEqual({ providerId: "explicit", model: "explicit" });
  });

  it("validates the current SDK environment shapes and rejects unsupported personal top-level", async () => {
    for (const environment of [
      { type: "personal" },
      { type: "host", hostId: "host_1", workspace: { type: "unmanaged" } },
      { type: "host", hostId: "host_1", workspace: { type: "managed-worktree" } },
    ]) {
      const { spawnCalls, browser } = await openNewSession({ selection: { ...SELECTION, environment } });
      await ticks();
      expect(FakeUpstream.last).toBeNull();
      expect(spawnCalls).toHaveLength(0);
      expect(browserMessages(browser).some((message) => message.type === "ERROR")).toBe(true);
      FakeUpstream.last = null;
    }
  });

  it("refuses an oversized INIT selection before opening any connection", async () => {
    const selection = {
      ...SELECTION,
      environment: {
        type: "provider",
        environmentProviderId: "prov_1",
        inputs: { blob: "x".repeat(200000) },
      },
    };
    const { spawnCalls, browser } = await openNewSession({ selection });
    await ticks();
    expect(FakeUpstream.last).toBeNull();
    expect(spawnCalls).toHaveLength(0);
    expect(browserMessages(browser).some((message) => message.type === "ERROR" && /selection/i.test(String(message.message)))).toBe(true);
  });

  it("refuses oversized provider environment inputs even under the message size cap", async () => {
    const selection = {
      ...SELECTION,
      environment: {
        type: "provider",
        environmentProviderId: "prov_1",
        inputs: { blob: "x".repeat(9000) },
      },
    };
    const { spawnCalls, browser } = await openNewSession({ selection });
    await ticks();
    expect(FakeUpstream.last).toBeNull();
    expect(spawnCalls).toHaveLength(0);
    expect(browserMessages(browser).some((message) => message.type === "ERROR" && /selection|too large/i.test(String(message.message)))).toBe(true);
  });

  it("creates the thread once on the first real task with the selected settings and voice details", async () => {
    const { harness, spawnCalls, upstream, browser } = await liveNewSession();
    say(upstream, "u1", "Поменяй порт в /srv/app/config.yml на 8080");
    upstream.emit({ type: "response.output_audio_transcript.done", transcript: "Хорошо, поменяю порт 8080." });
    say(upstream, "u2", "Сделай, как обсудили");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]).toMatchObject({
      projectId: "proj_1",
      environment: { type: "project-default" },
      providerId: "openai",
      model: "gpt-5",
      reasoningLevel: "high",
      permissionMode: "accept-edits",
      executionInputSources: {
        providerId: "explicit",
        model: "explicit",
        reasoningLevel: "explicit",
        permissionMode: "explicit",
      },
    });
    const firstSpawn = spawnCalls[0] as { prompt?: string; input?: Array<{ text?: string }> };
    const prompt = String(firstSpawn.prompt ?? firstSpawn.input?.[0]?.text ?? "");
    expect(prompt).toContain("Сделай, как обсудили");
    expect(prompt).toContain("/srv/app/config.yml");
    expect(prompt).toContain("8080");
    expect(prompt).toContain("Обсуждение голосом:");
    expect(prompt).not.toMatch(/\[Voice Mode task\]|Voice discussion/);
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
    expect(browserMessages(browser)).toContainEqual({ type: "THREAD", threadId: NEW_THREAD });
  });

  it("sends later requests to the created thread instead of spawning a duplicate", async () => {
    const { harness, spawnCalls, upstream } = await liveNewSession();
    say(upstream, "u1", "Run the tests");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    expect(spawnCalls).toHaveLength(1);
    say(upstream, "u2", "and then lint");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c2", name: "send_to_agent", arguments: "{}" });
    await ticks();
    expect(spawnCalls).toHaveLength(1);
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(1);
    expect(harness.inspection.sdk.callsTo("threads.send")[0]?.[0]).toMatchObject({ threadId: NEW_THREAD });
    expect(sentTexts(harness)[0]).toContain("and then lint");
  });

  it("refuses to start without a complete composer selection", async () => {
    const { model: _omit, ...incomplete } = SELECTION;
    const { harness, spawnCalls, browser } = await openNewSession({ selection: incomplete });
    await ticks();
    expect(FakeUpstream.last).toBeNull();
    expect(spawnCalls).toHaveLength(0);
    expect(browserMessages(browser).some((m) => m.type === "ERROR" && /selection|provider|model/i.test(String(m.message)))).toBe(true);
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("surfaces a spawn failure without binding, and a retry can create the thread", async () => {
    let attempts = 0;
    const { harness, spawnCalls, upstream } = await liveNewSession({
      spawnImpl: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("project is busy");
        return makeThreadResponse({ id: NEW_THREAD, status: "active" });
      },
    });
    say(upstream, "u1", "Run the tests");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    const failedOutput = (upstream.ofType("conversation.item.create").at(-1) as any).item.output as string;
    expect(failedOutput).toMatch(/project is busy|Error/);
    expect(spawnCalls).toHaveLength(1);
    say(upstream, "u2", "Try again");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c2", name: "send_to_agent", arguments: "{}" });
    await ticks();
    expect(spawnCalls).toHaveLength(2);
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(2);
  });

  it("caps the spawned task to 8000 chars and keeps the newest identifier and truncation notice", async () => {
    const { spawnCalls, upstream } = await liveNewSession();
    const request = `HEAD-REQ-111 ${"r".repeat(9000)} KEEP-987654321 TAIL-REQ-222`;
    say(upstream, "u1", request);
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    expect(spawnCalls).toHaveLength(1);
    const prompt = String((spawnCalls[0] as { prompt?: string }).prompt ?? "");
    expect(prompt.length).toBeLessThanOrEqual(8000);
    expect(prompt).toContain("HEAD-REQ-111");
    expect(prompt).toContain("TAIL-REQ-222");
    expect(prompt).toContain("KEEP-987654321");
    expect(prompt).not.toMatch(/\[Voice Mode task\]|Use the discussed details/);
    expect(prompt).toMatch(/\[Voice Mode: контекст сокращён/);
    expect(prompt).not.toMatch(/\[Voice Mode note:/);
  });

  it("reports completion from the newly created thread to the voice model", async () => {
    const session = await openNewSession({
      spawnImpl: async () => makeThreadResponse({ id: NEW_THREAD, status: "idle" }),
    });
    const upstream = FakeUpstream.last!;
    upstream.open();
    upstream.emit({ type: "session.updated" });
    await ticks(2);
    say(upstream, "u1", "Run the tests");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    // The tool follow-up response completes, then the agent turn finishes.
    upstream.emit({ type: "response.done" });
    await ticks(2);
    await session.harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: NEW_THREAD, status: "idle" }),
      lastAssistantText: "All tests passed.",
    });
    await ticks();
    const updates = upstream
      .ofType("conversation.item.create")
      .map((m: any) => m.item?.content?.[0]?.text ?? "")
      .join("\n");
    expect(updates).toContain("Your work finished");
    expect(updates).toContain("All tests passed.");
  });

  it("delivers an early completion that lands before spawn returns", async () => {
    const session = await liveNewSession();
    const { harness, upstream } = session;
    harness.sdk.stub("threads.spawn", async () => {
      const thread = makeThreadResponse({ id: NEW_THREAD, status: "idle" });
      // Emitted from inside spawn, without awaiting: the host holds it until the call returns.
      void harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Early done.",
      });
      return thread;
    });
    say(upstream, "u1", "Run the tests");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    const updates = upstream
      .ofType("conversation.item.create")
      .map((m: any) => m.item?.content?.[0]?.text ?? "")
      .join("\n");
    expect(updates).toContain("Early done.");
    expect(updates).toContain("Your work finished");
  });

  it("stops a real thread created by an in-flight spawn and suppresses its finished announcement", async () => {
    let releaseSpawn!: (value: unknown) => void;
    const session = await liveNewSession({
      spawnImpl: () =>
        new Promise((resolve) => {
          releaseSpawn = resolve;
        }),
    });
    const { harness, upstream, spawnCalls } = session;
    const outputFor = (callId: string) =>
      upstream
        .ofType("conversation.item.create")
        .map((entry) => (entry as { item?: { call_id?: string; output?: string } }).item)
        .find((item) => item?.call_id === callId)?.output;
    say(upstream, "u1", "First task alpha-111");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks(2);
    say(upstream, "u2", "Second task beta-222");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c2", name: "send_to_agent", arguments: "{}" });
    await ticks(2);
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "status1", name: "get_agent_status", arguments: "{}" });
    await ticks(2);
    expect(outputFor("status1")).toMatch(/starting/i);
    await harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: NEW_THREAD, status: "idle" }),
      lastAssistantText: "Alpha finished early.",
    });
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "stop1", name: "stop_agent", arguments: "{}" });
    await ticks(2);
    expect(outputFor("stop1")).toBeUndefined();
    expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(0);
    releaseSpawn(makeThreadResponse({ id: NEW_THREAD, status: "active" }));
    await ticks();
    expect(spawnCalls).toHaveLength(1);
    expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(1);
    expect(harness.inspection.sdk.callsTo("threads.stop")[0]?.[0]).toMatchObject({ threadId: NEW_THREAD });
    expect(outputFor("stop1")).toMatch(/stopped/i);
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
    const items = upstream
      .ofType("conversation.item.create")
      .map((entry) => JSON.stringify(entry))
      .join("\n");
    expect(items).not.toContain("Your work finished");
    expect(items).not.toContain("Alpha finished early");
  });

  it("surfaces a stop failure for a thread still being created", async () => {
    let releaseSpawn!: (value: unknown) => void;
    const session = await liveNewSession({
      spawnImpl: () =>
        new Promise((resolve) => {
          releaseSpawn = resolve;
        }),
    });
    const { harness, upstream } = session;
    harness.sdk.stub("threads.stop", async () => {
      throw new Error("stop exploded");
    });
    const outputFor = (callId: string) =>
      upstream
        .ofType("conversation.item.create")
        .map((entry) => (entry as { item?: { call_id?: string; output?: string } }).item)
        .find((item) => item?.call_id === callId)?.output;
    say(upstream, "u1", "First task alpha-111");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks(2);
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "stop1", name: "stop_agent", arguments: "{}" });
    await ticks(2);
    releaseSpawn(makeThreadResponse({ id: NEW_THREAD, status: "active" }));
    await ticks();
    expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(1);
    expect(outputFor("stop1")).toMatch(/stop exploded/);
  });

  it("lets a created thread keep working when voice ends while spawn is pending", async () => {
    let releaseSpawn!: (value: unknown) => void;
    const session = await liveNewSession({
      spawnImpl: () =>
        new Promise((resolve) => {
          releaseSpawn = resolve;
        }),
    });
    const { harness, upstream, browser } = session;
    say(upstream, "u1", "First task alpha-111");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks(2);
    await browser.receive(JSON.stringify({ type: "END" }));
    releaseSpawn(makeThreadResponse({ id: NEW_THREAD, status: "active" }));
    await ticks();
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(0);
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
  });

  it("does not create a second thread when another request arrives while spawn is in flight", async () => {
    let releaseSpawn!: (value: unknown) => void;
    const session = await liveNewSession({
      spawnImpl: () =>
        new Promise((resolve) => {
          releaseSpawn = resolve;
        }),
    });
    const { harness, upstream, spawnCalls } = session;
    say(upstream, "u1", "First task alpha-111");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks(2);
    expect(spawnCalls).toHaveLength(1);
    say(upstream, "u2", "Second task beta-222");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c2", name: "send_to_agent", arguments: "{}" });
    await ticks(2);
    releaseSpawn(makeThreadResponse({ id: NEW_THREAD, status: "active" }));
    await ticks();
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(1);
    expect(sentTexts(harness)).toHaveLength(1);
    expect(sentTexts(harness)[0]).toContain("Second task beta-222");
  });
});
