"use client"

import { useEffect, useState } from "react"
import type { PubChemCompound, RcsbStructure } from "@/lib/scientific/types"

const compounds = new Map<number, PubChemCompound>()
const structures = new Map<string, RcsbStructure>()
const compoundInflight = new Map<number, Promise<PubChemCompound>>()

type Status = "idle" | "loading" | "ready" | "error"

async function fetchPubChemCompound(cid: number): Promise<PubChemCompound> {
  const hit = compounds.get(cid)
  if (hit) return hit
  const pending = compoundInflight.get(cid)
  if (pending) return pending

  const request = fetch(`/api/scientific/pubchem/${cid}`)
    .then(async (response) => {
      if (!response.ok) throw new Error("unavailable")
      return response.json() as Promise<PubChemCompound>
    })
    .then((row) => {
      compounds.set(cid, row)
      compoundInflight.delete(cid)
      return row
    })
    .catch((error) => {
      compoundInflight.delete(cid)
      throw error
    })

  compoundInflight.set(cid, request)
  return request
}

/** Warm property cache for many CIDs without blocking UI (concurrency-limited). */
export function prefetchPubChemCompounds(cids: Array<number | undefined | null>): void {
  const pending = cids.filter(
    (cid): cid is number =>
      typeof cid === "number" && Number.isInteger(cid) && cid > 0 && !compounds.has(cid) && !compoundInflight.has(cid),
  )
  if (pending.length === 0) return

  const queue = [...new Set(pending)]
  const workers = Math.min(3, queue.length)
  for (let i = 0; i < workers; i += 1) {
    void (async () => {
      while (queue.length > 0) {
        const cid = queue.shift()
        if (cid == null) return
        try {
          await fetchPubChemCompound(cid)
        } catch {
          /* prefetch failures are non-fatal */
        }
      }
    })()
  }
}

export function peekPubChemCompound(cid: number | undefined): PubChemCompound | undefined {
  if (cid == null) return undefined
  return compounds.get(cid)
}

export function usePubChemCompound(cid: number | undefined) {
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<Status>("idle")
  const [data, setData] = useState<PubChemCompound | undefined>()

  useEffect(() => {
    if (cid == null) {
      setStatus("idle")
      setData(undefined)
      return
    }
    const cached = compounds.get(cid)
    if (cached) {
      setData(cached)
      setStatus("ready")
      return
    }
    let cancel = false
    setStatus("loading")
    setData(undefined)
    fetchPubChemCompound(cid)
      .then((row) => {
        if (cancel) return
        setData(row)
        setStatus("ready")
      })
      .catch(() => {
        if (!cancel) setStatus("error")
      })
    return () => {
      cancel = true
    }
  }, [cid, attempt])

  return {
    status,
    data,
    retry: () => {
      if (cid != null) compounds.delete(cid)
      setAttempt((value) => value + 1)
    },
  }
}

export function useRcsbStructure(pdbId: string | undefined) {
  const id = pdbId?.trim().toUpperCase() || undefined
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<Status>("idle")
  const [data, setData] = useState<RcsbStructure | undefined>()

  useEffect(() => {
    if (!id) {
      setStatus("idle")
      setData(undefined)
      return
    }
    const cached = structures.get(id)
    if (cached) {
      setData(cached)
      setStatus("ready")
      return
    }
    let cancel = false
    setStatus("loading")
    setData(undefined)
    fetch(`/api/scientific/rcsb/${id}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("unavailable")
        return response.json() as Promise<RcsbStructure>
      })
      .then((row) => {
        if (cancel) return
        structures.set(id, row)
        setData(row)
        setStatus("ready")
      })
      .catch(() => {
        if (!cancel) setStatus("error")
      })
    return () => {
      cancel = true
    }
  }, [id, attempt])

  return {
    status,
    data,
    retry: () => {
      if (id) structures.delete(id)
      setAttempt((value) => value + 1)
    },
  }
}

export function usePubChemCompounds(cids: Array<number | undefined>) {
  const unique = [...new Set(cids.filter((cid): cid is number => typeof cid === "number" && Number.isInteger(cid) && cid > 0))]
  const key = unique.join(",")
  const [attempt, setAttempt] = useState(0)
  const [entries, setEntries] = useState<Record<number, { status: Status; data?: PubChemCompound }>>({})

  useEffect(() => {
    const ids = key ? key.split(",").map(Number) : []
    let cancel = false
    setEntries((current) => {
      const next = { ...current }
      for (const cid of ids) {
        const cached = compounds.get(cid)
        next[cid] = cached ? { status: "ready", data: cached } : { status: "loading" }
      }
      return next
    })
    for (const cid of ids) {
      if (compounds.has(cid)) continue
      fetchPubChemCompound(cid)
        .then((row) => {
          if (cancel) return
          setEntries((current) => ({ ...current, [cid]: { status: "ready", data: row } }))
        })
        .catch(() => {
          if (!cancel) setEntries((current) => ({ ...current, [cid]: { status: "error" } }))
        })
    }
    return () => {
      cancel = true
    }
  }, [key, attempt])

  return {
    status(cid: number | undefined): Status {
      if (cid == null) return "idle"
      if (entries[cid]?.status) return entries[cid].status
      if (compounds.has(cid)) return "ready"
      if (compoundInflight.has(cid)) return "loading"
      return "idle"
    },
    data(cid: number | undefined): PubChemCompound | undefined {
      if (cid == null) return undefined
      return entries[cid]?.data ?? compounds.get(cid)
    },
    retry(cid?: number) {
      if (cid != null) compounds.delete(cid)
      else for (const id of unique) compounds.delete(id)
      setAttempt((value) => value + 1)
    },
  }
}
