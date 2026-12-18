// @vitest-environment jsdom
// The voice stage: a low-poly orb canvas that ends the chat, a mic toggle
// below it, clear states, mood/colour/speed rules and an animation loop that
// must not run when nobody can see it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VOICE_HOLD_MS, orbMood, resolveOrbMood } from "../voice-orb";
import { VoiceStage } from "../voice-stage";
import { VoiceStagePresence, STAGE_EXIT_MS } from "../voice-stage-presence";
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
function runFrames(count: number) {
  for (let i = 0; i < count; i++) frame();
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
const canvas = () => container.querySelector<HTMLCanvasElement>(".voice-mode-orb__canvas")!;
const mic = () => container.querySelector<HTMLButtonElement>(".voice-mode-mic")!;
const status = () => container.querySelector<HTMLElement>(".voice-mode-stage__status")!.textContent;
const setHidden = (value: boolean) => {
  hidden = value;
  document.dispatchEvent(new Event("visibilitychange"));
};

/** A no-op 2D context so the drawing code runs in jsdom without a canvas package. */
function fakeContext(): CanvasRenderingContext2D {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (key === "createRadialGradient") return () => ({ addColorStop: () => {} });
        if (key === "createLinearGradient") return () => ({ addColorStop: () => {} });
        return () => {};
      },
      set() {
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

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
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(fakeContext());
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("orb mood", () => {
  it("picks the colour by who is talking and stays calm when muted or failed", () => {
    expect(orbMood("listening", false, 0)).toBe("idle");
    expect(orbMood("listening", false, 0.1)).toBe("user");
    expect(orbMood("listening", true, 0.1)).toBe("idle");
    expect(orbMood("speaking", false, 0)).toBe("assistant");
    // The model's voice still colours the orb while only your mic is muted.
    expect(orbMood("speaking", true, 0.1)).toBe("assistant");
    expect(orbMood("error", false, 0.1)).toBe("error");
    expect(orbMood("connecting", false, 0)).toBe("idle");
  });

  it("holds the warm user mood briefly after speech stops so it does not flicker", () => {
    const first = resolveOrbMood("listening", false, 0.1, 1000, -Infinity);
    expect(first).toEqual({ mood: "user", lastVoiceAt: 1000 });
    const during = resolveOrbMood("listening", false, 0, 1000 + VOICE_HOLD_MS - 10, first.lastVoiceAt);
    expect(during).toEqual({ mood: "user", lastVoiceAt: 1000 });
    const after = resolveOrbMood("listening", false, 0, 1000 + VOICE_HOLD_MS + 10, during.lastVoiceAt);
    expect(after).toEqual({ mood: "idle", lastVoiceAt: 1000 });
    // Other moods are never held.
    expect(resolveOrbMood("speaking", false, 0, 1000, 1000).mood).toBe("assistant");
    expect(resolveOrbMood("error", false, 0.1, 1000, 1000).mood).toBe("error");
  });
});

describe("VoiceStage", () => {
  it("retains the last frame for a visible press and fade after stopping, then removes it", () => {
    vi.useFakeTimers();
    const renderPresence = (phase: Phase) => act(() => root.render(
      <VoiceStagePresence session={session as unknown as VoiceSession} phase={phase} muted={false} caption="" detail="" />
    ));
    renderPresence("listening");
    act(() => orb().click());
    expect(session.stop).toHaveBeenCalledTimes(1); // audio stops immediately
    renderPresence("off");
    expect(container.querySelector("[data-closing=true]")).not.toBeNull();
    act(() => vi.advanceTimersByTime(STAGE_EXIT_MS - 1));
    expect(orb()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(orb()).toBeNull();
    vi.useRealTimers();
  });

  it("cancels the exit timer when a new session starts during the fade", () => {
    vi.useFakeTimers();
    const draw = (phase: Phase) => act(() => root.render(
      <VoiceStagePresence session={session as unknown as VoiceSession} phase={phase} muted={false} caption="" detail="" />
    ));
    draw("listening"); draw("off");
    act(() => vi.advanceTimersByTime(100));
    draw("connecting");
    act(() => vi.advanceTimersByTime(500));
    expect(orb()).not.toBeNull();
    expect(container.querySelector("[data-closing=true]")).toBeNull();
    vi.useRealTimers();
  });

  it("uses an in-flow row only on desktop new-thread screens and cleans it up on handoff", () => {
    const composer = document.body.appendChild(document.createElement("form"));
    const draw = (newThread: boolean) => act(() => root.render(
      <VoiceStage session={session as unknown as VoiceSession} phase="listening" muted={false} caption="" detail="" composer={composer} newThread={newThread} />
    ));
    draw(true);
    expect(composer.previousElementSibling?.className).toBe("voice-mode-new-thread-slot");
    expect(document.querySelector('[data-layout="inline"]')).not.toBeNull();
    draw(false); // THREAD binding changes the layout, not the live session
    expect(document.querySelector(".voice-mode-new-thread-slot")).toBeNull();
    expect(container.querySelector('[data-layout="floating"]')).not.toBeNull();
    composer.remove();
  });

  it("keeps mobile new-thread panels floating, with no row moving the input", () => {
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(390);
    const composer = document.body.appendChild(document.createElement("form"));
    act(() => root.render(<VoiceStage session={session as unknown as VoiceSession} phase="listening" muted={false} caption="" detail="" composer={composer} newThread />));
    expect(document.querySelector(".voice-mode-new-thread-slot")).toBeNull();
    expect(container.querySelector('[data-layout="floating"]')).not.toBeNull();
    width.mockReturnValue(1280);
    act(() => window.dispatchEvent(new Event("resize")));
    expect(document.querySelector('[data-layout="inline"]')).not.toBeNull();
    width.mockReturnValue(390);
    act(() => window.dispatchEvent(new Event("resize")));
    expect(document.querySelector(".voice-mode-new-thread-slot")).toBeNull();
    composer.remove();
  });

  it("shows the orb canvas and the mic toggle with the live status", () => {
    render("listening");
    expect(orb().getAttribute("aria-label")).toBe("End voice mode");
    expect(canvas()).toBeTruthy();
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

  it("gives the orb a springy press state while the pointer is down", () => {
    render("listening");
    expect(orb().hasAttribute("data-pressed")).toBe(false);
    act(() => orb().dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(orb().getAttribute("data-pressed")).toBe("true");
    act(() => orb().dispatchEvent(new Event("pointerup", { bubbles: true })));
    expect(orb().hasAttribute("data-pressed")).toBe(false);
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

  it("sits just above the composer input, follows its height, and centres over the chat column", () => {
    const composer = document.body.appendChild(document.createElement("form"));
    const rect = vi
      .spyOn(composer, "getBoundingClientRect")
      .mockReturnValue({ top: 640, left: 300, right: 500 } as DOMRect);
    render("listening", false, "", composer);
    const stage = container.querySelector<HTMLElement>("[data-voice-mode-stage]")!;
    expect(stage.style.getPropertyValue("--vm-above-input")).toBe(`${window.innerHeight - 640}px`);
    // bb's sidebar pushes the composer right of the window centre; the panel
    // shifts by the difference between its left and right margins.
    expect(stage.style.getPropertyValue("--vm-composer-left")).toBe("300px");
    expect(stage.style.getPropertyValue("--vm-composer-right")).toBe(`${window.innerWidth - 500}px`);
    rect.mockReturnValue({ top: 560, left: 250, right: 520 } as DOMRect);
    act(() => window.dispatchEvent(new Event("resize")));
    expect(stage.style.getPropertyValue("--vm-above-input")).toBe(`${window.innerHeight - 560}px`);
    expect(stage.style.getPropertyValue("--vm-composer-left")).toBe("250px");
    expect(stage.style.getPropertyValue("--vm-composer-right")).toBe(`${window.innerWidth - 520}px`);
    composer.remove();
  });

  it("keeps the panel on screen on the tall new-thread composer by clamping under the top edge", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(400);
    render("listening");
    const panel = container.querySelector<HTMLElement>(".voice-mode-panel")!;
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({ height: 320 } as DOMRect);
    const composer = document.body.appendChild(document.createElement("form"));
    vi.spyOn(composer, "getBoundingClientRect").mockReturnValue({ top: 130, left: 100, right: 900 } as DOMRect);
    render("listening", false, "", composer);
    const stage = container.querySelector<HTMLElement>("[data-voice-mode-stage]")!;
    // rawAbove = 400 - 130 = 270, clamped to 400 - 320 - 14 gap - 12 top margin = 54
    expect(stage.style.getPropertyValue("--vm-above-input")).toBe("54px");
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

  it("draws only a circular particle loader while connecting, then grows the sphere on readiness", () => {
    const lineTo = vi.fn();
    const scale = vi.fn();
    const context = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy(context, {
      get(target, key) { if (key === "lineTo") return lineTo; if (key === "scale") return scale; return Reflect.get(target, key); },
    }));
    render("connecting");
    runFrames(30);
    expect(lineTo.mock.calls.length).toBe(0); // no triangle faces during loading
    render("listening");
    runFrames(2);
    expect(lineTo).toHaveBeenCalled();
    expect(scale.mock.calls.some(([x]) => x > 0 && x < 1)).toBe(true);
    scale.mockClear();
    runFrames(60);
    expect(scale.mock.calls.at(-1)?.[0]).toBeCloseTo(1);
  });

  it("colours the orb by mood: idle in silence, warm for the user, cool for the model, red on error", () => {
    render("listening");
    expect(pending.size).toBe(1);
    runFrames(2);
    expect(orb().dataset.mood).toBe("idle");

    level = 0.1;
    runFrames(2);
    expect(orb().dataset.mood).toBe("user");

    render("speaking");
    runFrames(2);
    expect(orb().dataset.mood).toBe("assistant");

    render("error");
    runFrames(2);
    expect(orb().dataset.mood).toBe("error");
  });

  it("stays idle while the microphone is muted", () => {
    render("listening", true);
    level = 0.1;
    runFrames(4);
    expect(orb().dataset.mood).toBe("idle");
  });

  it("keeps rendering frames in silence (slow spin) and pauses while the tab is hidden", () => {
    render("listening");
    expect(pending.size).toBe(1);
    runFrames(4);
    expect(pending.size).toBe(1);

    act(() => setHidden(true));
    expect(pending.size).toBe(0);
    expect(frame()).toBe(false);

    act(() => setHidden(false));
    expect(pending.size).toBe(1);
    frame();
    expect(pending.size).toBe(1);
  });

  it("draws one still orb under reduced motion and never asks for a frame", () => {
    reducedMotion = true;
    render("listening");
    expect(pending.size).toBe(0);
    expect(orb().dataset.mood).toBe("idle");

    render("speaking");
    expect(pending.size).toBe(0);
    expect(orb().dataset.mood).toBe("assistant");

    render("error");
    expect(pending.size).toBe(0);
    expect(orb().dataset.mood).toBe("error");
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
