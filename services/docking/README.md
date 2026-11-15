# Docking worker

NANOTOPHEA does not dock in the browser. The study page calls `/api/scientific/docking/jobs`, which queues work for `services/docking/worker.py`.

The worker is idle until the server has all of the following:

- Python 3 (`py -3`, or `DOCKING_PYTHON`)
- AutoDock Vina on `PATH`, or `VINA_BIN` pointing at the executable
- Meeko (`mk_prepare_ligand.py` and `mk_prepare_receptor.py`) or Open Babel (`obabel`)

If any of those are missing, the API reports **Docking engine unavailable** and does not write a binding affinity.

Search-box coordinates come from a curated docking profile. The profile names the receptor and reference entity; the server calculates the box from the downloaded PDB and does not ask the researcher for coordinates.

Set `DOCKING_ARTIFACT_DIR` to keep ligand, receptor, configuration, Vina log, and pose files on disk. Without that directory, those files are not copied into Firestore. A successful run still stores the parsed mode table, and the best-pose coordinates when Vina returned them and they fit the result record.

On this workstation the tools live outside git:

- `tools/vina/vina.exe` (AutoDock Vina 1.2.7), referenced by `VINA_BIN`
- `.docking-venv` (Python 3.11, Meeko, RDKit, and Open Babel), referenced by `DOCKING_PYTHON`

`DOCKING_TIMEOUT_SECONDS` defaults to 900.

Queue controls:

- `DOCKING_MAX_CONCURRENT` — parallel Vina jobs (auto from CPU/memory, typically 2–4 on a workstation, hard cap 8). Override explicitly when needed.
- Each Vina process is limited to `floor(cores / concurrent)` CPUs so parallel jobs do not thrash every core.
- Ligand and receptor PDBQT preparations are cached and reused across pairs (same CID / same receptor prep options).
- Exhaustiveness / num_modes default from curated profiles (AutoDock Vina 1.2: 8 / 9 / 3). Override with `DOCKING_EXHAUSTIVENESS` / `DOCKING_NUM_MODES` for faster screening; values are stored on each run (affinities still come only from Vina).
- `DOCKING_STALE_MS` — heartbeat age before an orphan preparing/running job is marked interrupted (default 15 minutes)
- `DOCKING_PREP_CACHE_DIR` — optional cache for prepared ligand/receptor PDBQT files (falls back to `DOCKING_ARTIFACT_DIR/_prep_cache` or the OS temp dir)

Automatic recovery:

- On worker/module start, every 30s, and whenever the jobs API or SSE stream is opened, unfinished MySQL jobs are recovered.
- `waiting` jobs are re-queued into free worker slots (up to `DOCKING_MAX_CONCURRENT`).
- `preparing` / `running` jobs with a stale heartbeat (`DOCKING_ORPHAN_MS`, default 90s) are returned to `waiting` and resumed — they are **not** marked completed and are not fabricated.
- Starting a job uses an atomic DB claim (`waiting` → `preparing`) so the same pair cannot run in two workers.
- Heartbeats refresh `updated_at` while Vina runs so live workers are not reclaimed.
- Completed MySQL docking runs are left unchanged and reused when present.
