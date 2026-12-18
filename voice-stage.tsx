// Floating voice stage, modeled on ChatGPT's voice mode but non-modal: a
// compact translucent panel just above the composer with one orb that swells
// and lifts with the live audio level (the microphone while the user talks,
// the model's voice while it speaks), a microphone toggle below it, and a tap
// on the orb to end the voice chat. The layer around the panel ignores pointer
// events, so the thread above stays visible, scrollable and clickable, and the
// chat's scroll area gets trailing padding the height of the panel so the last
// message can scroll fully into view above it.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { Phase, VoiceSession } from "./session";

export const VOICE_LABELS: Record<Phase, string> = {
  off: "Voice mode",
  connecting: "Connecting…",
  listening: "Listening",
  speaking: "Speaking",
  error: "Voice mode error",
};

/** Smoothing per animation frame: the orb eases toward the live level. */
const EASE = 0.22;
/** Below this the orb counts as still: a muted mic stops asking for frames. */
export const SETTLED = 0.01;

/**
 * Target energy 0..1 for the orb at this instant. The mic level is a small
 * RMS value, so it is amplified; the model's voice gets a gentler gain so it
 * does not slam the orb to full size on every word. Connecting breathes on
 * its own, a muted mic stays still, and error/off leave the orb at rest.
 */
export function orbTarget(level: number, phase: Phase, muted: boolean, now: number): number {
  if (phase === "connecting") return 0.18 + 0.12 * (0.5 + 0.5 * Math.sin(now / 260));
  if (phase !== "listening" && phase !== "speaking") return 0;
  if (phase === "listening" && muted) return 0;
  const gain = phase === "speaking" ? 5 : 7;
  const idle = 0.03 + 0.02 * Math.sin(now / 210);
  return Math.min(1, idle + level * gain);
}

/** One status line under the controls; the error text is the status then. */
export function stageStatus(phase: Phase, muted: boolean, caption: string): string {
  if (phase === "error") return caption || "Voice error";
  const live = phase === "listening" || phase === "speaking";
  return muted && live ? `${VOICE_LABELS[phase]} · microphone muted` : VOICE_LABELS[phase];
}

// Lucide mic / mic-off glyphs, inlined because bb's icon set lacks MicOff.
function MicGlyph({ off }: { off: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="voice-mode-mic__icon"
    >
      {off ? (
        <>
          <line x1="2" x2="22" y1="2" y2="22" />
          <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
          <path d="M5 10v2a7 7 0 0 0 12 5" />
          <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
          <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
          <line x1="12" x2="12" y1="19" y2="22" />
        </>
      ) : (
        <>
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" x2="12" y1="19" y2="22" />
        </>
      )}
    </svg>
  );
}

