"use client"

import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Cpu,
  Play,
  RotateCcw,
  Search,
  X,
} from "lucide-react"
import { useAuth } from "@/components/providers/AuthProvider"
import { AskAiLink } from "@/components/ai/ask-ai-link"
import { useStudy } from "@/components/providers/StudyProvider"
import { PhytochemicalAnalysisViewToggle } from "@/components/study/PhytochemicalAnalysisViewToggle"
import { TeaFormulationCombinedPanel } from "@/components/study/TeaFormulationCombinedPanel"
import { usePhytochemicalAnalysisView } from "@/components/study/usePhytochemicalAnalysisView"
import { DockingPairDetail } from "@/components/study/DockingPairDetail"
import { buildCombinedDockingResultRows } from "@/lib/phytochemicals/analysisView"
import { readStudyUiPrefs, writeStudyUiPrefs } from "@/lib/workflow/studyUiPrefs"
import {
  canonicalDockingPairDocId,
  type AdmetRun,
  type Compound,
  type DockingRun,
  type Protein,
  type SkippedDockingPair,
} from "@/lib/domain/models"
import {
  dockingPairActive,
  dockingPairStatus,
  dockingStatusLabel,
  type DockingPairStatus,
} from "@/lib/docking/pairStatus"
import {
  dockingProfileReport,
  dockingUnavailableText,
  profileSpecForProtein,
  type DockingProfileReport,
} from "@/lib/docking/profiles"
import { listCompounds, listProteins } from "@/lib/repositories/researchDataRepository"
import {
  getCachedAdmetRuns,
  getCachedCompounds,
  getCachedDockingOutcomes,
  getCachedProteins,
  invalidateDockingOutcomes,
  peekCachedCompounds,
  peekCachedDockingOutcomes,
  peekCachedProteins,
} from "@/lib/workflow/studyCatalogCache"
import { getDockingRun, listAdmetRuns, listDockingOutcomes, reopenDockingPair, skipDockingPair } from "@/lib/repositories/scientificRunRepository"
import { screenedCompoundIds } from "@/lib/adme/service"
import { DOCKING_FAILED, DOCKING_SERVICE_UNAVAILABLE, researcherDockingError } from "@/services/docking/types"

type DockingOutcomesPayload = Awaited<ReturnType<typeof listDockingOutcomes>>

export interface DockingPairView {
  id: string
  compound: Compound
  protein: Protein
  run?: DockingRun // latest completed run
  runs: DockingRun[] // all runs for this pair, sorted newest first
  skip?: SkippedDockingPair
}

interface JobView {
  compoundId: string
  proteinId: string
  status: "waiting" | "preparing" | "running" | "completed" | "failed"
  stage: string | null
  error: string | null
}

interface EngineView {
  available: boolean
  message: string
  missing: string[]
}

const ENGINE_CACHE_TTL_MS = 60_000
let dockingEngineCache: { at: number; engine: EngineView } | null = null

const STATUS_FILTERS = [
  { id: "all", label: "All" },
  { id: "completed", label: "Completed" },
  { id: "ready", label: "Ready to run" },
  { id: "skipped", label: "Skipped" },
] as const

type StatusFilterId = (typeof STATUS_FILTERS)[number]["id"]

export interface DockingPairsWorkspaceProps {
  onBackAction?: () => void
  onContinueAction?: () => void
  onChangedAction?: () => void
  continueDisabled?: boolean
  checking?: boolean
  missing?: string[]
  checkError?: string | null
  /** Non-blocking notice when docking pairs remain unresolved. */
  advisory?: string | null
}

