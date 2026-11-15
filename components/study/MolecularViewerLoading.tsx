"use client"

import type { CSSProperties, ReactNode } from "react"

export type MolecularViewerPhase = "loading" | "preparing" | "error" | "empty"

export type MolecularViewerKind = "structure" | "protein" | "pose" | "2d" | "viewer"

const DEFAULT_MESSAGES: Record<MolecularViewerPhase, Partial<Record<MolecularViewerKind, string>>> = {
  loading: {
    structure: "Loading molecular structure…",
    protein: "Loading protein structure…",
    pose: "Loading docked pose…",
    "2d": "Loading 2D structure…",
    viewer: "Loading molecular viewer…",
  },
  preparing: {
    structure: "Preparing 3D visualization…",
    protein: "Preparing protein 3D…",
    pose: "Preparing docking visualization…",
    "2d": "Preparing 2D structure…",
    viewer: "Preparing molecular viewer…",
  },
  error: {
    structure: "Could not load this molecular structure.",
    protein: "Could not load this protein structure.",
    pose: "Could not load this docked pose.",
    "2d": "2D structure unavailable.",
    viewer: "Molecular viewer failed to load.",
  },
  empty: {
    structure: "No molecular structure available.",
    protein: "No protein structure available.",
    pose: "No docking pose available.",
    "2d": "No 2D structure available.",
    viewer: "No molecular visualization available.",
  },
}

function defaultMessage(phase: MolecularViewerPhase, kind: MolecularViewerKind): string {
  return DEFAULT_MESSAGES[phase][kind] ?? DEFAULT_MESSAGES[phase].viewer ?? "Loading…"
}

export interface MolecularViewerLoadingProps {
  phase: MolecularViewerPhase
  kind?: MolecularViewerKind
  message?: string
  detail?: string
  onRetry?: () => void
  /** Absolute fill of a relative parent (viewer body). */
  fill?: boolean
  /** Compact spinner for thumbnails / inline 2D. */
  compact?: boolean
  height?: number | string
  className?: string
  style?: CSSProperties
  children?: ReactNode
  /** Optional primary action besides Retry (e.g. Open now). */
  action?: ReactNode
}

/**
 * Shared HEPATOTEA molecular viewer status surface.
 * Use for loading / preparing / error / empty — never for fake structures.
 */
export function MolecularViewerLoading({
  phase,
  kind = "structure",
  message,
  detail,
  onRetry,
  fill = false,
  compact = false,
  height,
  className,
  style,
  children,
  action,
}: MolecularViewerLoadingProps) {
  const label = message ?? defaultMessage(phase, kind)
  const showSpinner = phase === "loading" || phase === "preparing"
  const classes = [
    "mol-viewer-loading",
    fill ? "mol-viewer-loading--fill" : null,
    compact ? "mol-viewer-loading--compact" : null,
    `mol-viewer-loading--${phase}`,
    className,
  ]
    .filter(Boolean)
    .join(" ")

  return (
    <div
      className={classes}
      style={{ height, ...style }}
      role={phase === "error" ? "alert" : "status"}
      aria-live={phase === "error" ? "assertive" : "polite"}
      aria-busy={showSpinner ? true : undefined}
    >
      {showSpinner ? (
        <span className="mol-viewer-loading__orbit" aria-hidden>
          <span className="mol-viewer-loading__ring" />
          <span className="mol-viewer-loading__dot mol-viewer-loading__dot--a" />
          <span className="mol-viewer-loading__dot mol-viewer-loading__dot--b" />
          <span className="mol-viewer-loading__dot mol-viewer-loading__dot--c" />
          <span className="mol-viewer-loading__core" />
        </span>
      ) : (
        <span className="mol-viewer-loading__mark" aria-hidden>
          {phase === "error" ? "!" : "◇"}
        </span>
      )}
      <div className="mol-viewer-loading__copy">
        <strong>{label}</strong>
        {detail ? <p>{detail}</p> : null}
        {children}
      </div>
      {(onRetry || action) && (
        <div className="mol-viewer-loading__actions">
          {onRetry ? (
            <button type="button" className="mol-viewer-loading__retry" onClick={onRetry}>
              Retry
            </button>
          ) : null}
          {action}
        </div>
      )}
    </div>
  )
}

/** Placeholder while the mol3d chunk is downloading (next/dynamic). */
export function MolecularViewerChunkLoading({
  height = 280,
  kind = "viewer",
}: {
  height?: number
  kind?: MolecularViewerKind
}) {
  return <MolecularViewerLoading phase="loading" kind={kind} height={height} />
}
