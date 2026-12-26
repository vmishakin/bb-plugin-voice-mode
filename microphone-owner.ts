// Plugin-only coordination. No audio, transcripts or thread identifiers cross
// this channel. Storage is synchronous so a new tab sees an owner immediately;
// a held Web Lock distinguishes live windows from records left by a crash.
export interface OwnerEnvironment {
  id: string;
  storage: Storage;
  locks: LockManager;
  channel: BroadcastChannel;
  notice(message: string): void;
}

const STATE = "voice-mode:microphone:state:";
const PRESENCE = "voice-mode:microphone:window:";
const CONTROL = "voice-mode:microphone:handoff";
export const HANDOFF_TIMEOUT_MS = 3000;
export const DICTATION_BUSY = "Сначала завершите диктовку или закройте запрос доступа к микрофону. Запись не изменена.";
export const MIC_FREE = "Микрофон освобождён. Нажмите ещё раз для диктовки.";
export const MIC_UNAVAILABLE = "Не удалось безопасно освободить микрофон. Проверьте другую вкладку с голосовым режимом и повторите.";

interface State { id: string; voice: string | null; dictation: boolean; requestedAt: number }
interface VoiceClaim { token: string; time: number; stop(): Promise<void>; revoked: boolean; stopping?: Promise<void> }
interface PendingReply { peer: string; done(ok: boolean): void }

export class MicrophoneOwner {
  private voice: VoiceClaim | null = null;
  private dictation = false;
  private disposed = false;
  private releasePresence!: () => void;
  private readonly ready: Promise<void>;
  private readonly presence: Promise<unknown>;
  private sequence = 0;
  private readonly replies = new Map<string, PendingReply>();

  constructor(private readonly env: OwnerEnvironment) {
    let presence!: Promise<unknown>;
    this.ready = new Promise<void>((ready, reject) => {
      presence = env.locks.request(PRESENCE + env.id, async () => {
        const held = new Promise<void>((resolve) => { this.releasePresence = resolve; });
        ready();
        await held;
      }).catch(reject);
    });
    // Assigned synchronously by the Promise executor above.
    this.presence = presence;
    env.channel.onmessage = (event) => this.receive(event.data);
  }

  private publish() {
    if (!this.voice && !this.dictation) { this.env.storage.removeItem(STATE + this.env.id); return; }
    const state: State = {
      id: this.env.id, voice: this.voice?.token ?? null,
      dictation: this.dictation, requestedAt: this.voice?.time ?? 0,
    };
    this.env.storage.setItem(STATE + this.env.id, JSON.stringify(state));
  }

  private states(): State[] {
    const states: State[] = [];
    for (let i = 0; i < this.env.storage.length; i++) {
      const key = this.env.storage.key(i);
      if (!key?.startsWith(STATE)) continue;
      const value = JSON.parse(this.env.storage.getItem(key) ?? "null");
      if (!value || typeof value.id !== "string" || key !== STATE + value.id ||
          !(value.voice === null || typeof value.voice === "string") || typeof value.dictation !== "boolean" ||
          !Number.isSafeInteger(value.requestedAt)) throw new Error("Invalid microphone owner state");
      states.push(value);
    }
    return states;
  }

  private async liveStates(): Promise<State[]> {
    // Snapshot records before querying locks: an owner that publishes while the
    // query is in flight is absent from the lock snapshot, so pruning it would
    // drop a live owner. Only records known before the query may be pruned.
    const before = this.states();
    const beforeIds = new Set(before.map((state) => state.id));
    const snapshot = await this.env.locks.query();
    const held = new Set([...(snapshot.held ?? []), ...(snapshot.pending ?? [])].map((lock) => lock.name));
    for (const state of before) if (!held.has(PRESENCE + state.id)) this.env.storage.removeItem(STATE + state.id);
    return this.states().filter((state) => !beforeIds.has(state.id) || held.has(PRESENCE + state.id));
  }

  /** Synchronous click gate. A stale record causes one safe blocked click;
   * the asynchronous handoff then prunes it using Web Locks. */
  hasVoice(): boolean { return this.states().some((state) => state.voice !== null); }
  hasDictation(): boolean { return this.states().some((state) => state.dictation); }

  /** Async dictation check behind the click gate: prunes records left by
   * crashed windows and reports whether a live window still dictates. Query
   * failures fail closed so callers keep the gate blocked. */
  async hasLiveDictation(): Promise<boolean> {
    try { return (await this.liveStates()).some((state) => state.dictation); }
    catch { return true; }
  }
  setDictation(recording: boolean) { this.dictation = recording; this.publish(); }

  private clear(claim: VoiceClaim) {
    if (this.voice !== claim) return;
    this.voice = null;
    this.publish();
  }

  private yieldVoice(): Promise<void> {
    const claim = this.voice;
    if (!claim) return Promise.resolve();
    claim.revoked = true;
    return claim.stopping ??= Promise.resolve().then(() => claim.stop()).then(() => {
      this.clear(claim);
      this.env.notice("Голосовой режим завершён: микрофон освобождён для другого голосового ввода.");
    });
  }