export function DockingPairsWorkspace({
  onBackAction,
  onContinueAction,
  onChangedAction,
  continueDisabled = false,
  checking = false,
  missing = [],
  checkError = null,
  advisory = null,
}: DockingPairsWorkspaceProps) {
  const handleBack = onBackAction ?? (() => {})
  const handleContinue = onContinueAction ?? (() => {})
  const handleChanged = onChangedAction ?? (() => {})
  const { user, loading: authLoading } = useAuth()
  const { activeStudy, loading: studyLoading } = useStudy()
  const studyId = activeStudy?.id ?? null
  const activeStudyRef = useRef(activeStudy)
  activeStudyRef.current = activeStudy
  const { viewMode, setViewMode } = usePhytochemicalAnalysisView(studyId)
  const cachedCompounds = studyId ? peekCachedCompounds<Compound[]>(studyId) : null
  const cachedProteins = studyId ? peekCachedProteins<Protein[]>(studyId) : null
  const cachedOutcomes = studyId ? peekCachedDockingOutcomes<DockingOutcomesPayload>(studyId) : null
  /** All Research Setup phytochemicals for this study (tea formulation composition). */
  const [studyCompounds, setStudyCompounds] = useState<Compound[]>(() => cachedCompounds ?? [])
  /** Docking-eligible subset (screened). Used for pair execution only. */
  const [compounds, setCompounds] = useState<Compound[]>(() => cachedCompounds ?? [])
  const [excludedCompounds, setExcludedCompounds] = useState<Compound[]>([])
  const [proteins, setProteins] = useState<Protein[]>(() => cachedProteins ?? [])
  const [runs, setRuns] = useState<DockingRun[]>(() => cachedOutcomes?.completed ?? [])
  const [runsByPair, setRunsByPair] = useState<Record<string, DockingRun[]>>(() => cachedOutcomes?.runsByPair ?? {})
  const [skips, setSkips] = useState<SkippedDockingPair[]>(() => cachedOutcomes?.skipped ?? [])
  const [jobs, setJobs] = useState<JobView[]>([])
  const [engine, setEngine] = useState<EngineView | null>(() => {
    if (dockingEngineCache && Date.now() - dockingEngineCache.at < ENGINE_CACHE_TTL_MS) return dockingEngineCache.engine
    return null
  })
  const [loading, setLoading] = useState(() => !(cachedCompounds && cachedProteins))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const uiPrefs = readStudyUiPrefs(studyId, "docking", { pairId: "", query: "", filter: "all" as StatusFilterId })
  const [pairId, setPairId] = useState(String(uiPrefs.pairId ?? ""))
  const [query, setQuery] = useState(String(uiPrefs.query ?? ""))
  const [filter, setFilter] = useState<StatusFilterId>((uiPrefs.filter as StatusFilterId) || "all")
  const [mobilePane, setMobilePane] = useState<"library" | "detail">("library")
  const [showPicked, setShowPicked] = useState(false)
  const [confirmSkipId, setConfirmSkipId] = useState<string | null>(null)
  const [listLimit, setListLimit] = useState(40)
  const loadGenerationRef = useRef(0)
  const jobsFingerprintRef = useRef("")
  const PAIR_PAGE_SIZE = 40

  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeStudyUiPrefs(studyId, "docking", { pairId, query, filter })
    }, 200)
    return () => window.clearTimeout(timer)
  }, [studyId, pairId, query, filter])

  const load = useCallback(async (options?: { soft?: boolean; force?: boolean }) => {
    const study = activeStudyRef.current
    if (!study || !user) return
    const generation = ++loadGenerationRef.current
    setError(null)
    const soft = Boolean(options?.soft)
    if (!soft) setLoading(true)
    try {
      const emptyOutcomes: DockingOutcomesPayload = {
        completed: [],
        skipped: [],
        allRuns: [],
        runsByPair: {},
        pairs: [],
      }
      const [compoundRows, proteinRows, outcomes, admetRuns] = await Promise.all([
        getCachedCompounds(study.id, () => listCompounds(study.id), { force: options?.force }),
        getCachedProteins(study.id, () => listProteins(study.id), { force: options?.force }),
        getCachedDockingOutcomes(
          study.id,
          () =>
            listDockingOutcomes(study.id).catch((err) => {
              console.warn("[Docking] listDockingOutcomes catch:", err)
              return emptyOutcomes
            }),
          { force: options?.force || !soft },
        ),
        getCachedAdmetRuns(study.id, () => listAdmetRuns(study.id), { force: options?.force }).catch(() => [] as AdmetRun[]),
      ])
      if (generation !== loadGenerationRef.current) return
      const readyIds = new Set(screenedCompoundIds(compoundRows.map((c) => c.id), admetRuns))
      const eligible = compoundRows.filter((c) => readyIds.has(c.id))
      const omitted = compoundRows.filter((c) => !readyIds.has(c.id))
      // Combined tea view must use every Research Setup selection; docking runs only the eligible subset.
      setStudyCompounds(compoundRows)
      setCompounds(eligible.length > 0 ? eligible : compoundRows)
      setExcludedCompounds(eligible.length > 0 ? omitted : [])
      setProteins(proteinRows)
      setRuns(outcomes.completed)
      setRunsByPair(outcomes.runsByPair || {})
      setSkips(outcomes.skipped)
    } catch {
      if (generation !== loadGenerationRef.current) return
      setError("Unable to load docking history.")
    } finally {
      if (generation === loadGenerationRef.current) setLoading(false)
    }
  }, [user, studyId])

  const refreshJobs = useCallback(async (): Promise<JobView[]> => {
    if (!studyId || !user) return []
    try {
      const response = await fetch(`/api/scientific/docking/jobs?studyId=${encodeURIComponent(studyId)}`, {
        credentials: "same-origin",
      })
      if (!response.ok) return []
      const body = (await response.json()) as { jobs?: JobView[] }
      const next = body.jobs ?? []
      const fingerprint = next
        .map((job) => `${job.compoundId}:${job.proteinId}:${job.status}:${job.stage ?? ""}:${job.error ?? ""}`)
        .sort()
        .join("|")
      if (fingerprint !== jobsFingerprintRef.current) {
        jobsFingerprintRef.current = fingerprint
        setJobs(next)
      }
      return next
    } catch {
      return []
    }
  }, [studyId, user])

  const refreshEngine = useCallback(async (options?: { force?: boolean }) => {
    if (!user) return
    if (!options?.force && dockingEngineCache && Date.now() - dockingEngineCache.at < ENGINE_CACHE_TTL_MS) {
      setEngine(dockingEngineCache.engine)
      return
    }
    try {
      const response = await fetch("/api/scientific/docking/engine", {
        credentials: "same-origin",
      })
      if (!response.ok) {
        const down = { available: false, message: DOCKING_SERVICE_UNAVAILABLE, missing: [] as string[] }
        dockingEngineCache = { at: Date.now(), engine: down }
        setEngine(down)
        return
      }
      const next = (await response.json()) as EngineView
      dockingEngineCache = { at: Date.now(), engine: next }
      setEngine(next)
    } catch {
      const down = { available: false, message: DOCKING_SERVICE_UNAVAILABLE, missing: [] as string[] }
      dockingEngineCache = { at: Date.now(), engine: down }
      setEngine(down)
    }
  }, [user])

  useEffect(() => {
    if (authLoading || studyLoading || !user || !studyId) return
    const soft = Boolean(peekCachedCompounds(studyId) && peekCachedProteins(studyId))
    void load({ soft })
  }, [load, authLoading, studyLoading, user, studyId])

  useEffect(() => {
    if (user) void refreshEngine()
  }, [refreshEngine, user])

  useEffect(() => {
    if (user && studyId) void refreshJobs()
  }, [refreshJobs, user, studyId])

  const notifyChanged = useRef(handleChanged)
  notifyChanged.current = handleChanged
  const activeJob = jobs.some((job) => job.status === "waiting" || job.status === "preparing" || job.status === "running")
  const prevJobStatusesRef = useRef<Record<string, string>>({})

  // Prefer SSE for live job updates; fall back to polling when EventSource is unavailable.
  useEffect(() => {
    if (!user || !studyId) return
    if (typeof EventSource === "undefined") return
    const source = new EventSource(`/api/scientific/docking/jobs/stream?studyId=${encodeURIComponent(studyId)}`)
    source.addEventListener("jobs", (event) => {
      try {
        const body = JSON.parse((event as MessageEvent).data) as { jobs?: JobView[] }
        const next = body.jobs ?? []
        const fingerprint = next
          .map((job) => `${job.compoundId}:${job.proteinId}:${job.status}:${job.stage ?? ""}:${job.error ?? ""}`)
          .sort()
          .join("|")
        if (fingerprint === jobsFingerprintRef.current) return
        const prev = prevJobStatusesRef.current
        const finished = next.filter((job) => {
          const key = `${job.compoundId}:${job.proteinId}`
          const before = prev[key]
          prev[key] = job.status
          return (
            (job.status === "completed" || job.status === "failed") &&
            before != null &&
            before !== job.status
          )
        })
        jobsFingerprintRef.current = fingerprint
        setJobs(next)
        if (finished.length) {
          invalidateDockingOutcomes(studyId)
          void load({ soft: true, force: true }).then(() => notifyChanged.current())
        }
      } catch {
        /* ignore malformed SSE */
      }
    })
    source.onerror = () => {
      /* browser will retry; polling below covers gaps */
    }
    return () => source.close()
  }, [user, studyId, load])

  useEffect(() => {
    if (!activeJob) return
    const timer = setInterval(() => {
      void refreshJobs().then((nextJobs) => {
        const prev = prevJobStatusesRef.current
        const finished = nextJobs.filter((job) => {
          const key = `${job.compoundId}:${job.proteinId}`
          const before = prev[key]
          prev[key] = job.status
          return (
            (job.status === "completed" || job.status === "failed") &&
            before != null &&
            before !== job.status
          )
        })
        if (!finished.length) return
        invalidateDockingOutcomes(studyId)
        void load({ soft: true, force: true }).then(() => notifyChanged.current())
      })
    }, 8000)
    return () => clearInterval(timer)
  }, [activeJob, load, refreshJobs, studyId])

  // Build canonical unique docking pairs
  const pairs = useMemo(
    () => buildPairs(compounds, proteins, runs, skips, runsByPair),
    [compounds, proteins, runs, skips, runsByPair],
  )

  const profileByProteinId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof dockingProfileReport>>()
    for (const protein of proteins) {
      map.set(protein.id, dockingProfileReport(protein))
    }
    return map
  }, [proteins])

  const jobsByKey = useMemo(() => {
    const map = new Map<string, JobView>()
    for (const job of jobs) {
      map.set(`${job.compoundId}:${job.proteinId}`, job)
    }
    return map
  }, [jobs])

  const jobForPair = useCallback(
    (pair: DockingPairView) => jobsByKey.get(`${pair.compound.id}:${pair.protein.id}`),
    [jobsByKey],
  )

  // Receptor PDBs load on the 3D tab only — keep the pair library free of structure I/O.
  const completed = pairs.filter((pair) => pairStatus(pair, jobForPair(pair)) === "COMPLETED").length
  const skipped = pairs.filter((pair) => pairStatus(pair, jobForPair(pair)) === "SKIPPED").length
  const failed = pairs.filter((pair) => pairStatus(pair, jobForPair(pair)) === "FAILED").length
  const queued = pairs.filter((pair) => {
    const status = pairStatus(pair, jobForPair(pair))
    return status === "QUEUED"
  }).length
  const runningCount = pairs.filter((pair) => {
    const status = pairStatus(pair, jobForPair(pair))
    return status === "PREPARING" || status === "RUNNING" || status === "PROCESSING"
  }).length
  const resolved = pairs.filter((pair) => {
    const status = pairStatus(pair, jobForPair(pair))
    return status === "COMPLETED" || status === "SKIPPED"
  }).length
  const readyPairs = pairs.filter((pair) => dockingProfileReport(pair.protein).ready)
  const setupPairs = pairs.filter((pair) => !dockingProfileReport(pair.protein).ready)
  const runnable = readyPairs.filter((pair) => canRun(pair, jobsByKey))
  const failedPairs = pairs.filter((pair) => pairStatus(pair, jobForPair(pair)) === "FAILED")
  const progressPct = pairs.length ? Math.round((resolved / pairs.length) * 100) : 0
  const setupTargets = useMemo(() => {
    const seen = new Map<string, DockingPairView["protein"]>()
    for (const pair of setupPairs) seen.set(pair.protein.id, pair.protein)
    return [...seen.values()]
  }, [setupPairs])
  const skipTarget = setupTargets.find((protein) => protein.id === confirmSkipId) ?? null

  useEffect(() => {
    setListLimit(PAIR_PAGE_SIZE)
  }, [query, filter, PAIR_PAGE_SIZE])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return pairs.filter((pair) => {
      const line = statusLine(pair, jobForPair(pair))
      if (filter === "completed" && line.status !== "COMPLETED") return false
      if (filter === "ready" && (line.status === "COMPLETED" || line.status === "SKIPPED")) return false
      if (filter === "skipped" && line.status !== "SKIPPED") return false
      if (!q) return true
      return `${pair.compound.name} ${pair.protein.name} ${pair.protein.gene ?? ""}`.toLowerCase().includes(q)
    })
  }, [pairs, filter, query, jobForPair])

  const visiblePage = useMemo(() => visible.slice(0, listLimit), [visible, listLimit])

  const selected = useMemo(() => {
    if (pairId) {
      const match = pairs.find((pair) => pair.id === pairId)
      if (match) return match
    }
    return visible[0] ?? pairs[0] ?? null
  }, [pairs, visible, pairId])

  async function start(
    scope: { compoundId: string; proteinId: string } | Array<{ compoundId: string; proteinId: string }>,
    options?: { force?: boolean },
  ) {
    if (!activeStudy || !user) return
    const pairsToRun = (Array.isArray(scope) ? scope : [scope]).filter((item) => {
      const protein = proteins.find((row) => row.id === item.proteinId)
      return protein ? dockingProfileReport(protein).ready : false
    })
    if (!pairsToRun.length) return
    setBusy(true)
    setError(null)
    try {
      const rejected: string[] = []
      // Deduplicate pair keys so parallel clicks cannot enqueue twice.
      const unique = new Map(pairsToRun.map((pair) => [`${pair.compoundId}:${pair.proteinId}`, pair]))
      const responses = await Promise.all(
        [...unique.values()].map((pair) =>
          fetch("/api/scientific/docking/jobs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ studyId: activeStudy.id, force: Boolean(options?.force), ...pair }),
          }),
        ),
      )
      for (const response of responses) {
        const body = (await response.json()) as { error?: string; rejected?: string[] }
        if (!response.ok) rejected.push(researcherDockingError(body.error || DOCKING_FAILED))
        rejected.push(...(body.rejected ?? []).map((item) => researcherDockingError(item)))
      }
      if (rejected[0]) setError(rejected[0])
      jobsFingerprintRef.current = ""
      await refreshJobs()
      handleChanged()
    } catch (reason) {
      setError(researcherDockingError(reason instanceof Error ? reason.message : DOCKING_FAILED))
    } finally {
      setBusy(false)
    }
  }

  const selectPair = useCallback((id: string) => {
    startTransition(() => {
      setPairId(id)
      setMobilePane("detail")
    })
  }, [])

  async function skipForStudy(protein: Protein) {
    if (!activeStudy || !user) return
    setBusy(true)
    setError(null)
    try {
      const pending = pairs.filter((pair) => pair.protein.id === protein.id && !pair.run && !pair.skip)
      for (const pair of pending) {
        await skipDockingPair(
          activeStudy.id,
          { id: user.uid },
          {
            compoundId: pair.compound.id,
            compoundName: pair.compound.name,
            proteinId: pair.protein.id,
            targetName: pair.protein.name,
          },
        )
      }
      setConfirmSkipId(null)
      invalidateDockingOutcomes(activeStudy.id)
      await load({ force: true })
      handleChanged()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This target could not be skipped.")
    } finally {
      setBusy(false)
    }
  }

  async function reopenSelected() {
    if (!activeStudy || !user || !selected?.skip) return
    setBusy(true)
    setError(null)
    try {
      await reopenDockingPair(activeStudy.id, selected.skip.id, { id: user.uid })
      invalidateDockingOutcomes(activeStudy.id)
      await load({ force: true })
      handleChanged()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This docking pair could not be reopened.")
    } finally {
      setBusy(false)
    }
  }

  const isCompleteStudy = completed === pairs.length && pairs.length > 0

  return (
    <div className="nano-setup">
      {/* Intro Header matching Research Setup */}
      <header className="nano-setup-intro nano-setup-intro--compact">
        <div className="nano-setup-intro-copy">
          <span className="nano-setup-mark" aria-hidden>
            <Cpu size={18} strokeWidth={1.85} />
          </span>
          <div>
            <p className="nano-setup-kicker">03 · Molecular Docking</p>
            <div className="nano-setup-intro-line">
              <h1 className="nano-setup-title">Molecular Docking</h1>
              <span className="nano-study-status" data-status={isCompleteStudy ? "active" : "draft"}>
                {isCompleteStudy ? "Completed" : "In progress"}
              </span>
            </div>
            <p className="nano-setup-lead">Selected phytochemicals and targets are docked with AutoDock Vina.</p>
            <AskAiLink context="docking" />
            {!loading && studyCompounds.length > 0 ? (
              <PhytochemicalAnalysisViewToggle
                mode={viewMode}
                onChange={setViewMode}
                compoundCount={studyCompounds.length}
              />
            ) : null}
          </div>
        </div>
        <div className="nano-setup-progress" aria-live="polite">
          <p className="nano-setup-progress-label">
            {loading && pairs.length === 0 ? "Loading" : `${pairs.length} docking pairs`}
          </p>
          <p className="nano-setup-progress-value">
            {loading && pairs.length === 0 ? (
              "Checking"
            ) : skipped > 0 ? (
              <>
                <span>{resolved}</span>
                <span>of {pairs.length} resolved</span>
              </>
            ) : (
              <>
                <span>{completed}</span>
                <span>of {pairs.length} completed</span>
              </>
            )}
          </p>
          {pairs.length > 0 ? (
            <p className="nano-setup-progress-label">
              {skipped > 0 ? `${completed} completed · ${skipped} skipped` : `${completed} completed · ${Math.max(0, pairs.length - completed)} pending`}
              {loading ? " · refreshing…" : activeJob ? " · docking…" : ""}
            </p>
          ) : null}
        </div>
      </header>

      {error ? (
        <p className="nano-studies-alert" role="alert">
          {error}
        </p>
      ) : null}
      {checkError ? (
        <p className="nano-studies-alert" role="alert">
          {checkError}
        </p>
      ) : null}
      {engine && !engine.available ? (
        <p className="nano-studies-alert" role="status">
          {DOCKING_SERVICE_UNAVAILABLE}{" "}
          <button type="button" onClick={() => void refreshEngine()}>
            Retry
          </button>
        </p>
      ) : null}

      {/* A. Docking Overview — counts + queue actions; does not block browsing */}
      {pairs.length > 0 ? (
        <section className="phyto-block" style={{ marginTop: "0.85rem" }} aria-label="Docking overview">
          <h3 style={{ marginBottom: "0.35rem" }}>Docking overview</h3>
          <p className="phyto-caption" style={{ marginBottom: "0.65rem" }}>
            AutoDock Vina runs in a background queue. You can browse pairs and results while jobs continue.
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(7.5rem, 1fr))",
              gap: "0.55rem",
              marginBottom: "0.75rem",
            }}
          >
            {[
              { label: "Pairs", value: pairs.length },
              { label: "Completed", value: completed },
              { label: "Running", value: runningCount },
              { label: "Queued", value: queued },
              { label: "Failed", value: failed },
            ].map((item) => (
              <div
                key={item.label}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "8px",
                  padding: "0.55rem 0.7rem",
                  background: "var(--surface-secondary)",
                }}
              >
                <p style={{ margin: 0, fontSize: "11px", color: "var(--muted-foreground)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  {item.label}
                </p>
                <p style={{ margin: "0.15rem 0 0", fontSize: "1.15rem", fontWeight: 700 }}>{item.value}</p>
              </div>
            ))}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
            <div
              style={{
                flex: "1 1 12rem",
                height: "8px",
                borderRadius: "999px",
                background: "rgba(148,163,184,0.25)",
                overflow: "hidden",
              }}
              aria-label={`Docking progress ${progressPct}%`}
            >
              <div style={{ width: `${progressPct}%`, height: "100%", background: "#059669" }} />
            </div>
            <span style={{ fontSize: "12px", color: "var(--muted-foreground)" }}>
              {resolved} of {pairs.length} resolved ({progressPct}%)
            </span>
            {runnable.length > 0 ? (
              <button
                type="button"
                className="phyto-select"
                data-on="false"
                disabled={busy}
                onClick={() =>
                  void start(runnable.map((pair) => ({ compoundId: pair.compound.id, proteinId: pair.protein.id })))
                }
              >
                <Play size={13} aria-hidden />
                Run all ready ({runnable.length})
              </button>
            ) : null}
            {failedPairs.length > 0 ? (
              <button
                type="button"
                className="phyto-select"
                data-on="false"
                disabled={busy}
                onClick={() =>
                  void start(
                    failedPairs.map((pair) => ({ compoundId: pair.compound.id, proteinId: pair.protein.id })),
                    { force: true },
                  )
                }
              >
                <RotateCcw size={13} aria-hidden />
                Retry failed ({failedPairs.length})
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {loading && pairs.length === 0 ? (
        <p className="nano-studies-empty">Loading docking pairs…</p>
      ) : !loading && pairs.length === 0 ? (
        <div className="nano-studies-empty">
          <p>This study needs a selected phytochemical and a target protein before docking pairs can be created.</p>
          <button type="button" className="phyto-back" onClick={handleBack}>
            <ArrowLeft size={15} aria-hidden />
            In-Silico Screening
          </button>
        </div>
      ) : (
        <div className="phyto">
          {excludedCompounds.length > 0 ? (
            <div
              style={{
                background: "rgba(59, 130, 246, 0.08)",
                border: "1px solid rgba(59, 130, 246, 0.25)",
                borderRadius: "8px",
                padding: "8px 12px",
                marginBottom: "0.75rem",
                fontSize: "12px",
                color: "#93c5fd",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
              }}
            >
              <span>
                Carrying forward <strong>{compounds.length}</strong> docking-ready phytochemical{compounds.length > 1 ? "s" : ""}.
                {" "}{excludedCompounds.length} compound{excludedCompounds.length > 1 ? "s are" : " is"} excluded ({excludedCompounds.map((c) => c.name).join(", ")}) because screening is pending or incomplete.
              </span>
              <button
                type="button"
                onClick={handleBack}
                style={{
                  background: "transparent",
                  border: "1px solid rgba(147, 197, 253, 0.4)",
                  color: "#93c5fd",
                  borderRadius: "4px",
                  padding: "2px 8px",
                  fontSize: "11px",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                In-Silico Screening
              </button>
            </div>
          ) : null}
          <div className="phyto-workspace" data-pane={mobilePane}>
            {/* LEFT LIBRARY: Matching PhytochemicalBrowser & ProteinBrowser */}
            <aside className="phyto-library">
              <header className="phyto-library-head">
                <div>
                  <p className="phyto-library-kicker">Library</p>
                  <h2>Docking pairs</h2>
                </div>
                <div className="phyto-selection-summary" aria-live="polite">
                  <p className="phyto-count">
                    <span>{pairs.length}</span>
                    <small>pairs</small>
                  </p>
                  {pairs.length > 0 ? (
                    <>
                      <span data-ready="true">✓ {completed} completed</span>
                      {runnable.length > 0 ? <span data-ready="false">⚠ {runnable.length} ready to run</span> : null}
                    </>
                  ) : null}
                </div>
              </header>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem", marginBottom: "0.6rem" }}>
                <button
                  type="button"
                  onClick={handleBack}
                  style={{
                    background: "rgba(45, 212, 191, 0.08)",
                    border: "1px solid rgba(45, 212, 191, 0.28)",
                    color: "#2dd4bf",
                    fontSize: "11px",
                    fontWeight: 600,
                    padding: "4px 8px",
                    borderRadius: "6px",
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                  }}
                  title="Return to In-Silico Screening"
                >
                  ← In-Silico Screening
                </button>
                {runnable.length > 0 ? (
                  <button
                    type="button"
                    disabled={busy || activeJob || engine?.available === false}
                    onClick={() =>
                      void start(
                        runnable.map((p) => ({ compoundId: p.compound.id, proteinId: p.protein.id })),
                      )
                    }
                    style={{
                      background: "rgba(20, 184, 166, 0.16)",
                      border: "1px solid rgba(45, 212, 191, 0.4)",
                      color: "#5eead4",
                      fontSize: "11px",
                      fontWeight: 600,
                      padding: "4px 8px",
                      borderRadius: "6px",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                    }}
                  >
                    <Play size={11} aria-hidden />
                    {activeJob ? "Running..." : `Run all ready (${runnable.length})`}
                  </button>
                ) : null}
              </div>

              <label className="phyto-search">
                <Search size={14} aria-hidden />
                <input
                  value={query}
                  placeholder="Search pairs, targets..."
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>

              <div className="phyto-filters" role="tablist" aria-label="Docking status">
                {STATUS_FILTERS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === item.id}
                    data-on={filter === item.id ? "true" : "false"}
                    onClick={() => setFilter(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <ul className="phyto-rows">
                {visiblePage.map((pair) => (
                  <DockingPairRow
                    key={pair.id}
                    pair={pair}
                    job={jobForPair(pair)}
                    current={selected?.id === pair.id}
                    report={profileByProteinId.get(pair.protein.id) ?? dockingProfileReport(pair.protein)}
                    onSelect={selectPair}
                    onRun={(next, force) => {
                      void start(
                        { compoundId: next.compound.id, proteinId: next.protein.id },
                        { force },
                      )
                    }}
                    onUnavailable={(name) => setError(dockingUnavailableText(name))}
                  />
                ))}
              </ul>

              {visible.length === 0 ? <p className="phyto-empty">No docking pairs match that filter.</p> : null}
              {visible.length > visiblePage.length ? (
                <button
                  type="button"
                  className="phyto-select"
                  data-on="false"
                  style={{ marginTop: "0.65rem", width: "100%" }}
                  onClick={() => setListLimit((n) => n + PAIR_PAGE_SIZE)}
                >
                  Show more pairs ({visiblePage.length} of {visible.length})
                </button>
              ) : null}

              {/* Bottom Selected / Progress Bar matching Research Setup */}
              <div className="phyto-picked">
                <div className="phyto-picked-bar">
                  <p>
                    Completed · {completed} of {pairs.length}
                  </p>
                  {runnable.length > 0 ? (
                    <button
                      type="button"
                      disabled={busy || activeJob || engine?.available === false}
                      onClick={() =>
                        void start(
                          runnable.map((p) => ({ compoundId: p.compound.id, proteinId: p.protein.id })),
                        )
                      }
                      style={{ color: "#2dd4bf", fontWeight: 600 }}
                    >
                      {activeJob ? "Running..." : `Run all ready (${runnable.length})`}
                    </button>
                  ) : null}
                </div>
                {completed === 0 ? (
                  <p className="phyto-picked-empty">No completed pairs yet</p>
                ) : (
                  <>
                    {completed > 3 ? (
                      <button
                        type="button"
                        onClick={() => setShowPicked((prev) => !prev)}
                        style={{ background: "transparent", border: 0, color: "#93a4b5", fontSize: "11px", padding: 0, cursor: "pointer", marginTop: "2px" }}
                      >
                        {showPicked ? "Hide completed list" : `View ${completed} completed`}
                      </button>
                    ) : null}
                    {(showPicked || completed <= 3) ? (
                      <ul>
                        {pairs
                          .filter((p) => p.run)
                          .map((p) => (
                            <li key={p.id}>
                              <span>
                                {p.compound.name} × {p.protein.name} ({formatNumber(p.run?.bestBindingAffinityKcalMol)} kcal/mol)
                              </span>
                            </li>
                          ))}
                      </ul>
                    ) : null}
                  </>
                )}
              </div>
            </aside>

            {/* RIGHT DETAIL: Individual pair or combined tea formulation */}
            {viewMode === "combined" ? (
              <TeaFormulationCombinedPanel
                stageLabel="molecular docking"
                compounds={studyCompounds.map((row) => ({
                  id: row.id,
                  name: row.name,
                  pubchemCid: row.pubchemCid,
                  formula: row.formula,
                  chemicalClass: row.chemicalClass,
                  smiles: row.smiles,
                }))}
                resultRows={buildCombinedDockingResultRows({
                  studyCompounds: studyCompounds.map((row) => ({ id: row.id, name: row.name })),
                  proteins: proteins.map((row) => ({ id: row.id, name: row.name, gene: row.gene })),
                  eligibleCompoundIds: new Set(compounds.map((row) => row.id)),
                  pairs: pairs.map((pair) => {
                    const status = pairStatus(pair, jobForPair(pair))
                    const affinityLabel =
                      pair.run?.bestBindingAffinityKcalMol != null && Number.isFinite(pair.run.bestBindingAffinityKcalMol)
                        ? `${formatNumber(pair.run.bestBindingAffinityKcalMol)} kcal/mol`
                        : status === "SKIPPED"
                          ? "Skipped"
                          : status === "COMPLETED"
                            ? "Completed (affinity unavailable)"
                            : status === "UNAVAILABLE"
                              ? "Docking unavailable"
                              : "Not yet docked"
                    return {
                      compoundId: pair.compound.id,
                      proteinId: pair.protein.id,
                      proteinName: pair.protein.name,
                      proteinGene: pair.protein.gene,
                      affinityLabel,
                      statusLabel: status,
                      detail: `Pair ${pair.compound.name} × ${pair.protein.name} · status ${status}`,
                    }
                  }),
                })}
                onInspectCompound={(compoundId) => {
                  const first = pairs.find((pair) => pair.compound.id === compoundId)
                  if (first) {
                    setPairId(first.id)
                    setViewMode("individual")
                    setMobilePane("detail")
                    return
                  }
                  // Unscreened formulation members are still listed; open In-Silico for that compound via individual list fallback.
                  setViewMode("individual")
                  setMobilePane("library")
                }}
              />
            ) : selected ? (
              <DockingPairDetail
                pair={selected}
                job={jobForPair(selected)}
                busy={busy}
                onBack={() => setMobilePane("library")}
                onRetry={() => {
                  if (!dockingProfileReport(selected.protein).ready) {
                    setError(dockingUnavailableText(selected.protein.name))
                    return
                  }
                  void start(
                    { compoundId: selected.compound.id, proteinId: selected.protein.id },
                    { force: true },
                  )
                }}
                onSkip={() => setConfirmSkipId(selected.protein.id)}
                onReopen={() => void reopenSelected()}
              />
            ) : null}
          </div>

          <footer className="phyto-nav" style={{ marginTop: "1.5rem" }}>
            <button type="button" className="phyto-back" onClick={handleBack}>
              <ArrowLeft size={15} aria-hidden />
              In-Silico Screening
            </button>
            <button
              type="button"
              className="phyto-continue"
              disabled={continueDisabled || (loading && pairs.length === 0)}
              onClick={handleContinue}
            >
              {checking ? "Checking…" : "Continue to Biological Predictions"}
              <ArrowRight size={15} aria-hidden />
            </button>
          </footer>
        </div>
      )}

      {missing[0] ? (
        <p className="nano-setup-note" role="status">
          {missing[0]}
        </p>
      ) : null}
      {!missing[0] && advisory ? (
        <p className="nano-setup-note" role="status">
          {advisory}
        </p>
      ) : null}

      {skipTarget ? (
        <div className="nano-modal-back" role="presentation">
          <div className="nano-modal" role="dialog" aria-modal="true" aria-labelledby="skip-pair-title">
            <h2 id="skip-pair-title">Skip {skipTarget.name} for this study?</h2>
            <p>
              This target has no AutoDock Vina profile that can run. No docking affinity will be generated. The reason
              will be recorded, and completed results for other targets stay unchanged.
            </p>
            <div className="nano-modal-form">
              <button type="button" className="phyto-back" disabled={busy} onClick={() => setConfirmSkipId(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="phyto-continue"
                disabled={busy}
                onClick={() => void skipForStudy(skipTarget)}
              >
                {busy ? "Saving…" : "Skip for this study"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function buildPairs(
  compounds: Compound[],
  proteins: Protein[],
  runs: DockingRun[],
  skips: SkippedDockingPair[],
  runsByPair: Record<string, DockingRun[]> = {},
): DockingPairView[] {
  return [...compounds]
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((compound) =>
      [...proteins]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((protein) => {
          const pairKey = canonicalDockingPairDocId(compound.id, protein.id)
          const pairRuns = (
            runsByPair[pairKey] ||
            runs.filter((run) => run.compoundId === compound.id && run.proteinId === protein.id)
          ).filter((run) => run.modes && run.modes.length > 0 && Number.isFinite(run.bestBindingAffinityKcalMol))

          pairRuns.sort((a, b) => {
            const timeA = a.completedAt || a.updatedAt || a.createdAt
            const timeB = b.completedAt || b.updatedAt || b.createdAt
            return timeB.localeCompare(timeA)
          })

          const latestRun = pairRuns[0]
          const skip = skips.find((s) => s.compoundId === compound.id && s.proteinId === protein.id)

          return {
            id: pairKey,
            compound,
            protein,
            run: latestRun,
            runs: pairRuns,
            skip,
          }
        }),
    )
}

function canRun(pair: DockingPairView, jobsByKey: Map<string, JobView>): boolean {
  const job = jobsByKey.get(`${pair.compound.id}:${pair.protein.id}`)
  if (pairStatus(pair, job) === "SKIPPED") return false
  if (!dockingProfileReport(pair.protein).ready || pair.compound.pubchemCid == null) return false
  if (job?.status === "waiting" || job?.status === "preparing" || job?.status === "running") return false
  return !pair.run
}

const DockingPairRow = memo(function DockingPairRow({
  pair,
  job,
  current,
  report,
  onSelect,
  onRun,
  onUnavailable,
}: {
  pair: DockingPairView
  job?: JobView
  current: boolean
  report: DockingProfileReport
  onSelect: (id: string) => void
  onRun: (pair: DockingPairView, force: boolean) => void
  onUnavailable: (name: string) => void
}) {
  const line = statusLine(pair, job)
  const isDone = line.status === "COMPLETED"
  const profile = profileSpecForProtein(pair.protein)
  const isPredicted =
    pair.protein.name.toUpperCase().includes("LATS1") || profile?.structureSource === "PREDICTED_STRUCTURE"
  const stageLabel =
    job?.status === "waiting"
      ? "Waiting in queue…"
      : job?.stage
        ? job.stage
        : line.status === "RUNNING" || line.status === "PREPARING" || line.status === "PROCESSING"
          ? "Running simulation…"
          : null

  return (
    <li
      data-viewing={current ? "true" : "false"}
      data-selected={isDone ? "true" : "false"}
      data-tone={pair.protein.pathway || "signaling"}
    >
      <button type="button" className="phyto-row" onClick={() => onSelect(pair.id)}>
        <span className="phyto-row-mark" aria-hidden />
        <span className="phyto-row-copy">
          <span className="phyto-row-name">
            {pair.compound.name} × {pair.protein.name}
          </span>
          <span className="phyto-row-sub">
            <span className="phyto-row-class">
              {profile?.actualDockingReceptor ?? profile?.dockingReceptor ?? pair.protein.name}
            </span>
            <span className="phyto-row-meta">
              {isDone && line.affinity != null
                ? `${formatNumber(line.affinity)} kcal/mol`
                : isPredicted
                  ? "AlphaFold DB"
                  : pair.protein.pdbId
                    ? `PDB ${pair.protein.pdbId}`
                    : "AutoDock Vina"}
            </span>
            <span
              className="phyto-row-meta"
              style={{ color: isDone ? "#059669" : line.failed ? "#dc2626" : "#64748b", fontWeight: 500 }}
            >
              {isDone
                ? "✓ Completed"
                : stageLabel
                  ? stageLabel
                  : line.status === "SKIPPED"
                    ? "Skipped"
                    : line.status === "FAILED"
                      ? `✕ ${line.text}`
                      : `✓ ${dockingStatusLabel(line.status)}`}
            </span>
            {isPredicted ? (
              <span
                className="phyto-row-meta"
                style={{
                  fontSize: "11px",
                  padding: "1px 6px",
                  borderRadius: "4px",
                  backgroundColor: "rgba(147, 51, 234, 0.12)",
                  color: "#7e22ce",
                  fontWeight: 600,
                }}
              >
                Predicted structure
              </span>
            ) : null}
          </span>
        </span>
      </button>
      <label
        className="phyto-check"
        title={
          isDone
            ? `${pair.compound.name} × ${pair.protein.name} completed — use Retry in detail to re-dock`
            : line.running
              ? stageLabel ?? "Running simulation…"
              : line.failed
                ? `${line.text} (click to retry)`
                : `Run docking for ${pair.compound.name} × ${pair.protein.name}`
        }
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onSelect(pair.id)
          if (isDone || line.running) return
          if (!report.ready) {
            onUnavailable(pair.protein.name)
            return
          }
          onRun(pair, line.failed)
        }}
      >
        <input
          type="checkbox"
          checked={isDone}
          readOnly
          disabled={line.running}
          aria-label={
            isDone
              ? `${pair.compound.name} × ${pair.protein.name} completed`
              : `Run docking for ${pair.compound.name} × ${pair.protein.name}`
          }
        />
        <span aria-hidden />
      </label>
    </li>
  )
})

function pairStatus(pair: DockingPairView, job?: JobView): DockingPairStatus {
  return dockingPairStatus({
    completed: Boolean(pair.run),
    skipped: Boolean(pair.skip) && !pair.run,
    profileReady: dockingProfileReport(pair.protein).ready && pair.compound.pubchemCid != null,
    jobStatus: job?.status ?? null,
    jobStage: job?.stage ?? null,
  })
}

function statusLine(
  pair: DockingPairView,
  job?: JobView,
): {
  text: string
  affinity?: number
  failed: boolean
  running: boolean
  unavailable: boolean
  status: DockingPairStatus
} {
  const status = pairStatus(pair, job)
  const active = dockingPairActive(status)
  if (active && job) {
    return { text: activityLabel(job), failed: false, running: true, unavailable: false, status }
  }
  if (status === "COMPLETED" && pair.run) {
    return {
      text: dockingStatusLabel(status),
      affinity: pair.run.bestBindingAffinityKcalMol,
      failed: false,
      running: false,
      unavailable: false,
      status,
    }
  }
  if (status === "SKIPPED") {
    return { text: dockingStatusLabel(status), failed: false, running: false, unavailable: false, status }
  }
  if (status === "FAILED") {
    return { text: researcherDockingError(job?.error || DOCKING_FAILED), failed: true, running: false, unavailable: false, status }
  }
  if (status === "UNAVAILABLE") {
    return {
      text: pair.compound.pubchemCid == null ? "Configuration unavailable" : dockingUnavailableText(pair.protein.name),
      failed: false,
      running: false,
      unavailable: pair.compound.pubchemCid != null,
      status,
    }
  }
  return { text: dockingStatusLabel(status), failed: false, running: false, unavailable: false, status }
}

function activityLabel(job: JobView): string {
  if (job.status === "waiting") return "Queued — waiting for worker"
  if (job.stage === "Processing results") return "Processing — saving Vina results"
  if (
    job.status === "preparing" ||
    job.stage === "Preparing ligand" ||
    job.stage === "Preparing receptor" ||
    job.stage === "Generating PDBQT"
  ) {
    return job.stage ? `Preparing — ${job.stage}` : "Preparing ligand/receptor"
  }
  if (job.status === "running" || job.stage === "Running AutoDock Vina") {
    return "Running AutoDock Vina…"
  }
  return dockingStatusLabel(
    dockingPairStatus({
      completed: false,
      skipped: false,
      profileReady: true,
      jobStatus: job.status,
      jobStage: job.stage,
    }),
  )
}

function formatNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—"
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 }).format(value)
}
