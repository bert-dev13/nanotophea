import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
// Provide classic JSX runtime global when rendering Next.js TSX components under `tsx --test`
;(globalThis as unknown as { React: typeof React }).React = React
import { SubjectPrediction } from "@/components/study/BiologicalPredictionsWorkspace"
import { INTERPRETATION_SYSTEM_PROMPT } from "@/lib/ai/interpretation-prompt"
import { buildCancerVsNormalComparison } from "@/lib/comparison/cancerVsNormal"
import {
  filterBiologicalPredictionJobs,
  normalizePredictionTabToEndpoint,
  resolveSelectedPredictionJob,
  type FilterablePredictionJob,
  type PredictionSubject,
} from "@/lib/predictions/modules"
import { runPrototype } from "@/lib/predictions/prototype"
import type { PredictionFeatures } from "@/lib/predictions/types"
import type { CellLineRecord, LabDataset, PredictionEndpoint, PredictionRun } from "@/lib/domain/models"

const ALL_SIX: PredictionEndpoint[] = ["dpph", "ldh", "mtt", "ros", "bax", "hippo_yap"]

function makeJob(endpoint: PredictionEndpoint, id: string, label: string): FilterablePredictionJob & { key: string } {
  return {
    key: `${endpoint}:${id}`,
    endpoint,
    status: "COMPLETED",
    subject: {
      label,
      compoundName: "Quercetin",
      ...(endpoint === "ldh" || endpoint === "mtt" || endpoint === "ros"
        ? { cellLineId: "cl-hepg2", cellLineName: "HepG2", cellLineType: "cancer" as const }
        : {}),
      ...(endpoint === "bax" || endpoint === "hippo_yap" ? { proteinName: endpoint === "bax" ? "BAX" : "YAP1" } : {}),
    },
  }
}

describe("Client Bug Regression: Stage 04 Tab Switching Never Leaks DPPH into Other Assays", () => {
  const allJobs = [
    makeJob("dpph", "c1", "Quercetin"),
    makeJob("mtt", "c1:cl-hepg2", "Quercetin × HepG2"),
    makeJob("ldh", "c1:cl-hepg2", "Quercetin × HepG2"),
    makeJob("ros", "c1:cl-hepg2", "Quercetin × HepG2"),
    makeJob("bax", "c1:p-bax", "Quercetin × BAX"),
    makeJob("hippo_yap", "c1:p-yap", "Quercetin × YAP1"),
  ]

  it("switches selectedJob to each endpoint's own job even when selectedJobKey still points to DPPH", () => {
    const staleDpphKey = "dpph:c1"
    const tabs: Array<{ tab: string; expected: PredictionEndpoint }> = [
      { tab: "dpph", expected: "dpph" },
      { tab: "mtt", expected: "mtt" },
      { tab: "ldh", expected: "ldh" },
      { tab: "ros", expected: "ros" },
      { tab: "bax", expected: "bax" },
      { tab: "hippo-yap", expected: "hippo_yap" },
    ]

    for (const { tab, expected } of tabs) {
      const visible = filterBiologicalPredictionJobs(allJobs, { endpointFilter: tab, statusFilter: "all" })
      const selected = resolveSelectedPredictionJob(visible, staleDpphKey)
      assert.ok(selected, `Expected a job for tab ${tab}`)
      assert.equal(
        selected.endpoint,
        expected,
        `Tab "${tab}" must show "${expected}" job, never "${selected.endpoint}" (DPPH leak!)`,
      )
    }
  })

  it("returns null instead of falling back to DPPH when an endpoint tab has no jobs", () => {
    const dpphOnly = [makeJob("dpph", "c1", "Quercetin")]
    for (const tab of ["ldh", "mtt", "ros", "bax", "hippo-yap"]) {
      const visible = filterBiologicalPredictionJobs(dpphOnly, { endpointFilter: tab, statusFilter: "all" })
      const selected = resolveSelectedPredictionJob(visible, "dpph:c1")
      assert.equal(selected, null, `Empty tab "${tab}" must return null, never fall back to DPPH`)
    }
  })

  it("produces six distinct endpoint outputs and metrics from prototype runners", () => {
    const baseFeatures: PredictionFeatures = {
      studyId: "study-iso-1",
      phytochemicalId: "c1",
      phytochemicalName: "Quercetin",
      pubchemCid: 5280343,
      molecularWeight: 302.24,
      formula: "C15H10O7",
      cellLineId: "cl-hepg2",
      cellLineName: "HepG2",
      targetProteinIds: ["p-bax"],
      docking: [{ proteinId: "p-yap", proteinName: "YAP1", affinityKcalMol: -8.1 }],
      admeDescriptors: {},
    }

    const signatures = new Set<string>()
    for (const ep of ALL_SIX) {
      const result = runPrototype(ep, baseFeatures)
      assert.equal(result.status, "ok", `Expected ok simulation result for ${ep}`)
      if (result.status !== "ok") continue
      assert.equal(result.endpoint, ep)
      const sig = JSON.stringify({
        endpoint: result.endpoint,
        modelName: result.modelName,
        firstMetric: result.series[0]?.metric,
        outputs: Object.keys(result.outputs),
      })
      assert.ok(!signatures.has(sig), `Endpoint ${ep} produced a duplicate signature matching another assay`)
      signatures.add(sig)
    }
    assert.equal(signatures.size, 6)
  })
})

