/**
 * Cancer vs. Normal Cell Line Comparison & Selectivity Index (SI) calculation.
 *
 * Scientific guardrails:
 * - Never substitutes cancer-cell predictions or measurements for normal-cell models.
 * - Excludes SYNTHETIC (demo/test) laboratory datasets from experimental evidence and SI.
 * - Calculates Selectivity Index strictly as:
 *     SI = IC50 (normal cells) / IC50 (cancer cells)
 *   ONLY when both a normal cell line and a cancer cell line have valid, positive,
 *   EXPERIMENTAL IC50 values for the same assay/endpoint with compatible units.
 * - Never fabricates IC50 values or calculates SI from computational predictions or docking.
 */

import type { CellLineRecord, LabDataset, PredictionRun } from "@/lib/domain/models"
import { deriveMttObservations, summarizeObservations } from "@/lib/lab/derivedAssays"

export const INSUFFICIENT_SELECTIVITY_MESSAGE =
  "Insufficient experimental data for selectivity assessment."

export type CellularEndpointId = "mtt" | "ldh" | "ros" | "bax" | "hippo_yap"

export const CELLULAR_ENDPOINTS: Array<{ id: CellularEndpointId; label: string }> = [
  { id: "mtt", label: "MTT" },
  { id: "ldh", label: "LDH" },
  { id: "ros", label: "ROS" },
  { id: "bax", label: "BAX" },
  { id: "hippo_yap", label: "Hippo–YAP" },
]

export interface ConcentrationResponsePoint {
  concentration: number
  unit: string
  value: number
  valueUnit: string
  parameter: string
  sd?: number | null
}

export interface CellLinePredictionSummary {
  runId: string
  endpoint: CellularEndpointId
  cellLineId: string
  cellLineName: string
  cellLineType: "cancer" | "normal" | "other"
  evidenceClass: "PREDICTED" | "SIMULATION"
  methodName: string
  points: ConcentrationResponsePoint[]
  summaryText: string
}

export interface CellLineExperimentalSummary {
  datasetId: string
  endpoint: CellularEndpointId
  cellLineId: string
  cellLineName: string
  cellLineType: "cancer" | "normal" | "other"
  datePerformed: string
  ic50Value: number | null
  ic50Unit: string | null
  ic50Method: string | null
  points: ConcentrationResponsePoint[]
  summaryText: string
}

export interface SelectivityIndexAssessment {
  endpoint: CellularEndpointId
  endpointLabel: string
  cancerCellLineName: string
  normalCellLineName: string
  status: "calculated" | "insufficient"
  selectivityIndex: number | null
  normalIc50: number | null
  cancerIc50: number | null
  unit: string | null
  message: string
}

export interface ConcentrationDifferenceRow {
  endpoint: CellularEndpointId
  endpointLabel: string
  concentration: number
  concentrationUnit: string
  cancerCellLineName: string
  normalCellLineName: string
  cancerValue: number
  normalValue: number
  difference: number
  valueUnit: string
  parameter: string
}

export interface CancerVsNormalComparison {
  cancerCellLines: CellLineRecord[]
  normalCellLines: CellLineRecord[]
  hasCancerModel: boolean
  hasNormalModel: boolean
  hasBothModels: boolean
  predictionsByModel: {
    cancer: CellLinePredictionSummary[]
    normal: CellLinePredictionSummary[]
  }
  experimentalByModel: {
    cancer: CellLineExperimentalSummary[]
    normal: CellLineExperimentalSummary[]
  }
  concentrationDifferences: ConcentrationDifferenceRow[]
  selectivityAssessments: SelectivityIndexAssessment[]
  overallSelectivityMessage: string
  missingNotes: string[]
}

const DOSE_MAP: Record<string, number> = {
  T3: 50,
  T4: 100,
  T5: 250,
  T6: 500,
}

export function normalizeUnit(unit: string | null | undefined): string {
  if (!unit) return ""
  const trimmed = unit.trim()
  if (/^(ug\/ml|µg\/ml|μg\/ml|ug_per_ml)$/i.test(trimmed)) return "µg/mL"
  if (/^(um|µm|μm)$/i.test(trimmed)) return "µM"
  if (/^(mg\/ml)$/i.test(trimmed)) return "mg/mL"
  if (/^(ng\/ml)$/i.test(trimmed)) return "ng/mL"
  return trimmed
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function parseNumericConcentration(raw: string | undefined | null): { value: number; unit: string } | null {
  if (!raw) return null
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(µg\/mL|ug\/mL|μg\/mL|µM|uM|μM|mg\/mL|ng\/mL)?$/i)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  return { value, unit: normalizeUnit(match[2] ?? "") }
}

