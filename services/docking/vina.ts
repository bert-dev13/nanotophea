import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import type { ApprovedDockingConfiguration } from "@/lib/domain/models"
import { fetchLigandStructure, StructureError } from "@/services/docking/ligand-preparation"
import { fetchReceptorStructure, receptorChainPdb, type ReceptorRestore } from "@/services/docking/receptor-preparation"
import { parseVinaOutput } from "@/services/docking/parser"
import { dockingProcessEnv, getDockingPython } from "@/services/docking/engine"
import { type DockingStage } from "@/services/docking/types"
import { resolveDockingConcurrency } from "@/services/docking/concurrency"
import {
  copyPrepIntoWork,
  isValidLigandPdbqt,
  isValidReceptorPdbqt,
  ligandPrepCacheKey,
  readPrepCache,
  receptorPrepCacheKey,
  sharedLigandFetch,
  sharedLigandPrep,
  sharedReceptorFetch,
  sharedReceptorPrep,
  writePrepCache,
} from "@/services/docking/prepCache"

export interface VinaExecution {
  vinaVersion?: string
  ligandTool: string
  receptorTool: string
  log: string
  poses: string
  configText: string
  ligandSdf: string
  ligandPdbqt: string
  receptorPdb: string
  receptorPdbqt: string
  ligandSource: string
  receptorSource: string
  timings?: {
    ligandFetchMs: number
    receptorFetchMs: number
    ligandPrepMs: number
    receptorPrepMs: number
    vinaMs: number
    parseMs: number
    totalMs: number
    ligandTorsdof?: number
    ligandCacheHit: boolean
    receptorCacheHit: boolean
  }
}