describe("Six-Assay Experimental Data Isolation & Multi-Cell-Line Integrity", () => {
  const hepg2: CellLineRecord = {
    id: "cl-hepg2",
    studyId: "study-iso-1",
    name: "HepG2",
    lineType: "cancer",
    referenceIds: [],
    isPrimaryExperimental: true,
    provenance: { evidenceClass: "REFERENCE" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    createdBy: "u1",
    updatedBy: "u1",
  }
  const thle2: CellLineRecord = {
    ...hepg2,
    id: "cl-thle2",
    name: "THLE-2",
    lineType: "normal",
    isPrimaryExperimental: false,
  }

  function lab(
    id: string,
    assayType: LabDataset["assayType"],
    cellLine: CellLineRecord | null,
    ic50Val: number,
    obsVal: number,
  ): LabDataset {
    return {
      id,
      studyId: "study-iso-1",
      assay: assayType,
      assayType,
      endpointType: assayType === "dpph" || assayType === "ldh" || assayType === "mtt" || assayType === "ros" || assayType === "bax" || assayType === "hippo_yap" ? assayType : undefined,
      datasetName: `${assayType.toUpperCase()} ${cellLine?.name ?? "Cell-Free"}`,
      cellLineId: cellLine?.id,
      cellLineName: cellLine?.name,
      laboratoryName: "Verification Lab",
      datePerformed: "2026-06-01",
      protocolReference: `${assayType.toUpperCase()} protocol`,
      outsourcedLab: false,
      treatmentSummaries: [],
      observations: [
        {
          treatment: "Treatment",
          concentration: "100",
          unit: "µg/mL",
          parameter: `${assayType}_metric`,
          replicates: [obsVal, obsVal + 1],
          mean: obsVal + 0.5,
          sd: 0.71,
        },
      ],
      ic50: { value: ic50Val, unit: "µg/mL", method: "4PL", dataClass: "DERIVED_FROM_EXPERIMENTAL" },
      status: "final",
      provenance: { evidenceClass: "EXPERIMENTAL" },
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-06-01T00:00:00Z",
      createdBy: "u1",
      updatedBy: "u1",
    }
  }

  it("keeps DPPH completely excluded from cellular comparisons and preserves 5 distinct cellular endpoints per cell line", () => {
    const datasets: LabDataset[] = [
      lab("d-dpph", "dpph", null, 25, 88),
      lab("d-ldh-c", "ldh", hepg2, 110, 61),
      lab("d-ldh-n", "ldh", thle2, 440, 12),
      lab("d-mtt-c", "mtt", hepg2, 95, 42),
      lab("d-mtt-n", "mtt", thle2, 380, 89),
      lab("d-ros-c", "ros", hepg2, 150, 210),
      lab("d-bax-c", "bax", hepg2, 175, 3.4),
      lab("d-yap-c", "hippo_yap", hepg2, 200, 0.45),
    ]

    const cmp = buildCancerVsNormalComparison({
      cellLines: [hepg2, thle2],
      predictions: [] as PredictionRun[],
      datasets,
    })

    // DPPH must never appear in cellular experimental summaries
    assert.equal(cmp.experimentalByModel.cancer.some((e) => (e.endpoint as string) === "dpph"), false)
    assert.equal(cmp.experimentalByModel.normal.some((e) => (e.endpoint as string) === "dpph"), false)

    // All 5 cellular endpoints on HepG2 must retain their own distinct IC50s (never 25 from DPPH)
    const cancerByEp = new Map(cmp.experimentalByModel.cancer.map((e) => [e.endpoint, e.ic50Value]))
    assert.equal(cancerByEp.get("ldh"), 110)
    assert.equal(cancerByEp.get("mtt"), 95)
    assert.equal(cancerByEp.get("ros"), 150)
    assert.equal(cancerByEp.get("bax"), 175)
    assert.equal(cancerByEp.get("hippo_yap"), 200)

    // Normal THLE-2 must retain its own distinct IC50s and only have LDH + MTT (not ROS/BAX/Hippo-YAP)
    const normalByEp = new Map(cmp.experimentalByModel.normal.map((e) => [e.endpoint, e.ic50Value]))
    assert.equal(normalByEp.get("ldh"), 440)
    assert.equal(normalByEp.get("mtt"), 380)
    assert.equal(normalByEp.get("ros"), undefined)
    assert.equal(normalByEp.get("bax"), undefined)
    assert.equal(normalByEp.get("hippo_yap"), undefined)
  })

  it("never inherits DPPH experimental data when other assays are missing", () => {
    const dpphOnly = [lab("d-dpph", "dpph", null, 25, 88)]
    const cmp = buildCancerVsNormalComparison({
      cellLines: [hepg2, thle2],
      predictions: [],
      datasets: dpphOnly,
    })
    assert.equal(cmp.experimentalByModel.cancer.length, 0)
    assert.equal(cmp.experimentalByModel.normal.length, 0)
    assert.equal(cmp.selectivityAssessments.length, 0)
  })

  it("enforces per-assay scientific independence in Stage 06 AI interpretation prompt", () => {
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /Interpret each assay independently/i)
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /DPPH: antioxidant/i)
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /LDH: membrane damage/i)
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /MTT: metabolic activity/i)
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /ROS: intracellular oxidative stress/i)
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /BAX: apoptosis-related/i)
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /Hippo\/YAP: pathway-specific/i)
  })
})

