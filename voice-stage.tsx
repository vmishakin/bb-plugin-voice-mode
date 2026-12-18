// Floating voice stage, modeled on ChatGPT's voice mode but non-modal: a
// compact translucent panel just above the composer with one low-poly orb
// (`VoiceOrb`: spins left to right, orbits particles, changes colour and speed
// with who is talking), a microphone toggle below it, and a tap on the orb to
// end the voice chat. The layer around the panel ignores pointer events, so
// the thread above stays visible, scrollable and clickable, and the chat's
// scroll area gets trailing padding the height of the panel so the last
// message can scroll fully into view above it.
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Phase, VoiceSession } from "./session";
import { VoiceOrb } from "./voice-orb";

export const VOICE_LABELS: Record<Phase, string> = {
  off: "Voice mode",
  connecting: "Connecting…",
  listening: "Listening",
  speaking: "Speaking",
  error: "Voice mode error",
};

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
  newThread = false,
  closing = false,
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
  newThread?: boolean;
  closing?: boolean;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [inlineHost, setInlineHost] = useState<HTMLDivElement | null>(null);

  // Desktop compose screen: a real layout row, above the input, rather than
  // a fixed overlay clamped on top of it. Never used in an existing thread.
  useLayoutEffect(() => {
    if (!newThread || !composer) return;
    let host: HTMLDivElement | null = null;
    const sync = () => {
      const desktop = window.innerWidth >= 768;
      if (desktop && !host) {
        host = document.createElement("div");
        host.className = "voice-mode-new-thread-slot";
        composer.before(host);
        setInlineHost(host);
      } else if (!desktop && host) {
        host.remove();
        host = null;
        setInlineHost(null);
      }
    };
    sync();
    window.addEventListener("resize", sync);
    return () => {
      window.removeEventListener("resize", sync);
      host?.remove();
      setInlineHost(null);
    };
  }, [composer, newThread]);

  // Measure the composer: the distance from the viewport bottom to its top
  // edge is where the panel's bottom sits. ResizeObserver follows a growing
  // input (new lines, attachments); resize covers window and keyboard changes.
  useLayoutEffect(() => {
    const el = stage.current;
    const panelEl = panel.current;
    if (!el || !composer || inlineHost) return;
    const place = () => {
      const rect = composer.getBoundingClientRect();
      const viewportH =
        typeof window.innerHeight === "number" && Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
      const viewportW =
        typeof window.innerWidth === "number" && Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
      const rawAbove = Math.max(0, viewportH - (Number.isFinite(rect.top) ? rect.top : 0));
      // On the new-thread screen the composer is tall and sits mid-screen, so
      // "above the composer" would run off the top. Clamp so the panel always
      // stays fully in view (12px from the top edge); it may cover part of the
      // composer there, but the panel only catches clicks on the orb and mic.
      const panelHeight = panelEl ? panelEl.getBoundingClientRect().height : 0;
      const maxAbove = panelHeight > 0 ? Math.max(0, viewportH - panelHeight - 14 - 12) : rawAbove;
      const above = Math.min(rawAbove, maxAbove);
      el.style.setProperty("--vm-above-input", `${Math.round(above)}px`);
      // The chat column (and its composer) sits to the right of bb's sidebar,
      // so centring the panel in the window leaves it off-centre over the
      // thread. Shift it by the composer's own offset from the window centre.
      const left = Number.isFinite(rect.left) ? Math.max(0, rect.left) : 0;
      const right = Number.isFinite(rect.right) ? Math.max(0, viewportW - rect.right) : 0;
      el.style.setProperty("--vm-composer-left", `${Math.round(left)}px`);
      el.style.setProperty("--vm-composer-right", `${Math.round(right)}px`);
    };
    place();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    resize?.observe(composer);
    if (panelEl) resize?.observe(panelEl);
    const pane = composer.closest<HTMLElement>("[data-thread-window]");
    if (pane) resize?.observe(pane);
    window.addEventListener("resize", place);
    return () => {
      resize?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [composer, inlineHost]);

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
  }, [composer, inlineHost]);

  const failed = phase === "error";
  const micActive = phase === "listening" || phase === "speaking";
  const status = stageStatus(phase, muted, caption);

  const view = (
    <div
      ref={stage}
      className="voice-mode-stage"
      role="group"
      aria-label="Voice chat"
      data-voice-mode-stage=""
      data-phase={phase}
      data-muted={muted}
      data-layout={inlineHost ? "inline" : "floating"}
      data-closing={closing ? "true" : undefined}
      aria-busy={closing || undefined}
    >
      <div ref={panel} className="voice-mode-panel">
        <p className="voice-mode-stage__caption" title={caption || undefined}>
          {failed ? "" : caption}
        </p>
        <VoiceOrb
          session={session}
          phase={phase}
          muted={muted}
          label={failed ? "Dismiss voice mode error" : "End voice mode"}
          title={failed ? caption || "Dismiss" : "End voice mode"}
          onActivate={() => { if (!closing) void (failed ? session.dismissError() : session.stop()); }}
        />
        <button
          type="button"
          className="voice-mode-mic"
          aria-label={muted ? "Unmute microphone" : "Mute microphone"}
          aria-pressed={muted}
          title={muted ? "Unmute microphone" : "Mute microphone (voice mode stays on)"}
          disabled={!micActive || closing}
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
  return inlineHost ? createPortal(view, inlineHost) : view;
}
