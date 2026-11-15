import { cpus, freemem } from "node:os"

/**
 * Parallel Vina jobs and per-job CPU budget.
 * Defaults scale with hardware; DOCKING_MAX_CONCURRENT overrides the job count (capped at 8).
 * Each Vina process is limited so concurrent jobs do not oversubscribe every core.
 */
export function resolveDockingConcurrency(): { maxConcurrent: number; cpuPerJob: number; cores: number } {
  const cores = Math.max(1, cpus().length || 1)
  const envRaw = Number(process.env.DOCKING_MAX_CONCURRENT)
  const envJobs = Number.isFinite(envRaw) && envRaw >= 1 ? Math.floor(envRaw) : null

  // Heuristic: ~1 job per 2–3 cores so each Vina process keeps enough threads for
  // flexible ligands (e.g. glycosides) without starving sibling workers. Cap 8.
  // Only shrink when free RAM is critically low in absolute terms (busy IDE should not throttle docking).
  const freeMb = freemem() / (1024 * 1024)
  const autoJobs = Math.max(2, Math.min(4, Math.floor(cores / 3) || 2))
  const memorySafe = freeMb < 1536 ? Math.min(2, autoJobs) : autoJobs
  const maxConcurrent = Math.max(1, Math.min(8, envJobs ?? memorySafe))
  // Divide cores evenly — never oversubscribe. With DOCKING_MAX_CONCURRENT=6 on 12 cores → 2 CPU/job.
  const cpuPerJob = Math.max(1, Math.floor(cores / maxConcurrent))

  return { maxConcurrent, cpuPerJob, cores }
}
