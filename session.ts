// One voice session per thread, held outside React so it outlives the composer:
// navigating away (Settings, another thread) keeps it talking, and the app
// overlay shows a floating pill until you're back. Only one session runs at a
// time: starting a second ends the first.
import type { BrowserToServer, ServerToBrowser } from "./server";
import { Player, startMic } from "./audio";
import { SPEECH_DETECTION } from "./speech-detection";
import { newThreadInitSelection, newThreadSelectionProblem, type NewThreadVoiceSelection } from "./new-thread";
import { playConnectCue, playDisconnectCue, primeCues } from "./sounds";
import { ConnectionClock, type ClientTimingStage, type TimingOutcome } from "./connection-timing";
import { acquireVoiceMicrophone } from "./microphone-guard";

const PLUGIN_ID = "voice-mode";
const BARGE_IN_QUIET_CHUNKS = 2;
/** How long an error stays up before it clears itself. */
export const ERROR_DISMISS_MS = 6000;

export type Phase = "off" | "connecting" | "listening" | "speaking" | "error";

export interface VoiceState {
  phase: Phase;
  muted: boolean;
  caption: string;
  agentStatus: string | null;
  /** The bound thread, including one created by a voice-first new-thread chat. */
  threadId: string | null;
}

const OFF: VoiceState = { phase: "off", muted: false, caption: "", agentStatus: null, threadId: null };

export const isLive = (phase: Phase) => phase === "connecting" || phase === "listening" || phase === "speaking";

