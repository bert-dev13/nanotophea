import assert from "node:assert/strict"
import { describe, it } from "node:test"
import mysql from "mysql2/promise"
import { studyAccessAllowed } from "@/lib/ai/access"
import { evidenceVersion } from "@/lib/ai/evidence-version"
import { INTERPRETATION_SYSTEM_PROMPT } from "@/lib/ai/interpretation-prompt"
import { parseStructuredInterpretation } from "@/lib/ai/interpretation-schema"
import { RESEARCH_ASSISTANT_SYSTEM_PROMPT } from "@/lib/ai/system-prompt"
import {
  buildCancerVsNormalComparison,
  INSUFFICIENT_SELECTIVITY_MESSAGE,
} from "@/lib/comparison/cancerVsNormal"
import { postScientificPredictions } from "@/lib/predictions/predictionsRoute"
import { emptyReadiness, stepRecordStatus } from "@/lib/workflow/studyFlow"
import { migration as migration001 } from "@/migrations/001_initial_core_schema"
import { migration as migration002 } from "@/migrations/002_performance_indexes"
import { migration as migration004 } from "@/migrations/004_nanoparticle_formulation"
import { migration as migration005 } from "@/migrations/005_nanoparticle_refinements"
import { migration as migration006 } from "@/migrations/006_nanoparticle_preparation_protocol"
import { migration as migration007 } from "@/migrations/007_cell_line_comparison_indexes"
import type { CellLineRecord, LabDataset, PredictionRun } from "@/lib/domain/models"

import type { DbExecutor } from "@/lib/db/migration-helpers"

describe("Stage 06 AI Guardrails & Cache Invalidation for Cancer vs. Normal", () => {
  it("prompts enforce separate cancer/normal discussion and prohibit docking-only selectivity claims", () => {
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /cancer-cell and normal-cell responses separately/i)
    assert.match(INTERPRETATION_SYSTEM_PROMPT, /Never claim selectivity based only on docking affinities/i)
    assert.match(RESEARCH_ASSISTANT_SYSTEM_PROMPT, /cancer-cell and normal-cell responses separately/i)
    assert.match(RESEARCH_ASSISTANT_SYSTEM_PROMPT, /Never claim selectivity based only on docking affinities/i)
  })

  it("invalidates cached interpretation evidenceVersion when normal cell line or normal lab data changes", () => {
    const hepg2OnlyContext = [
      "Cell lines: HepG2",
      "CANCER VS. NORMAL CELL COMPARISON",
      "Cancer models: HepG2",
      "Normal liver models: none selected",
      `Selectivity Index (SI = IC50 normal / IC50 cancer): ${INSUFFICIENT_SELECTIVITY_MESSAGE}`,
    ].join("\n")

    const withThle2Context = [
      "Cell lines: HepG2, THLE-2",
      "CANCER VS. NORMAL CELL COMPARISON",
      "Cancer models: HepG2",
      "Normal liver models: THLE-2",
      "Cancer-model EXPERIMENTAL results: LDH on HepG2: IC50 120 µg/mL",
      "Normal-model EXPERIMENTAL results: LDH on THLE-2: IC50 480 µg/mL",
      "Selectivity Index (SI = IC50 normal / IC50 cancer): LDH (THLE-2 vs. HepG2): SI = 4",
    ].join("\n")

    const v1 = evidenceVersion(hepg2OnlyContext)
    const v2 = evidenceVersion(withThle2Context)
    assert.notEqual(v1, v2)
    assert.equal(evidenceVersion(withThle2Context), v2)
  })

  it("parses valid cancer vs normal structured interpretation and rejects fabricated clinical claims", () => {
    const valid = parseStructuredInterpretation(
      JSON.stringify({
        overallInterpretation:
          "HepG2 showed lower experimental LDH IC50 (120 µg/mL) than normal liver THLE-2 cells (480 µg/mL), yielding SI = 4.0.",
        computationalFindings:
          "Exploratory simulations were generated separately for HepG2 and THLE-2; docking scores are not used to infer selectivity.",
        laboratoryFindings:
          "Experimental LDH datasets were recorded separately for HepG2 (cancer) and THLE-2 (normal).",
        computationalVsExperimental:
          "Experimental data supports evaluating differential response; simulations remain exploratory.",
        endpointFindings: {
          ldh: "HepG2 IC50 = 120 µg/mL; THLE-2 IC50 = 480 µg/mL; SI = 4.0.",
        },
        limitations: "MTT and ROS experimental measurements are not yet recorded for THLE-2.",
        conclusion: "Further experimental replicates are required before drawing broader conclusions.",
      }),
    )
    assert.ok(valid)
    assert.match(valid.overallInterpretation, /SI = 4\.0/)

    const invalidClaim = parseStructuredInterpretation(
      JSON.stringify({
        overallInterpretation: "This selectivity index proves anticancer efficacy and cures liver cancer.",
        computationalVsExperimental: "Simulation proves efficacy.",
        limitations: "None.",
        conclusion: "Confirmed therapeutic effect.",
      }),
    )
    assert.equal(invalidClaim, null)
  })
})