export async function executeVina(input: {
  cid: number | undefined
  pdbId: string | undefined
  receptorChains: string[]
  receptorRestore?: ReceptorRestore
  residueRange?: [number, number]
  configuration: ApprovedDockingConfiguration
  onStage?: (stage: DockingStage) => Promise<void> | void
}): Promise<VinaExecution> {
  const { cpuPerJob } = resolveDockingConcurrency()
  const t0 = Date.now()
  let ligandFetchMs = 0
  let receptorFetchMs = 0
  let ligandPrepMs = 0
  let receptorPrepMs = 0
  let ligandCacheHit = false
  let receptorCacheHit = false

  await input.onStage?.("Preparing ligand")
  const ligandKey = input.cid != null ? ligandPrepCacheKey(input.cid) : null
  let cachedLigand = ligandKey ? readPrepCache("ligand", ligandKey) : null
  const tLigandFetch = Date.now()
  const ligand =
    cachedLigand?.pdbqt && cachedLigand.sdfOrPdb && isValidLigandPdbqt(cachedLigand.pdbqt)
      ? { sdf: cachedLigand.sdfOrPdb, source: `cached ligand PDBQT (CID ${input.cid})` }
      : input.cid == null
        ? await fetchLigandStructure(input.cid)
        : await sharedLigandFetch(input.cid, () => fetchLigandStructure(input.cid))
  ligandFetchMs = Date.now() - tLigandFetch
  if (cachedLigand?.pdbqt && isValidLigandPdbqt(cachedLigand.pdbqt)) {
    ligandCacheHit = true
  }

  // Prepare ligand PDBQT once and publish to cache before any Vina run starts.
  if (ligandKey && (!cachedLigand?.pdbqt || !isValidLigandPdbqt(cachedLigand.pdbqt))) {
    const tPrep = Date.now()
    cachedLigand = await sharedLigandPrep(ligandKey, async () => {
      const again = readPrepCache("ligand", ligandKey)
      if (again?.pdbqt && isValidLigandPdbqt(again.pdbqt)) return again
      const prepared = await runPrepWorker({
        mode: "prep_ligand",
        ligandSdf: ligand.sdf,
        timeoutSeconds: Number(process.env.DOCKING_TIMEOUT_SECONDS || 900),
      })
      if (!isValidLigandPdbqt(prepared.ligandPdbqt)) {
        throw new Error("ligand preparation failure")
      }
      writePrepCache("ligand", ligandKey, { sdfOrPdb: ligand.sdf, pdbqt: prepared.ligandPdbqt })
      console.info(
        `[docking] [TIMING] ligandPrep cid=${input.cid} ms=${Date.now() - tPrep} tool=${prepared.ligandTool}`,
      )
      return { sdfOrPdb: ligand.sdf, pdbqt: prepared.ligandPdbqt }
    })
    ligandPrepMs = Date.now() - tPrep
  }

  await input.onStage?.("Preparing receptor")
  const receptorKey = input.pdbId
    ? receptorPrepCacheKey(input.pdbId, input.receptorChains, {
        residueRange: input.residueRange,
        restoreResidue: input.receptorRestore?.residue,
        restoreAs: input.receptorRestore?.as,
        restoreAtomNames: input.receptorRestore?.atomNames,
      })
    : null
  let cachedReceptor = receptorKey ? readPrepCache("receptor", receptorKey) : null

  let receptorPdb: string
  let receptorSource: string
  const tRecFetch = Date.now()
  if (cachedReceptor?.pdbqt && cachedReceptor.sdfOrPdb && isValidReceptorPdbqt(cachedReceptor.pdbqt)) {
    receptorPdb = cachedReceptor.sdfOrPdb
    receptorSource = `cached receptor PDBQT (${input.pdbId})`
    receptorCacheHit = true
  } else {
    const receptor = await sharedReceptorFetch(
      receptorKey ?? String(input.pdbId),
      () => fetchReceptorStructure(input.pdbId),
    )
    const filtered = receptorChainPdb(receptor.pdb, input.receptorChains, input.receptorRestore, input.residueRange)
    if (!filtered) {
      console.error("[docking] receptor preparation produced no ATOM records", input.pdbId, input.receptorChains)
      throw new Error("invalid PDB")
    }
    receptorPdb = filtered
    receptorSource = receptor.source
  }
  receptorFetchMs = Date.now() - tRecFetch

  if (receptorKey && (!cachedReceptor?.pdbqt || !isValidReceptorPdbqt(cachedReceptor.pdbqt))) {
    const tPrep = Date.now()
    cachedReceptor = await sharedReceptorPrep(receptorKey, async () => {
      const again = readPrepCache("receptor", receptorKey)
      if (again?.pdbqt && isValidReceptorPdbqt(again.pdbqt)) return again
      const prepared = await runPrepWorker({
        mode: "prep_receptor",
        receptorPdb,
        timeoutSeconds: Number(process.env.DOCKING_TIMEOUT_SECONDS || 900),
      })
      if (!isValidReceptorPdbqt(prepared.receptorPdbqt)) {
        throw new Error("receptor preparation failure")
      }
      writePrepCache("receptor", receptorKey, { sdfOrPdb: receptorPdb, pdbqt: prepared.receptorPdbqt })
      console.info(
        `[docking] [TIMING] receptorPrep pdb=${input.pdbId} ms=${Date.now() - tPrep} tool=${prepared.receptorTool}`,
      )
      return { sdfOrPdb: receptorPdb, pdbqt: prepared.receptorPdbqt }
    })
    receptorPrepMs = Date.now() - tPrep
  }

  const work = mkdtempSync(join(tmpdir(), "nanotophea-dock-"))
  const stopWatch = watchStage(work, input.onStage)
  try {
    copyPrepIntoWork(
      work,
      { sdf: ligand.sdf, pdbqt: cachedLigand?.pdbqt },
      { pdb: receptorPdb, pdbqt: cachedReceptor?.pdbqt },
    )
    if (cachedLigand?.pdbqt && cachedReceptor?.pdbqt) {
      console.info(
        `[docking] Using cached ligand/receptor PDBQT preparations (ligandHit=${ligandCacheHit} receptorHit=${receptorCacheHit})`,
      )
    } else if (cachedLigand?.pdbqt || cachedReceptor?.pdbqt) {
      console.info(
        `[docking] Partial prep cache — ligand=${Boolean(cachedLigand?.pdbqt)} receptor=${Boolean(cachedReceptor?.pdbqt)}`,
      )
    }
    writeFileSync(
      join(work, "job.json"),
      JSON.stringify({
        mode: "dock",
        configuration: input.configuration,
        timeoutSeconds: Number(process.env.DOCKING_TIMEOUT_SECONDS || 900),
        cpu: cpuPerJob,
      }),
      "utf8",
    )
    const worker = join(process.cwd(), "services", "docking", "worker.py")
    const python = pythonInvocation(worker, work)
    const tVina = Date.now()
    const outcome = await runProcess(python.command, python.args, Number(process.env.DOCKING_TIMEOUT_SECONDS || 900) * 1000)
    const vinaMs = Date.now() - tVina
    const resultPath = join(work, "result.json")
    const result = readJson(resultPath)
    if (!result?.ok) {
      const technical = typeof result?.error === "string" ? result.error : "Vina execution failure"
      console.error("[docking]", technical, result?.detail || outcome.stderr || outcome.stdout)
      throw new Error(technical)
    }
    if (outcome.code !== 0 && !result.ok) {
      throw new Error("Vina execution failure")
    }
    const log = readOptional(join(work, "vina.log"))
    const poses = readOptional(join(work, "poses.pdbqt"))
    const ligandPdbqt = readOptional(join(work, "ligand.pdbqt"))
    const receptorPdbqt = readOptional(join(work, "receptor.pdbqt"))
    // Refresh cache from successful dock artifacts (idempotent).
    if (ligandKey && isValidLigandPdbqt(ligandPdbqt)) {
      writePrepCache("ligand", ligandKey, { sdfOrPdb: ligand.sdf, pdbqt: ligandPdbqt })
    }
    if (receptorKey && isValidReceptorPdbqt(receptorPdbqt)) {
      writePrepCache("receptor", receptorKey, { sdfOrPdb: receptorPdb, pdbqt: receptorPdbqt })
    }
    const tParse = Date.now()
    const parsed = parseVinaOutput(`${log}\n${poses}`)
    if (!parsed.ok) throw new Error("parsing failure")
    const parseMs = Date.now() - tParse
    const totalMs = Date.now() - t0
    const ligandTorsdof = typeof result.ligandTorsdof === "number" ? result.ligandTorsdof : undefined
    console.info(
      `[docking] [TIMING] dock cid=${input.cid ?? "n/a"} pdb=${input.pdbId ?? "n/a"} ` +
        `ligandFetch=${ligandFetchMs}ms receptorFetch=${receptorFetchMs}ms ` +
        `ligandPrep=${ligandPrepMs}ms receptorPrep=${receptorPrepMs}ms ` +
        `vina=${vinaMs}ms parse=${parseMs}ms total=${totalMs}ms ` +
        `torsdof=${ligandTorsdof ?? "?"} exh=${input.configuration.exhaustiveness} ` +
        `ligandCache=${ligandCacheHit} receptorCache=${receptorCacheHit} ` +
        `box=${input.configuration.sizeX.toFixed(1)}x${input.configuration.sizeY.toFixed(1)}x${input.configuration.sizeZ.toFixed(1)}`,
    )
    return {
      ...(typeof result.vinaVersion === "string" && result.vinaVersion ? { vinaVersion: result.vinaVersion } : {}),
      ligandTool: String(result.ligandTool ?? "ligand preparation"),
      receptorTool: String(result.receptorTool ?? "receptor preparation"),
      log,
      poses,
      configText: readOptional(join(work, "vina.txt")),
      ligandSdf: ligand.sdf,
      ligandPdbqt,
      receptorPdb: receptorPdb,
      receptorPdbqt,
      ligandSource: ligand.source,
      receptorSource,
      timings: {
        ligandFetchMs,
        receptorFetchMs,
        ligandPrepMs,
        receptorPrepMs,
        vinaMs,
        parseMs,
        totalMs,
        ...(ligandTorsdof != null ? { ligandTorsdof } : {}),
        ligandCacheHit,
        receptorCacheHit,
      },
    }
  } catch (error) {
    if (error instanceof StructureError) throw error
    const message = error instanceof Error ? error.message : "Vina execution failure"
    if (message === "timeout" || /timed out/i.test(message)) throw new Error("timeout")
    if (
      message === "Docking engine unavailable" ||
      message === "ligand preparation failure" ||
      message === "receptor preparation failure" ||
      message === "parsing failure" ||
      message === "invalid PDB"
    ) {
      throw new Error(message)
    }
    throw new Error(message === "Vina execution failure" ? message : "Vina execution failure")
  } finally {
    stopWatch()
    rmSync(work, { recursive: true, force: true })
  }
}

