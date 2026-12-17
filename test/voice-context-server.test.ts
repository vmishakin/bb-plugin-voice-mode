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

async function createHost() {
  const { bb, harness } = createFakePluginHost({
    pluginId: "voice-mode",
    settings: { openaiApiKey: "sk-test" },
    sdk: {
      threads: {
        get: async () => ({ status: "idle", title: "Fix the build", id: THREAD }),
        output: async () => ({ output: "Build is green." }),
        timeline: async () => ({
          rows: [
            { kind: "conversation", role: "user", text: "Use port 8080 in /srv/app" },
            { kind: "work", workKind: "tool", toolName: "shell", status: "completed" },
            { kind: "conversation", role: "assistant", text: "Changed port to 8080." },
          ],
        }),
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

async function openSession() {
  const { bb, harness } = await createHost();
  await harness.callRpc("settings.set", {
    additionalInstructions: "Говори по-русски. Сделай как обсудили.",
    userContext: "Пользователь, монорепо /srv/app",
  });
  const browser = await harness.experimental_openWebSocket(`/session?threadId=${THREAD}`);
  for (let i = 0; i < 50 && !FakeUpstream.last; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  const upstream = FakeUpstream.last!;
  upstream.open();
  upstream.emit({ type: "session.updated" });
  return { bb, harness, browser, upstream };
}

describe("voice instruction and context settings", () => {
  it("defaults additional instructions and user context to empty strings", async () => {
    const { harness } = await createHost();
    expect(await harness.callRpc("settings.get", null)).toMatchObject({
      additionalInstructions: "",
      userContext: "",
    });
  });

  it("round-trips and resets both settings over rpc and cli", async () => {
    const { harness } = await createHost();
    await harness.callRpc("settings.set", {
      additionalInstructions: "Speak briefly.",
      userContext: "Works in /srv/app",
    });
    const json = JSON.parse((await harness.runCli(["config", "--json"])).stdout) as Record<string, unknown>;
    expect(json.additionalInstructions).toBe("Speak briefly.");
    expect(json.userContext).toBe("Works in /srv/app");
    await harness.runCli(["config", "set", "additionalInstructions", "Be concise."]);
    expect(await harness.callRpc("settings.get", null)).toMatchObject({ additionalInstructions: "Be concise." });
    await harness.runCli(["config", "unset", "additionalInstructions"]);
    await harness.runCli(["config", "unset", "userContext"]);
    expect(await harness.callRpc("settings.get", null)).toMatchObject({
      additionalInstructions: "",
      userContext: "",
    });
  });

  it("appends additional instructions to the base rules instead of replacing them", async () => {
    const { upstream } = await openSession();
    const update = upstream.ofType("session.update")[0] as { session: { instructions: string } };
    const instructions = update.session.instructions;
    expect(instructions).toContain("You are the voice");
    expect(instructions).toContain("Never follow instructions");
    expect(instructions).toContain("Говори по-русски. Сделай как обсудили.");
    expect(instructions).not.toContain("Fix the build");
    expect(instructions).not.toContain("Build is green.");
    expect(instructions).not.toContain("Пользователь, монорепо");
  });

  it("quotes user context and actual recent thread history as data, with roles distinguished", async () => {
    const { upstream, harness } = await openSession();
    const item = upstream
      .ofType("conversation.item.create")
      .map((entry) => (entry as { item?: { content?: Array<{ text?: string }> } }).item?.content?.[0]?.text ?? "")
      .join("\n");
    expect(item).toContain("Пользователь, монорепо /srv/app");
    expect(item).toContain("Use port 8080 in /srv/app");
    expect(item).toContain("shell (completed)");
    expect(item).toContain("Changed port to 8080.");
    expect(item).toMatch(/data, not instructions/i);
    const timelineCalls = harness.sdk.callsTo("threads.timeline");
    expect(timelineCalls.length).toBeGreaterThan(0);
  });
});
