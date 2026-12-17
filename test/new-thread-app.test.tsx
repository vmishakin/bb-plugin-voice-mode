// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  customize: null as null | { scopes?: string[]; actions?: unknown[] },
  commands: [] as Array<{ id: string; run(context: { composer: Record<string, unknown> }): void }>,
  newThread: {
    state: { phase: "off" as const },
    getState() {
      return this.state;
    },
    subscribe: () => () => {},
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    retain: () => () => {},
    setMuted: () => {},
    dismissError: () => {},
  },
  thread: {
    state: { phase: "off" as const },
    getState() {
      return this.state;
    },
    subscribe: () => () => {},
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    retain: () => () => {},
    setMuted: () => {},
    dismissError: () => {},
  },
}));

const ignore: unknown = new Proxy(() => {}, { get: () => ignore });

vi.mock("@get-bb/plugin-sdk/app", () => ({
  definePluginApp: (setup: (app: unknown) => void) => {
    setup({
      composer: {
        customize: (value: { scopes?: string[]; actions?: unknown[] }) => {
          host.customize = value;
        },
        experimental_registerCommand: (command: { id: string; run(context: { composer: Record<string, unknown> }): void }) => {
          host.commands.push(command);
        },
      },
      slots: {
        settingsSection: () => {},
        experimental_appOverlay: () => {},
      },
      contentScripts: { register: () => {} },
    });
    return {};
  },
  ThreadTitle: () => null,
  useBbNavigate: () => ({ toThread: () => {} }),
  useComposer: () => null,
  useComposers: () => [],
  useRpc: () => ({ call: async () => ({}) }),
  useRealtime: () => {},
}));

vi.mock("../session", () => ({
  isLive: () => false,
  newThreadSession: () => host.newThread,
  sessionFor: () => host.thread,
  stopAllSessions: async () => {},
  subscribeAll: () => () => {},
  undockedSession: () => null,
}));

vi.mock("../level-wave", () => ({ LevelWave: () => null }));
vi.mock("../sidebar-slot", () => ({ mountSidebarSlot: () => () => {} }));

const SELECTION = {
  projectId: "proj_1",
  environment: { type: "project-default" },
  providerId: "openai",
  model: "gpt-5",
  reasoningLevel: "high",
  permissionMode: "accept-edits",
};

describe("new-thread voice entry points", () => {
  it("registers the composer control on both thread and new-thread composers", async () => {
    await import("../app");
    expect(host.customize?.scopes).toEqual(["thread", "new-thread"]);
    expect(host.customize?.actions).toHaveLength(1);
  });

  it("starts voice chat from the keyboard command on the new-thread screen with its selection", async () => {
    await import("../app");
    const command = host.commands.find((candidate) => candidate.id === "toggle-voice-mode")!;
    expect(command).toBeTruthy();
    command.run({ composer: { scope: { kind: "new-thread", projectId: "proj_1" }, selection: SELECTION } });
    expect(host.newThread.start).toHaveBeenCalledWith({ selection: SELECTION });
    expect(host.thread.start).not.toHaveBeenCalled();
  });
});