export function VoiceStage({
  session,
  phase,
  muted,
  caption,
  detail,
  composer = null,
}: {
  session: VoiceSession;
  phase: Phase;
  muted: boolean;
  caption: string;
  /** Tooltip: agent status plus the caption, same as the pill's. */
  detail: string;
  /**
   * The thread composer on screen: the panel sits just above its top edge so
   * it never covers the input, however tall the input grows.
   */
  composer?: HTMLElement | null;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLSpanElement>(null);
  // Kept across effect runs, so muting eases the orb down from where it is.
  const energy = useRef(0);

  // Measure the composer: the distance from the viewport bottom to its top
  // edge is where the panel's bottom sits. ResizeObserver follows a growing
  // input (new lines, attachments); resize covers window and keyboard changes.
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el || !composer) return;
    const place = () => {
      const viewport =
        typeof window.innerHeight === "number" && Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
      const above = Math.max(0, viewport - composer.getBoundingClientRect().top);
      el.style.setProperty("--vm-above-input", `${Math.round(above)}px`);
    };
    place();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    resize?.observe(composer);
    window.addEventListener("resize", place);
    return () => {
      resize?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [composer]);

  // Reserve room at the end of the thread's scroll content while the panel is
  // up: the panel floats above the composer, so without trailing space the
  // last messages stay under it even when scrolled all the way down. The
  // reserve is the panel's full height plus its gap to the composer; the CSS
  // rule on [data-page-scroll-viewport][data-voice-mode-reserve]
  // [data-voice-mode-content] adds it on top of bb's own bottom padding.
  // The content element is marked by us on purpose: bb's own
  // [data-scroll-attached] attribute comes and goes as you scroll, and keying
  // the padding on it made the height (and the scroll position) bounce at the
  // bottom.
  useLayoutEffect(() => {
    const panelEl = panel.current;
    if (!panelEl || !composer) return;
    const viewport = composer.closest<HTMLElement>("[data-page-scroll-viewport]");
    if (!viewport) return;
    const findContent = (): HTMLElement | null => {
      const beforeFooter = viewport.querySelector<HTMLElement>("[data-scroll-footer]")?.previousElementSibling;
      if (beforeFooter instanceof HTMLElement) return beforeFooter;
      const attached = viewport.querySelector<HTMLElement>("[data-scroll-attached]");
      return attached;
    };
    let marked: HTMLElement | null = null;
    const apply = () => {
      const rect = panelEl.getBoundingClientRect();
      const gap = Math.max(0, composer.getBoundingClientRect().top - rect.bottom);
      const reserve = Math.ceil(rect.height + gap + 8);
      const content = findContent();
      if (marked && marked !== content) marked.removeAttribute("data-voice-mode-content");
      if (content) content.setAttribute("data-voice-mode-content", "");
      marked = content;
      viewport.setAttribute("data-voice-mode-reserve", "");
      viewport.style.setProperty("--vm-chat-reserve", `${reserve}px`);
    };
    apply();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(apply) : null;
    resize?.observe(panelEl);
    resize?.observe(composer);
    window.addEventListener("resize", apply);
    return () => {
      resize?.disconnect();
      window.removeEventListener("resize", apply);
      marked?.removeAttribute("data-voice-mode-content");
      viewport.removeAttribute("data-voice-mode-reserve");
      viewport.style.removeProperty("--vm-chat-reserve");
    };
  }, [composer]);

  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const paint = (value: number) => {
      energy.current = value;
      el.style.setProperty("--vm-amp", value.toFixed(3));
    };

    // Reduced motion: one still energy per state, and no animation loop at all.
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const still =
        phase === "connecting"
          ? 0.25
          : phase === "listening" || phase === "speaking"
            ? muted && phase === "listening"
              ? 0
              : 0.2
            : 0;
      paint(still);
      return;
    }

    let frame = 0;
    const tick = (now: number) => {
      frame = 0;
      const target = orbTarget(session.level(), phase, muted, now);
      const next = energy.current + (target - energy.current) * EASE;
      paint(next);
      // A muted listening orb (or an error) is still once settled: stop asking
      // for frames until the effect runs again instead of redrawing a still frame.
      const still = phase === "error" || (phase === "listening" && muted);
      if (still && next < SETTLED) {
        paint(0);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    const start = () => {
      if (!frame && !document.hidden) frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    // Nobody sees a hidden tab's orb; pick it up again when the tab is back.
    const onVisibility = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVisibility);
    start();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [session, phase, muted]);

  const failed = phase === "error";
  const micActive = phase === "listening" || phase === "speaking";
  const status = stageStatus(phase, muted, caption);

  return (
    <div
      ref={stage}
      className="voice-mode-stage"
      role="group"
      aria-label="Voice chat"
      data-voice-mode-stage=""
      data-phase={phase}
      data-muted={muted}
    >
      <div ref={panel} className="voice-mode-panel">
        <p className="voice-mode-stage__caption" title={caption || undefined}>
          {failed ? "" : caption}
        </p>
        <button
          type="button"
          className="voice-mode-orb"
          aria-label={failed ? "Dismiss voice mode error" : "End voice mode"}
          title={failed ? caption || "Dismiss" : "End voice mode"}
          onClick={() => void (failed ? session.dismissError() : session.stop())}
        >
          <span ref={body} className="voice-mode-orb__body" aria-hidden>
            <span className="voice-mode-orb__halo" />
            <span className="voice-mode-orb__core" />
          </span>
        </button>
        <button
          type="button"
          className="voice-mode-mic"
          aria-label={muted ? "Unmute microphone" : "Mute microphone"}
          aria-pressed={muted}
          title={muted ? "Unmute microphone" : "Mute microphone (voice mode stays on)"}
          disabled={!micActive}
          onClick={() => session.setMuted(!muted)}
        >
          <MicGlyph off={muted} />
        </button>
        <div className="voice-mode-stage__footer" title={detail || undefined}>
          <span role="status" aria-live="polite" className="voice-mode-stage__status">
            {status}
          </span>
          <p className="voice-mode-stage__hint">{failed ? "Tap the circle to dismiss" : "Tap the circle to end"}</p>
        </div>
      </div>
    </div>
  );
}
