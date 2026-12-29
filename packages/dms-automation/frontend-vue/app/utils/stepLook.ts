import type { TraceStep } from "../composables/useAutomationRuns";

/** Status pill tone for each procedure state. */
export const STATE_TONES = {
  failing: "error",
  degraded: "warning",
  healthy: "success",
  paused: "neutral",
  draft: "info",
} as const;

export type ProcedureState = keyof typeof STATE_TONES;

type StepStatus = TraceStep["status"];

interface StepLook {
  tone: "success" | "error" | "info" | "neutral";
  /** Its icon in a list of steps, and that icon's colour. */
  icon: string;
  iconClass: string;
  /** Its mark on the canvas, and the colours of the badge around it. */
  mark: string;
  badgeClass: string;
}

/** How the builder draws a step of a run, by how it ended. */
export const STEP_LOOKS: Record<StepStatus, StepLook> = {
  ok: {
    tone: "success",
    icon: "i-ph-check-circle",
    iconClass: "text-success",
    mark: "i-ph-check",
    badgeClass: "bg-success/15 text-success",
  },
  failed: {
    tone: "error",
    icon: "i-ph-x-circle",
    iconClass: "text-error",
    mark: "i-ph-x",
    badgeClass: "bg-error/15 text-error",
  },
  running: {
    tone: "info",
    icon: "i-ph-circle-notch",
    iconClass: "text-info",
    mark: "i-ph-circle-notch",
    badgeClass: "bg-info/15 text-info",
  },
  truncated: {
    tone: "neutral",
    icon: "i-ph-scissors",
    iconClass: "text-muted",
    mark: "i-ph-scissors",
    badgeClass: "bg-elevated text-muted",
  },
};

const WORST_FIRST = ["failed", "running", "truncated"] as const;

/** The one status of a step that ran several times. */
export function worstStatus(
  statuses: readonly (string | undefined)[],
): StepStatus {
  return WORST_FIRST.find((status) => statuses.includes(status)) ?? "ok";
}
