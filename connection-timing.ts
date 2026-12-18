// Startup diagnostics only: fixed numeric milestones, no URLs, text or credentials.
export const CLIENT_TIMING_STAGES = [
  "teardown_done", "socket_start", "socket_open", "ready", "player_start", "player_ready",
  "mic_start", "permission_granted", "mic_context_created", "capture_ready", "mic_ready", "live",
] as const;
export type ClientTimingStage = typeof CLIENT_TIMING_STAGES[number];
export type TimingOutcome = "connecting" | "connected" | "cancelled" | "error";
export interface ClientTiming {
  marks: Partial<Record<ClientTimingStage, number>>;
  outcome: TimingOutcome;
}
const MAX_MS = 3_600_000;

/** Each clock has its own origin; never subtract browser and server timestamps. */
export class ConnectionClock {
  private readonly origin: number;
  private readonly marks: Record<string, number> = {};
  constructor(private readonly now: () => number = () => performance.now()) {
    this.origin = now();
  }
  mark(stage: string) {
    if (Object.hasOwn(this.marks, stage)) return;
    const elapsed = Math.round(this.now() - this.origin);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= MAX_MS) this.marks[stage] = elapsed;
  }
  snapshot(): Record<string, number> { return { ...this.marks }; }
}

export function startupBreakdown(server: Record<string, number>, client: ClientTiming | null) {
  const segments = (marks: Record<string, number | undefined>, pairs: string[][]) => Object.fromEntries(
    pairs.flatMap(([label, start, end]) => {
      const a = start === "origin" ? 0 : marks[start];
      const b = marks[end];
      return a !== undefined && b !== undefined && b >= a ? [[label, b - a]] : [];
    }));
  const attempt = server.upstream_2_start === undefined ? 1 : 2;
  return {
    server: segments(server, [
      ["init_wait", "socket_open", "prepare_start"],
      ["preparation", "prepare_start", "upstream_1_start"],
      ["upstream_1_handshake", "upstream_1_start", "upstream_1_open"],
      ["upstream_2_handshake", "upstream_2_start", "upstream_2_open"],
      ["retry_resolution", "retry_start", "upstream_2_start"],
      ["configuration", `upstream_${attempt}_configured_sent`, "configured"],
    ]),
    client: segments(client?.marks ?? {}, [
      ["previous_teardown", "origin", "teardown_done"],
      ["browser_ws", "socket_start", "socket_open"],
      ["ready_wait", "socket_open", "ready"],
      ["player", "player_start", "player_ready"],
      ["mic_permission", "mic_start", "permission_granted"],
      ["mic_setup", "permission_granted", "mic_ready"],
      ["total", "origin", "live"],
    ]),
  };
}

/** Untrusted browser telemetry cannot inject freeform log fields or unbounded values. */
export function parseClientTiming(input: unknown): ClientTiming | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => key !== "marks" && key !== "outcome")) return null;
  if (!value.marks || typeof value.marks !== "object" || Array.isArray(value.marks)) return null;
  const marks: ClientTiming["marks"] = {};
  for (const [key, ms] of Object.entries(value.marks)) {
    if (!(CLIENT_TIMING_STAGES as readonly string[]).includes(key) ||
      typeof ms !== "number" || !Number.isInteger(ms) || ms < 0 || ms > MAX_MS) return null;
    marks[key as ClientTimingStage] = ms;
  }
  const outcome = value.outcome ?? "connecting";
  if (typeof outcome !== "string" || !["connecting", "connected", "cancelled", "error"].includes(outcome)) return null;
  return { marks, outcome: outcome as TimingOutcome };
}
