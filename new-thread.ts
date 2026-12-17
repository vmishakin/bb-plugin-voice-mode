// Selection checks and wire shape for starting voice mode on the new-thread
// compose screen. The real thread is created by the backend on the first
// delegated task, using this selection verbatim.

export interface NewThreadVoiceSelection {
  projectId?: string | null;
  environment?: unknown;
  providerId?: string;
  model?: string;
  reasoningLevel?: string;
  permissionMode?: string;
  serviceTier?: string;
}

const FIELD_LABELS = [
  ["projectId", "project"],
  ["providerId", "provider"],
  ["model", "model"],
] as const;

export function newThreadSelectionProblem(selection: unknown): string | null {
  if (!selection || typeof selection !== "object") {
    return "Choose a project, provider, model, environment and permission mode before starting voice mode.";
  }
  const value = selection as Record<string, unknown>;
  const missing: string[] = [];
  for (const [key, label] of FIELD_LABELS) {
    const field = value[key];
    if (typeof field !== "string" || !field.trim()) missing.push(label);
  }
  const environment = value.environment;
  if (
    !environment ||
    typeof environment !== "object" ||
    typeof (environment as { type?: unknown }).type !== "string" ||
    !(environment as { type: string }).type.trim()
  ) {
    missing.push("environment");
  }
  if (!missing.length) return null;
  const list =
    missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(", ")} and ${missing[missing.length - 1]}`;
  return `Choose ${list} in the composer before starting voice mode.`;
}

/** Only the fields the backend's new-thread selection schema accepts. */
export function newThreadInitSelection(selection: unknown): NewThreadVoiceSelection {
  if (!selection || typeof selection !== "object") return {};
  const value = selection as Record<string, unknown>;
  const result: NewThreadVoiceSelection = {};
  if (typeof value.projectId === "string" || value.projectId === null) result.projectId = value.projectId;
  if (value.environment !== undefined) result.environment = value.environment;
  if (typeof value.providerId === "string") result.providerId = value.providerId;
  if (typeof value.model === "string") result.model = value.model;
  if (typeof value.reasoningLevel === "string" && value.reasoningLevel.trim()) result.reasoningLevel = value.reasoningLevel;
  if (typeof value.permissionMode === "string" && value.permissionMode.trim()) result.permissionMode = value.permissionMode;
  if (typeof value.serviceTier === "string" && value.serviceTier) result.serviceTier = value.serviceTier;
  return result;
}
