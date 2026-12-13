"use client"

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeft, ArrowRight, Check, Microscope, Plus, Search, X } from "lucide-react"
import { useAuth } from "@/components/providers/AuthProvider"
import { useStudy } from "@/components/providers/StudyProvider"
import { CATALOG_CELL_LINES, type CatalogCellLine } from "@/lib/catalog/reusableResearchCatalog"
import type { CellLineRecord } from "@/lib/domain/models"
import { toUserFacingError } from "@/lib/errors/userFacing"
import { createCellLine, deleteCellLine, listCellLines } from "@/lib/repositories/researchDataRepository"
import { getCachedCellLines, invalidateStudyCatalog, peekCachedCellLines } from "@/lib/workflow/studyCatalogCache"

const FILTERS: Array<{ id: "all" | "cancer" | "normal"; label: string }> = [
  { id: "all", label: "All" },
  { id: "cancer", label: "Cancer" },
  { id: "normal", label: "Normal" },
]

const TYPE_LABEL = {
  cancer: "Cancer model",
  normal: "Normal liver model",
  other: "Experimental model",
} as const

function resolvePrimaryCellLine(rows: CellLineRecord[]): string {
  const cancer = rows.find((row) => row.lineType === "cancer")
  return cancer?.name ?? rows[0]?.name ?? ""
}