describe("Client Video Regression: Rendered SubjectPrediction Detail Panel Isolation", () => {
  function makePredictionRun(
    endpoint: PredictionEndpoint,
    metric: string,
    value: number,
    unit: string,
    conc: number,
    concUnit: string,
  ): PredictionRun {
    return {
      id: `run-${endpoint}`,
      studyId: "study-video",
      endpoint,
      status: "final",
      runName: `Phyllanthin ${endpoint.toUpperCase()}`,
      compoundId: "c-phyllanthin",
      cellLineId: endpoint === "mtt" || endpoint === "ldh" || endpoint === "ros" ? "cl-hepg2" : undefined,
      proteinId: endpoint === "bax" ? "p-bax" : endpoint === "hippo_yap" ? "p-yap1" : undefined,
      methodName: "Exploratory Prototype Model",
      methodVersion: "1.0",
      methodType: "exploratory_math",
      source: "HEPATOTEA exploratory simulation",
      dateGenerated: "2026-12-15T00:00:00.000Z",
      evidenceClass: "SIMULATION",
      outputSummary: `${metric}: ${value} ${unit} at ${conc} ${concUnit}`,
      outputParameters: {
        [metric]: `${value} ${unit} at ${conc} ${concUnit}`,
      },
      inputParameters: {
        exploratoryAcknowledgement: {
          version: "1",
          acceptedAt: "2026-12-15T00:00:00.000Z",
          actorId: "server-verified",
        },
      },
      resultPoints: [
        { concentration: conc / 2, concentrationUnit: concUnit, metric, value: Number((value * 0.6).toFixed(2)), valueUnit: unit },
        { concentration: conc, concentrationUnit: concUnit, metric, value, valueUnit: unit },
      ],
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:00.000Z",
    } as unknown as PredictionRun
  }

  const subjects: Record<PredictionEndpoint, PredictionSubject> = {
    dpph: { key: "c-phyllanthin", compoundId: "c-phyllanthin", compoundName: "Phyllanthin", label: "Phyllanthin" },
    mtt: { key: "c-phyllanthin:cl-hepg2", compoundId: "c-phyllanthin", compoundName: "Phyllanthin", cellLineId: "cl-hepg2", cellLineName: "HepG2", cellLineType: "cancer", label: "Phyllanthin × HepG2" },
    ldh: { key: "c-phyllanthin:cl-hepg2", compoundId: "c-phyllanthin", compoundName: "Phyllanthin", cellLineId: "cl-hepg2", cellLineName: "HepG2", cellLineType: "cancer", label: "Phyllanthin × HepG2" },
    ros: { key: "c-phyllanthin:cl-hepg2", compoundId: "c-phyllanthin", compoundName: "Phyllanthin", cellLineId: "cl-hepg2", cellLineName: "HepG2", cellLineType: "cancer", label: "Phyllanthin × HepG2" },
    bax: { key: "c-phyllanthin:p-bax", compoundId: "c-phyllanthin", compoundName: "Phyllanthin", proteinId: "p-bax", proteinName: "BAX", label: "Phyllanthin × BAX" },
    hippo_yap: { key: "c-phyllanthin:p-yap1", compoundId: "c-phyllanthin", compoundName: "Phyllanthin", proteinId: "p-yap1", proteinName: "YAP1", label: "Phyllanthin × YAP1" },
  }

  const distinctSpecs: Array<{
    tab: string
    endpoint: PredictionEndpoint
    expectedHeading: string
    expectedMetric: string
    run: PredictionRun
  }> = [
    { tab: "dpph", endpoint: "dpph", expectedHeading: "DPPH Antioxidant", expectedMetric: "85.13", run: makePredictionRun("dpph", "DPPH scavenging", 85.13, "%", 100, "µM") },
    { tab: "mtt", endpoint: "mtt", expectedHeading: "MTT Metabolic Viability", expectedMetric: "61.42", run: makePredictionRun("mtt", "MTT viability", 61.42, "%", 50, "µg/mL") },
    { tab: "ldh", endpoint: "ldh", expectedHeading: "LDH Membrane-Damage", expectedMetric: "38.91", run: makePredictionRun("ldh", "LDH release index", 38.91, "%", 250, "µg/mL") },
    { tab: "ros", endpoint: "ros", expectedHeading: "ROS Oxidative-Stress", expectedMetric: "2.14", run: makePredictionRun("ros", "ROS fold-scale", 2.14, "fold-scale", 250, "µg/mL") },
    { tab: "bax", endpoint: "bax", expectedHeading: "BAX-Target Context", expectedMetric: "44.75", run: makePredictionRun("bax", "BAX context index", 44.75, "index", 250, "µg/mL") },
    { tab: "hippo-yap", endpoint: "hippo_yap", expectedHeading: "Hippo–YAP Pathway Proxies", expectedMetric: "72.6", run: makePredictionRun("hippo_yap", "YAP–TEAD residual activity", 72.6, "%", 250, "µg/mL") },
  ]

  it("renders each endpoint's own heading, metrics, and context when switching DPPH -> MTT -> LDH -> ROS -> BAX -> Hippo-YAP", () => {
    const allJobs = distinctSpecs.map((s) => ({
      key: `${s.endpoint}:${subjects[s.endpoint].key}`,
      endpoint: s.endpoint,
      status: "COMPLETED" as const,
      subject: subjects[s.endpoint],
    }))
    const runsByEndpoint = new Map(distinctSpecs.map((s) => [s.endpoint, s.run]))

    // Simulate stale DPPH selection still sitting in state/storage during tab switching
    const staleDpphKey = allJobs[0].key

    for (const spec of distinctSpecs) {
      const activeEp = normalizePredictionTabToEndpoint(spec.tab)
      assert.equal(activeEp, spec.endpoint)

      const visible = filterBiologicalPredictionJobs(allJobs, { endpointFilter: spec.tab })
      const resolved = resolveSelectedPredictionJob(visible, staleDpphKey, activeEp)
      assert.ok(resolved, `Tab ${spec.tab} must resolve a job`)
      assert.equal(resolved.endpoint, spec.endpoint)

      const html = renderToStaticMarkup(
        React.createElement(SubjectPrediction, {
          studyId: "study-video",
          endpoint: resolved.endpoint,
          subject: resolved.subject,
          proteins: [],
          docking: [],
          admet: [],
          run: runsByEndpoint.get(resolved.endpoint),
          running: false,
          runError: null,
          batch: null,
          onRun: () => {},
          onLibrary: () => {},
        }),
      )

      assert.ok(html.includes(spec.expectedHeading), `Tab ${spec.tab} must render heading "${spec.expectedHeading}"`)
      assert.ok(html.includes(spec.expectedMetric), `Tab ${spec.tab} must render its own metric "${spec.expectedMetric}"`)

      if (spec.endpoint !== "dpph") {
        assert.equal(html.includes("DPPH Antioxidant"), false, `Tab ${spec.tab} must NEVER render DPPH heading`)
        assert.equal(html.includes("85.13"), false, `Tab ${spec.tab} must NEVER render DPPH metric 85.13`)
      }
    }
  })

  it("rejects a mismatched DPPH run at the SubjectPrediction rendering boundary", () => {
    const dpphRun = distinctSpecs[0].run
    const html = renderToStaticMarkup(
      React.createElement(SubjectPrediction, {
        studyId: "study-video",
        endpoint: "mtt",
        subject: subjects.mtt,
        proteins: [],
        docking: [],
        admet: [],
        // Deliberately pass a mismatched DPPH run into an MTT detail panel
        run: dpphRun,
        running: false,
        runError: null,
        batch: null,
        onRun: () => {},
        onLibrary: () => {},
      }),
    )

    assert.ok(html.includes("MTT Metabolic Viability"))
    assert.equal(html.includes("DPPH Antioxidant"), false)
    assert.equal(html.includes("85.13"), false, "Mismatched DPPH metric must never render inside MTT detail panel")
  })
})
