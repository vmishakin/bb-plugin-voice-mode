import { MicrophoneOwner, DICTATION_BUSY, MIC_FREE, MIC_UNAVAILABLE } from "./microphone-owner";

// Deliberately isolated BB-0.51 DOM adapter, not an interception of browser audio
// APIs. These controls are shared by the builtin composer and voice textareas.
export const DICTATION_START = 'button[aria-label="Start voice input"]';
export const DICTATION_RECORDING = 'button:is([aria-label="Cancel recording"], [aria-label="Stop and add to draft"], [aria-label="Stop and add text"])';
const INTENT_TIMEOUT_MS = 15_000;

export function mountDictationGuard(owner: MicrophoneOwner, doc: Document, notice: (message: string) => void): () => void {
  let intent = false;
  let recorded = false;
  let last = false;
  let releasing: Promise<unknown> | null = null;
  let checking: Promise<void> | null = null;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const publish = (active: boolean) => {
    if (active === last) return;
    owner.setDictation(active);
    last = active;
  };
  const sync = () => {
    const active = doc.querySelector(DICTATION_RECORDING) !== null;
    if (active) {
      recorded = true;
      intent = false;
      if (timer) clearTimeout(timer);
      timer = null;
    } else if (recorded) {
      recorded = false;
    }
    publish(active || intent);
    // Native shortcuts bypass the click gate. Release only our voice sessions
    // after BB exposes its recording controls; never manipulate that recording.
    if (active && !releasing && owner.hasVoice()) {
      releasing = owner.releaseForDictation(false).finally(() => { releasing = null; });
    }
  };
  const block = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const click = (event: Event) => {
    const target = event.target;
    if (!(target instanceof doc.defaultView!.Element)) return;
    const button = target.closest<HTMLButtonElement>(DICTATION_START);
    if (!button || button.disabled) return;
    try {
      sync();
      if (releasing || owner.hasVoice()) {
        block(event);
        if (!releasing) {
          releasing = owner.releaseForDictation().finally(() => { releasing = null; });
        }
        return;
      }
      if (owner.hasDictation()) {
        block(event);
        notice(DICTATION_BUSY);
        // A crashed tab leaves a stale synchronous record. Confirm against
        // live windows asynchronously; the block stays safe and the click is
        // never replayed, the user clicks again after the ready notice.
        if (!checking) {
          checking = owner.hasLiveDictation().then((live) => {
            if (!live && !disposed) notice(MIC_FREE);
          }).catch(() => {}).finally(() => { checking = null; });
        }
        return;
      }
      // Publish before BB's click handler runs: a simultaneous Voice Mode start
      // in another window must see the pending permission/capture request too.
      intent = true;
      publish(true);
      timer = setTimeout(() => { intent = false; timer = null; sync(); }, INTENT_TIMEOUT_MS);
      // Do not replay, cancel, stop, submit or download BB's native recording.
    } catch { block(event); notice(MIC_UNAVAILABLE); }
  };
  doc.addEventListener("click", click, true);
  const observer = new MutationObserver(sync);
  observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-label"] });
  sync();
  return () => {
    disposed = true;
    doc.removeEventListener("click", click, true);
    observer.disconnect();
    if (timer) clearTimeout(timer);
  };
}

let activeOwner: MicrophoneOwner | null = null;
let unavailable: ((message: string) => void) | null = null;

/** A session calls this before opening its socket, including keyboard starts. */
export async function acquireVoiceMicrophone(stop: () => Promise<void>, cancelled: () => boolean): Promise<(() => void) | null> {
  if (unavailable) { unavailable("Безопасное переключение микрофона недоступно. Обновите браузер или перезагрузите страницу."); return null; }
  return activeOwner ? activeOwner.acquireVoice(stop, cancelled) : () => {};
}

export function installMicrophoneGuard(notice: (message: string) => void): () => Promise<void> {
  let owner: MicrophoneOwner;
  let unmount: () => void;
  try {
    if (!navigator.locks || typeof BroadcastChannel === "undefined") throw new Error("Missing browser coordination APIs");
    owner = new MicrophoneOwner({
      id: crypto.randomUUID(), storage: localStorage, locks: navigator.locks,
      channel: new BroadcastChannel("voice-mode:microphone:v1"), notice,
    });
    activeOwner = owner;
    unmount = mountDictationGuard(owner, document, notice);
  } catch {
    unavailable = notice;
    return async () => { if (unavailable === notice) unavailable = null; };
  }
  const hide = () => { void owner.stopLocalVoice().catch(() => notice(MIC_UNAVAILABLE)); };
  window.addEventListener("pagehide", hide);
  return async () => {
    unmount();
    window.removeEventListener("pagehide", hide);
    if (activeOwner === owner) activeOwner = null;
    await owner.dispose();
  };
}
