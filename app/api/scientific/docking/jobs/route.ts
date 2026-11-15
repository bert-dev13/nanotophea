import { isCompleteDockingProfile, profileSpecForProtein } from "@/lib/docking/profiles"
import { NextResponse } from "next/server"
import { getSessionUserFromRequest } from "@/lib/auth/session"
import { query } from "@/lib/db/mysql"
import { DockingRejected, enqueueDocking, listDockingJobs } from "@/services/docking/jobs"

export async function GET(request: Request) {
  const actor = await actorId(request)
  if (!actor) return NextResponse.json({ error: "Sign in to use docking." }, { status: 401 })
  const studyId = new URL(request.url).searchParams.get("studyId")?.trim()
  if (!studyId) return NextResponse.json({ error: "Study is required." }, { status: 400 })
  const jobs = await listDockingJobs(studyId)
  return NextResponse.json({ jobs })
}

export async function POST(request: Request) {
  const actor = await actorId(request)
  if (!actor) return NextResponse.json({ error: "Sign in to use docking." }, { status: 401 })
  const body = (await request.json().catch(() => null)) as {
    studyId?: string
    compoundId?: string
    proteinId?: string
    scope?: string
    force?: boolean
  } | null
  if (!body?.studyId) return NextResponse.json({ error: "Study is required." }, { status: 400 })
  try {
    const pairs = body.scope === "unfinished"
      ? await unfinishedPairs(body.studyId)
      : body.compoundId && body.proteinId
        ? [{ compoundId: body.compoundId, proteinId: body.proteinId }]
        : []
    if (!pairs.length) return NextResponse.json({ error: "No docking pair was selected." }, { status: 400 })
    const rejected: string[] = []
    const settled = await Promise.all(
      pairs.map(async (pair) => {
        try {
          return await enqueueDocking({
            studyId: body.studyId!,
            actorId: actor,
            force: Boolean(body.force),
            ...pair,
          })
        } catch (error) {
          if (error instanceof DockingRejected) {
            rejected.push(error.message)
            return null
          }
          throw error
        }
      }),
    )
    const jobs = settled.filter((job): job is NonNullable<typeof job> => job != null)
    if (!jobs.length && rejected.length) {
      return NextResponse.json({ error: rejected[0], jobs: [] }, { status: 409 })
    }
    return NextResponse.json({ jobs, rejected })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Vina execution failure"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

async function actorId(request: Request): Promise<string | null> {
  const user = await getSessionUserFromRequest(request)
  return user?.id ?? null
}

async function unfinishedPairs(studyId: string): Promise<Array<{ compoundId: string; proteinId: string }>> {
  const [compounds, proteins, runs, skipped] = await Promise.all([
    query<any>("SELECT id FROM phytochemicals WHERE study_id = ?", [studyId]),
    query<any>("SELECT id, pdb_id, uniprot_ids FROM target_proteins WHERE study_id = ?", [studyId]),
    query<any>(
      `SELECT compound_id, protein_id, best_binding_affinity_kcal_mol,
              COALESCE(JSON_LENGTH(modes), 0) AS modes_count
       FROM docking_runs WHERE study_id = ?`,
      [studyId],
    ),
    query<any>(`SELECT compound_id, protein_id FROM docking_pairs WHERE study_id = ? AND status = 'SKIPPED'`, [studyId]),
  ])
  const done = new Set(
    [
      ...runs
        .filter(
          (r) =>
            Number(r.modes_count) > 0 && Number.isFinite(Number(r.best_binding_affinity_kcal_mol)),
        )
        .map((r) => `${r.compound_id}__${r.protein_id}`),
      ...skipped.map((r) => `${r.compound_id}__${r.protein_id}`),
    ],
  )
  const pairs: Array<{ compoundId: string; proteinId: string }> = []
  for (const compound of compounds) {
    for (const protein of proteins) {
      if (done.has(`${compound.id}__${protein.id}`)) continue
      const uniprotIds = typeof protein.uniprot_ids === "string" ? JSON.parse(protein.uniprot_ids) : (protein.uniprot_ids || [])
      const spec = profileSpecForProtein({
        pdbId: typeof protein.pdb_id === "string" ? protein.pdb_id : undefined,
        uniprotIds: Array.isArray(uniprotIds)
          ? uniprotIds.filter((id: unknown): id is string => typeof id === "string")
          : [],
      })
      if (!spec || !isCompleteDockingProfile(spec)) continue
      pairs.push({ compoundId: compound.id, proteinId: protein.id })
    }
  }
  return pairs
}
