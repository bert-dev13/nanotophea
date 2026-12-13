import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { CATALOG_CELL_LINES } from "@/lib/catalog/reusableResearchCatalog"
import {
  buildCancerVsNormalComparison,
  calculateSelectivityIndex,
  INSUFFICIENT_SELECTIVITY_MESSAGE,
} from "@/lib/comparison/cancerVsNormal"
import { runMatchesSubject, subjectsForModule } from "@/lib/predictions/modules"
import { postScientificPredictions } from "@/lib/predictions/predictionsRoute"
import type { CellLineRecord, LabDataset, PredictionRun } from "@/lib/domain/models"

function makeCellLine(overrides: Partial<CellLineRecord> & { id: string; name: string; lineType: "cancer" | "normal" | "other" }): CellLineRecord {
  return {
    studyId: "study-1",
    referenceIds: [],
    isPrimaryExperimental: false,
    provenance: { evidenceClass: "REFERENCE", source: "Catalog" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    createdBy: "user-1",
    updatedBy: "user-1",
    ...overrides,
  }
}

function makeLabDataset(overrides: Partial<LabDataset> & { id: string; assayType: LabDataset["assayType"] }): LabDataset {
  return {
    studyId: "study-1",
    assay: overrides.assayType,
    datasetName: `${overrides.assayType.toUpperCase()} dataset`,
    laboratoryName: "Test Lab",
    datePerformed: "2026-05-01",
    protocolReference: "Standard assay",
    outsourcedLab: false,
    treatmentSummaries: [],
    observations: [],
    status: "final",
    provenance: { evidenceClass: "EXPERIMENTAL" },
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-05-01T00:00:00Z",
    createdBy: "user-1",
    updatedBy: "user-1",
    ...overrides,
  }
}

function makePredictionRun(overrides: Partial<PredictionRun> & { id: string; endpoint: PredictionRun["endpoint"] }): PredictionRun {
  return {
    studyId: "study-1",
    module: overrides.endpoint,
    runName: `${overrides.endpoint} run`,
    methodName: "HEPATOTEA exploratory",
    methodType: "exploratory_math",
    source: "exploratory",
    referenceIds: [],
    concentrationUnit: "ug_per_mL",
    dateGenerated: "2026-05-01T00:00:00Z",
    resultPoints: [
      { concentration: 50, concentrationUnit: "ug_per_mL", value: 82, valueUnit: "%", metric: "viability" },
      { concentration: 250, concentrationUnit: "ug_per_mL", value: 45, valueUnit: "%", metric: "viability" },
    ],
    status: "final",
    provenance: { evidenceClass: "SIMULATION" },
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-05-01T00:00:00Z",
    createdBy: "user-1",
    updatedBy: "user-1",
    ...overrides,
  }
}

describe("Normal liver cell lines catalog", () => {
  it("includes HepG2 (cancer) along with THLE-2 and MIHA (normal) with verified provenance", () => {
    const hepg2 = CATALOG_CELL_LINES.find((c) => c.name === "HepG2")
    const thle2 = CATALOG_CELL_LINES.find((c) => c.name === "THLE-2")
    const miha = CATALOG_CELL_LINES.find((c) => c.name === "MIHA")

    assert.ok(hepg2)
    assert.equal(hepg2.lineType, "cancer")
    assert.equal(hepg2.organism, "Homo sapiens")
    assert.ok(hepg2.source)

    assert.ok(thle2)
    assert.equal(thle2.lineType, "normal")
    assert.equal(thle2.organism, "Homo sapiens")
    assert.match(thle2.source ?? "", /ATCC CRL-2706|CVCL_3803/)

    assert.ok(miha)
    assert.equal(miha.lineType, "normal")
    assert.equal(miha.organism, "Homo sapiens")
    assert.match(miha.source ?? "", /CVCL_SA11|Brown et al/)
  })
})

describe("Multi-cell-line Biological Predictions", () => {
  it("generates separate prediction subjects per cell line and never matches HepG2 runs to THLE-2", () => {
    const compounds = [{ id: "c-quercetin", name: "Quercetin" }]
    const cellLines = [
      { id: "cl-hepg2", name: "HepG2", lineType: "cancer" as const },
      { id: "cl-thle2", name: "THLE-2", lineType: "normal" as const },
    ]
    const subjects = subjectsForModule("mtt", compounds, [], cellLines)
    assert.equal(subjects.length, 2)

    const hepg2Subject = subjects.find((s) => s.cellLineId === "cl-hepg2")!
    const thle2Subject = subjects.find((s) => s.cellLineId === "cl-thle2")!
    assert.equal(hepg2Subject.cellLineType, "cancer")
    assert.equal(thle2Subject.cellLineType, "normal")

    const hepg2Run = makePredictionRun({
      id: "pred-1",
      endpoint: "mtt",
      compoundId: "c-quercetin",
      cellLineId: "cl-hepg2",
    })
    assert.equal(runMatchesSubject(hepg2Run, hepg2Subject), true)
    assert.equal(runMatchesSubject(hepg2Run, thle2Subject), false)
  })

  it("rejects API prediction requests when cellLineId does not belong to studyId", async () => {
    const req = new Request("http://localhost/api/scientific/predictions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "mtt",
        mode: "exploratory_simulation",
        acknowledgeExploratory: true,
        studyId: "study-1",
        features: {
          studyId: "study-1",
          phytochemicalId: "c-quercetin",
          phytochemicalName: "Quercetin",
          cellLineId: "cl-foreign",
          cellLineName: "THLE-2",
          targetProteinIds: [],
          docking: [],
          admeDescriptors: {},
        },
      }),
    })
    const res = await postScientificPredictions(req, {
      getSessionUser: async () => ({ id: "user-1" }),
      loadStudyAccess: async () => ({ ownerId: "user-1", memberIds: [] }),
      verifyCellLineBelongsToStudy: async () => false,
    })
    assert.equal(res.status, 400)
    const body = (await res.json()) as { error?: string }
    assert.match(body.error ?? "", /cell line does not belong/i)
  })
})

