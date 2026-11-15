"use client"

import dynamic from "next/dynamic"
import { useEffect, useRef, useState } from "react"
import {
  MolecularViewerChunkLoading,
  MolecularViewerLoading,
} from "@/components/study/MolecularViewerLoading"
import { useVisibilityOnce } from "@/lib/hooks/useVisibilityOnce"
import { prefetchPdbText } from "@/lib/scientific/pdbClientCache"

const CompoundViewer3D = dynamic(
  () => import("@/lib/mol3d").then((m) => m.CompoundViewer3D),
  {
    ssr: false,
    loading: () => <MolecularViewerChunkLoading height={220} kind="structure" />,
  },
)

const ProteinViewer3D = dynamic(
  () => import("@/lib/mol3d").then((m) => m.ProteinViewer3D),
  {
    ssr: false,
    loading: () => <MolecularViewerChunkLoading height={280} kind="protein" />,
  },
)

/** Delay before auto-starting ligand 3D after the section is visible (ms). */
const AUTO_LIGAND_3D_DELAY_MS = 900

/**
 * Ligand molecular structure — visibility-aware.
 * Single viewer with built-in 2D/3D toggle (no duplicate 2D block).
 * 3Dmol/WebGL starts after a short idle delay so it does not block the page.
 */
export function DeferredCompoundViewer({
  cid,
  name,
  height = 300,
  quiet = true,
}: {
  cid: number
  name: string
  height?: number
  quiet?: boolean
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const active = useVisibilityOnce(rootRef)
  const [load3d, setLoad3d] = useState(false)

  useEffect(() => {
    if (!active) {
      setLoad3d(false)
      return
    }
    let cancelled = false
    const start = () => {
      if (!cancelled) setLoad3d(true)
    }
    const ric = typeof window !== "undefined" ? window.requestIdleCallback : undefined
    let idleId: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    if (typeof ric === "function") {
      idleId = ric(start, { timeout: AUTO_LIGAND_3D_DELAY_MS })
    } else {
      timer = setTimeout(start, AUTO_LIGAND_3D_DELAY_MS)
    }
    return () => {
      cancelled = true
      if (idleId != null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId)
      }
      if (timer) clearTimeout(timer)
    }
  }, [active, cid])

  return (
    <div ref={rootRef} className="molecular-structure-auto">
      {!active ? (
        <MolecularViewerLoading
          phase="loading"
          kind="structure"
          height={height}
          message="Loading molecular structure…"
          detail={`2D / 3D viewer for CID ${cid} starts when this section is on screen.`}
        />
      ) : load3d ? (
        <CompoundViewer3D key={cid} cid={cid} name={name} height={height} quiet={quiet} />
      ) : (
        <MolecularViewerLoading
          phase="preparing"
          kind="structure"
          height={Math.min(height, 160)}
          message="Preparing 3D visualization…"
          detail="Page stays interactive while the viewer is scheduled."
          action={
            <button type="button" className="phyto-select" data-on="false" onClick={() => setLoad3d(true)}>
              Open now
            </button>
          }
        />
      )}
    </div>
  )
}

/**
 * Protein 3D — visibility-aware with short idle gate so list interaction stays responsive.
 * Keeps one ProteinViewer3D instance alive across pdbId/chain changes.
 */
export function DeferredProteinViewer({
  pdbId,
  name,
  height = 300,
  quiet = true,
  chains,
}: {
  pdbId: string
  name: string
  height?: number
  quiet?: boolean
  chains?: string[]
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const active = useVisibilityOnce(rootRef, { activateImmediately: false, rootMargin: "240px 0px" })
  const [load3d, setLoad3d] = useState(false)
  const chainKey = (chains ?? []).join(",")

  useEffect(() => {
    prefetchPdbText(pdbId, chains)
  }, [pdbId, chainKey, chains])

  useEffect(() => {
    if (!active) {
      setLoad3d(false)
      return
    }
    let cancelled = false
    const start = () => {
      if (!cancelled) setLoad3d(true)
    }
    const ric = typeof window !== "undefined" ? window.requestIdleCallback : undefined
    let idleId: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    if (typeof ric === "function") {
      idleId = ric(start, { timeout: 700 })
    } else {
      timer = setTimeout(start, 400)
    }
    return () => {
      cancelled = true
      if (idleId != null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId)
      }
      if (timer) clearTimeout(timer)
    }
  }, [active, pdbId, chainKey])

  if (!active) {
    return (
      <div ref={rootRef}>
        <MolecularViewerLoading
          phase="loading"
          kind="protein"
          height={height}
          message="Loading protein structure…"
          detail={`3D viewer for ${pdbId} starts when this section is visible.`}
        />
      </div>
    )
  }

  if (!load3d) {
    return (
      <div ref={rootRef}>
        <MolecularViewerLoading
          phase="preparing"
          kind="protein"
          height={Math.min(height, 160)}
          message="Preparing 3D visualization…"
          detail={`PDB ${pdbId} — open the interactive viewer.`}
          action={
            <button type="button" className="phyto-select" data-on="false" onClick={() => setLoad3d(true)}>
              Open now
            </button>
          }
        />
      </div>
    )
  }

  return (
    <div ref={rootRef}>
      {/* Stable instance — pdbId/chains changes update the model in place */}
      <ProteinViewer3D pdbId={pdbId} name={name} height={height} quiet={quiet} chains={chains} highlightChain={chains?.[0]} />
    </div>
  )
}