describe("API Authorization & Cell Line Isolation", () => {
  it("enforces authentication (401), study authorization (403), and cellLine ownership (400)", async () => {
    const payload = {
      endpoint: "mtt",
      mode: "exploratory_simulation",
      acknowledgeExploratory: true,
      studyId: "study-a",
      features: {
        studyId: "study-a",
        phytochemicalId: "c-1",
        phytochemicalName: "Quercetin",
        cellLineId: "cl-thle2-study-a",
        cellLineName: "THLE-2",
        targetProteinIds: [],
        docking: [],
        admeDescriptors: {},
      },
    }

    const mkReq = () =>
      new Request("http://localhost/api/scientific/predictions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

    // 1. Unauthenticated -> 401
    const r401 = await postScientificPredictions(mkReq(), {
      getSessionUser: async () => null,
      loadStudyAccess: async () => ({ ownerId: "owner-1", memberIds: [] }),
    })
    assert.equal(r401.status, 401)

    // 2. Unauthorized outsider -> 403
    const r403 = await postScientificPredictions(mkReq(), {
      getSessionUser: async () => ({ id: "outsider-99" }),
      loadStudyAccess: async () => ({ ownerId: "owner-1", memberIds: ["reviewer-2"] }),
      verifyCellLineBelongsToStudy: async () => true,
    })
    assert.equal(r403.status, 403)
    assert.equal(studyAccessAllowed({ ownerId: "owner-1", memberIds: ["reviewer-2"] }, "reviewer-2"), true)
    assert.equal(studyAccessAllowed({ ownerId: "owner-1", memberIds: ["reviewer-2"] }, "outsider-99"), false)

    // 3. Cross-study cellLineId -> 400
    const r400 = await postScientificPredictions(mkReq(), {
      getSessionUser: async () => ({ id: "owner-1" }),
      loadStudyAccess: async () => ({ ownerId: "owner-1", memberIds: [] }),
      verifyCellLineBelongsToStudy: async () => false,
    })
    assert.equal(r400.status, 400)

    // 4. Valid owned cellLineId -> 200 (exploratory SIMULATION)
    const r200 = await postScientificPredictions(mkReq(), {
      getSessionUser: async () => ({ id: "owner-1" }),
      loadStudyAccess: async () => ({ ownerId: "owner-1", memberIds: [] }),
      verifyCellLineBelongsToStudy: async () => true,
    })
    assert.equal(r200.status, 200)
    const body = (await r200.json()) as { evidenceClass?: string }
    assert.equal(body.evidenceClass, "SIMULATION")

    // 5. Validated mode returns not_configured without fabricating values
    const validatedReq = new Request("http://localhost/api/scientific/predictions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, mode: "validated" }),
    })
    const rVal = await postScientificPredictions(validatedReq, {
      getSessionUser: async () => ({ id: "owner-1" }),
      loadStudyAccess: async () => ({ ownerId: "owner-1", memberIds: [] }),
      verifyCellLineBelongsToStudy: async () => true,
    })
    assert.equal(rVal.status, 404)
    const valBody = (await rVal.json()) as { status?: string }
    assert.equal(valBody.status, "not_configured")
  })
})