describe("Selectivity Index (SI) calculation", () => {
  it("calculates SI = IC50 (normal) / IC50 (cancer) when valid compatible experimental IC50s exist", () => {
    const res = calculateSelectivityIndex({
      normalIc50: 420,
      normalUnit: "ug/mL",
      cancerIc50: 105,
      cancerUnit: "µg/mL",
    })
    assert.equal(res.status, "calculated")
    assert.equal(res.selectivityIndex, 4)
    assert.equal(res.unit, "µg/mL")
  })

  it("returns insufficient message when IC50 units do not match", () => {
    const res = calculateSelectivityIndex({
      normalIc50: 420,
      normalUnit: "µM",
      cancerIc50: 105,
      cancerUnit: "µg/mL",
    })
    assert.equal(res.status, "insufficient")
    assert.equal(res.selectivityIndex, null)
    assert.ok(res.message.includes(INSUFFICIENT_SELECTIVITY_MESSAGE))
  })

  it("returns insufficient message when either IC50 is missing or non-positive", () => {
    const missing = calculateSelectivityIndex({
      normalIc50: null,
      normalUnit: "µg/mL",
      cancerIc50: 105,
      cancerUnit: "µg/mL",
    })
    assert.equal(missing.status, "insufficient")
    assert.equal(missing.message, INSUFFICIENT_SELECTIVITY_MESSAGE)

    const zero = calculateSelectivityIndex({
      normalIc50: 200,
      normalUnit: "µg/mL",
      cancerIc50: 0,
      cancerUnit: "µg/mL",
    })
    assert.equal(zero.status, "insufficient")
    assert.equal(zero.selectivityIndex, null)
  })
})

