import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
// @ts-expect-error ESM script module without separate .d.ts
import { syncGitRepository } from "../../scripts/git-sync.mjs"

function git(cwd: string, args: string[]): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true })
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${res.stderr || res.stdout}`)
  }
  return (res.stdout || "").trim()
}

function createCrossDeviceFixture() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "hepatotea-git-sync-"))
  const remoteDir = path.join(tmpRoot, "origin.git")
  const authorDir = path.join(tmpRoot, "author")
  const clientDir = path.join(tmpRoot, "client-laptop")

  mkdirSync(remoteDir, { recursive: true })
  git(remoteDir, ["init", "--bare", "--initial-branch=main"])

  git(tmpRoot, ["clone", remoteDir, authorDir])
  git(authorDir, ["config", "user.name", "Test Author"])
  git(authorDir, ["config", "user.email", "author@example.com"])
  git(authorDir, ["checkout", "-B", "main"])

  writeFileSync(
    path.join(authorDir, ".gitignore"),
    ".env.local\n.docking-artifacts/\n.local-backups/\n__pycache__/\n*.py[cod]\n*$py.class\n",
    "utf8",
  )
  writeFileSync(path.join(authorDir, ".env.example"), "MYSQL_HOST=localhost\nMYSQL_PORT=3306\n", "utf8")
  writeFileSync(path.join(authorDir, "next.config.ts"), "export default { reactStrictMode: true }\n", "utf8")
  git(authorDir, ["add", "."])
  git(authorDir, ["commit", "-m", "Initial baseline"])
  git(authorDir, ["push", "-u", "origin", "main"])

  // Clone onto simulated second device ("client laptop")
  git(tmpRoot, ["clone", "-b", "main", remoteDir, clientDir])
  git(clientDir, ["config", "user.name", "Client Laptop"])
  git(clientDir, ["config", "user.email", "client@example.com"])

  // Create protected local-only files on client laptop
  writeFileSync(path.join(clientDir, ".env.local"), "MYSQL_PASSWORD=super-secret-local\nTOGETHER_API_KEY=local-key\n", "utf8")
  mkdirSync(path.join(clientDir, ".docking-artifacts"), { recursive: true })
  writeFileSync(path.join(clientDir, ".docking-artifacts", "ligand.pdbqt"), "ATOM 1 C LIG 1\n", "utf8")

  // Push a newer commit from author to origin/main that touches .env.example & next.config.ts
  writeFileSync(path.join(authorDir, ".env.example"), "MYSQL_HOST=localhost\nMYSQL_PORT=3306\nADMET_API_URL=http://127.0.0.1:8000\n", "utf8")
  writeFileSync(path.join(authorDir, "next.config.ts"), "export default { reactStrictMode: true, poweredByHeader: false }\n", "utf8")
  git(authorDir, ["add", ".env.example", "next.config.ts"])
  git(authorDir, ["commit", "-m", "Latest HEPATOTEA release"])
  git(authorDir, ["push", "origin", "main"])
  const latestRemoteSha = git(authorDir, ["rev-parse", "HEAD"])

  return {
    tmpRoot,
    remoteDir,
    authorDir,
    clientDir,
    latestRemoteSha,
    cleanup: () => rmSync(tmpRoot, { recursive: true, force: true }),
  }
}

describe("Cross-Device Git Update & Setup Synchronization", () => {
  it("Scenario 1 (Clean working directory): pulls origin/main cleanly, verifies HEAD, and preserves local config & artifacts", async () => {
    const fx = createCrossDeviceFixture()
    try {
      const result = await syncGitRepository({
        cwd: fx.clientDir,
        remote: "origin",
        branch: "main",
        interactive: false,
      })

      assert.equal(result.ok, true)
      assert.equal(result.synced, true)
      assert.equal(result.commit, fx.latestRemoteSha)
      assert.equal(git(fx.clientDir, ["rev-parse", "HEAD"]), fx.latestRemoteSha)
      assert.match(readFileSync(path.join(fx.clientDir, "next.config.ts"), "utf8"), /poweredByHeader: false/)
      // Local secrets and docking artifacts must remain untouched
      assert.equal(
        readFileSync(path.join(fx.clientDir, ".env.local"), "utf8"),
        "MYSQL_PASSWORD=super-secret-local\nTOGETHER_API_KEY=local-key\n",
      )
      assert.equal(
        readFileSync(path.join(fx.clientDir, ".docking-artifacts", "ligand.pdbqt"), "utf8"),
        "ATOM 1 C LIG 1\n",
      )
    } finally {
      fx.cleanup()
    }
  })

  it("Scenario 2 (Modified .env.example & next.config.ts): stops before pull, preserves local edits, and never falsely reports sync", async () => {
    const fx = createCrossDeviceFixture()
    try {
      const localEnvExample = "MYSQL_HOST=127.0.0.1\n# local edit\n"
      const localNextConfig = "export default { reactStrictMode: false }\n"
      writeFileSync(path.join(fx.clientDir, ".env.example"), localEnvExample, "utf8")
      writeFileSync(path.join(fx.clientDir, "next.config.ts"), localNextConfig, "utf8")

      const headBefore = git(fx.clientDir, ["rev-parse", "HEAD"])

      const result = await syncGitRepository({
        cwd: fx.clientDir,
        remote: "origin",
        branch: "main",
        interactive: false,
      })

      assert.equal(result.ok, false)
      assert.equal(result.synced, false)
      assert.equal(result.reason, "dirty_working_tree")
      assert.deepEqual([...result.dirtyFiles].sort(), [".env.example", "next.config.ts"])
      assert.match(result.instructions, /\.env\.example/)
      assert.match(result.instructions, /next\.config\.ts/)
      assert.match(result.instructions, /git stash push/)
      assert.match(result.instructions, /\.\/setup\.bat --stash/)

      // Verify local edits and local secrets were NOT discarded or overwritten
      assert.equal(readFileSync(path.join(fx.clientDir, ".env.example"), "utf8"), localEnvExample)
      assert.equal(readFileSync(path.join(fx.clientDir, "next.config.ts"), "utf8"), localNextConfig)
      assert.equal(git(fx.clientDir, ["rev-parse", "HEAD"]), headBefore)
      assert.equal(
        readFileSync(path.join(fx.clientDir, ".env.local"), "utf8"),
        "MYSQL_PASSWORD=super-secret-local\nTOGETHER_API_KEY=local-key\n",
      )
    } finally {
      fx.cleanup()
    }
  })

  it("Scenario 3 (Safe backup + stash via --stash): backs up & stashes tracked changes, pulls origin/main, preserves .env.local & artifacts", async () => {
    const fx = createCrossDeviceFixture()
    try {
      const localEnvExample = "MYSQL_HOST=127.0.0.1\n# local edit\n"
      const localNextConfig = "export default { reactStrictMode: false }\n"
      writeFileSync(path.join(fx.clientDir, ".env.example"), localEnvExample, "utf8")
      writeFileSync(path.join(fx.clientDir, "next.config.ts"), localNextConfig, "utf8")

      const result = await syncGitRepository({
        cwd: fx.clientDir,
        remote: "origin",
        branch: "main",
        allowStash: true,
        interactive: false,
      })

      assert.equal(result.ok, true)
      assert.equal(result.synced, true)
      assert.equal(result.stashed, true)
      assert.equal(result.commit, fx.latestRemoteSha)
      assert.ok(result.backupDir && existsSync(result.backupDir))

      // Backups on disk contain the exact pre-pull local modifications
      assert.equal(readFileSync(path.join(result.backupDir, ".env.example"), "utf8"), localEnvExample)
      assert.equal(readFileSync(path.join(result.backupDir, "next.config.ts"), "utf8"), localNextConfig)

      // Git stash also recorded the backup
      const stashList = git(fx.clientDir, ["stash", "list"])
      assert.match(stashList, /hepatotea-setup-backup-/)

      // Local secrets and docking artifacts were never touched
      assert.equal(
        readFileSync(path.join(fx.clientDir, ".env.local"), "utf8"),
        "MYSQL_PASSWORD=super-secret-local\nTOGETHER_API_KEY=local-key\n",
      )
      assert.equal(
        readFileSync(path.join(fx.clientDir, ".docking-artifacts", "ligand.pdbqt"), "utf8"),
        "ATOM 1 C LIG 1\n",
      )
    } finally {
      fx.cleanup()
    }
  })

  it("Scenario 4 (Diverged local branch): fails safely without discarding local commits or falsely reporting sync", async () => {
    const fx = createCrossDeviceFixture()
    try {
      writeFileSync(path.join(fx.clientDir, "local-note.txt"), "unpushed commit\n", "utf8")
      git(fx.clientDir, ["add", "local-note.txt"])
      git(fx.clientDir, ["commit", "-m", "Local unpushed commit"])
      const localSha = git(fx.clientDir, ["rev-parse", "HEAD"])

      const result = await syncGitRepository({
        cwd: fx.clientDir,
        remote: "origin",
        branch: "main",
        interactive: false,
      })

      assert.equal(result.ok, false)
      assert.equal(result.synced, false)
      assert.equal(result.reason, "pull_failed")
      assert.equal(git(fx.clientDir, ["rev-parse", "HEAD"]), localSha)
      assert.equal(existsSync(path.join(fx.clientDir, "local-note.txt")), true)
    } finally {
      fx.cleanup()
    }
  })

  it("Scenario 5 (Modified tracked Python cache file): blocks safely by default and recovers cleanly with --stash", async () => {
    const fx = createCrossDeviceFixture()
    try {
      // Simulate a legacy commit where a .pyc file was force-tracked before untracking
      const pycacheRel = path.join("services", "admet-api", "__pycache__", "app.cpython-311.pyc")
      const authorPyc = path.join(fx.authorDir, pycacheRel)
      mkdirSync(path.dirname(authorPyc), { recursive: true })
      writeFileSync(authorPyc, "old-bytecode-v1", "utf8")
      git(fx.authorDir, ["add", "-f", pycacheRel])
      git(fx.authorDir, ["commit", "-m", "Legacy tracked pyc"])
      git(fx.authorDir, ["push", "origin", "main"])

      // Client pulls legacy commit, then Python regenerates the tracked .pyc locally
      git(fx.clientDir, ["pull", "--ff-only", "origin", "main"])
      const clientPyc = path.join(fx.clientDir, pycacheRel)
      writeFileSync(clientPyc, "regenerated-local-bytecode-v2", "utf8")

      // Upstream now untracks the .pyc file (matching our permanent fix)
      git(fx.authorDir, ["rm", "--cached", pycacheRel])
      git(fx.authorDir, ["commit", "-m", "Untrack Python bytecode cache"])
      git(fx.authorDir, ["push", "origin", "main"])
      const fixedRemoteSha = git(fx.authorDir, ["rev-parse", "HEAD"])

      // Default run stops safely and reports the tracked .pyc file
      const blocked = await syncGitRepository({
        cwd: fx.clientDir,
        remote: "origin",
        branch: "main",
        interactive: false,
      })
      assert.equal(blocked.ok, false)
      assert.equal(blocked.reason, "dirty_working_tree")
      assert.ok(blocked.dirtyFiles.some((f: string) => f.includes("app.cpython-311.pyc")))

      // Running with --stash safely backs up + stashes and syncs to the untracked commit
      const synced = await syncGitRepository({
        cwd: fx.clientDir,
        remote: "origin",
        branch: "main",
        allowStash: true,
        interactive: false,
      })
      assert.equal(synced.ok, true)
      assert.equal(synced.synced, true)
      assert.equal(synced.stashed, true)
      assert.equal(synced.commit, fixedRemoteSha)
    } finally {
      fx.cleanup()
    }
  })

  it("Scenario 6 (Untracked/ignored Python cache files): regenerated __pycache__/*.pyc never blocks git pull", async () => {
    const fx = createCrossDeviceFixture()
    try {
      // Simulate Python running ADMET/docking services locally and generating __pycache__ files
      const pyc1 = path.join(fx.clientDir, "services", "admet-api", "__pycache__", "app.cpython-311.pyc")
      const pyc2 = path.join(fx.clientDir, "services", "docking", "__pycache__", "worker.cpython-314.pyc")
      mkdirSync(path.dirname(pyc1), { recursive: true })
      mkdirSync(path.dirname(pyc2), { recursive: true })
      writeFileSync(pyc1, "runtime-bytecode-1", "utf8")
      writeFileSync(pyc2, "runtime-bytecode-2", "utf8")

      const result = await syncGitRepository({
        cwd: fx.clientDir,
        remote: "origin",
        branch: "main",
        interactive: false,
      })

      assert.equal(result.ok, true)
      assert.equal(result.synced, true)
      assert.equal(result.commit, fx.latestRemoteSha)
      // Generated local cache files remain ignored and undisturbed
      assert.equal(existsSync(pyc1), true)
      assert.equal(existsSync(pyc2), true)
    } finally {
      fx.cleanup()
    }
  })
})