describe("Six-Stage Workflow Readiness with Multiple Cell Lines", () => {
  it("keeps all six stages navigable with HepG2 + THLE-2 and with HepG2-only studies", () => {
    const multiCellReadiness = emptyReadiness({
      compounds: 2,
      screenedCompounds: 2,
      proteins: 1,
      cellLines: 2,
      dockingCompleted: 2,
      predictionRuns: 4,
      predictionRequired: 4,
      predictionRecorded: 4,
      labRequired: 6,
      labRecorded: 2,
      statistics: 1,
      comparisons: 1,
      interpretations: 1,
      interpretationReady: 1,
      analysisFinalized: false,
    })
    assert.equal(stepRecordStatus("setup", multiCellReadiness), "complete")
    assert.equal(stepRecordStatus("insilico", multiCellReadiness), "complete")
    assert.equal(stepRecordStatus("docking", multiCellReadiness), "complete")
    assert.equal(stepRecordStatus("predictions", multiCellReadiness), "complete")
    assert.equal(stepRecordStatus("laboratory", multiCellReadiness), "complete")
    assert.equal(stepRecordStatus("analysis", multiCellReadiness), "in_progress")

    const hepg2OnlyReadiness = emptyReadiness({
      compounds: 1,
      screenedCompounds: 1,
      proteins: 1,
      cellLines: 1,
      dockingCompleted: 1,
      predictionRuns: 1,
      predictionRequired: 1,
      predictionRecorded: 1,
      labRequired: 6,
      labRecorded: 1,
    })
    assert.equal(stepRecordStatus("setup", hepg2OnlyReadiness), "complete")
    assert.equal(stepRecordStatus("laboratory", hepg2OnlyReadiness), "complete")
  })
})

