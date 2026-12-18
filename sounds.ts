// Short synthesized cues for voice mode: a warm rising "bloop" when the voice
// model connects and a quieter falling one when voice mode ends (sound set S1).
// No audio files: Web Audio only, and every call is a no-op where Web Audio or
// a window is missing (tests, older browsers). The Sound cues setting turns
// them off; primeCues() warms the audio context from the click that starts a
// session, since browsers only allow audio after a user gesture.

const CONNECT_PEAK = 0.05;
const DISCONNECT_PEAK = 0.04;

let enabled = true;
let context: AudioContext | null = null;

/** Called by the app when the plugin's "sounds" setting loads or changes. */
export function setCuesEnabled(value: boolean) {
  enabled = value;
}

function audio(): AudioContext | null {
  if (!enabled || typeof window === "undefined") return null;
  const w = window as typeof window & { webkitAudioContext?: typeof AudioContext };
  const AC = w.AudioContext ?? w.webkitAudioContext;
  if (typeof AC !== "function") return null;
  try {
    if (!context || context.state === "closed") context = new AC();
    return context;
  } catch {
    return null;
  }
}

/** Call from the click that starts voice chat so later cues are allowed to play. */
let resuming: Promise<void> | null = null;
let sequence = 0;
function resume(ac: AudioContext): Promise<void> {
  // Safari can interrupt the cue context when the microphone audio route
  // changes. Schedule notes only AFTER resume resolves, using its new clock.
  if (!resuming) {
    resuming = ac.resume().then(() => {}).finally(() => { resuming = null; });
  }
  return resuming;
}
export function primeCues() {
  const ac = audio();
  if (ac && ac.state !== "running") void resume(ac).catch(() => {});
}

export function playConnectCue() {
  cue("connect");
}

export function playDisconnectCue() {
  cue("disconnect");
}

type Wave = OscillatorType;

function addTone(
  ac: AudioContext,
  out: AudioNode,
  start: number,
  delay: number,
  freq: number,
  glideTo: number,
  duration: number,
  peak: number,
  type: Wave,
) {
  const osc = ac.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start + delay);
  if (glideTo !== freq) osc.frequency.exponentialRampToValueAtTime(glideTo, start + delay + duration * 0.82);
  const gain = ac.createGain();
  gain.gain.setValueAtTime(0.0001, start + delay);
  gain.gain.exponentialRampToValueAtTime(peak, start + delay + 0.014);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + delay + duration);
  osc.connect(gain);
  gain.connect(out);
  osc.start(start + delay);
  osc.stop(start + delay + duration + 0.03);
}

function cue(mode: "connect" | "disconnect") {
  const ac = audio();
  if (!ac) return;
  const id = ++sequence;
  if (ac.state !== "running") {
    void resume(ac).then(() => {
      if (enabled && sequence === id && ac.state === "running") scheduleCue(ac, mode);
    }).catch(() => {});
    return;
  }
  scheduleCue(ac, mode);
}

function scheduleCue(ac: AudioContext, mode: "connect" | "disconnect") {
  const start = ac.currentTime + 0.01;
  const filter = ac.createBiquadFilter();
  filter.type = "lowpass";
  // The exit is darker and quieter than the entry, so the pair feels paired
  // yet distinguishable.
  filter.frequency.value = mode === "connect" ? 3200 : 1900;
  filter.connect(ac.destination);
  if (mode === "connect") {
    addTone(ac, filter, start, 0, 523.25, 554, 0.22, CONNECT_PEAK, "sine");
    addTone(ac, filter, start, 0.09, 783.99, 831, 0.2, CONNECT_PEAK * 0.9, "sine");
  } else {
    addTone(ac, filter, start, 0, 659.25, 540, 0.18, DISCONNECT_PEAK, "triangle");
    addTone(ac, filter, start, 0.08, 440, 361, 0.17, DISCONNECT_PEAK * 0.9, "triangle");
  }
}