function sessionUrl(threadId: string, newThread: boolean): string {
  const url = new URL(`/api/v1/plugins/${PLUGIN_ID}/http/session`, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (newThread) url.searchParams.set("mode", "new");
  else url.searchParams.set("threadId", threadId);
  return url.toString();
}

export class VoiceSession {
  state: VoiceState = OFF;
  private readonly listeners = new Set<() => void>();
  private teardown: (() => Promise<void>) | null = null;
  /**
   * The teardown in flight (mic stopping, AudioContext closing), however it
   * began: stop(), a server ENDED or ERROR, the socket closing. stop() and the
   * next start() wait for it, so two runs never hold the mic at once. Never rejects.
   */
  private stopping: Promise<void> | null = null;
  private player: Player | null = null;
  private micLevel = 0;
  private mounts = 0;
  /** Counts start() calls, to tell one run from the next. */
  private runs = 0;
  /** The run that holds the session, from the first line of start() until it ends; 0 when none. */
  private owner = 0;
  // Held here, not in the pill: an error must time out even when no pill for
  // this thread is mounted, or it shows stale on the next visit.
  private errorTimer: ReturnType<typeof setTimeout> | null = null;

  threadId: string;
  private newThread: boolean;

  constructor(threadId: string, newThread = false) {
    this.threadId = threadId;
    this.newThread = newThread;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getState = () => this.state;

  private set(patch: Partial<VoiceState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
    notifyAll();
  }

  /** Whether a composer for this thread is on screen to host the pill. */
  get docked() {
    return this.mounts > 0;
  }

  /** Audible level, 0..1: the model's voice while speaking, else the mic. */
  level(): number {
    if (this.state.phase === "speaking") return this.player?.level() ?? 0;
    return this.state.muted ? 0 : this.micLevel;
  }

  setMuted(muted: boolean) {
    this.set({ muted });
  }

  /**
   * Called by each mounted composer for this thread. Unmounting never ends the
   * session (only the end button, the shortcut, the backend's idle limit, or
   * closing the window do); it hands the pill to the app overlay.
   */
  retain() {
    this.mounts++;
    notifyAll();
    return () => {
      this.mounts--;
      notifyAll();
    };
  }

  dismissError() {
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = null;
    if (this.state.phase === "error") this.set({ phase: "off", caption: "" });
  }

  private armErrorTimer() {
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => this.dismissError(), ERROR_DISMISS_MS);
  }

  async stop() {
    // Unlock/resume inside the stop gesture too, before teardown awaits.
    if (this.teardown || this.stopping) primeCues();
    // Also abandons a start() that is still waiting for another session to end.
    this.owner = 0;
    const run = this.teardown;
    this.teardown = null;
    // A teardown already under way (another stop(), or the server ended the
    // session) has taken `teardown`; wait for that one instead of returning early.
    if (run) await run();
    else await this.stopping;
  }

  async start(options: { selection?: NewThreadVoiceSelection | null } = {}) {
    // Claim the session before the first await: a second start() (double
    // click, click plus shortcut) must not open a second socket, and a stop()
    // during the wait must cancel this one.
    if (this.owner) return;
    const timing = new ConnectionClock();
    // Browsers only allow audio after a gesture: warm the cue context now, in
    // the click that starts the session.
    primeCues();
    let selection: NewThreadVoiceSelection | null = null;
    if (this.newThread) {
      const problem = newThreadSelectionProblem(options.selection);
      if (problem) {
        this.set({ phase: "error", caption: problem, agentStatus: null, muted: false, threadId: null });
        this.armErrorTimer();
        return;
      }
      selection = newThreadInitSelection(options.selection);
    }
    const run = ++this.runs;
    this.owner = run;
    for (const other of sessions.values()) if (other !== this) await other.stop();
    // This session's previous run may still be letting go of the mic and its player.
    await this.stopping;
    if (this.owner !== run) return;
    const releaseOwnership = await acquireVoiceMicrophone(() => this.stop(), () => this.owner !== run);
    if (!releaseOwnership || this.owner !== run) {
      releaseOwnership?.();
      if (this.owner === run) this.owner = 0;
      return;
    }
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = null;
    this.set({
      phase: "connecting",
      caption: "",
      agentStatus: null,
      muted: false,
      threadId: this.newThread ? null : this.threadId || null,
    });
    timing.mark("teardown_done");
    timing.mark("socket_start");
    let ws: WebSocket;
    try { ws = new WebSocket(sessionUrl(this.threadId, this.newThread)); }
    catch {
      releaseOwnership();
      this.owner = 0;
      this.set({ phase: "error", caption: "Could not open the Voice Mode connection" });
      this.armErrorTimer();
      return;
    }
    let stopMic: (() => Promise<void>) | null = null;
    let micPending: Promise<void> | null = null;
    let player: Player | null = null;
    let ended = false;
    let readyReceived = false;
    let bargeInActive = false;
    let quietChunks = 0;
    const send = (message: BrowserToServer) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    let timingOutcome: TimingOutcome = "connecting";
    const reportTiming = () => {
      // Diagnostics are best effort and must never fail capture/teardown.
      try { send({ type: "CONNECTION_TIMING", timing: { marks: timing.snapshot(), outcome: timingOutcome } }); } catch { /* closing */ }
    };
    const mark = (stage: ClientTimingStage) => {
      if (ended || timingOutcome !== "connecting") return;
      timing.mark(stage);
      reportTiming();
    };
    const finishTiming = (outcome: TimingOutcome) => {
      if (timingOutcome !== "connecting") return;
      timingOutcome = outcome;
      reportTiming();
    };
    ws.onopen = () => {
      if (ended) return;
      if (this.newThread) send({ type: "INIT", selection: selection ?? {} } as BrowserToServer);
      mark("socket_open");
    };
    let ending: Promise<void> | null = null;
    const cleanup = (next: Phase = "off"): Promise<void> => {
      // A second caller waits for the teardown already running.
      if (ending) return ending;
      if (ended) return Promise.resolve();
      const work = release(next);
      const settled = work.then(
        () => {},
        () => {},
      );
      ending = settled;
      this.stopping = settled;
      void settled.then(() => {
        if (this.stopping === settled) this.stopping = null;
      });
      return work;
    };
    const release = async (next: Phase) => {
      const wasLive = isLive(this.state.phase);
      finishTiming(next === "error" ? "error" : "cancelled");
      ended = true;
      bargeInActive = false;
      quietChunks = 0;
      // Give up only what this run owns; a newer run may hold the session by now.
      if (this.owner === run) this.owner = 0;
      if (this.teardown === teardown) this.teardown = null;
      send({ type: "END" });
      ws.close();
      const closePlayer = player?.close();
      if (this.player === player) this.player = null;
      // Releasing ownership must wait out a permission prompt/capture setup.
      // Otherwise the next window can capture before this late stream is stopped.
      await micPending?.catch(() => {});
      await stopMic?.();
      await closePlayer;
      releaseOwnership();
      // A restart that claimed the session during the awaits above owns the
      // state now. One that was cancelled while it waited does not: then this
      // run still has to put the phase back, or the pill stays up with no session.
      if (this.owner) return;
      this.micLevel = 0;
      this.set({
        phase: next,
        muted: false,
        threadId: this.threadId || null,
        ...(next === "off" ? { caption: "" } : {}),
      });
      if (next === "error") this.errorTimer = setTimeout(() => this.dismissError(), ERROR_DISMISS_MS);
      if (wasLive && next === "off") playDisconnectCue();
    };
    const teardown = () => cleanup("off");
    this.teardown = teardown;

    ws.onmessage = async (event) => {
      if (ended) return;
      const message = JSON.parse(String(event.data)) as ServerToBrowser;
      switch (message.type) {
        case "READY": {
          readyReceived = true;
          mark("ready");
          // Older backends omit the setting: retain their original local behavior.
          const detection = SPEECH_DETECTION[message.speechSensitivity ?? "high"] ?? SPEECH_DETECTION.high;
          let unavailable = "Audio playback unavailable";
          try {
            mark("player_start");
            const output = new Player(message.outputHz);
            player = output;
            this.player = output;
            let loudChunks = 0;
            const bargeIn = () => {
              // interrupt() reports idle synchronously; suppress new audio first.
              bargeInActive = true;
              output.interrupt();
            };
            output.onActive = () => {
              if (ended) return;
              // Speech may have started while output was still buffering.
              if (bargeInActive || loudChunks >= detection.chunks) bargeIn();
              else if (this.state.phase === "listening") this.set({ phase: "speaking" });
            };
            output.onIdle = () => {
              if (!ended && this.state.phase === "speaking") this.set({ phase: "listening" });
            };
            await output.ready;
            if (ended) break;
            mark("player_ready");

            unavailable = "Microphone unavailable";
            mark("mic_start");
            micPending = startMic(message.inputHz, () => this.state.muted, (base64Data, rms) => {
              if (ended) return;
              send({ type: "AUDIO", base64Data });
              this.micLevel = rms;
              if (rms > detection.rms) {
                loudChunks += 1;
                quietChunks = 0;
                if (loudChunks >= detection.chunks && (output.playing || output.hasQueuedSpeech)) bargeIn();
              } else {
                loudChunks = 0;
                if (bargeInActive && ++quietChunks >= BARGE_IN_QUIET_CHUNKS) {
                  bargeInActive = false;
                }
              }
            }, mark).then((stop) => { stopMic = stop; });
            await micPending;
            // The user may have ended the session while the permission prompt was open.
            if (ended) {
              break;
            }
            mark("mic_ready");
            this.set({ phase: output.playing ? "speaking" : "listening" });
            timing.mark("live");
            finishTiming("connected");
            playConnectCue();
          } catch (error) {
            if (ended) break;
            this.set({ caption: `${unavailable}: ${error instanceof Error ? error.message : String(error)}` });
            await cleanup("error");
          }
          break;
        }
        case "AUDIO":
          if (bargeInActive) break;
          player?.enqueue(message.base64Data, message.pts);
          break;
        case "INTERRUPTION":
          bargeInActive = false;
          quietChunks = 0;
          player?.interrupt();
          break;
        case "TRANSCRIPT":
          // Captions never release the barge-in latch: GPT-Live streams the
          // interrupted reply's transcript deltas while the user still talks.
          // INTERRUPTION and quiet mic chunks release it.
          this.set({ caption: `${message.role === "user" ? "You" : "Voice"}: ${message.text}` });
          break;
        case "TOOL":
          this.set({
            caption:
              message.name === "send_to_agent"
                ? `Doing: ${message.detail}`
                : message.name === "stop_agent"
                  ? "Stopped"
                  : `Status: ${message.detail}`,
          });
          break;
        case "AGENT_STATUS":
          this.set({ agentStatus: message.status });
          break;
        case "ERROR":
          this.set({ caption: message.message });
          await cleanup("error");
          break;
        case "THREAD": {
          // The new-thread session has become a regular thread session: keep the
          // live audio run, but free the compose-screen slot for the next chat.
          this.newThread = false;
          this.threadId = message.threadId;
          bindSessionThread(this, message.threadId);
          this.set({ threadId: message.threadId });
          break;
        }
        case "ENDED":
          await cleanup("off");
          break;
      }
    };
    ws.onerror = () => {
      if (ended) return;
      this.set({ caption: "Could not reach the Voice Mode backend" });
      void cleanup("error");
    };
    ws.onclose = (event) => {
      if (ended) return;
      if (!readyReceived) {
        const reason = event?.reason?.trim();
        const detail = reason
          ? ` (${reason})`
          : event?.code && event.code !== 1000
            ? ` (code ${event.code})`
            : "";
        this.set({ caption: `Could not reach the Voice Mode backend${detail}` });
        void cleanup("error");
        return;
      }
      void cleanup("off");
    };
  }
}

const sessions = new Map<string, VoiceSession>();

// App-wide change feed for the overlay: any session's state or mounts changed.
const allListeners = new Set<() => void>();
function notifyAll() {
  for (const listener of allListeners) listener();
}
export function subscribeAll(listener: () => void) {
  allListeners.add(listener);
  return () => void allListeners.delete(listener);
}

/**
 * The session to show in the floating pill: live, or just failed, with no
 * composer of its thread on screen. A live one wins over another thread's error.
 */
export function undockedSession(): VoiceSession | null {
  let failed: VoiceSession | null = null;
  for (const session of sessions.values()) {
    if (session.docked) continue;
    if (isLive(session.state.phase)) return session;
    if (session.state.phase === "error") failed ??= session;
  }
  return failed;
}

export function sessionFor(threadId: string): VoiceSession {
  let session = sessions.get(threadId);
  if (!session) {
    session = new VoiceSession(threadId);
    sessions.set(threadId, session);
  }
  return session;
}

const NEW_THREAD_KEY = "__new-thread__";

/**
 * The single voice session started from the new-thread compose screen. Its
 * thread is created on the first delegated task; until then it is not bound.
 */
export function newThreadSession(): VoiceSession {
  let session = sessions.get(NEW_THREAD_KEY);
  if (!session) {
    session = new VoiceSession("", true);
    sessions.set(NEW_THREAD_KEY, session);
  }
  return session;
}

/** Make a newly created thread composer find the same live voice session, and free the new-thread slot. */
function bindSessionThread(session: VoiceSession, threadId: string) {
  if (sessions.get(NEW_THREAD_KEY) === session) sessions.delete(NEW_THREAD_KEY);
  const existing = sessions.get(threadId);
  if (!existing || existing === session) sessions.set(threadId, session);
}

export async function stopAllSessions() {
  await Promise.all([...sessions.values()].map((session) => session.stop()));
}
