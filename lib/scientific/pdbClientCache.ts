/**
 * Browser-side cache for PDB / AlphaFold coordinate text.
 * Avoids re-downloading and re-parsing when switching proteins / docking pairs.
 */

import { filterPdbChains } from "@/lib/scientific/pdbChainFilter"

const PDB_CACHE = new Map<string, string>()
const PDB_INFLIGHT = new Map<string, Promise<string>>()

const FETCH_TIMEOUT_MS = 45_000
const MAX_CACHE_ENTRIES = 48

function normalizeId(pdbId: string): string {
  return pdbId.trim()
}

function cacheKey(pdbId: string, chains?: string[] | null): string {
  const id = normalizeId(pdbId)
  const chainKey = (chains ?? []).map((c) => c.trim()).filter(Boolean).sort().join(",")
  return chainKey ? `${id}|${chainKey}` : id
}

async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await fetch(url, { signal: controller.signal, cache: "force-cache" })
  } finally {
    clearTimeout(timer)
  }
}

function remember(key: string, text: string) {
  if (PDB_CACHE.size >= MAX_CACHE_ENTRIES && !PDB_CACHE.has(key)) {
    const oldest = PDB_CACHE.keys().next().value
    if (oldest) PDB_CACHE.delete(oldest)
  }
  PDB_CACHE.set(key, text)
}

/** Returns cached PDB text or fetches from the structure API (optional chain subset). */
export function loadPdbText(pdbId: string, chains?: string[] | null): Promise<string> {
  const id = normalizeId(pdbId)
  if (!id) return Promise.reject(new Error("Invalid PDB id"))
  const key = cacheKey(id, chains)

  const hit = PDB_CACHE.get(key)
  if (hit) return Promise.resolve(hit)

  const pending = PDB_INFLIGHT.get(key)
  if (pending) return pending

  const request = (async () => {
    const params = new URLSearchParams()
    for (const chain of chains ?? []) {
      if (chain.trim()) params.append("chain", chain.trim())
    }
    const qs = params.toString()
    const response = await fetchWithTimeout(
      `/api/scientific/rcsb/${encodeURIComponent(id)}/structure${qs ? `?${qs}` : ""}`,
      FETCH_TIMEOUT_MS,
    )
    if (!response.ok) throw new Error(`Structure unavailable (${response.status})`)
    let text = await response.text()
    if (!text.includes("ATOM") && !text.includes("HETATM")) {
      throw new Error("Structure unavailable")
    }
    // Client-side filter as a safety net if the API ignored chain params.
    if ((chains ?? []).some((c) => c.trim())) {
      text = filterPdbChains(text, chains)
    }
    remember(key, text)
    return text
  })()
    .catch((error) => {
      PDB_INFLIGHT.delete(key)
      throw error
    })
    .then((text) => {
      PDB_INFLIGHT.delete(key)
      return text
    })

  PDB_INFLIGHT.set(key, request)
  return request
}

export function peekPdbText(pdbId: string, chains?: string[] | null): string | undefined {
  return PDB_CACHE.get(cacheKey(pdbId, chains))
}

/** Warm the cache without blocking UI (hover / prefetch). */
export function prefetchPdbText(pdbId: string | undefined | null, chains?: string[] | null): void {
  if (!pdbId) return
  void loadPdbText(pdbId, chains).catch(() => {
    /* prefetch failures are non-fatal */
  })
}

export function clearPdbClientCache(): void {
  PDB_CACHE.clear()
  PDB_INFLIGHT.clear()
}
