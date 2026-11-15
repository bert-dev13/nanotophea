/**
 * Lightweight evidence stamp for AI interpretation cache invalidation.
 * Uses MySQL aggregates only — does not rebuild the full study context or call PubChem.
 */
import { queryOne } from "@/lib/db/mysql"

function cell(value: unknown): string {
  if (value == null) return "0"
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

export async function computeInterpretationEvidenceStamp(studyId: string): Promise<string> {
  const [study, labs, preds, docks, admet, compounds, proteins, references] = await Promise.all([
    queryOne<any>(`SELECT updated_at, laboratory_sections, laboratory_omissions FROM studies WHERE id = ?`, [studyId]),
    queryOne<any>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM laboratory_datasets WHERE study_id = ?`, [studyId]),
    queryOne<any>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM biological_predictions WHERE study_id = ?`, [studyId]),
    queryOne<any>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM docking_runs WHERE study_id = ?`, [studyId]),
    queryOne<any>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM admet_runs WHERE study_id = ?`, [studyId]),
    queryOne<any>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM phytochemicals WHERE study_id = ?`, [studyId]),
    queryOne<any>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM target_proteins WHERE study_id = ?`, [studyId]),
    queryOne<any>(`SELECT COUNT(*) AS c, MAX(updated_at) AS m FROM \`references\` WHERE study_id = ?`, [studyId]),
  ])

  return [
    "interp-stamp-v1",
    `study:${cell(study?.updated_at)}`,
    `sections:${cell(study?.laboratory_sections)}`,
    `omissions:${cell(study?.laboratory_omissions)}`,
    `lab:${cell(labs?.c)}:${cell(labs?.m)}`,
    `pred:${cell(preds?.c)}:${cell(preds?.m)}`,
    `dock:${cell(docks?.c)}:${cell(docks?.m)}`,
    `admet:${cell(admet?.c)}:${cell(admet?.m)}`,
    `cmp:${cell(compounds?.c)}:${cell(compounds?.m)}`,
    `prot:${cell(proteins?.c)}:${cell(proteins?.m)}`,
    `ref:${cell(references?.c)}:${cell(references?.m)}`,
  ].join("|")
}