function resolveDatasetCellLine(
  dataset: LabDataset,
  cellLines: CellLineRecord[],
): CellLineRecord | null {
  if (dataset.cellLineId) {
    const byId = cellLines.find((c) => c.id === dataset.cellLineId)
    if (byId) return byId
  }
  if (dataset.cellLineName) {
    const byName = cellLines.find((c) => c.name.toLowerCase() === dataset.cellLineName?.toLowerCase())
    if (byName) return byName
  }
  // Legacy datasets without cellLineId/cellLineName are only attributed to a cancer cell line if one exists and no normal line was present
  if (!dataset.cellLineId && !dataset.cellLineName && cellLines.length === 1) {
    return cellLines[0] ?? null
  }
  return null
}

function extractExperimentalPoints(
  endpoint: CellularEndpointId,
  dataset: LabDataset,
): ConcentrationResponsePoint[] {
  const points: ConcentrationResponsePoint[] = []

  // 1. Treatment summaries (standard LDH T3-T6)
  if (Array.isArray(dataset.treatmentSummaries) && dataset.treatmentSummaries.length > 0) {
    const preferredMetric = endpoint === "ldh" ? "percentCytotoxicity" : undefined
    for (const summary of dataset.treatmentSummaries) {
      const dose = DOSE_MAP[summary.treatmentCode]
      if (dose == null || summary.mean == null || !Number.isFinite(summary.mean)) continue
      if (preferredMetric && summary.metric !== preferredMetric) continue
      points.push({
        concentration: dose,
        unit: normalizeUnit(dataset.concentrationUnit ?? "µg/mL"),
        value: round(summary.mean, 2),
        valueUnit: summary.metric === "percentCytotoxicity" || /percent/i.test(summary.metric) ? "%" : "",
        parameter: summary.metric === "percentCytotoxicity" ? "% cytotoxicity" : summary.metric,
        sd: summary.sd ?? null,
      })
    }
  }

  // 2. Flexible observations (MTT, ROS, BAX, Hippo-YAP)
  if (points.length === 0 && Array.isArray(dataset.observations) && dataset.observations.length > 0) {
    const derived =
      endpoint === "mtt"
        ? deriveMttObservations(dataset.observations)
        : summarizeObservations(dataset.observations)

    for (const row of derived) {
      const conc = parseNumericConcentration(row.concentration)
      if (!conc) continue
      const unit = conc.unit || normalizeUnit(row.unit) || "µg/mL"
      if (endpoint === "mtt" && row.viabilityPercent != null && Number.isFinite(row.viabilityPercent)) {
        points.push({
          concentration: conc.value,
          unit,
          value: round(row.viabilityPercent, 2),
          valueUnit: "%",
          parameter: "Cell viability",
          sd: null,
        })
      } else if (row.mean != null && Number.isFinite(row.mean)) {
        points.push({
          concentration: conc.value,
          unit,
          value: round(row.mean, 2),
          valueUnit: row.unit && !/ug|µg|µM|uM|mg\/mL/i.test(row.unit) ? row.unit : "",
          parameter: row.parameter?.trim() || "Response",
          sd: row.sd ?? null,
        })
      }
    }
  }

  return points.sort((a, b) => a.concentration - b.concentration)
}

function extractPredictionPoints(run: PredictionRun): ConcentrationResponsePoint[] {
  if (!Array.isArray(run.resultPoints)) return []
  return run.resultPoints
    .filter((pt) => pt.concentration != null && Number.isFinite(pt.concentration) && Number.isFinite(pt.value))
    .map((pt) => ({
      concentration: pt.concentration as number,
      unit: normalizeUnit(pt.concentrationUnit ?? run.concentrationUnitLabel ?? run.concentrationUnit),
      value: round(pt.value, 2),
      valueUnit: pt.valueUnit || "%",
      parameter: pt.metric || "Predicted response",
    }))
    .sort((a, b) => a.concentration - b.concentration)
}

function summarizePoints(points: ConcentrationResponsePoint[], ic50Value?: number | null, ic50Unit?: string | null): string {
  const parts: string[] = []
  if (ic50Value != null && Number.isFinite(ic50Value)) {
    parts.push(`IC50 ${round(ic50Value, 2)}${ic50Unit ? ` ${ic50Unit}` : ""}`)
  }
  if (points.length === 1) {
    const p = points[0]!
    parts.push(`${p.value}${p.valueUnit ? ` ${p.valueUnit}` : ""} at ${p.concentration} ${p.unit}`)
  } else if (points.length >= 2) {
    const first = points[0]!
    const last = points[points.length - 1]!
    parts.push(
      `${first.value}–${last.value}${first.valueUnit ? ` ${first.valueUnit}` : ""} (${first.concentration}–${last.concentration} ${first.unit})`,
    )
  }
  return parts.length > 0 ? parts.join(" · ") : "Recorded"
}

