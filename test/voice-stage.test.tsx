// @vitest-environment jsdom
// The voice stage: one orb that ends the chat, a mic toggle below it, clear
// states, and an orb animation that must not run when nobody can see it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { orbTarget, VoiceStage } from "../voice-stage";
import type { Phase, VoiceSession } from "../session";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let pending: Map<number, FrameRequestCallback>;
let nextId: number;
let now: number;
/** Run one animation frame; returns whether anything was waiting for it. */
function frame() {
  const due = [...pending.values()];
  pending.clear();
  now += 16;
  for (const run of due) run(now);
  return due.length > 0;
}
/** Run frames until the loop stops asking for more, up to `limit`. */
function runUntilIdle(limit = 500) {
  let count = 0;
  while (count < limit && frame()) count++;
  return count;
}

let reducedMotion: boolean;
let hidden: boolean;
let level: number;
let root: Root;
let container: HTMLElement;
let session: {
  level: () => number;
  setMuted: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  dismissError: ReturnType<typeof vi.fn>;
};

const render = (phase: Phase, muted = false, caption = "", composer: HTMLElement | null = null) =>
  act(() =>
    root.render(
      <VoiceStage
        session={session as unknown as VoiceSession}
        phase={phase}
        muted={muted}
        caption={caption}
        detail={caption}
        composer={composer}
      />,
    ),
  );
const orb = () => container.querySelector<HTMLButtonElement>(".voice-mode-orb")!;
const mic = () => container.querySelector<HTMLButtonElement>(".voice-mode-mic")!;
const status = () => container.querySelector<HTMLElement>(".voice-mode-stage__status")!.textContent;
const amp = () => Number(container.querySelector<HTMLElement>(".voice-mode-orb__body")!.style.getPropertyValue("--vm-amp"));
const setHidden = (value: boolean) => {
  hidden = value;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  pending = new Map();
  nextId = 0;
  now = 0;
  reducedMotion = false;
  hidden = false;
  level = 0;
  session = { level: () => level, setMuted: vi.fn(), stop: vi.fn(async () => {}), dismissError: vi.fn() };
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    pending.set(++nextId, run);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => pending.delete(id));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reducedMotion && query.includes("reduce") }));
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("orbTarget", () => {
  it("breathes while connecting, reacts to speech, and stays still when muted or failed", () => {
    expect(orbTarget(0, "connecting", false, 0)).toBeGreaterThan(0);
    expect(orbTarget(0.2, "listening", false, 0)).toBeGreaterThan(0.5);
    expect(orbTarget(0.2, "listening", true, 0)).toBe(0);
    // The model's voice still moves the orb while only your mic is muted.
    expect(orbTarget(0.2, "speaking", true, 0)).toBeGreaterThan(0.5);
    expect(orbTarget(0.2, "error", false, 0)).toBe(0);
  });
});

