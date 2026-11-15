"""Server-side AutoDock Vina worker.

Reads a job directory prepared by the Node docking service.
Writes result.json. Does not invent affinities.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def fail(message: str, code: int = 1, detail: str | None = None) -> None:
    payload: dict[str, object] = {"ok": False, "error": message}
    if detail:
        payload["detail"] = detail[-12000:]
    out = Path(sys.argv[1]) / "result.json" if len(sys.argv) > 1 else None
    if out:
        out.write_text(json.dumps(payload), encoding="utf-8")
    print(json.dumps(payload))
    raise SystemExit(code)


def which(name: str) -> str | None:
    return shutil.which(name)


def run(cmd: list[str], cwd: Path, timeout: int) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=cwd,
        text=True,
        capture_output=True,
        timeout=timeout,
        check=False,
    )


def command_detail(result: subprocess.CompletedProcess[str]) -> str:
    return ((result.stdout or "") + "\n" + (result.stderr or "")).strip()


def get_project_root() -> Path:
    return Path(__file__).resolve().parent.parent.parent


def tool(*names: str) -> str | None:
    # 1. Beside sys.executable
    scripts = Path(sys.executable).resolve().parent
    for name in names:
        candidate = scripts / name
        if candidate.exists():
            return str(candidate)
    # 2. In project .adme-venv/Scripts or .docking-venv/Scripts
    root = get_project_root()
    for venv_name in (".adme-venv", ".docking-venv"):
        candidate_dir = root / venv_name / ("Scripts" if sys.platform == "win32" else "bin")
        for name in names:
            candidate = candidate_dir / name
            if candidate.exists():
                return str(candidate)
    # 3. In system PATH
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    return None


def prepare_ligand(work: Path, timeout: int) -> str:
    meeko = tool("mk_prepare_ligand.py", "mk_prepare_ligand.exe")
    obabel = tool("obabel", "obabel.exe")
    if meeko:
        result = run([meeko, "-i", "ligand.sdf", "-o", "ligand.pdbqt"], work, timeout)
        tool_name = meeko
    elif obabel:
        result = run([obabel, "ligand.sdf", "-O", "ligand.pdbqt", "-h"], work, timeout)
        tool_name = "Open Babel"
    else:
        fail("ligand preparation failure")
        return ""
    if result.returncode != 0 or not (work / "ligand.pdbqt").exists():
        fail("ligand preparation failure", detail=command_detail(result))
    return tool_name


def prepare_receptor(work: Path, timeout: int) -> str:
    meeko = tool("mk_prepare_receptor.py", "mk_prepare_receptor.exe")
    obabel = tool("obabel", "obabel.exe")
    if meeko:
        result = run(
            [meeko, "--read_pdb", "receptor.pdb", "-o", "receptor", "-p", "receptor.pdbqt", "--default_altloc", "A", "-x"],
            work,
            timeout,
        )
        tool_name = meeko
    elif obabel:
        result = run([obabel, "receptor.pdb", "-O", "receptor.pdbqt", "-xr"], work, timeout)
        tool_name = "Open Babel"
    else:
        fail("receptor preparation failure")
        return ""
    if result.returncode != 0 or not (work / "receptor.pdbqt").exists():
        fail("receptor preparation failure", detail=command_detail(result))
    return tool_name


def get_vina_path() -> str | None:
    vina = os.environ.get("VINA_BIN")
    if vina and Path(vina).exists():
        return vina
    project_vina = get_project_root() / "tools" / "vina" / ("vina.exe" if sys.platform == "win32" else "vina")
    if project_vina.exists():
        return str(project_vina)
    return which("vina") or which("vina.exe")


def main() -> None:
    if len(sys.argv) < 2:
        fail("Vina execution failure")
    work = Path(sys.argv[1])
    job_path = work / "job.json"
    if not job_path.exists():
        fail("Vina execution failure")
    job = json.loads(job_path.read_text(encoding="utf-8"))
    timeout = int(job.get("timeoutSeconds") or 900)
    mode = str(job.get("mode") or "dock").strip().lower()
    timings: dict[str, float] = {}

    # Prep-only modes: build PDBQT once, exit before Vina so Node can cache and reuse.
    if mode in ("prep_ligand", "prep_receptor", "prep_both"):
        t0 = __import__("time").perf_counter()
        ligand_tool = "skipped"
        receptor_tool = "skipped"
        if mode in ("prep_ligand", "prep_both"):
            (work / "stage.txt").write_text("Preparing ligand", encoding="utf-8")
            if not (work / "ligand.pdbqt").exists():
                ligand_tool = prepare_ligand(work, timeout)
            else:
                ligand_tool = "cached_ligand_pdbqt"
        if mode in ("prep_receptor", "prep_both"):
            (work / "stage.txt").write_text("Preparing receptor", encoding="utf-8")
            if not (work / "receptor.pdbqt").exists():
                receptor_tool = prepare_receptor(work, timeout)
            else:
                receptor_tool = "cached_receptor_pdbqt"
        timings["prepSeconds"] = round(__import__("time").perf_counter() - t0, 3)
        (work / "stage.txt").write_text("Generating PDBQT", encoding="utf-8")
        payload = {
            "ok": True,
            "mode": mode,
            "ligandTool": ligand_tool,
            "receptorTool": receptor_tool,
            "timings": timings,
        }
        (work / "result.json").write_text(json.dumps(payload), encoding="utf-8")
        print(json.dumps(payload))
        return

    vina = get_vina_path()
    if not vina:
        fail("Docking engine unavailable")

    config = job["configuration"]
    # Limit threads per Vina process so concurrent jobs do not oversubscribe every core.
    cpu = int(job.get("cpu") or 0)
    conf_lines = [
        "receptor = receptor.pdbqt",
        "ligand = ligand.pdbqt",
        f"center_x = {config['centerX']}",
        f"center_y = {config['centerY']}",
        f"center_z = {config['centerZ']}",
        f"size_x = {config['sizeX']}",
        f"size_y = {config['sizeY']}",
        f"size_z = {config['sizeZ']}",
        f"exhaustiveness = {config['exhaustiveness']}",
        f"num_modes = {config['numModes']}",
        f"energy_range = {config['energyRange']}",
        "out = poses.pdbqt",
    ]
    if cpu > 0:
        conf_lines.append(f"cpu = {cpu}")
    conf = "\n".join(conf_lines) + "\n"
    (work / "vina.txt").write_text(conf, encoding="utf-8")
    ligand_cached = (work / "ligand.pdbqt").exists()
    receptor_cached = (work / "receptor.pdbqt").exists()
    t_prep = __import__("time").perf_counter()
    if ligand_cached and receptor_cached:
        (work / "stage.txt").write_text("Generating PDBQT", encoding="utf-8")
        ligand_tool = "cached_ligand_pdbqt"
        receptor_tool = "cached_receptor_pdbqt"
    else:
        (work / "stage.txt").write_text("Preparing ligand", encoding="utf-8")
        ligand_tool = prepare_ligand(work, timeout) if not ligand_cached else "cached_ligand_pdbqt"
        (work / "stage.txt").write_text("Preparing receptor", encoding="utf-8")
        receptor_tool = prepare_receptor(work, timeout) if not receptor_cached else "cached_receptor_pdbqt"
        (work / "stage.txt").write_text("Generating PDBQT", encoding="utf-8")
    timings["prepSeconds"] = round(__import__("time").perf_counter() - t_prep, 3)
    (work / "stage.txt").write_text("Running AutoDock Vina", encoding="utf-8")
    t_vina = __import__("time").perf_counter()
    try:
        result = run([vina, "--config", "vina.txt"], work, timeout)
    except subprocess.TimeoutExpired:
        fail("timeout")
        return
    timings["vinaSeconds"] = round(__import__("time").perf_counter() - t_vina, 3)
    log = (result.stdout or "") + ("\n" + result.stderr if result.stderr else "")
    (work / "vina.log").write_text(log, encoding="utf-8")
    if result.returncode != 0:
        fail("Vina execution failure", detail=log)
    version = run([vina, "--version"], work, 30)
    vina_version = (version.stdout or version.stderr or "").strip().splitlines()
    torsdof = 0
    try:
        for line in (work / "ligand.pdbqt").read_text(encoding="utf-8").splitlines():
            if line.upper().startswith("TORSDOF"):
                torsdof = int(line.split()[1])
                break
    except Exception:
        torsdof = 0
    payload = {
        "ok": True,
        "ligandTool": ligand_tool,
        "receptorTool": receptor_tool,
        "vinaVersion": vina_version[0] if vina_version else None,
        "ligandTorsdof": torsdof,
        "timings": timings,
    }
    (work / "result.json").write_text(json.dumps(payload), encoding="utf-8")
    print(json.dumps(payload))


if __name__ == "__main__":
    main()
