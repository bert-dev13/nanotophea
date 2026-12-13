import { addIndexIfNotExists, type DbExecutor, type Migration } from "../lib/db/migration-helpers"

export const migration: Migration = {
  id: "007_cell_line_comparison_indexes",
  name: "Add composite indexes for multi-cell-line predictions, laboratory datasets, and cancer vs. normal comparisons",
  async up(conn: DbExecutor) {
    // 1. Cell lines by study and category (cancer / normal / other)
    await addIndexIfNotExists(conn, "cell_lines", "idx_cell_study_type", "study_id, line_type")

    // 2. Biological predictions by study, cell line, and endpoint
    await addIndexIfNotExists(conn, "biological_predictions", "idx_pred_study_cell_endpoint", "study_id, cell_line_id, endpoint")

    // 3. Laboratory datasets by study, cell line, and assay type
    await addIndexIfNotExists(conn, "laboratory_datasets", "idx_lab_study_cell_assay", "study_id, cell_line_id, assay_type")
  },
}

export default migration