describe("VoiceStage", () => {
  it("shows the orb and the mic toggle with the live status", () => {
    render("listening");
    expect(orb().getAttribute("aria-label")).toBe("End voice mode");
    expect(status()).toBe("Listening");
    expect(mic().getAttribute("aria-label")).toBe("Mute microphone");
    expect(mic().getAttribute("aria-pressed")).toBe("false");
    expect(mic().disabled).toBe(false);
  });

  it("ends the voice chat when the orb is tapped, and dismisses an error instead", () => {
    render("listening");
    act(() => orb().click());
    expect(session.stop).toHaveBeenCalledTimes(1);
    expect(session.dismissError).not.toHaveBeenCalled();

    render("error", false, "Microphone unavailable");
    expect(orb().getAttribute("aria-label")).toBe("Dismiss voice mode error");
    expect(status()).toBe("Microphone unavailable");
    act(() => orb().click());
    expect(session.dismissError).toHaveBeenCalledTimes(1);
    expect(session.stop).toHaveBeenCalledTimes(1);
  });

  it("toggles the microphone below the orb and says when it is muted", () => {
    render("listening", false);
    act(() => mic().click());
    expect(session.setMuted).toHaveBeenLastCalledWith(true);

    render("listening", true);
    expect(status()).toBe("Listening · microphone muted");
    expect(mic().getAttribute("aria-label")).toBe("Unmute microphone");
    expect(mic().getAttribute("aria-pressed")).toBe("true");
    expect(mic().disabled).toBe(false);
    act(() => mic().click());
    expect(session.setMuted).toHaveBeenLastCalledWith(false);
  });

  it("disables the mic toggle while connecting", () => {
    render("connecting");
    expect(status()).toBe("Connecting…");
    expect(mic().disabled).toBe(true);
  });

  it("is a non-modal group, not a dialog, and does not take focus from the thread", () => {
    render("listening");
    expect(container.querySelector('[role="dialog"], [aria-modal]')).toBeNull();
    expect(container.querySelector("[data-voice-mode-stage]")!.getAttribute("role")).toBe("group");
    expect(document.activeElement).not.toBe(orb());
  });

  it("sits just above the composer input and follows its height", () => {
    const composer = document.body.appendChild(document.createElement("form"));
    const rect = vi.spyOn(composer, "getBoundingClientRect").mockReturnValue({ top: 640 } as DOMRect);
    render("listening", false, "", composer);
    const stage = container.querySelector<HTMLElement>("[data-voice-mode-stage]")!;
    expect(stage.style.getPropertyValue("--vm-above-input")).toBe(`${window.innerHeight - 640}px`);
    rect.mockReturnValue({ top: 560 } as DOMRect);
    act(() => window.dispatchEvent(new Event("resize")));
    expect(stage.style.getPropertyValue("--vm-above-input")).toBe(`${window.innerHeight - 560}px`);
    composer.remove();
  });

  it("reserves trailing space in the thread scroll area for the panel, and clears it on unmount", () => {
    render("listening");
    const panel = container.querySelector<HTMLElement>(".voice-mode-panel")!;
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      top: 180,
      bottom: 500,
      height: 320,
    } as DOMRect);

    const viewport = document.body.appendChild(document.createElement("div"));
    viewport.setAttribute("data-page-scroll-viewport", "");
    const inner = viewport.appendChild(document.createElement("div"));
    const attached = inner.appendChild(document.createElement("div"));
    attached.setAttribute("data-scroll-attached", "");
    const footer = inner.appendChild(document.createElement("div"));
    footer.setAttribute("data-scroll-footer", "");
    const composer = footer.appendChild(document.createElement("form"));
    vi.spyOn(composer, "getBoundingClientRect").mockReturnValue({ top: 514 } as DOMRect);

    render("listening", false, "", composer);
    expect(viewport.hasAttribute("data-voice-mode-reserve")).toBe(true);
    // panel height 320 + 14px gap to composer + 8px breathing room
    expect(viewport.style.getPropertyValue("--vm-chat-reserve")).toBe("342px");
    // Our own marker keeps the reserve stable when bb drops data-scroll-attached
    // as the user scrolls away from the bottom.
    expect(attached.hasAttribute("data-voice-mode-content")).toBe(true);
    attached.removeAttribute("data-scroll-attached");
    act(() => window.dispatchEvent(new Event("resize")));
    expect(attached.hasAttribute("data-voice-mode-content")).toBe(true);
    expect(viewport.style.getPropertyValue("--vm-chat-reserve")).toBe("342px");

    act(() => root.unmount());
    expect(viewport.hasAttribute("data-voice-mode-reserve")).toBe(false);
    expect(viewport.style.getPropertyValue("--vm-chat-reserve")).toBe("");
    expect(attached.hasAttribute("data-voice-mode-content")).toBe(false);
    viewport.remove();
    root = createRoot(container);
  });

  it("animates with the audio level while listening", () => {
    render("listening");
    expect(pending.size).toBe(1);
    level = 0.15;
    for (let i = 0; i < 30; i++) frame();
    expect(pending.size).toBe(1);
    expect(amp()).toBeGreaterThan(0.2);
  });

  it("stops asking for frames once the orb settles while muted, and starts again on unmute", () => {
    render("listening");
    for (let i = 0; i < 30; i++) frame();
    render("listening", true);
    expect(amp()).toBeGreaterThan(0);
    const frames = runUntilIdle();
    expect(frames).toBeLessThan(60);
    expect(pending.size).toBe(0);
    expect(amp()).toBe(0);

    render("listening", false);
    expect(pending.size).toBe(1);
    for (let i = 0; i < 10; i++) frame();
    expect(amp()).toBeGreaterThan(0);
  });

  it("draws one still orb under reduced motion and never asks for a frame", () => {
    reducedMotion = true;
    render("listening");
    expect(pending.size).toBe(0);
    expect(amp()).toBeGreaterThan(0);

    render("listening", true);
    expect(pending.size).toBe(0);
    expect(amp()).toBe(0);

    render("speaking");
    expect(pending.size).toBe(0);
    expect(amp()).toBeGreaterThan(0);
  });

  it("pauses while the tab is hidden and resumes when it is back", () => {
    render("speaking");
    frame();
    act(() => setHidden(true));
    expect(pending.size).toBe(0);
    expect(frame()).toBe(false);

    act(() => setHidden(false));
    expect(pending.size).toBe(1);
    frame();
    expect(pending.size).toBe(1);
  });

  it("cancels its frame and its listener on unmount", () => {
    const remove = vi.spyOn(document, "removeEventListener");
    render("listening");
    act(() => root.unmount());
    expect(pending.size).toBe(0);
    expect(remove).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    act(() => setHidden(false));
    expect(pending.size).toBe(0);
    root = createRoot(container);
  });
});
