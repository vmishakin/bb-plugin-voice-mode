import type { SpeechSensitivity } from "./contract";

/** One setting drives upstream VAD and local buffered-audio barge-in. */
export const SPEECH_DETECTION: Record<SpeechSensitivity, { threshold: number; rms: number; chunks: number }> = {
  low: { threshold: 0.8, rms: 0.08, chunks: 8 },
  medium: { threshold: 0.65, rms: 0.06, chunks: 6 },
  high: { threshold: 0.5, rms: 0.04, chunks: 5 },
};
