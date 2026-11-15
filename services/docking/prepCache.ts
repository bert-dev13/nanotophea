import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

function cacheRoot(): string {
  const configured = process.env.DOCKING_PREP_CACHE_DIR?.trim() || process.env.DOCKING_ARTIFACT_DIR?.trim()
  if (configured) return resolve(configured, "_prep_cache")
  return resolve(tmpdir(), "nanotophea-docking-prep-cache")
}

function hashKey(parts: string[]): string {
  return createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 24)
}

export function ligandPrepCacheKey(cid: number): string {
  return hashKey(["ligand", "v2", String(cid)])
}

/** Key by identity + prep options — not full PDB text — so cache hits skip RCSB downloads. */
export function receptorPrepCacheKey(
  pdbId: string,
  chains: string[],
  options?: {
    residueRange?: [number, number]
    restoreResidue?: string
    restoreAs?: string
    restoreAtomNames?: string[]
  },
): string {
  return hashKey([
    "receptor",
    "v2",
    pdbId.toUpperCase(),
    [...chains].map((c) => c.trim()).filter(Boolean).sort().join(","),
    options?.residueRange ? `${options.residueRange[0]}-${options.residueRange[1]}` : "",
    options?.restoreResidue ?? "",
    options?.restoreAs ?? "",
    (options?.restoreAtomNames ?? []).map((n) => n.toUpperCase()).sort().join(","),
  ])
}

type PrepEntry = { sdfOrPdb?: string; pdbqt?: string }

const memoryCache = new Map<string, PrepEntry>()

function memKey(kind: "ligand" | "receptor", key: string): string {
  return `${kind}:${key}`
}

/** Reject corrupt/empty cached PDBQT before reuse. */
export function isValidLigandPdbqt(text: string | undefined | null): boolean {
  if (!text || text.length < 40) return false
  return /TORSDOF|ROOT/i.test(text)
}

export function isValidReceptorPdbqt(text: string | undefined | null): boolean {
  if (!text || text.length < 80) return false
  return /ATOM|HETATM/i.test(text)
}

export function readPrepCache(kind: "ligand" | "receptor", key: string): PrepEntry | null {
  const hit = memoryCache.get(memKey(kind, key))
  if (hit?.pdbqt) {
    const ok = kind === "ligand" ? isValidLigandPdbqt(hit.pdbqt) : isValidReceptorPdbqt(hit.pdbqt)
    if (ok) return hit
    memoryCache.delete(memKey(kind, key))
  }

  const dir = join(cacheRoot(), kind, key)
  const pdbqt = join(dir, kind === "ligand" ? "ligand.pdbqt" : "receptor.pdbqt")
  if (!existsSync(pdbqt)) return null
  const source = join(dir, kind === "ligand" ? "ligand.sdf" : "receptor.pdb")
  const pdbqtText = readFileSync(pdbqt, "utf8")
  const ok = kind === "ligand" ? isValidLigandPdbqt(pdbqtText) : isValidReceptorPdbqt(pdbqtText)
  if (!ok) return null
  const entry: PrepEntry = {
    pdbqt: pdbqtText,
    sdfOrPdb: existsSync(source) ? readFileSync(source, "utf8") : undefined,
  }
  memoryCache.set(memKey(kind, key), entry)
  return entry
}

export function writePrepCache(
  kind: "ligand" | "receptor",
  key: string,
  files: { sdfOrPdb: string; pdbqt: string },
): void {
  const dir = join(cacheRoot(), kind, key)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, kind === "ligand" ? "ligand.sdf" : "receptor.pdb"), files.sdfOrPdb, "utf8")
  writeFileSync(join(dir, kind === "ligand" ? "ligand.pdbqt" : "receptor.pdbqt"), files.pdbqt, "utf8")
  memoryCache.set(memKey(kind, key), { sdfOrPdb: files.sdfOrPdb, pdbqt: files.pdbqt })
}

export function copyPrepIntoWork(
  workDir: string,
  ligand?: { sdf: string; pdbqt?: string },
  receptor?: { pdb: string; pdbqt?: string },
): void {
  if (ligand) {
    writeFileSync(join(workDir, "ligand.sdf"), ligand.sdf, "utf8")
    if (ligand.pdbqt) writeFileSync(join(workDir, "ligand.pdbqt"), ligand.pdbqt, "utf8")
  }
  if (receptor) {
    writeFileSync(join(workDir, "receptor.pdb"), receptor.pdb, "utf8")
    if (receptor.pdbqt) writeFileSync(join(workDir, "receptor.pdbqt"), receptor.pdbqt, "utf8")
  }
}

export function copyFileIfPresent(from: string, to: string): boolean {
  if (!existsSync(from)) return false
  copyFileSync(from, to)
  return true
}

/** In-flight structure fetches so parallel jobs for the same CID/PDB share one download. */
const ligandFetchLocks = new Map<number, Promise<{ sdf: string; source: string }>>()
const receptorFetchLocks = new Map<string, Promise<{ pdb: string; source: string }>>()
/** In-flight PDBQT preparation — one Meeko/Open Babel run per ligand/receptor key. */
const ligandPrepLocks = new Map<string, Promise<PrepEntry>>()
const receptorPrepLocks = new Map<string, Promise<PrepEntry>>()

export function sharedLigandFetch(
  cid: number,
  fetcher: () => Promise<{ sdf: string; source: string }>,
): Promise<{ sdf: string; source: string }> {
  const existing = ligandFetchLocks.get(cid)
  if (existing) return existing
  const pending = fetcher().finally(() => {
    ligandFetchLocks.delete(cid)
  })
  ligandFetchLocks.set(cid, pending)
  return pending
}

export function sharedReceptorFetch(
  key: string,
  fetcher: () => Promise<{ pdb: string; source: string }>,
): Promise<{ pdb: string; source: string }> {
  const existing = receptorFetchLocks.get(key)
  if (existing) return existing
  const pending = fetcher().finally(() => {
    receptorFetchLocks.delete(key)
  })
  receptorFetchLocks.set(key, pending)
  return pending
}

export function sharedLigandPrep(key: string, preparer: () => Promise<PrepEntry>): Promise<PrepEntry> {
  const existing = ligandPrepLocks.get(key)
  if (existing) return existing
  const pending = preparer().finally(() => {
    ligandPrepLocks.delete(key)
  })
  ligandPrepLocks.set(key, pending)
  return pending
}

export function sharedReceptorPrep(key: string, preparer: () => Promise<PrepEntry>): Promise<PrepEntry> {
  const existing = receptorPrepLocks.get(key)
  if (existing) return existing
  const pending = preparer().finally(() => {
    receptorPrepLocks.delete(key)
  })
  receptorPrepLocks.set(key, pending)
  return pending
}