describe("MySQL Migration 007 & Disposable Multi-Cell-Line Persistence E2E", () => {
  it("runs migrations 001..007 idempotently and verifies isolated Cancer vs. Normal persistence", async () => {
    const testDb = `hepato_reg_test_${Date.now()}`
    let adminConn: mysql.Connection | null = null
    let dbConn: mysql.Connection | null = null

    try {
      adminConn = await mysql.createConnection({
        host: process.env.MYSQL_HOST || "localhost",
        port: Number(process.env.MYSQL_PORT || "3306"),
        user: process.env.MYSQL_USER || "root",
        password: process.env.MYSQL_PASSWORD || "",
      })
    } catch {
      // If MySQL server is offline in a CI environment without MariaDB, fail transparently or skip only when unreachable.
      assert.fail("MySQL server is not reachable for database persistence verification.")
    }

    try {
      await adminConn.query(`CREATE DATABASE \`${testDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
      dbConn = await mysql.createConnection({
        host: process.env.MYSQL_HOST || "localhost",
        port: Number(process.env.MYSQL_PORT || "3306"),
        user: process.env.MYSQL_USER || "root",
        password: process.env.MYSQL_PASSWORD || "",
        database: testDb,
      })

      const exec = dbConn as unknown as DbExecutor
      await migration001.up(exec)
      await migration002.up(exec)
      await migration004.up(exec)
      await migration005.up(exec)
      await migration006.up(exec)
      await migration007.up(exec)
      // Verify migration 007 is idempotent on re-run
      await migration007.up(exec)

      // Verify all three indexes from migration 007 exist
      const [idxCell]: any = await dbConn.query("SHOW INDEX FROM cell_lines WHERE Key_name = 'idx_cell_study_type'")
      const [idxPred]: any = await dbConn.query("SHOW INDEX FROM biological_predictions WHERE Key_name = 'idx_pred_study_cell_endpoint'")
      const [idxLab]: any = await dbConn.query("SHOW INDEX FROM laboratory_datasets WHERE Key_name = 'idx_lab_study_cell_assay'")
      assert.ok(idxCell.length >= 1, "idx_cell_study_type should exist")
      assert.ok(idxPred.length >= 1, "idx_pred_study_cell_endpoint should exist")
      assert.ok(idxLab.length >= 1, "idx_lab_study_cell_assay should exist")

      const now = new Date().toISOString()
      // Seed disposable user & two studies (Study A: HepG2 + THLE-2; Study B: HepG2-only legacy)
      await dbConn.execute(
        `INSERT INTO users (id, email, display_name, role, default_role, is_active, created_at, updated_at)
         VALUES ('u1', 'tester@hepatotea.local', 'Tester', 'OWNER', 'OWNER', 1, ?, ?)`,
        [now, now],
      )
      await dbConn.execute(
        `INSERT INTO studies (id, title, status, primary_cell_line, owner_id, created_at, updated_at)
         VALUES ('studyA', 'Cancer vs Normal Study', 'active', 'HepG2', 'u1', ?, ?),
                ('studyB', 'Legacy HepG2-Only Study', 'active', 'HepG2', 'u1', ?, ?)`,
        [now, now, now, now],
      )

      // Stage 01: Insert HepG2 (cancer) and THLE-2 (normal) into Study A; HepG2 only into Study B
      const provRef = JSON.stringify({ evidenceClass: "REFERENCE", source: "Catalog" })
      await dbConn.execute(
        `INSERT INTO cell_lines (id, study_id, name, organism, tissue_origin, disease_context, line_type, source_database, provenance, created_at, updated_at, created_by, updated_by)
         VALUES ('clA_hep', 'studyA', 'HepG2', 'Homo sapiens', 'Liver', 'Hepatocellular carcinoma', 'cancer', 'ATCC HB-8065', ?, ?, ?, 'u1', 'u1'),
                ('clA_thle', 'studyA', 'THLE-2', 'Homo sapiens', 'Liver', 'Normal human liver epithelial', 'normal', 'ATCC CRL-2706', ?, ?, ?, 'u1', 'u1'),
                ('clB_hep', 'studyB', 'HepG2', 'Homo sapiens', 'Liver', 'Hepatocellular carcinoma', 'cancer', 'ATCC HB-8065', ?, ?, ?, 'u1', 'u1')`,
        [provRef, now, now, provRef, now, now, provRef, now, now],
      )

      // Stage 04: Insert separate biological predictions for HepG2 and THLE-2
      const provSim = JSON.stringify({ evidenceClass: "SIMULATION", methodName: "HEPATOTEA LDH" })
      const ptsHep = JSON.stringify([{ concentration: 50, concentrationUnit: "ug_per_mL", value: 25, valueUnit: "%", metric: "cytotoxicity" }])
      const ptsThle = JSON.stringify([{ concentration: 50, concentrationUnit: "ug_per_mL", value: 8, valueUnit: "%", metric: "cytotoxicity" }])
      await dbConn.execute(
        `INSERT INTO biological_predictions (id, study_id, endpoint, run_name, cell_line_id, method_name, method_type, source, concentration_unit, date_generated, result_points, status, provenance, created_at, updated_at, created_by, updated_by)
         VALUES ('pred_hep', 'studyA', 'ldh', 'Quercetin x HepG2', 'clA_hep', 'HEPATOTEA LDH', 'exploratory_math', 'exploratory', 'ug_per_mL', ?, ?, 'final', ?, ?, ?, 'u1', 'u1'),
                ('pred_thle', 'studyA', 'ldh', 'Quercetin x THLE-2', 'clA_thle', 'HEPATOTEA LDH', 'exploratory_math', 'exploratory', 'ug_per_mL', ?, ?, 'final', ?, ?, ?, 'u1', 'u1')`,
        [now, ptsHep, provSim, now, now, now, ptsThle, provSim, now, now],
      )

      // Stage 05: Insert separate EXPERIMENTAL LDH datasets for HepG2 and THLE-2
      const provExp = JSON.stringify({ evidenceClass: "EXPERIMENTAL" })
      const hepSum = JSON.stringify([
        { treatmentCode: "T3", metric: "percentCytotoxicity", n: 3, mean: 20, sd: 1.1, dataClass: "DERIVED_FROM_EXPERIMENTAL" },
        { treatmentCode: "T5", metric: "percentCytotoxicity", n: 3, mean: 62, sd: 2.0, dataClass: "DERIVED_FROM_EXPERIMENTAL" },
      ])
      const thleSum = JSON.stringify([
        { treatmentCode: "T3", metric: "percentCytotoxicity", n: 3, mean: 5, sd: 0.4, dataClass: "DERIVED_FROM_EXPERIMENTAL" },
        { treatmentCode: "T5", metric: "percentCytotoxicity", n: 3, mean: 12, sd: 0.8, dataClass: "DERIVED_FROM_EXPERIMENTAL" },
      ])
      const hepIc50 = JSON.stringify({ value: 120, unit: "µg/mL", method: "4PL", dataClass: "DERIVED_FROM_EXPERIMENTAL" })
      const thleIc50 = JSON.stringify({ value: 480, unit: "µg/mL", method: "4PL", dataClass: "DERIVED_FROM_EXPERIMENTAL" })

      await dbConn.execute(
        `INSERT INTO laboratory_datasets (id, study_id, assay_type, dataset_name, endpoint_type, cell_line_id, cell_line_name, laboratory_name, date_performed, protocol_reference, concentration_unit, treatment_summaries, observations, ic50, status, provenance, created_at, updated_at, created_by, updated_by)
         VALUES ('lab_hep', 'studyA', 'ldh', 'LDH HepG2', 'ldh', 'clA_hep', 'HepG2', 'BioLab', '2026-05-01', 'LDH 490nm', 'ug_per_mL', ?, '[]', ?, 'final', ?, ?, ?, 'u1', 'u1'),
                ('lab_thle', 'studyA', 'ldh', 'LDH THLE-2', 'ldh', 'clA_thle', 'THLE-2', 'BioLab', '2026-05-01', 'LDH 490nm', 'ug_per_mL', ?, '[]', ?, 'final', ?, ?, ?, 'u1', 'u1')`,
        [hepSum, hepIc50, provExp, now, now, thleSum, thleIc50, provExp, now, now],
      )

      // Read back from MySQL and run Stage 06 comparison
      const [clRows]: any = await dbConn.query("SELECT * FROM cell_lines WHERE study_id = 'studyA'")
      const [predRows]: any = await dbConn.query("SELECT * FROM biological_predictions WHERE study_id = 'studyA'")
      const [labRows]: any = await dbConn.query("SELECT * FROM laboratory_datasets WHERE study_id = 'studyA'")
      const [studyBLabs]: any = await dbConn.query("SELECT * FROM laboratory_datasets WHERE study_id = 'studyB'")

      assert.equal(clRows.length, 2)
      assert.equal(predRows.length, 2)
      assert.equal(labRows.length, 2)
      assert.equal(studyBLabs.length, 0, "Study B must have zero data leakage from Study A")

      const cellLines: CellLineRecord[] = (clRows as any[]).map((r: any) => ({
        id: r.id,
        studyId: r.study_id,
        name: r.name,
        lineType: r.line_type,
        referenceIds: [],
        isPrimaryExperimental: false,
        provenance: { evidenceClass: "REFERENCE" },
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        createdBy: r.created_by,
        updatedBy: r.updated_by,
      }))
      const predictions: PredictionRun[] = (predRows as any[]).map((r: any) => ({
        id: r.id,
        studyId: r.study_id,
        endpoint: r.endpoint,
        module: r.endpoint,
        runName: r.run_name,
        cellLineId: r.cell_line_id,
        methodName: r.method_name,
        methodType: r.method_type,
        source: r.source,
        referenceIds: [],
        concentrationUnit: r.concentration_unit,
        dateGenerated: r.date_generated,
        resultPoints: typeof r.result_points === "string" ? JSON.parse(r.result_points) : r.result_points,
        status: r.status,
        provenance: { evidenceClass: "SIMULATION" },
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        createdBy: r.created_by,
        updatedBy: r.updated_by,
      }))
      const datasets: LabDataset[] = (labRows as any[]).map((r: any) => ({
        id: r.id,
        studyId: r.study_id,
        assay: r.assay_type,
        assayType: r.assay_type,
        datasetName: r.dataset_name,
        cellLineId: r.cell_line_id,
        cellLineName: r.cell_line_name,
        laboratoryName: r.laboratory_name,
        datePerformed: r.date_performed,
        protocolReference: r.protocol_reference,
        outsourcedLab: false,
        concentrationUnit: r.concentration_unit,
        treatmentSummaries: typeof r.treatment_summaries === "string" ? JSON.parse(r.treatment_summaries) : r.treatment_summaries,
        observations: [],
        ic50: typeof r.ic50 === "string" ? JSON.parse(r.ic50) : r.ic50,
        status: r.status,
        provenance: { evidenceClass: "EXPERIMENTAL" },
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        createdBy: r.created_by,
        updatedBy: r.updated_by,
      }))

      const cmp = buildCancerVsNormalComparison({ cellLines, predictions, datasets })
      assert.equal(cmp.hasBothModels, true)
      assert.equal(cmp.predictionsByModel.cancer.length, 1)
      assert.equal(cmp.predictionsByModel.normal.length, 1)
      assert.equal(cmp.experimentalByModel.cancer.length, 1)
      assert.equal(cmp.experimentalByModel.normal.length, 1)
      assert.equal(cmp.selectivityAssessments[0]?.status, "calculated")
      assert.equal(cmp.selectivityAssessments[0]?.selectivityIndex, 4)
      assert.equal(cmp.concentrationDifferences.length, 2)
      assert.equal(cmp.concentrationDifferences[0]?.difference, 15)
      assert.equal(cmp.concentrationDifferences[1]?.difference, 50)
    } finally {
      if (dbConn) await dbConn.end().catch(() => {})
      if (adminConn) {
        await adminConn.query(`DROP DATABASE IF EXISTS \`${testDb}\``).catch(() => {})
        await adminConn.end().catch(() => {})
      }
    }
  })
})
