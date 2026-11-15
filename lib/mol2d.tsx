"use client"

/**
 * Lightweight PubChem 2D depictions — no 3Dmol / WebGL.
 * Prefer this module when only 2D is needed so the heavy mol3d chunk stays deferred.
 */

import { useEffect, useState } from "react"
import { MolecularViewerLoading } from "@/components/study/MolecularViewerLoading"
import { loadPubChemImageUrl, peekPubChemImageUrl } from "@/lib/scientific/pubchemClientCache"

function PubChemImage({ cid, height, name }: { cid: number; height: number; name: string }) {
  const [src, setSrc] = useState<string | null>(() => peekPubChemImageUrl(cid) ?? null)
  const [status, setStatus] = useState<"loading" | "ready" | "error">(() =>
    peekPubChemImageUrl(cid) ? "ready" : "loading",
  )
  const [retryKey, setRetryKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    const cached = peekPubChemImageUrl(cid)
    if (cached && retryKey === 0) {
      setSrc(cached)
      setStatus("ready")
      return
    }
    setSrc(null)
    setStatus("loading")
    loadPubChemImageUrl(cid)
      .then((url) => {
        if (cancelled) return
        setSrc(url)
        setStatus("ready")
      })
      .catch(() => {
        if (!cancelled) {
          setSrc(null)
          setStatus("error")
        }
      })
    return () => {
      cancelled = true
    }
  }, [cid, retryKey])

  return (
    <div
      className="w-full h-full flex items-center justify-center relative"
      style={{ background: "#f0faf7", minHeight: Math.min(height, 120) }}
    >
      {status === "loading" && (
        <MolecularViewerLoading phase="loading" kind="2d" fill compact message="Loading 2D structure…" />
      )}
      {status === "error" ? (
        <MolecularViewerLoading
          phase="error"
          kind="2d"
          fill
          compact
          message={`2D structure unavailable for ${name}.`}
          onRetry={() => setRetryKey((n) => n + 1)}
        />
      ) : src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={`${name} 2D structure`}
          width={height}
          height={height}
          style={{ maxHeight: height - 8, maxWidth: "90%", objectFit: "contain", display: "block" }}
          onLoad={() => setStatus("ready")}
        />
      ) : null}
    </div>
  )
}

export function CompoundStructure2D({
  cid,
  name,
  height = 160,
  className,
}: {
  cid: number
  name: string
  height?: number
  className?: string
}) {
  return (
    <div
      className={className}
      style={{
        height,
        overflow: "hidden",
        borderRadius: 8,
        border: "1px solid #e2e8f0",
        background: "#f0faf7",
        position: "relative",
      }}
    >
      <PubChemImage cid={cid} height={height} name={name} />
    </div>
  )
}

export { PubChemImage }