export function CellLineBrowser({
  onChangedAction,
  onBackAction,
  onContinueAction,
  onContinueToInSilicoAction,
  onContinueToNanoparticleAction,
  continueDisabled,
}: {
  onChangedAction?: () => void
  onBackAction?: () => void
  /** @deprecated Prefer dual nanoparticle / In-Silico actions. */
  onContinueAction?: () => void
  onContinueToInSilicoAction?: () => void
  onContinueToNanoparticleAction?: () => void
  continueDisabled?: boolean
}) {
  const handleChanged = onChangedAction ?? (() => {})
  const handleBack = onBackAction ?? (() => {})
  const handleContinueInSilico = onContinueToInSilicoAction ?? onContinueAction ?? (() => {})
  const handleContinueNanoparticle = onContinueToNanoparticleAction
  const { user } = useAuth()
  const { activeStudy, updateActiveStudy } = useStudy()
  const studyId = activeStudy?.id ?? null
  const [rows, setRows] = useState<CellLineRecord[]>(() =>
    studyId ? peekCachedCellLines<CellLineRecord[]>(studyId) ?? [] : [],
  )
  const [, setHydrating] = useState(() => !(studyId && peekCachedCellLines(studyId)))
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(new Set())
  const pendingKeysRef = useRef(pendingKeys)
  pendingKeysRef.current = pendingKeys
  const deferredFreshRef = useRef<CellLineRecord[] | null>(null)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all")
  const [viewKey, setViewKey] = useState(CATALOG_CELL_LINES[0]?.key ?? "")
  const [mobilePane, setMobilePane] = useState<"library" | "detail">("library")
  const [showSelected, setShowSelected] = useState(false)
  const changeDebounceTimer = useRef<NodeJS.Timeout | null>(null)

  const triggerDebouncedChanged = useCallback(() => {
    if (changeDebounceTimer.current) clearTimeout(changeDebounceTimer.current)
    changeDebounceTimer.current = setTimeout(() => {
      handleChanged()
    }, 450)
  }, [handleChanged])

  useEffect(() => {
    return () => {
      if (changeDebounceTimer.current) clearTimeout(changeDebounceTimer.current)
    }
  }, [])

  const activeStudyRef = useRef(activeStudy)
  activeStudyRef.current = activeStudy
  const [batchBusy, setBatchBusy] = useState(false)

  const applyRowsIfIdle = useCallback((fresh: CellLineRecord[]) => {
    if (pendingKeysRef.current.size > 0) {
      deferredFreshRef.current = fresh
      return
    }
    deferredFreshRef.current = null
    setRows(fresh)
  }, [])

  const load = useCallback(async () => {
    const study = activeStudyRef.current
    if (!study) {
      setHydrating(false)
      return
    }
    const peeked = peekCachedCellLines<CellLineRecord[]>(study.id)
    if (peeked) {
      applyRowsIfIdle(peeked)
      setHydrating(false)
    } else {
      setHydrating(true)
    }
    setError(null)
    try {
      applyRowsIfIdle(await getCachedCellLines(study.id, () => listCellLines(study.id)))
    } catch (e) {
      setError(toUserFacingError(e, "Could not load cell lines"))
    } finally {
      setHydrating(false)
    }
  }, [studyId, applyRowsIfIdle])

  useEffect(() => {
    void load()
  }, [load])

  const byName = useMemo(() => {
    const map = new Map<string, CellLineRecord>()
    for (const row of rows) map.set(row.name, row)
    return map
  }, [rows])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return CATALOG_CELL_LINES.filter((item) => {
      if (filter !== "all" && item.lineType !== filter) return false
      if (!q) return true
      return `${item.name} ${item.fullName ?? ""} ${item.diseaseContext ?? ""} ${item.hbvStatus ?? ""} ${item.p53Status ?? ""}`
        .toLowerCase()
        .includes(q)
    })
  }, [filter, query])

  const viewing = CATALOG_CELL_LINES.find((item) => item.key === viewKey) ?? visible[0] ?? CATALOG_CELL_LINES[0]
  const selectedItems = CATALOG_CELL_LINES.filter((item) => byName.has(item.name))
  const selectedCount = selectedItems.length
  const collapsed = selectedCount > 4 && !showSelected

  const toggle = useCallback(
    async (item: CatalogCellLine) => {
      if (!activeStudy || !user) return
      const existing = byName.get(item.name)
      const prevRows = rows
      setError(null)
      setPendingKeys((prev) => {
        const next = new Set(prev)
        next.add(item.key)
        return next
      })

      // Instant optimistic update
      if (existing) {
        setRows((prev) => prev.filter((r) => r.name.toLowerCase() !== item.name.toLowerCase()))
      } else {
        const optimistic: CellLineRecord = {
          id: `temp-${item.key}-${Date.now()}`,
          studyId: activeStudy.id,
          name: item.name,
          fullName: item.fullName,
          organism: item.organism,
          tissueOrigin: item.tissueOrigin,
          diseaseContext: item.diseaseContext,
          lineType: item.lineType,
          p53Status: item.p53Status,
          hbvStatus: item.hbvStatus,
          sourceDatabase: item.source,
          notes: item.notes,
          referenceIds: [],
          isPrimaryExperimental: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          createdBy: user.uid,
          updatedBy: user.uid,
          provenance: {
            evidenceClass: "REFERENCE",
            source: item.source || "Catalog",
          },
        }
        setRows((prev) => [...prev, optimistic])
      }

      try {
        if (existing) {
          await deleteCellLine(activeStudy.id, existing.id, { id: user.uid })
        } else {
          const created = await createCellLine(activeStudy.id, { id: user.uid }, {
            name: item.name,
            fullName: item.fullName,
            organism: item.organism,
            tissueOrigin: item.tissueOrigin,
            diseaseContext: item.diseaseContext,
            lineType: item.lineType,
            p53Status: item.p53Status,
            hbvStatus: item.hbvStatus,
            sourceDatabase: item.source,
            notes: item.notes,
            referenceIds: [],
            isPrimaryExperimental: false,
            provenance: item.source ? { source: item.source } : undefined,
          })
          setRows((prev) =>
            prev.map((r) => (r.name.toLowerCase() === item.name.toLowerCase() ? created : r))
          )
        }
        invalidateStudyCatalog(activeStudy.id)
        const nextRows = existing
          ? prevRows.filter((r) => r.name.toLowerCase() !== item.name.toLowerCase())
          : [...prevRows, { ...item, id: "", studyId: activeStudy.id, referenceIds: [], isPrimaryExperimental: false, createdAt: "", updatedAt: "", createdBy: user.uid, updatedBy: user.uid, provenance: { evidenceClass: "REFERENCE" as const } }]
        await updateActiveStudy({ primaryCellLine: resolvePrimaryCellLine(nextRows) })
        triggerDebouncedChanged()
      } catch (e) {
        setRows(prevRows)
        setError(toUserFacingError(e, "Could not update this selection"))
      } finally {
        setPendingKeys((prev) => {
          const next = new Set(prev)
          next.delete(item.key)
          pendingKeysRef.current = next
          if (next.size === 0 && deferredFreshRef.current) {
            const deferred = deferredFreshRef.current
            deferredFreshRef.current = null
            const merged = new Map(deferred.map((row) => [row.name.toLowerCase(), row]))
            for (const row of rowsRef.current) merged.set(row.name.toLowerCase(), row)
            setRows([...merged.values()])
          }
          return next
        })
      }
    },
    [activeStudy, user, byName, rows, updateActiveStudy, triggerDebouncedChanged]
  )

  const selectAllVisible = useCallback(async () => {
    if (!activeStudy || !user) return
    const unselected = visible.filter((item) => !byName.has(item.name))
    if (!unselected.length) return
    setBatchBusy(true)
    setError(null)
    const prevRows = rows
    const optimistic = unselected.map((item) => ({
      id: `temp-${item.key}-${Date.now()}-${Math.random()}`,
      studyId: activeStudy.id,
      name: item.name,
      fullName: item.fullName,
      organism: item.organism,
      tissueOrigin: item.tissueOrigin,
      diseaseContext: item.diseaseContext,
      lineType: item.lineType,
      p53Status: item.p53Status,
      hbvStatus: item.hbvStatus,
      sourceDatabase: item.source,
      notes: item.notes,
      referenceIds: [] as string[],
      isPrimaryExperimental: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: user.uid,
      updatedBy: user.uid,
      provenance: { evidenceClass: "REFERENCE" as const, source: item.source || "Catalog" },
    }))
    setRows((current) => [...current, ...optimistic])
    try {
      await Promise.allSettled(
        unselected.map((item) =>
          createCellLine(activeStudy.id, { id: user.uid }, {
            name: item.name,
            fullName: item.fullName,
            organism: item.organism,
            tissueOrigin: item.tissueOrigin,
            diseaseContext: item.diseaseContext,
            lineType: item.lineType,
            p53Status: item.p53Status,
            hbvStatus: item.hbvStatus,
            sourceDatabase: item.source,
            notes: item.notes,
            referenceIds: [],
            isPrimaryExperimental: false,
            provenance: item.source ? { source: item.source } : undefined,
          }),
        ),
      )
      invalidateStudyCatalog(activeStudy.id)
      const fresh = await getCachedCellLines(activeStudy.id, () => listCellLines(activeStudy.id), { force: true })
      setRows(fresh)
      await updateActiveStudy({ primaryCellLine: resolvePrimaryCellLine(fresh) })
      triggerDebouncedChanged()
    } catch (e) {
      setRows(prevRows)
      setError(toUserFacingError(e, "Could not complete batch selection"))
    } finally {
      setBatchBusy(false)
    }
  }, [activeStudy, user, visible, byName, rows, updateActiveStudy, triggerDebouncedChanged])

  const clearAllSelected = useCallback(async () => {
    if (!activeStudy || !user || rows.length === 0) return
    setBatchBusy(true)
    setError(null)
    const prevRows = rows
    setRows([])
    try {
      await Promise.allSettled(prevRows.map((row) => deleteCellLine(activeStudy.id, row.id, { id: user.uid })))
      invalidateStudyCatalog(activeStudy.id)
      setRows(await getCachedCellLines(activeStudy.id, () => listCellLines(activeStudy.id), { force: true }))
      triggerDebouncedChanged()
    } catch (e) {
      setRows(prevRows)
      setError(toUserFacingError(e, "Could not clear selections"))
    } finally {
      setBatchBusy(false)
    }
  }, [activeStudy, user, rows, triggerDebouncedChanged])

  const open = useCallback((item: CatalogCellLine) => {
    setViewKey(item.key)
    setMobilePane("detail")
  }, [])

  return (
    <div className="phyto">
      {error ? <p className="phyto-alert" role="alert">{error}</p> : null}
      <div className="phyto-workspace" data-pane={mobilePane}>
        <aside className="phyto-library">
          <header className="phyto-library-head">
            <div>
              <p className="phyto-library-kicker">Library</p>
              <h2>Cell lines</h2>
            </div>
            <p className="phyto-count" aria-live="polite">
              <span key={selectedCount}>{selectedCount}</span>
              <small>selected</small>
            </p>
          </header>
          <label className="phyto-search">
            <Search size={14} aria-hidden />
            <input value={query} placeholder="Search cell lines..." onChange={(event) => setQuery(event.target.value)} />
          </label>
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs text-slate-500 border-b border-slate-100 dark:border-slate-800">
            <span className="font-medium text-slate-600 dark:text-slate-300">
              {selectedCount === CATALOG_CELL_LINES.length && CATALOG_CELL_LINES.length > 0
                ? `All ${selectedCount} selected`
                : `${selectedCount} of ${CATALOG_CELL_LINES.length} selected`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="text-emerald-600 dark:text-emerald-400 font-semibold hover:underline cursor-pointer disabled:opacity-40"
                disabled={batchBusy || visible.every((item) => byName.has(item.name))}
                onClick={() => void selectAllVisible()}
              >
                {batchBusy ? "Processing..." : `Select All ${filter !== "all" || query ? `(${visible.length})` : ""}`}
              </button>
              <span className="text-slate-300 dark:text-slate-700">|</span>
              <button
                type="button"
                className="text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 font-medium cursor-pointer disabled:opacity-40"
                disabled={batchBusy || selectedCount === 0}
                onClick={() => void clearAllSelected()}
              >
                Clear All
              </button>
            </div>
          </div>
          <div className="phyto-filters" role="tablist" aria-label="Cell line type">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={filter === item.id}
                data-on={filter === item.id ? "true" : "false"}
                data-tone={item.id === "all" ? undefined : item.id}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <ul className="phyto-rows">
            {visible.map((item) => {
              const checked = byName.has(item.name)
              const current = viewing?.key === item.key
              const isBusy = pendingKeys.has(item.key)
              return (
                <CellLineRow
                  key={item.key}
                  item={item}
                  checked={checked}
                  viewing={current}
                  busy={isBusy}
                  disabled={false}
                  onOpen={open}
                  onToggle={toggle}
                />
              )
            })}
          </ul>
          {visible.length === 0 ? <p className="phyto-empty">No cell lines match that search.</p> : null}
          <div className="phyto-picked">
            <div className="phyto-picked-bar">
              <p>
                Selected · {selectedCount}
                {selectedCount > 0 ? (
                  <span className="ml-1.5 font-normal text-slate-500">
                    ({selectedItems.filter((i) => i.lineType === "cancer").length} cancer · {selectedItems.filter((i) => i.lineType === "normal").length} normal)
                  </span>
                ) : null}
              </p>
              {selectedCount > 4 ? (
                <button type="button" onClick={() => setShowSelected((open) => !open)}>
                  {collapsed ? "View selected" : "Hide"}
                </button>
              ) : null}
            </div>
            {selectedCount === 0 ? <p className="phyto-picked-empty">None yet</p> : null}
            {!collapsed && selectedCount > 0 ? (
              <ul>
                {selectedItems.map((item) => (
                  <li key={item.key}>
                    <span>{item.name}</span>
                    <button type="button" aria-label={`Remove ${item.name}`} onClick={() => void toggle(item)}>
                      <X size={12} aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {collapsed ? <p className="phyto-picked-empty">{selectedCount} cell lines selected</p> : null}
          </div>
        </aside>

        {viewing ? (
          <article className="phyto-detail" key={viewing.key}>
            <button type="button" className="phyto-mobile-back" onClick={() => setMobilePane("library")}>
              <ArrowLeft size={14} aria-hidden />
              Library
            </button>
            <header className="phyto-hero">
              <div>
                <p className="phyto-kicker" data-tone={viewing.lineType}>
                  <Microscope size={13} aria-hidden />
                  {TYPE_LABEL[viewing.lineType]}
                </p>
                <h2>{viewing.name}</h2>
              </div>
              <button
                type="button"
                className="phyto-select"
                data-on={byName.has(viewing.name) ? "true" : "false"}
                disabled={pendingKeys.has(viewing.key)}
                onClick={() => void toggle(viewing)}
              >
                {byName.has(viewing.name) ? (
                  <>
                    <Check size={14} aria-hidden />
                    Selected
                  </>
                ) : (
                  <>
                    <Plus size={14} aria-hidden />
                    Select for Study
                  </>
                )}
              </button>
            </header>
            {viewing.fullName ? <p className="phyto-subtitle">{viewing.fullName}</p> : null}
            <p className="phyto-profile">
              {[
                viewing.donor ? `Source: ${viewing.donor}` : viewing.source ? `Source: ${viewing.source}` : "",
                viewing.p53Status ? `p53: ${viewing.p53Status}` : "",
                viewing.hbvStatus ? `HBV: ${viewing.hbvStatus}` : "",
              ].filter(Boolean).join(" · ")}
            </p>
            {viewing.doublingTime || viewing.morphology ? (
              <p className="phyto-profile">
                {[viewing.doublingTime ? `Doubling: ${viewing.doublingTime}` : "", viewing.morphology ?? ""].filter(Boolean).join(" · ")}
              </p>
            ) : null}
            <ul className="phyto-identity">
              <li><span>Organism</span><strong>{viewing.organism ?? "—"}</strong></li>
              <li><span>Tissue</span><strong>{viewing.tissueOrigin ?? "—"}</strong></li>
              <li><span>Disease</span><strong>{viewing.diseaseContext ?? "—"}</strong></li>
              <li><span>Category</span><strong>{viewing.lineType === "normal" ? "Normal" : viewing.lineType === "cancer" ? "Cancer" : "Other"}</strong></li>
            </ul>
            <section className="phyto-block">
              <h3>Cell line overview</h3>
              <dl className="phyto-facts">
                <Fact label="Full name" value={viewing.fullName} />
                <Fact label="Cell type" value={TYPE_LABEL[viewing.lineType]} />
                <Fact label="Scientific source" value={viewing.source} />
                <Fact label="p53 status" value={viewing.p53Status} />
                <Fact label="HBV status" value={viewing.hbvStatus} />
                <Fact label="Doubling" value={viewing.doublingTime} />
                <Fact label="Morphology" value={viewing.morphology} />
                <Fact label="Notes" value={viewing.notes} />
              </dl>
            </section>
          </article>
        ) : null}
      </div>
      <footer className="phyto-nav" style={{ flexWrap: "wrap", gap: "0.55rem" }}>
        <button type="button" className="phyto-back" onClick={handleBack}>
          <ArrowLeft size={15} aria-hidden />
          Back
        </button>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem", marginLeft: "auto", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="phyto-back"
            disabled={continueDisabled}
            onClick={handleContinueInSilico}
            title="Skip remaining optional steps and proceed to In-Silico Screening"
          >
            Skip to In-Silico
            <ArrowRight size={14} aria-hidden />
          </button>
          {handleContinueNanoparticle ? (
            <button
              type="button"
              className="phyto-continue"
              onClick={handleContinueNanoparticle}
              title="Optional: configure Chitosan–TPP nanoparticle formulation before In-Silico"
            >
              Continue to Nanoparticle Formulation
              <ArrowRight size={15} aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              className="phyto-continue"
              disabled={continueDisabled}
              onClick={handleContinueInSilico}
              title="Proceed to In-Silico Screening"
            >
              Continue to In-Silico
              <ArrowRight size={15} aria-hidden />
            </button>
          )}
        </div>
      </footer>
      <p className="phyto-caption" style={{ marginTop: "0.55rem", textAlign: "right" }}>
        Cell lines are optional. Continue to Nanoparticle Formulation, or Skip to In-Silico to leave formulation
        unresolved. Phytochemicals, proteins, and any selected cell lines stay saved.
      </p>
    </div>
  )
}

function Fact({ label, value }: { label: string; value?: string }) {
  if (!value) return null
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

interface CellLineRowProps {
  item: CatalogCellLine
  checked: boolean
  viewing: boolean
  busy: boolean
  disabled: boolean
  onOpen: (item: CatalogCellLine) => void
  onToggle: (item: CatalogCellLine) => void
}

const CellLineRow = React.memo(function CellLineRow({
  item,
  checked,
  viewing,
  busy,
  disabled,
  onOpen,
  onToggle,
}: CellLineRowProps) {
  const meta = [item.tissueOrigin, item.hbvStatus].filter(Boolean).join(" · ")
  return (
    <li
      data-viewing={viewing ? "true" : "false"}
      data-selected={checked ? "true" : "false"}
      data-tone={item.lineType}
    >
      <button type="button" className="phyto-row" onClick={() => onOpen(item)}>
        <span className="phyto-row-mark" aria-hidden />
        <span className="phyto-row-copy">
          <span className="phyto-row-name flex items-center gap-1.5">
            <span>{item.name}</span>
            <span
              className={
                item.lineType === "normal"
                  ? "inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300"
                  : "inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300"
              }
            >
              {item.lineType === "normal" ? "Normal" : "Cancer"}
            </span>
          </span>
          <span className="phyto-row-sub">
            <span className="phyto-row-class">{item.diseaseContext}</span>
            {meta ? <span className="phyto-row-meta">{meta}</span> : null}
          </span>
        </span>
      </button>
      <label className="phyto-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled || busy}
          aria-label={checked ? `Remove ${item.name} from this study` : `Select ${item.name} for this study`}
          onChange={() => onToggle(item)}
        />
        <span aria-hidden />
      </label>
    </li>
  )
})