/**
 * Pure calculation of Selectivity Index (SI = IC50_normal / IC50_cancer).
 * Returns null and an explanation when conditions are not strictly met.
 */
export function calculateSelectivityIndex(input: {
  normalIc50: number | null | undefined
  normalUnit: string | null | undefined
  cancerIc50: number | null | undefined
  cancerUnit: string | null | undefined
}): { status: "calculated" | "insufficient"; selectivityIndex: number | null; unit: string | null; message: string } {
  const nVal = input.normalIc50
  const cVal = input.cancerIc50
  if (nVal == null || cVal == null || !Number.isFinite(nVal) || !Number.isFinite(cVal) || nVal <= 0 || cVal <= 0) {
    return {
      status: "insufficient",
      selectivityIndex: null,
      unit: null,
      message: INSUFFICIENT_SELECTIVITY_MESSAGE,
    }
  }
  const nUnit = normalizeUnit(input.normalUnit)
  const cUnit = normalizeUnit(input.cancerUnit)
  if (!nUnit || !cUnit || nUnit !== cUnit) {
    return {
      status: "insufficient",
      selectivityIndex: null,
      unit: null,
      message: `${INSUFFICIENT_SELECTIVITY_MESSAGE} (IC50 units must match: ${nUnit || "missing"} vs. ${cUnit || "missing"}).`,
    }
  }
  const si = round(nVal / cVal, 2)
  return {
    status: "calculated",
    selectivityIndex: si,
    unit: nUnit,
    message: `SI = ${si} (IC50 normal ${round(nVal, 2)} ${nUnit} / IC50 cancer ${round(cVal, 2)} ${cUnit})`,
  }
}

