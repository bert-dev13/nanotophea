"use client"

import { memo, startTransition, useEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import {
  ArrowLeft,
  Atom,
  Check,
  ExternalLink,
  Play,
  RotateCcw,
} from "lucide-react"
import { EvidenceBadge } from "@/components/ui/EvidenceBadge"
import { DeferredProteinViewer } from "@/components/study/DeferredMolecularViewer"
import {
  MolecularViewerChunkLoading,
  MolecularViewerLoading,
} from "@/components/study/MolecularViewerLoading"
import { CompoundStructure2D } from "@/lib/mol2d"
import type { DockingRun, Protein } from "@/lib/domain/models"
import {
  dockingProfileReport,
  dockingSystemLabels,
  dockingUnavailableText,
  isCompleteDockingProfile,
  profileSpecForProtein,
  viewerReceptorChains,
} from "@/lib/docking/profiles"
import { dockingPairStatus, dockingStatusLabel, type DockingPairStatus } from "@/lib/docking/pairStatus"
import { getDockingRun } from "@/lib/repositories/scientificRunRepository"
import { prefetchPdbText } from "@/lib/scientific/pdbClientCache"

const DockedPoseViewer = dynamic(
  () => import("@/components/study/DockedPoseViewer").then((m) => m.DockedPoseViewer),
  {
    ssr: false,
    loading: () => <MolecularViewerChunkLoading height={320} kind="pose" />,
  },
)

export interface DockingPairDetailView {
  id: string
  compound: { id: string; name: string; pubchemCid?: number | null; studyId: string }
  protein: Protein
  run?: DockingRun
  runs: DockingRun[]
  skip?: { reason?: string | null }
}

export interface DockingJobView {
  compoundId: string
  proteinId: string
  status: "waiting" | "preparing" | "running" | "completed" | "failed"
  stage: string | null
  error: string | null
}

type VizTab = "2d" | "3d"

/** Session cache: modes/interactions without pose blob. */
const detailCache = new Map<string, DockingRun>()
/** Session cache: pose PDBQT strings keyed by run id. */
const poseCache = new Map<string, string>()

export const DockingPairDetail = memo(function DockingPairDetail({
  pair,
  job,
  busy,
  onBack,
  onRetry,
  onSkip,
  onReopen,
}: {
  pair: DockingPairDetailView
  job?: DockingJobView
  busy: boolean
  onBack: () => void
  onRetry: () => void
  onSkip: () => void
  onReopen: () => void
}) {
  const line = statusLine(pair, job)
  const profile = profileSpecForProtein(pair.protein)
  const system =
    profile && isCompleteDockingProfile(profile)
      ? dockingSystemLabels({
          name: pair.protein.name,
          pathway: pair.protein.pathway,
          biologicalTarget: pair.protein.biologicalTarget,
          spec: profile,
        })
      : null

  const isLats1 = pair.protein.name.toUpperCase().includes("LATS1") || profile?.id === "LATS1_PROFILE"
  const isYap1 = pair.protein.name.toUpperCase().includes("YAP1") || profile?.id === "YAP1_PROFILE"

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const baseRun = (selectedRunId ? pair.runs.find((r) => r.id === selectedRunId) : null) ?? pair.run
  const [detailedRun, setDetailedRun] = useState<DockingRun | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [vizTab, setVizTab] = useState<VizTab>("2d")
  const [mounted3d, setMounted3d] = useState(false)
  const [poseModel, setPoseModel] = useState<string | null>(null)
  const [poseLoading, setPoseLoading] = useState(false)
  const [poseError, setPoseError] = useState<string | null>(null)
  const [poseRetry, setPoseRetry] = useState(0)
  const [showModes, setShowModes] = useState(false)
  const [showConfig, setShowConfig] = useState(false)
  const loadGen = useRef(0)

  useEffect(() => {
    startTransition(() => {
      setVizTab("2d")
      setMounted3d(false)
      setDetailedRun(null)
      setPoseModel(null)
      setPoseError(null)
      setDetailError(null)
      setShowModes(Boolean(pair.run))
      setShowConfig(false)
      setSelectedRunId(null)
      setPoseRetry(0)
    })
  }, [pair.id])

  useEffect(() => {
    if (pair.run) setShowModes(true)
  }, [pair.run?.id])

  useEffect(() => {
    if (vizTab === "3d") setMounted3d(true)
  }, [vizTab])

  // Lightweight detail: modes + interactions, no pose blob.
  useEffect(() => {
    if (!baseRun?.id) {
      setDetailedRun(null)
      setDetailLoading(false)
      return
    }
    const cached = detailCache.get(baseRun.id)
    if (cached) {
      setDetailedRun(cached)
      setDetailLoading(false)
      setDetailError(null)
      if (cached.poseModel) poseCache.set(baseRun.id, cached.poseModel)
      const cachedPose = poseCache.get(baseRun.id)
      if (cachedPose) setPoseModel(cachedPose)
      return
    }
    const gen = ++loadGen.current
    setDetailLoading(true)
    setDetailError(null)
    getDockingRun(pair.protein.studyId, baseRun.id, { includePoseModel: false })
      .then((full) => {
        if (gen !== loadGen.current) return
        if (full) detailCache.set(full.id, { ...full, poseModel: full.poseModel ?? undefined })
        setDetailedRun(full)
      })
      .catch(() => {
        if (gen !== loadGen.current) return
        setDetailedRun(null)
        setDetailError("Could not load docking result details.")
      })
      .finally(() => {
        if (gen === loadGen.current) setDetailLoading(false)
      })
  }, [baseRun?.id, pair.protein.studyId])

  // Pose blob only after the 3D tab has been opened at least once for this pair.
  useEffect(() => {
    if (!mounted3d || !baseRun?.id) return
    const existing = poseCache.get(baseRun.id) ?? null
    if (existing) {
      setPoseModel(existing)
      setPoseError(null)
      setPoseLoading(false)
      const chains = detailedRun?.receptorChains ?? viewerReceptorChains(profile)
      const pdb =
        detailedRun?.structureId ??
        detailedRun?.receptorPdbId ??
        profile?.pdbId ??
        pair.protein.pdbId
      if (pdb) prefetchPdbText(pdb, chains)
      return
    }
    let active = true
    setPoseLoading(true)
    setPoseError(null)
    getDockingRun(pair.protein.studyId, baseRun.id, { includePoseModel: true })
      .then((full) => {
        if (!active) return
        if (full) {
          detailCache.set(full.id, full)
          setDetailedRun(full)
          if (full.poseModel) {
            poseCache.set(full.id, full.poseModel)
            setPoseModel(full.poseModel)
          } else {
            setPoseError("No Vina pose coordinates are stored for this run.")
          }
          const chains = full.receptorChains ?? viewerReceptorChains(profile)
          const pdb = full.structureId ?? full.receptorPdbId ?? profile?.pdbId ?? pair.protein.pdbId
          if (pdb) prefetchPdbText(pdb, chains)
        } else {
          setPoseError("Docking run not found.")
        }
      })
      .catch(() => {
        if (active) setPoseError("Could not load the docked pose.")
      })
      .finally(() => {
        if (active) setPoseLoading(false)
      })
    return () => {
      active = false
    }
    // profile is derived from pair.protein; remount via poseRetry
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted3d, baseRun?.id, pair.protein.studyId, pair.protein.pdbId, poseRetry])

  const activeRun = detailedRun || baseRun
  const realModes = useMemo(() => detailedRun?.modes ?? [], [detailedRun])

  const isPredicted =
    isLats1 || activeRun?.structureSource === "PREDICTED_STRUCTURE" || Boolean(activeRun?.structureId?.startsWith("AF-"))
  const displayStructureId = isPredicted
    ? "AF-O95835-F1"
    : activeRun?.structureId ?? activeRun?.receptorPdbId ?? profile?.pdbId ?? pair.protein.pdbId ?? ""

  const interactions = detailedRun?.interactions ?? []
  const residueNotes = detailedRun?.interactingResidues?.trim() || ""

  return (
    <article className="phyto-detail">
      <button type="button" className="phyto-mobile-back" onClick={onBack}>
        <ArrowLeft size={14} aria-hidden />
        Library
      </button>

      <header className="phyto-hero">
        <div>
          <p className="phyto-kicker" data-tone={pair.protein.pathway || "signaling"}>
            <Atom size={13} aria-hidden />
            {profile?.actualDockingReceptor ?? profile?.dockingReceptor ?? pair.protein.name}
          </p>
          <h2>
            {pair.compound.name} × {pair.protein.name}
          </h2>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
          {line.status === "COMPLETED" ? <EvidenceBadge type="PREDICTED" /> : null}
          <button
            type="button"
            className="phyto-select"
            data-on={line.status === "COMPLETED" ? "true" : "false"}
            disabled={busy || line.running}
            onClick={line.status === "COMPLETED" ? onRetry : line.status === "SKIPPED" ? onReopen : onRetry}
          >
            {line.status === "COMPLETED" ? (
              <>
                <Check size={14} aria-hidden />
                Completed
              </>
            ) : line.running ? (
              <>
                <span className="adme-spin" aria-hidden />
                Running...
              </>
            ) : line.status === "SKIPPED" ? (
              <>
                <RotateCcw size={14} aria-hidden />
                Reopen Pair
              </>
            ) : line.failed ? (
              <>
                <RotateCcw size={14} aria-hidden />
                Retry Docking
              </>
            ) : (
              <>
                <Play size={14} aria-hidden />
                Run Docking
              </>
            )}
          </button>
        </div>
      </header>

      {line.failed ? (
        <div
          style={{
            marginTop: "0.85rem",
            padding: "0.75rem 0.9rem",
            borderRadius: "8px",
            background: "rgba(239, 68, 68, 0.08)",
            border: "1px solid rgba(239, 68, 68, 0.25)",
            color: "#b91c1c",
            fontSize: "13px",
          }}
        >
          <strong
            style={{
              display: "block",
              color: "#991b1b",
              fontSize: "11px",
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              marginBottom: "0.2rem",
            }}
          >
            Docking Execution Notice
          </strong>
          {line.text}. Click &ldquo;Retry Docking&rdquo; to rerun AutoDock Vina for this pair.
        </div>
      ) : null}

      {isLats1 ? (
        <div
          style={{
            marginTop: "0.85rem",
            padding: "0.75rem 0.9rem",
            borderRadius: "8px",
            background: "#f5f3ff",
            border: "1px solid #ddd6fe",
            color: "#5b21b6",
            fontSize: "13px",
          }}
        >
          <strong
            style={{
              display: "block",
              color: "#4c1d95",
              fontSize: "11px",
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              marginBottom: "0.2rem",
            }}
          >
            Predicted Receptor Structure (AlphaFold DB)
          </strong>
          This docking profile uses the predicted structural model of the human LATS1 kinase domain from AlphaFold DB
          (AF-O95835-F1). It does not use an experimental PDB crystal structure.
        </div>
      ) : null}

      {isYap1 ? (
        <div
          style={{
            marginTop: "0.85rem",
            padding: "0.75rem 0.9rem",
            borderRadius: "8px",
            background: "#f0f9ff",
            border: "1px solid #bae6fd",
            color: "#0369a1",
            fontSize: "13px",
          }}
        >
          <strong
            style={{
              display: "block",
              color: "#0c4a6e",
              fontSize: "11px",
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              marginBottom: "0.2rem",
            }}
          >
            TEAD1 Receptor (Hippo–YAP Signaling Interface)
          </strong>
          Research target is YAP1 / Hippo–YAP signaling. The actual docking receptor is the TEAD1 YAP-binding domain in
          PDB 3KYS (palmitate pocket). This measures binding to the YAP–TEAD interface complex, not direct binding to
          isolated monomeric YAP1.
        </div>
      ) : null}

      {/* Docking summary — always light, no WebGL */}
      <ul className="phyto-identity">
        <li>
          <span>Ligand</span>
          <strong>{pair.compound.name}</strong>
        </li>
        <li>
          <span>Receptor</span>
          <strong>
            {pair.protein.name} ({displayStructureId || "—"})
          </strong>
        </li>
        <li>
          <span>Affinity</span>
          <strong>
            {activeRun && Number.isFinite(activeRun.bestBindingAffinityKcalMol)
              ? `${formatNumber(activeRun.bestBindingAffinityKcalMol)} kcal/mol`
              : "Pending"}
          </strong>
        </li>
        <li>
          <span>Status</span>
          <strong>
            {line.status === "COMPLETED"
              ? "Completed"
              : line.status === "RUNNING"
                ? "Running"
                : line.status === "SKIPPED"
                  ? "Skipped"
                  : line.status === "FAILED"
                    ? "Failed"
                    : dockingStatusLabel(line.status)}
          </strong>
        </li>
      </ul>

      {line.running ? (
        <div className="adme-progress" aria-live="polite" style={{ marginTop: "1rem" }}>
          <div className="adme-running">
            <p className="adme-pulse">RUNNING AUTODOCK VINA</p>
            <strong>
              {activityLabel(
                job ?? {
                  compoundId: pair.compound.id,
                  proteinId: pair.protein.id,
                  status: "running",
                  stage: null,
                  error: null,
                },
              )}
            </strong>
          </div>
          <ol className="adme-stages">
            {(
              [
                "Preparing ligand",
                "Preparing receptor",
                "Generating PDBQT",
                "Running AutoDock Vina",
                "Processing results",
              ] as const
            ).map((stageName) => {
              const done =
                stageName === "Processing results"
                  ? job?.stage === "Completed"
                  : isStagePassed(job?.stage, stageName)
              const active =
                stageName === "Processing results"
                  ? job?.stage === "Processing results"
                  : job?.stage === stageName
              return (
                <li key={stageName} data-state={done ? "done" : active ? "active" : "waiting"}>
                  {done ? (
                    <Check size={14} aria-hidden />
                  ) : active ? (
                    <span className="adme-spin" aria-hidden />
                  ) : (
                    <span className="adme-wait" aria-hidden />
                  )}
                  <span>{stageName === "Processing results" ? "Parsing results" : stageName}</span>
                </li>
              )
            })}
          </ol>
        </div>
      ) : null}

      {/* 2D / 3D visualization tabs */}
      <section className="dock-viz" aria-label="Docking visualization">
        <div className="dock-viz-tabs" role="tablist" aria-label="2D and 3D views">
          <button
            type="button"
            role="tab"
            aria-selected={vizTab === "2d"}
            data-on={vizTab === "2d" ? "true" : "false"}
            onClick={() => setVizTab("2d")}
          >
            2D View
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={vizTab === "3d"}
            data-on={vizTab === "3d" ? "true" : "false"}
            onClick={() => setVizTab("3d")}
          >
            3D View
          </button>
        </div>

        <div
          role="tabpanel"
          hidden={vizTab !== "2d"}
          className="dock-viz-panel"
          id="dock-viz-2d"
        >
          <div className="dock-viz-2d-grid">
            <article className="dock-viz-card dock-viz-ligand">
              <header className="dock-viz-card-head">
                <p className="dock-viz-kicker">Ligand · 2D</p>
                <h3 className="dock-viz-title">{pair.compound.name}</h3>
                {pair.compound.pubchemCid != null ? (
                  <p className="dock-viz-meta">PubChem CID {pair.compound.pubchemCid}</p>
                ) : null}
              </header>
              {pair.compound.pubchemCid != null ? (
                <CompoundStructure2D
                  cid={pair.compound.pubchemCid}
                  name={pair.compound.name}
                  height={220}
                  className="dock-viz-structure"
                />
              ) : (
                <MolecularViewerLoading
                  phase="empty"
                  kind="2d"
                  height={220}
                  message="No 2D structure available."
                  detail="No PubChem CID is recorded for this ligand."
                />
              )}
              <p className="dock-viz-caption">
                PubChem 2D depiction for orientation. This is not a crystallographic ligand–receptor map.
              </p>
            </article>

            <article className="dock-viz-card dock-viz-interactions">
              <header className="dock-viz-card-head">
                <p className="dock-viz-kicker">Interactions</p>
                <h3 className="dock-viz-title">Ligand–receptor contacts</h3>
                <p className="dock-viz-meta">From stored Vina run annotations only</p>
              </header>
              {detailLoading ? (
                <div className="dock-viz-empty" role="status">
                  <strong>Loading interaction records…</strong>
                  <p>Reading saved docking result metadata for this pair.</p>
                </div>
              ) : detailError ? (
                <div className="dock-viz-empty dock-viz-empty--warn" role="status">
                  <strong>Could not load interactions</strong>
                  <p>{detailError}</p>
                </div>
              ) : !activeRun ? (
                <div className="dock-viz-empty" role="status">
                  <strong>No docking run yet</strong>
                  <p>Run AutoDock Vina to obtain binding modes and any recorded residue contacts for this pair.</p>
                </div>
              ) : interactions.length > 0 ? (
                <>
                  <ul className="dock-interactions">
                    {interactions.map((interaction) => (
                      <li key={`${interaction.residue}-${interaction.interactionType}-${interaction.distanceAngstrom ?? ""}`}>
                        <strong>{interaction.residue}</strong>
                        <span>{interaction.interactionType}</span>
                        <em>
                          {interaction.distanceAngstrom != null
                            ? `${formatNumber(interaction.distanceAngstrom)} Å`
                            : "—"}
                        </em>
                      </li>
                    ))}
                  </ul>
                  <p className="dock-viz-caption">
                    Interaction annotations stored with this Vina run. Not experimental binding evidence.
                  </p>
                </>
              ) : residueNotes ? (
                <>
                  <div className="dock-viz-residue-box">
                    <p className="dock-viz-kicker">Recorded residues</p>
                    <p className="dock-residues">{residueNotes}</p>
                  </div>
                  <p className="dock-viz-caption">Researcher-recorded interacting residues for this run.</p>
                </>
              ) : (
                <div className="dock-viz-empty" role="status">
                  <strong>No interaction annotations recorded</strong>
                  <p>
                    This AutoDock Vina run has no stored hydrogen-bond or hydrophobic contact list. Affinities and poses
                    come from Vina output; residue contacts are not invented.
                  </p>
                </div>
              )}
            </article>
          </div>
        </div>

        <div
          role="tabpanel"
          hidden={vizTab !== "3d"}
          className="dock-viz-panel"
          id="dock-viz-3d"
        >
          {vizTab === "3d" || mounted3d ? (
            poseLoading ? (
              <MolecularViewerLoading
                phase="loading"
                kind="pose"
                height={320}
                message="Loading docked pose…"
                detail="Fetching receptor structure and Vina pose coordinates."
              />
            ) : poseError && !poseModel ? (
              <MolecularViewerLoading
                phase="error"
                kind="pose"
                height={280}
                message={poseError}
                onRetry={() => {
                  if (baseRun?.id) poseCache.delete(baseRun.id)
                  setPoseModel(null)
                  setPoseError(null)
                  setPoseRetry((n) => n + 1)
                }}
              />
            ) : poseModel && (displayStructureId || pair.protein.pdbId) ? (
              <div hidden={vizTab !== "3d"}>
                <h3>3D docked pose & binding site</h3>
                <DockedPoseViewer
                  pdbId={displayStructureId.trim() || pair.protein.pdbId || ""}
                  pose={poseModel}
                  searchBox={activeRun?.searchBox}
                  chains={activeRun?.receptorChains ?? viewerReceptorChains(profile)}
                />
              </div>
            ) : isLats1 ? (
              <div hidden={vizTab !== "3d"}>
                <h3>3D protein receptor structure</h3>
                <DeferredProteinViewer pdbId="LATS1_AF" name={pair.protein.name} height={320} quiet />
              </div>
            ) : pair.protein.pdbId ? (
              <div hidden={vizTab !== "3d"}>
                <h3>3D protein receptor structure</h3>
                <DeferredProteinViewer
                  pdbId={pair.protein.pdbId}
                  name={pair.protein.name}
                  height={320}
                  quiet
                  chains={viewerReceptorChains(profile)}
                />
              </div>
            ) : (
              <MolecularViewerLoading
                phase="empty"
                kind="pose"
                height={240}
                message="No 3D structure available."
                detail="This docking pair has no receptor PDB or imported pose to display."
              />
            )
          ) : null}
        </div>
      </section>

      {/* Modes — expandable, loads with detail (no pose) */}
      <section className="phyto-block">
        <button
          type="button"
          className="dock-section-toggle"
          aria-expanded={showModes}
          onClick={() => setShowModes((v) => !v)}
        >
          <h3>AutoDock Vina docking modes</h3>
          <span>{showModes ? "Hide" : "Show"}</span>
        </button>
        {showModes ? (
          <>
            <p className="phyto-caption">
              AutoDock Vina simulated binding modes, calculated binding energies, and coordinates.
            </p>
            {activeRun ? (
              <>
                {detailLoading ? (
                  <p className="dock-note">Loading Vina mode table…</p>
                ) : realModes.length > 0 ? (
                  <div className="dock-table-wrap">
                    <table className="dock-table">
                      <thead>
                        <tr>
                          <th>Mode</th>
                          <th>Affinity</th>
                          <th>RMSD lower</th>
                          <th>RMSD upper</th>
                        </tr>
                      </thead>
                      <tbody>
                        {realModes.map((mode) => (
                          <tr key={mode.mode} data-best={mode.mode === 1 ? "true" : undefined}>
                            <td>Mode {mode.mode}</td>
                            <td>
                              <strong>{formatNumber(mode.affinityKcalMol)} kcal/mol</strong>
                            </td>
                            <td>{mode.rmsdLowerBound == null ? "—" : formatNumber(mode.rmsdLowerBound)}</td>
                            <td>{mode.rmsdUpperBound == null ? "—" : formatNumber(mode.rmsdUpperBound)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="dock-note">Mode details unavailable for this run.</p>
                )}
                <div className="phyto-adme" style={{ marginTop: "0.75rem" }}>
                  <span>Best Binding Affinity</span>
                  <strong data-mark="pass">{formatNumber(activeRun.bestBindingAffinityKcalMol)} kcal/mol</strong>
                </div>
              </>
            ) : line.status === "SKIPPED" ? (
              <p className="dock-note">Docking was skipped for this target in this study. {pair.skip?.reason}</p>
            ) : line.status === "UNAVAILABLE" ? (
              <div className="phyto-unavailable">
                <p>{dockingUnavailableText(pair.protein.name)}</p>
                <button type="button" className="phyto-retry" disabled={busy} onClick={onSkip}>
                  Skip for this study
                </button>
              </div>
            ) : (
              <div style={{ marginTop: "0.6rem" }}>
                <p className="dock-note">
                  Simulation has not run for this pair yet. Click &ldquo;Run Docking&rdquo; to simulate binding modes.
                </p>
                <button
                  type="button"
                  className="phyto-select"
                  data-on="true"
                  disabled={busy || line.running}
                  onClick={onRetry}
                  style={{ marginTop: "0.35rem" }}
                >
                  <Play size={13} aria-hidden />
                  Run Docking
                </button>
              </div>
            )}
          </>
        ) : (
          <p className="phyto-caption">
            {activeRun
              ? `Best affinity ${formatNumber(activeRun.bestBindingAffinityKcalMol)} kcal/mol · expand for mode table`
              : "Expand after a Vina run completes"}
          </p>
        )}
      </section>

      {pair.runs.length > 1 ? (
        <section className="phyto-block">
          <h3>Run history</h3>
          <div className="dock-filters" role="group" aria-label="Select docking run">
            {pair.runs.map((run) => (
              <button
                key={run.id}
                type="button"
                data-on={(selectedRunId ?? pair.run?.id) === run.id ? "true" : "false"}
                onClick={() => {
                  setSelectedRunId(run.id)
                  setPoseModel(null)
                  setMounted3d(false)
                  setVizTab("2d")
                }}
              >
                {formatNumber(run.bestBindingAffinityKcalMol)} kcal/mol
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <section className="phyto-block">
        <button
          type="button"
          className="dock-section-toggle"
          aria-expanded={showConfig}
          onClick={() => setShowConfig((v) => !v)}
        >
          <h3>Docking configuration & receptor properties</h3>
          <span>{showConfig ? "Hide" : "Show"}</span>
        </button>
        {showConfig ? (
          <>
            <p className="phyto-caption">Curated AutoDock Vina search box and structure metadata.</p>
            <dl className="phyto-props">
              <Prop label="Research target" value={system?.researchTarget ?? activeRun?.researchTarget ?? pair.protein.name} />
              <Prop
                label="Actual receptor"
                value={
                  profile?.actualDockingReceptor ??
                  activeRun?.actualDockingReceptor ??
                  profile?.dockingReceptor ??
                  pair.protein.name
                }
              />
              <Prop label="Structure source" value={isPredicted ? "Predicted structure" : "Experimental structure"} />
              <Prop
                label="Model / PDB ID"
                value={isPredicted ? `AlphaFold DB ${displayStructureId}` : `PDB ${displayStructureId}`}
              />
              <Prop label="Reference entity" value={profile?.referenceEntityLabel ?? activeRun?.referenceEntity ?? "—"} />
              <Prop
                label="Binding site"
                value={profile?.bindingSiteLabel ?? activeRun?.bindingSiteSource ?? "Curated verified pocket"}
              />
              <Prop label="Method" value="AutoDock Vina" />
              <Prop label="Vina version" value={activeRun?.vinaVersion ?? "AutoDock Vina 1.2.5"} />
              <Prop
                label="Grid center"
                value={
                  activeRun?.gridCenter
                    ? `(${activeRun.gridCenter.x.toFixed(1)}, ${activeRun.gridCenter.y.toFixed(1)}, ${activeRun.gridCenter.z.toFixed(1)}) Å`
                    : "Pre-configured pocket"
                }
              />
              <Prop
                label="Grid size"
                value={
                  activeRun?.gridSize
                    ? `(${activeRun.gridSize.x.toFixed(1)} × ${activeRun.gridSize.y.toFixed(1)} × ${activeRun.gridSize.z.toFixed(1)}) Å`
                    : "20 × 20 × 20 Å"
                }
              />
              <Prop label="Profile ID" value={profile?.id ?? activeRun?.dockingProfileId ?? "Verified profile"} />
              <Prop
                label="Completed at"
                value={
                  activeRun?.completedAt
                    ? new Date(activeRun.completedAt).toLocaleString()
                    : activeRun?.createdAt
                      ? new Date(activeRun.createdAt).toLocaleString()
                      : "—"
                }
              />
            </dl>
          </>
        ) : null}
      </section>

      <section className="phyto-block">
        <h3>Scientific source</h3>
        <div className="phyto-source-card">
          <p>{isPredicted ? "AlphaFold DB" : "RCSB PDB"}</p>
          <p>
            {isPredicted
              ? `Predicted model record · ${displayStructureId}`
              : `Experimental crystal structure · PDB ${displayStructureId}`}
          </p>
          <a
            href={
              isPredicted
                ? "https://alphafold.ebi.ac.uk/entry/AF-O95835-F1"
                : `https://www.rcsb.org/structure/${displayStructureId}`
            }
            target="_blank"
            rel="noreferrer"
          >
            View source
            <ExternalLink size={12} aria-hidden />
          </a>
        </div>
      </section>
    </article>
  )
})

function Prop({ label, value }: { label: string; value?: string | React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value ?? "—"}</dd>
    </div>
  )
}

function formatNumber(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : "—"
}

function isStagePassed(currentStage: string | null | undefined, stageName: string): boolean {
  if (!currentStage) return false
  const order = [
    "Preparing ligand",
    "Preparing receptor",
    "Generating PDBQT",
    "Running AutoDock Vina",
    "Processing results",
    "Completed",
  ]
  const currentIdx = order.indexOf(currentStage)
  const stageIdx = order.indexOf(stageName)
  return currentIdx >= 0 && stageIdx >= 0 && currentIdx > stageIdx
}

function activityLabel(job: DockingJobView): string {
  if (job.status === "waiting") return "Waiting in queue…"
  if (job.stage) return job.stage
  if (job.status === "preparing") return "Preparing…"
  if (job.status === "running") return "Running AutoDock Vina…"
  if (job.status === "failed") return job.error ?? "Failed"
  return "Working…"
}

function statusLine(
  pair: DockingPairDetailView,
  job?: DockingJobView,
): {
  status: DockingPairStatus
  text: string
  affinity?: number
  running: boolean
  failed: boolean
  unavailable: boolean
} {
  const report = dockingProfileReport(pair.protein)
  const status = dockingPairStatus({
    completed: Boolean(pair.run),
    skipped: Boolean(pair.skip) && !pair.run,
    profileReady: report.ready && pair.compound.pubchemCid != null,
    jobStatus: job?.status ?? null,
    jobStage: job?.stage ?? null,
  })
  const running = status === "RUNNING" || status === "QUEUED" || status === "PREPARING" || status === "PROCESSING"
  const failed = status === "FAILED"
  if (status === "COMPLETED" && pair.run) {
    return {
      status,
      text: "Completed",
      affinity: pair.run.bestBindingAffinityKcalMol,
      running: false,
      failed: false,
      unavailable: false,
    }
  }
  if (status === "UNAVAILABLE") {
    return {
      status,
      text:
        pair.compound.pubchemCid == null
          ? "Configuration unavailable"
          : dockingUnavailableText(pair.protein.name),
      running: false,
      failed: false,
      unavailable: pair.compound.pubchemCid != null,
    }
  }
  return {
    status,
    text: job?.error || dockingStatusLabel(status),
    running,
    failed,
    unavailable: false,
  }
}