async function runPrepWorker(input: {
  mode: "prep_ligand" | "prep_receptor"
  ligandSdf?: string
  receptorPdb?: string
  timeoutSeconds: number
}): Promise<{ ligandPdbqt: string; receptorPdbqt: string; ligandTool: string; receptorTool: string }> {
  const work = mkdtempSync(join(tmpdir(), "nanotophea-prep-"))
  try {
    if (input.ligandSdf) writeFileSync(join(work, "ligand.sdf"), input.ligandSdf, "utf8")
    if (input.receptorPdb) writeFileSync(join(work, "receptor.pdb"), input.receptorPdb, "utf8")
    writeFileSync(
      join(work, "job.json"),
      JSON.stringify({
        mode: input.mode,
        timeoutSeconds: input.timeoutSeconds,
        // Dummy configuration — prep modes ignore the search box.
        configuration: {
          centerX: 0,
          centerY: 0,
          centerZ: 0,
          sizeX: 20,
          sizeY: 20,
          sizeZ: 20,
          exhaustiveness: 8,
          numModes: 9,
          energyRange: 3,
        },
      }),
      "utf8",
    )
    const worker = join(process.cwd(), "services", "docking", "worker.py")
    const python = pythonInvocation(worker, work)
    const outcome = await runProcess(python.command, python.args, input.timeoutSeconds * 1000)
    const result = readJson(join(work, "result.json"))
    if (!result?.ok) {
      const technical = typeof result?.error === "string" ? result.error : "preparation failure"
      console.error("[docking] prep worker failed", technical, result?.detail || outcome.stderr || outcome.stdout)
      throw new Error(input.mode === "prep_ligand" ? "ligand preparation failure" : "receptor preparation failure")
    }
    return {
      ligandPdbqt: readOptional(join(work, "ligand.pdbqt")),
      receptorPdbqt: readOptional(join(work, "receptor.pdbqt")),
      ligandTool: String(result.ligandTool ?? "ligand preparation"),
      receptorTool: String(result.receptorTool ?? "receptor preparation"),
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function watchStage(work: string, onStage?: (stage: DockingStage) => Promise<void> | void): () => void {
  let last = ""
  let busy = false
  const timer = setInterval(() => {
    if (busy || !onStage) return
    const stage = readOptional(join(work, "stage.txt")).trim()
    if (!stage || stage === last) return
    if (
      stage !== "Preparing ligand" &&
      stage !== "Preparing receptor" &&
      stage !== "Generating PDBQT" &&
      stage !== "Running AutoDock Vina" &&
      stage !== "Processing results" &&
      stage !== "Completed"
    ) {
      return
    }
    last = stage
    busy = true
    Promise.resolve(onStage(stage as DockingStage))
      .catch(() => {
        /* stage persistence failures are non-fatal to Vina */
      })
      .finally(() => {
        busy = false
      })
  }, 500)
  return () => clearInterval(timer)
}

function pythonInvocation(worker: string, workdir: string): { command: string; args: string[] } {
  const python = getDockingPython()
  if (python) return { command: python, args: [worker, workdir] }
  return { command: "py", args: ["-3", worker, workdir] }
}

function runProcess(command: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, env: dockingProcessEnv() })
    let stdout = ""
    let stderr = ""
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout = `${stdout}${chunk}`.slice(-12000)
    })
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr = `${stderr}${chunk}`.slice(-12000)
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error("timeout"))
    }, timeoutMs + 5_000)
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

function readOptional(path: string): string {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return ""
  }
}

function readJson(path: string): {
  ok?: boolean
  error?: string
  detail?: string
  vinaVersion?: string
  ligandTool?: string
  receptorTool?: string
  ligandTorsdof?: number
  timings?: Record<string, number>
} | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as {
      ok?: boolean
      error?: string
      detail?: string
      vinaVersion?: string
      ligandTool?: string
      receptorTool?: string
      ligandTorsdof?: number
    }
  } catch {
    return null
  }
}

export function newJobId(): string {
  return randomUUID()
}