export function buildCancerVsNormalComparison(input: {
  cellLines: CellLineRecord[]
  predictions: PredictionRun[]
  datasets: LabDataset[]
}): CancerVsNormalComparison {
  const cancerCellLines = input.cellLines.filter((c) => c.lineType === "cancer")
  const normalCellLines = input.cellLines.filter((c) => c.lineType === "normal")
  const hasCancerModel = cancerCellLines.length > 0
  const hasNormalModel = normalCellLines.length > 0
  const hasBothModels = hasCancerModel && hasNormalModel

  const cellularEndpointSet = new Set<string>(CELLULAR_ENDPOINTS.map((e) => e.id))

  // 1. Group computational predictions by cell line (strictly by cellLineId; never substitute)
  const cancerPredictions: CellLinePredictionSummary[] = []
  const normalPredictions: CellLinePredictionSummary[] = []

  const sortedPredictions = [...input.predictions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const seenPredKey = new Set<string>()

  for (const run of sortedPredictions) {
    const endpoint = (run.endpoint ?? run.module) as CellularEndpointId
    if (!cellularEndpointSet.has(endpoint) || !run.cellLineId) continue
    const cellLine = input.cellLines.find((c) => c.id === run.cellLineId)
    if (!cellLine) continue
    const dedupeKey = `${endpoint}:${cellLine.id}:${run.compoundId ?? ""}`
    if (seenPredKey.has(dedupeKey)) continue
    seenPredKey.add(dedupeKey)

    const points = extractPredictionPoints(run)
    const summary: CellLinePredictionSummary = {
      runId: run.id,
      endpoint,
      cellLineId: cellLine.id,
      cellLineName: cellLine.name,
      cellLineType: cellLine.lineType,
      evidenceClass: run.provenance.evidenceClass === "PREDICTED" ? "PREDICTED" : "SIMULATION",
      methodName: run.methodName,
      points,
      summaryText: summarizePoints(points),
    }
    if (cellLine.lineType === "cancer") cancerPredictions.push(summary)
    else if (cellLine.lineType === "normal") normalPredictions.push(summary)
  }

  // 2. Group genuine EXPERIMENTAL laboratory datasets by cell line (exclude SYNTHETIC!)
  const cancerExperimental: CellLineExperimentalSummary[] = []
  const normalExperimental: CellLineExperimentalSummary[] = []

  const genuineDatasets = [...input.datasets]
    .filter((d) => d.provenance.evidenceClass === "EXPERIMENTAL")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  const seenLabKey = new Set<string>()

  for (const ds of genuineDatasets) {
    const endpoint = ds.assayType as CellularEndpointId
    if (!cellularEndpointSet.has(endpoint)) continue
    const cellLine = resolveDatasetCellLine(ds, input.cellLines)
    if (!cellLine) continue
    const dedupeKey = `${endpoint}:${cellLine.id}`
    if (seenLabKey.has(dedupeKey)) continue
    seenLabKey.add(dedupeKey)

    const points = extractExperimentalPoints(endpoint, ds)
    const ic50Value = ds.ic50?.value != null && Number.isFinite(ds.ic50.value) ? ds.ic50.value : null
    const ic50Unit = ds.ic50?.unit ? normalizeUnit(ds.ic50.unit) : null
    const summary: CellLineExperimentalSummary = {
      datasetId: ds.id,
      endpoint,
      cellLineId: cellLine.id,
      cellLineName: cellLine.name,
      cellLineType: cellLine.lineType,
      datePerformed: ds.datePerformed,
      ic50Value,
      ic50Unit,
      ic50Method: ds.ic50?.method ?? null,
      points,
      summaryText: summarizePoints(points, ic50Value, ic50Unit),
    }
    if (cellLine.lineType === "cancer") cancerExperimental.push(summary)
    else if (cellLine.lineType === "normal") normalExperimental.push(summary)
  }

  // 3. Concentration-dependent differences where compatible experimental points exist for both
  const concentrationDifferences: ConcentrationDifferenceRow[] = []
  for (const ep of CELLULAR_ENDPOINTS) {
    const cList = cancerExperimental.filter((r) => r.endpoint === ep.id)
    const nList = normalExperimental.filter((r) => r.endpoint === ep.id)
    for (const cRow of cList) {
      for (const nRow of nList) {
        for (const cPt of cRow.points) {
          const nPt = nRow.points.find(
            (pt) => pt.concentration === cPt.concentration && pt.unit === cPt.unit && pt.valueUnit === cPt.valueUnit,
          )
          if (!nPt) continue
          concentrationDifferences.push({
            endpoint: ep.id,
            endpointLabel: ep.label,
            concentration: cPt.concentration,
            concentrationUnit: cPt.unit,
            cancerCellLineName: cRow.cellLineName,
            normalCellLineName: nRow.cellLineName,
            cancerValue: cPt.value,
            normalValue: nPt.value,
            difference: round(cPt.value - nPt.value, 2),
            valueUnit: cPt.valueUnit,
            parameter: cPt.parameter,
          })
        }
      }
    }
  }

  // 4. Selectivity Index (SI = IC50_normal / IC50_cancer) strictly from paired EXPERIMENTAL IC50s
  const selectivityAssessments: SelectivityIndexAssessment[] = []
  for (const ep of CELLULAR_ENDPOINTS) {
    const cList = cancerExperimental.filter((r) => r.endpoint === ep.id)
    const nList = normalExperimental.filter((r) => r.endpoint === ep.id)
    if (cList.length === 0 && nList.length === 0) continue

    if (cList.length > 0 && nList.length > 0) {
      for (const cRow of cList) {
        for (const nRow of nList) {
          const calc = calculateSelectivityIndex({
            normalIc50: nRow.ic50Value,
            normalUnit: nRow.ic50Unit,
            cancerIc50: cRow.ic50Value,
            cancerUnit: cRow.ic50Unit,
          })
          selectivityAssessments.push({
            endpoint: ep.id,
            endpointLabel: ep.label,
            cancerCellLineName: cRow.cellLineName,
            normalCellLineName: nRow.cellLineName,
            status: calc.status,
            selectivityIndex: calc.selectivityIndex,
            normalIc50: nRow.ic50Value,
            cancerIc50: cRow.ic50Value,
            unit: calc.unit,
            message: calc.message,
          })
        }
      }
    }
  }

  const calculatedSi = selectivityAssessments.filter((a) => a.status === "calculated")
  const overallSelectivityMessage =
    calculatedSi.length > 0
      ? calculatedSi.map((a) => `${a.endpointLabel} (${a.normalCellLineName} vs. ${a.cancerCellLineName}): ${a.message}`).join("; ")
      : INSUFFICIENT_SELECTIVITY_MESSAGE

  const missingNotes: string[] = []
  if (!hasCancerModel) missingNotes.push("No cancer cell line is currently selected in Research Setup.")
  if (!hasNormalModel) {
    missingNotes.push("No normal liver cell line (e.g. THLE-2 or MIHA) is currently selected in Research Setup.")
  }
  if (hasBothModels && cancerExperimental.length === 0) {
    missingNotes.push("No experimental laboratory measurements are recorded for the selected cancer cell model.")
  }
  if (hasBothModels && normalExperimental.length === 0) {
    missingNotes.push("No experimental laboratory measurements are recorded for the selected normal liver cell model.")
  }
  if (hasBothModels && calculatedSi.length === 0) {
    missingNotes.push(INSUFFICIENT_SELECTIVITY_MESSAGE)
  }

  return {
    cancerCellLines,
    normalCellLines,
    hasCancerModel,
    hasNormalModel,
    hasBothModels,
    predictionsByModel: {
      cancer: cancerPredictions,
      normal: normalPredictions,
    },
    experimentalByModel: {
      cancer: cancerExperimental,
      normal: normalExperimental,
    },
    concentrationDifferences,
    selectivityAssessments,
    overallSelectivityMessage,
    missingNotes,
  }
}
