// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceSettingsSnapshot } from "../contract";
import { UNIFIED_ASSISTANT_PRESET } from "../presets";
import { VoiceBehaviorSettings } from "../settings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({
  call: null as unknown as (method: string, input: unknown) => Promise<unknown>,
  rpc: { call: (method: string, input: unknown) => host.call(method, input) },
}));

vi.mock("@get-bb/plugin-sdk/app", () => ({
  useRpc: () => host.rpc,
  useRealtime: () => {},
}));

type Deferred = { resolve(value: unknown): void; reject(error: unknown): void };
let calls: Array<{ method: string; input: any } & Deferred>;
let root: Root;
let container: HTMLElement;

const SNAPSHOT: VoiceSettingsSnapshot = {
  connection: "auto",
  voice: "marin",
  widgetStyle: "detailed",
  messageText: "verbatim",
  prefixMessages: false,
  speechSensitivity: "medium",
  sounds: true,
  additionalInstructions: "Говори кратко.",
  userContext: "Пользователь, проект /srv/app",
  hasOpenaiApiKey: false,
  secretStorageMode: "file",
  detectedPlugins: [],
};

const callsTo = (method: string) => calls.filter((call) => call.method === method);
const answer = (method: string, n: number, value: unknown) => act(async () => callsTo(method)[n]!.resolve(value));
const typeInto = (selector: string, value: string) =>
  act(async () => {
    const input = container.querySelector<HTMLTextAreaElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const clickButton = (name: string) =>
  act(async () => {
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (el) => el.textContent!.trim() === name,
    )!;
    button.click();
  });

beforeEach(() => {
  calls = [];
  host.call = (method, input) =>
    new Promise((resolve, reject) => {
      calls.push({ method, input, resolve, reject });
    });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("instruction and context settings", () => {
  async function mount(values: Partial<VoiceSettingsSnapshot> = {}) {
    await act(async () => root.render(<VoiceBehaviorSettings />));
    await answer("settings.get", 0, { ...SNAPSHOT, ...values });
  }

  it("shows editable textareas with the saved instruction and user context", async () => {
    await mount();
    const instruction = container.querySelector<HTMLTextAreaElement>("#vm-additional-instructions")!;
    const context = container.querySelector<HTMLTextAreaElement>("#vm-user-context")!;
    expect(instruction.value).toBe("Говори кратко.");
    expect(context.value).toBe("Пользователь, проект /srv/app");
    expect(container.textContent).toContain("Additional system instructions");
    expect(container.textContent).toContain("User context");
    // Only the textareas are multiline; selects are not affected.
    expect(container.querySelectorAll("textarea")).toHaveLength(2);
  });

  it("saves edited instructions and context as settings", async () => {
    await mount();
    await typeInto("#vm-additional-instructions", "  Only Russian, first person.  ");
    await clickButton("Save instructions");
    expect(callsTo("settings.set").map((call) => call.input)).toEqual([
      { additionalInstructions: "Only Russian, first person." },
    ]);
    await answer("settings.set", 0, { ...SNAPSHOT, additionalInstructions: "Only Russian, first person." });
    await typeInto("#vm-user-context", "  Works in /srv/app  ");
    await clickButton("Save context");
    expect(callsTo("settings.set").map((call) => call.input)).toEqual([
      { additionalInstructions: "Only Russian, first person." },
      { userContext: "Works in /srv/app" },
    ]);
  });

  it("offers the Unified assistant preset in the instruction editor without saving it automatically", async () => {
    await mount({ additionalInstructions: "" });
    await clickButton("Insert Unified assistant preset");
    const instruction = container.querySelector<HTMLTextAreaElement>("#vm-additional-instructions")!;
    expect(instruction.value).toBe(UNIFIED_ASSISTANT_PRESET);
    expect(callsTo("settings.set")).toHaveLength(0);
  });
});
