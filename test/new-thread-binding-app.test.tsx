// @vitest-environment jsdom
import { act, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newThreadSession, stopAllSessions } from "../session";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({
  action: null as ComponentType | null,
  navigate: vi.fn((_threadId: string) => {}),
  composer: null as Record<string, unknown> | null,
}));

vi.mock("@get-bb/plugin-sdk/app", () => ({
  definePluginApp: (setup: (app: unknown) => void) => {
    setup({
      composer: {
        customize: (value: { actions?: Array<{ component: ComponentType }> }) => {
          host.action = value.actions?.[0]?.component ?? null;
        },
        experimental_registerCommand: () => {},
      },
      slots: { settingsSection: () => {}, experimental_appOverlay: () => {} },
      contentScripts: { register: () => {} },
    });
    return {};
  },
  ThreadTitle: () => null,
  useBbNavigate: () => ({ toThread: host.navigate }),
  useComposer: () => host.composer,
  useComposers: () => [],
  useRpc: () => ({ call: async () => ({}) }),
  useRealtime: () => {},
}));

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

vi.mock("../level-wave", () => ({ LevelWave: () => null }));
vi.mock("../sidebar-slot", () => ({ mountSidebarSlot: () => () => {} }));

const VALID = {
  projectId: "proj_1",
  environment: { type: "project-default" },
  providerId: "openai",
  model: "gpt-5",
  reasoningLevel: "high",
  permissionMode: "accept-edits",
};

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
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
}

let root: Root;
let container: HTMLElement;

function mountAction(selection: () => unknown) {
  host.composer = {
    scope: { kind: "new-thread", projectId: "proj_1" },
    layout: "expanded",
    key: "new-thread-key",
    isEmpty: true,
    isRunning: false,
    isSubmitting: false,
    isAttaching: false,
    get selection() {
      return selection();
    },
    retain: () => () => {},
    subscribe: () => () => {},
    getState: () => ({ phase: "off" }),
    start: vi.fn(),
    stop: vi.fn(),
    setMuted: () => {},
    dismissError: () => {},
  };
  container = document.body.appendChild(document.createElement("div"));
  const form = document.createElement("form");
  const group = document.createElement("div");
  group.setAttribute("data-promptbox-submit-group", "");
  const menu = document.createElement("button");
  menu.setAttribute("data-promptbox-send-menu", "");
  group.append(menu);
  form.append(group);
  container.append(form);
  const mount = document.createElement("div");
  form.append(mount);
  root = createRoot(mount);
  return { form };
}

beforeEach(async () => {
  host.navigate.mockClear();
  Socket.last = null;
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("window", { location: { href: "http://localhost" }, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    fn(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  if (!host.action) await import("../app");
  expect(host.action).toBeTruthy();
});

afterEach(async () => {
  act(() => root?.unmount());
  container?.remove();
  await stopAllSessions();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("new-thread composer voice control", () => {
  it("keeps the bound session for navigation and leaves a fresh compose session after THREAD", async () => {
    const selection = { ...VALID };
    mountAction(() => selection);
    const Component = host.action!;
    await act(async () => root.render(<Component />));
    const button = container.querySelector<HTMLButtonElement>("button[aria-label=\"Start new voice chat\"]");
    expect(button).toBeTruthy();
    await act(async () => button!.click());
    const socket = Socket.last!;
    const session = newThreadSession();
    expect(session).not.toBeNull();
    await act(async () => {
      await socket.onmessage({ data: JSON.stringify({ type: "READY", inputHz: 24000, outputHz: 24000 }) });
    });
    await act(async () => {
      await socket.onmessage({ data: JSON.stringify({ type: "THREAD", threadId: "thr_nav_1" }) });
    });
    expect(host.navigate).toHaveBeenCalledWith("thr_nav_1");
    const fresh = newThreadSession();
    expect(fresh).not.toBe(session);
    expect(fresh.getState().threadId).toBeNull();
  });

  it("reads the selection from the stable live composer handle at click time", async () => {
    let current: Record<string, unknown> = { ...VALID };
    mountAction(() => current);
    const Component = host.action!;
    await act(async () => root.render(<Component />));
    current = { ...VALID, model: "gpt-live-model" };
    const button = container.querySelector<HTMLButtonElement>("button[aria-label=\"Start new voice chat\"]");
    await act(async () => button!.click());
    const socket = Socket.last!;
    await act(async () => socket.onopen?.());
    expect(JSON.parse(socket.sent[0]!)).toMatchObject({
      type: "INIT",
      selection: { model: "gpt-live-model", projectId: "proj_1" },
    });
  });
});
