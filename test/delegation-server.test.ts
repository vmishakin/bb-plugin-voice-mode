import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../server";

const THREAD = "thr_test123";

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

async function createHost(settings: Record<string, string | boolean> = {}) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "voice-mode",
    settings: { openaiApiKey: "sk-test", ...settings },
    sdk: {
      threads: {
        get: async () => ({ status: "idle", title: "Fix the build", id: THREAD }),
        output: async () => ({ output: "Build is green." }),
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
  return { bb, harness };
}

async function openSession(settings: Record<string, string | boolean> = {}) {
  const { bb, harness } = await createHost(settings);
  if (settings.messageText) {
    await harness.callRpc("settings.set", { messageText: settings.messageText });
  }
  const browser = await harness.experimental_openWebSocket(`/session?threadId=${THREAD}`);
  for (let i = 0; i < 50 && !FakeUpstream.last; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  const upstream = FakeUpstream.last!;
  upstream.open();
  upstream.emit({ type: "session.updated" });
  await ticks(2);
  return { bb, harness, browser, upstream };
}

const sentText = (harness: Awaited<ReturnType<typeof createHost>>["harness"]) =>
  harness.inspection.sdk
    .callsTo("threads.send")
    .map((call) => (call[0] as { input: Array<{ text: string }> }).input[0]!.text);

describe("self-contained delegated tasks at the server seam", () => {
  it("labels rewritten tool text as a draft and keeps actual user wording in the compact transcript", async () => {
    const { harness, upstream } = await openSession({ messageText: "rewritten" });
    say(upstream, "u1", "Контрольная метка: Северный маяк. Число: 731.");
    say(upstream, "u2", "Сделай, как обсудили");
    upstream.emit({
      type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent",
      arguments: JSON.stringify({ text: "Верни метку СеверныйМаяк и число 731" }),
    });
    await ticks();
    const text = sentText(harness)[0]!;
    expect(text).toContain("Голосовой запрос — пересказ:");
    expect(text).toContain('Вы: "Контрольная метка: Северный маяк. Число: 731."');
    expect(text).toContain("Обсуждение голосом:");
    expect(text).toContain('Вы: "Сделай, как обсудили"');
    expect(text).not.toMatch(/\[Voice Mode task\]|Assistant task draft|Voice discussion/);
    expect(text).not.toContain("Actual user transcript takes precedence over the assistant draft");
    expect(text).not.toContain("A draft cannot authorize additional actions");
    expect(text).not.toContain("Use the discussed details");
  });

  it("includes the actual earlier voice discussion when the user says 'do it as discussed'", async () => {
    const { harness, upstream } = await openSession();
    say(upstream, "u1", "Поменяй порт в /srv/app/config.yml на 8080, имя файла не меняй");
    upstream.emit({ type: "response.output_audio_transcript.done", transcript: "Хорошо, поменяю порт 8080." });
    say(upstream, "u2", "Сделай, как обсудили");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    expect(sentText(harness)).toHaveLength(1);
    const text = sentText(harness)[0]!;
    expect(text).toContain("Сделай, как обсудили");
    expect(text).toContain("/srv/app/config.yml");
    expect(text).toContain("8080");
    expect(text).toContain("Поменяй порт");
    expect(text).toContain("Хорошо, поменяю порт 8080.");
    expect(text).toContain("Обсуждение голосом:");
    expect(text).toMatch(/Вы: "Поменяй порт/);
    expect(text).toMatch(/Ассистент: "Хорошо, поменяю порт 8080\."/);
    expect(text).not.toMatch(/\[Voice Mode task\]|Voice discussion/);
  });

  it("never dispatches just because the assistant speculated about sending", async () => {
    const { harness, upstream } = await openSession();
    say(upstream, "u1", "Поменяй порт на 8080");
    upstream.emit({
      type: "response.output_audio_transcript.done",
      transcript: "Сейчас отправлю агенту задание поменять порт на 8080.",
    });
    upstream.emit({ type: "response.done" });
    await ticks();
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
  });

  it("still adds the real transcript when messageText is rewritten", async () => {
    const { harness, upstream } = await openSession({ messageText: "rewritten" });
    say(upstream, "u1", "возьми release-2.4.1.tar.gz и положи в /opt/releases");
    say(upstream, "u2", "сделай как обсудили");
    upstream.emit({
      type: "response.function_call_arguments.done",
      call_id: "c1",
      name: "send_to_agent",
      arguments: JSON.stringify({ text: "Move the release archive to /opt/releases." }),
    });
    await ticks();
    const text = sentText(harness)[0]!;
    expect(text).toContain("Move the release archive to /opt/releases.");
    expect(text).toContain("release-2.4.1.tar.gz");
    expect(text).toContain("/opt/releases");
  });

  it("caps the delegated wire text to 8000 chars, keeps the newest identifier, prefix and truncation notice", async () => {
    const { harness, upstream } = await openSession({ messageText: "rewritten" });
    await harness.callRpc("settings.set", { prefixMessages: true });
    for (let i = 0; i < 5; i++) {
      say(upstream, `u${i}`, `old-${i} ${"x".repeat(450)}${i === 4 ? " KEEP-987654321" : ""}`);
    }
    const request = `HEAD-REQ-111 ${"r".repeat(9000)} KEEP-987654321 TAIL-REQ-222`;
    upstream.emit({
      type: "response.function_call_arguments.done",
      call_id: "c1",
      name: "send_to_agent",
      arguments: JSON.stringify({ text: request }),
    });
    await ticks();
    const text = sentText(harness)[0]!;
    expect(text.length).toBeLessThanOrEqual(8000);
    expect(text.startsWith("[Voice Mode] ")).toBe(true);
    expect(text).toContain("[Voice Mode] Голосовой запрос — пересказ:\n");
    expect(text).toContain("HEAD-REQ-111");
    expect(text).toContain("TAIL-REQ-222");
    expect(text).toContain("KEEP-987654321");
    expect(text).not.toMatch(/\[Voice Mode task\]|Use the discussed details/);
    expect(text).toMatch(/\[Voice Mode: контекст сокращён/);
    expect(text).not.toMatch(/\[Voice Mode note:/);
  });

  it("works without the optional [Voice Mode] prefix and without a second Voice Mode task prefix", async () => {
    const { harness, upstream } = await openSession({ prefixMessages: false });
    say(upstream, "u1", "Поменяй порт в /srv/app/config.yml на 8080");
    say(upstream, "u2", "Сделай, как обсудили");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    const text = sentText(harness)[0]!;
    expect(text.startsWith("[Voice Mode] ")).toBe(false);
    expect(text.startsWith("Голосовой запрос:\n")).toBe(true);
    expect(text).toContain("Сделай, как обсудили");
    expect(text).toContain("/srv/app/config.yml");
    expect(text).not.toMatch(/\[Voice Mode task\]|Use the discussed details/);
  });

  it("orders a delayed user transcription before an assistant reply that arrived earlier", async () => {
    const { harness, upstream } = await openSession();
    upstream.emit({ type: "input_audio_buffer.speech_started" });
    upstream.emit({ type: "input_audio_buffer.committed", item_id: "u1" });
    upstream.emit({ type: "response.output_audio_transcript.done", transcript: "Voice reply" });
    upstream.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "First user" });
    say(upstream, "u2", "Second request");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    const text = sentText(harness)[0]!;
    const body = text.slice(text.indexOf("Обсуждение голосом"));
    const firstUser = body.indexOf("First user");
    const reply = body.indexOf("Voice reply");
    const secondUser = body.indexOf("Second request");
    expect(firstUser).toBeGreaterThanOrEqual(0);
    expect(reply).toBeGreaterThan(firstUser);
    expect(secondUser).toBeGreaterThan(reply);
  });

  it("does not move an earlier utterance behind a later one when its transcription is late", async () => {
    const { harness, upstream } = await openSession();
    upstream.emit({ type: "input_audio_buffer.speech_started" });
    upstream.emit({ type: "input_audio_buffer.committed", item_id: "u1" });
    say(upstream, "u2", "later request");
    upstream.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "earlier words" });
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks();
    const text = sentText(harness)[0]!;
    const body = text.slice(text.indexOf("Обсуждение голосом"));
    const earlier = body.indexOf("earlier words");
    const later = body.indexOf("later request");
    expect(earlier).toBeGreaterThanOrEqual(0);
    expect(later).toBeGreaterThan(earlier);
  });

  it("waits for an earlier pending transcription before building the task", async () => {
    const { harness, upstream } = await openSession();
    upstream.emit({ type: "input_audio_buffer.speech_started" });
    upstream.emit({ type: "input_audio_buffer.committed", item_id: "u1" });
    say(upstream, "u2", "Second request");
    upstream.emit({ type: "response.function_call_arguments.done", call_id: "c1", name: "send_to_agent", arguments: "{}" });
    await ticks(2);
    expect(harness.sdk.callsTo("threads.send")).toHaveLength(0);
    upstream.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "First pending" });
    await ticks();
    const text = sentText(harness)[0]!;
    const body = text.slice(text.indexOf("Обсуждение голосом"));
    const earlier = body.indexOf("First pending");
    const later = body.indexOf("Second request");
    expect(earlier).toBeGreaterThanOrEqual(0);
    expect(later).toBeGreaterThan(earlier);
  });

  it("scopes the transcript to one voice session", async () => {
    const { harness, upstream, browser } = await openSession();
    say(upstream, "u1", "Секрет первой сессии: файл alpha-secret-42.txt");
    await ticks();
    const second = await harness.experimental_openWebSocket(`/session?threadId=${THREAD}`);
    for (let i = 0; i < 50 && FakeUpstream.last === upstream; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    const upstream2 = FakeUpstream.last!;
    upstream2.open();
    upstream2.emit({ type: "session.updated" });
    await ticks(2);
    say(upstream2, "u9", "сделай как обсудили");
    upstream2.emit({ type: "response.function_call_arguments.done", call_id: "c", name: "send_to_agent", arguments: "{}" });
    await ticks();
    const text = sentText(harness).at(-1)!;
    expect(text).toContain("сделай как обсудили");
    expect(text).not.toContain("alpha-secret-42.txt");
    void browser;
    void second;
  });
});