describe("Cancer vs. Normal Cell Comparison", () => {
  const hepg2 = makeCellLine({ id: "cl-hepg2", name: "HepG2", lineType: "cancer" })
  const thle2 = makeCellLine({ id: "cl-thle2", name: "THLE-2", lineType: "normal" })

  it("compares experimental LDH and MTT datasets separately without mixing cell lines and calculates SI", () => {
    const cancerLdh = makeLabDataset({
      id: "ds-hepg2-ldh",
      assayType: "ldh",
      cellLineId: "cl-hepg2",
      cellLineName: "HepG2",
      concentrationUnit: "ug_per_mL",
      ic50: { value: 120, unit: "µg/mL", method: "4PL", dataClass: "DERIVED_FROM_EXPERIMENTAL" },
      treatmentSummaries: [
        { treatmentCode: "T3", metric: "percentCytotoxicity", n: 3, mean: 22.5, sd: 1.2, dataClass: "DERIVED_FROM_EXPERIMENTAL" },
        { treatmentCode: "T5", metric: "percentCytotoxicity", n: 3, mean: 64.0, sd: 2.1, dataClass: "DERIVED_FROM_EXPERIMENTAL" },
      ],
    })
    const normalLdh = makeLabDataset({
      id: "ds-thle2-ldh",
      assayType: "ldh",
      cellLineId: "cl-thle2",
      cellLineName: "THLE-2",
      concentrationUnit: "ug_per_mL",
      ic50: { value: 480, unit: "µg/mL", method: "4PL", dataClass: "DERIVED_FROM_EXPERIMENTAL" },
      treatmentSummaries: [
        { treatmentCode: "T3", metric: "percentCytotoxicity", n: 3, mean: 5.0, sd: 0.5, dataClass: "DERIVED_FROM_EXPERIMENTAL" },
        { treatmentCode: "T5", metric: "percentCytotoxicity", n: 3, mean: 14.0, sd: 1.0, dataClass: "DERIVED_FROM_EXPERIMENTAL" },
      ],
    })
    const predCancer = makePredictionRun({ id: "p-1", endpoint: "ldh", cellLineId: "cl-hepg2", compoundId: "c-1" })
    const predNormal = makePredictionRun({ id: "p-2", endpoint: "ldh", cellLineId: "cl-thle2", compoundId: "c-1" })

    const cmp = buildCancerVsNormalComparison({
      cellLines: [hepg2, thle2],
      predictions: [predCancer, predNormal],
      datasets: [cancerLdh, normalLdh],
    })

    assert.equal(cmp.hasBothModels, true)
    assert.equal(cmp.predictionsByModel.cancer.length, 1)
    assert.equal(cmp.predictionsByModel.normal.length, 1)
    assert.equal(cmp.experimentalByModel.cancer.length, 1)
    assert.equal(cmp.experimentalByModel.normal.length, 1)
    assert.equal(cmp.concentrationDifferences.length, 2)
    assert.equal(cmp.concentrationDifferences[0]?.difference, 17.5)
    assert.equal(cmp.concentrationDifferences[1]?.difference, 50)
    assert.equal(cmp.selectivityAssessments.length, 1)
    assert.equal(cmp.selectivityAssessments[0]?.status, "calculated")
    assert.equal(cmp.selectivityAssessments[0]?.selectivityIndex, 4)
  })

  it("excludes SYNTHETIC datasets and never computes SI from predictions alone", () => {
    const syntheticNormal = makeLabDataset({
      id: "ds-synth",
      assayType: "ldh",
      cellLineId: "cl-thle2",
      cellLineName: "THLE-2",
      ic50: { value: 500, unit: "µg/mL", method: "Demo", dataClass: "DERIVED_FROM_EXPERIMENTAL" },
      provenance: { evidenceClass: "SYNTHETIC" },
    })
    const realCancer = makeLabDataset({
      id: "ds-real",
      assayType: "ldh",
      cellLineId: "cl-hepg2",
      cellLineName: "HepG2",
      ic50: { value: 100, unit: "µg/mL", method: "4PL", dataClass: "DERIVED_FROM_EXPERIMENTAL" },
    })
    const predNormal = makePredictionRun({ id: "p-n", endpoint: "ldh", cellLineId: "cl-thle2", compoundId: "c-1" })

    const cmp = buildCancerVsNormalComparison({
      cellLines: [hepg2, thle2],
      predictions: [predNormal],
      datasets: [realCancer, syntheticNormal],
    })

    assert.equal(cmp.experimentalByModel.cancer.length, 1)
    assert.equal(cmp.experimentalByModel.normal.length, 0)
    assert.equal(cmp.selectivityAssessments.length, 0)
    assert.equal(cmp.overallSelectivityMessage, INSUFFICIENT_SELECTIVITY_MESSAGE)
  })

  it("remains backward-compatible for existing studies with only HepG2 selected", () => {
    const legacyCancerLdh = makeLabDataset({
      id: "ds-legacy",
      assayType: "ldh",
      ic50: { value: 110, unit: "µg/mL", method: "4PL", dataClass: "DERIVED_FROM_EXPERIMENTAL" },
    })

    const cmp = buildCancerVsNormalComparison({
      cellLines: [hepg2],
      predictions: [],
      datasets: [legacyCancerLdh],
    })

    assert.equal(cmp.hasCancerModel, true)
    assert.equal(cmp.hasNormalModel, false)
    assert.equal(cmp.hasBothModels, false)
    assert.equal(cmp.experimentalByModel.cancer.length, 1)
    assert.equal(cmp.overallSelectivityMessage, INSUFFICIENT_SELECTIVITY_MESSAGE)
    assert.ok(cmp.missingNotes.some((n) => /normal liver cell line/i.test(n)))
  })
})
