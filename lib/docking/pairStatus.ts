export const DOCKING_PAIR_STATUSES = [
  "PENDING",
  "QUEUED",
  "PREPARING",
  "RUNNING",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
  "UNAVAILABLE",
  "SKIPPED",
] as const

export type DockingPairStatus = (typeof DOCKING_PAIR_STATUSES)[number]

export function dockingPairResolved(status: DockingPairStatus): boolean {
  return status === "COMPLETED" || status === "SKIPPED"
}

export function dockingPairActive(status: DockingPairStatus): boolean {
  return status === "QUEUED" || status === "PREPARING" || status === "RUNNING" || status === "PROCESSING"
}

/** Completed Vina results and explicit skips count. Failures and missing profiles do not. */
export function dockingPairStatus(input: {
  completed: boolean
  skipped: boolean
  profileReady: boolean
  jobStatus?: "waiting" | "preparing" | "running" | "completed" | "failed" | null
  jobStage?: string | null
}): DockingPairStatus {
  if (input.jobStatus === "waiting") return "QUEUED"
  if (input.jobStatus === "preparing") return "PREPARING"
  if (input.jobStatus === "running") {
    if (input.jobStage === "Processing results") return "PROCESSING"
    return "RUNNING"
  }
  if (input.completed) return "COMPLETED"
  if (input.skipped) return "SKIPPED"
  if (input.jobStatus === "failed") return "FAILED"
  if (!input.profileReady) return "UNAVAILABLE"
  return "PENDING"
}

export function dockingStatusLabel(status: DockingPairStatus): string {
  switch (status) {
    case "PENDING":
      return "Ready"
    case "QUEUED":
      return "Queued"
    case "PREPARING":
      return "Preparing"
    case "RUNNING":
      return "Running"
    case "PROCESSING":
      return "Processing"
    case "COMPLETED":
      return "Completed"
    case "FAILED":
      return "Failed"
    case "UNAVAILABLE":
      return "Unavailable"
    case "SKIPPED":
      return "Skipped"
    default:
      return status
  }
}