  private receive(message: unknown) {
    if (this.disposed || !message || typeof message !== "object") return;
    const m = message as Record<string, unknown>;
    if (m.version !== 1 || typeof m.from !== "string" || m.from.length > 128 || m.to !== this.env.id ||
        typeof m.request !== "string" || m.request.length > 256) return;
    if (m.kind === "released" && typeof m.ok === "boolean") {
      const reply = this.replies.get(m.request);
      if (reply?.peer === m.from) reply.done(m.ok);
    } else if (m.kind === "yield" && typeof m.voice === "string" && m.voice.length <= 256) {
      // A late message from an old handoff must not stop a restarted session.
      const work = this.voice?.token === m.voice ? this.yieldVoice() : Promise.resolve();
      void work.then(() => this.reply(m, true), () => this.reply(m, false));
    }
  }

  private reply(m: Record<string, unknown>, ok: boolean) {
    if (!this.disposed) this.env.channel.postMessage({ version: 1, kind: "released", from: this.env.id, to: m.from, request: m.request, ok });
  }

  private async yieldState(state: State) {
    if (!state.voice) return;
    if (state.id === this.env.id) { await this.yieldVoice(); return; }
    const request = `${this.env.id}:${++this.sequence}`;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.replies.delete(request); reject(new Error("Microphone handoff timed out")); }, HANDOFF_TIMEOUT_MS);
      this.replies.set(request, { peer: state.id, done: (ok) => {
        clearTimeout(timer); this.replies.delete(request);
        if (ok) resolve(); else reject(new Error("Microphone release failed"));
      } });
      try { this.env.channel.postMessage({ version: 1, kind: "yield", from: this.env.id, to: state.id, request, voice: state.voice }); }
      catch { this.replies.get(request)?.done(false); }
    });
  }

  async acquireVoice(stop: () => Promise<void>, cancelled = () => false): Promise<(() => void) | null> {
    let claim: VoiceClaim | null = null;
    let granted = false;
    try {
      await this.ready;
      if (this.disposed || cancelled()) return null;
      // A previous local session may still be closing its audio resources.
      await this.yieldVoice();
      if (this.disposed || cancelled()) return null;
      const previous = await this.liveStates();
      if (previous.some((state) => state.dictation)) { this.env.notice(DICTATION_BUSY); return null; }
      claim = { token: `${this.env.id}:${++this.sequence}`, time: Math.max(Date.now(), ...previous.map((state) => state.requestedAt + 1)), stop, revoked: false };
      this.voice = claim;
      this.publish();
      const current = claim;
      return await this.env.locks.request(CONTROL, async () => {
        const valid = () => !this.disposed && !cancelled() && !current.revoked && this.voice === current;
        let states = await this.liveStates();
        if (!valid()) return null;
        if (states.some((state) => state.dictation)) { this.env.notice(DICTATION_BUSY); return null; }
        // Simultaneous requests have one deterministic winner. A new request
        // published while an older one waits for an acknowledgement wins too.
        const newer = (state: State) => state.voice && state.voice !== current.token &&
          (state.requestedAt > current.time || (state.requestedAt === current.time && state.voice > current.token));
        if (states.some(newer)) return null;
        await Promise.all(states.filter((state) => state.voice && state.voice !== current.token).map((state) => this.yieldState(state)));
        states = await this.liveStates();
        if (!valid() || states.some(newer)) return null;
        if (states.some((state) => state.dictation)) { this.env.notice(DICTATION_BUSY); return null; }
        granted = true;
        return () => this.clear(current);
      });
    } catch { this.env.notice(MIC_UNAVAILABLE); return null; }
    finally {
      // A granted lease stays published until the session calls its disposer.
      if (claim && !granted) this.clear(claim);
    }
  }

  /** The first dictation click only releases voice, never starts/replays a
   * native recording or touches a recording already in progress. */
  async releaseForDictation(showReadyNotice = true): Promise<boolean> {
    try {
      await this.ready;
      await this.env.locks.request(CONTROL, async () => {
        const states = await this.liveStates();
        await Promise.all(states.filter((state) => state.voice).map((state) => this.yieldState(state)));
        if ((await this.liveStates()).some((state) => state.voice)) throw new Error("New voice owner");
      });
      if (showReadyNotice) this.env.notice(MIC_FREE);
      return true;
    } catch { this.env.notice(MIC_UNAVAILABLE); return false; }
  }

  stopLocalVoice(): Promise<void> { return this.yieldVoice(); }

  async dispose() {
    if (this.disposed) return;
    await this.yieldVoice();
    this.disposed = true;
    this.dictation = false;
    this.publish();
    for (const reply of [...this.replies.values()]) reply.done(false);
    this.env.channel.close();
    await this.ready;
    this.releasePresence();
    await this.presence;
  }
}
