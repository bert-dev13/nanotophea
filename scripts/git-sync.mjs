import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import path from "node:path"
import readline from "node:readline"

/**
 * Runs a git command synchronously in `cwd` without invoking a shell.
 */
function runGit(cwd, args) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  })
  return {
    status: res.status ?? 1,
    stdout: (res.stdout || "").trim(),
    rawStdout: res.stdout || "",
    stderr: (res.stderr || "").trim(),
    error: res.error ?? null,
  }
}

/**
 * Parses `git status --porcelain --untracked-files=no` output into affected file paths.
 */
export function parseTrackedDirtyFiles(porcelainOutput) {
  const files = []
  for (const rawLine of (porcelainOutput || "").split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue
    const code = rawLine.slice(0, 2)
    if (code === "??" || code === "!!") continue
    let filePath = rawLine.slice(3).trim()
    // Handle rename format: "old/path -> new/path"
    if (filePath.includes(" -> ")) {
      filePath = filePath.split(" -> ").pop().trim()
    }
    // Strip surrounding quotes if git quoted a path with spaces
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1)
    }
    if (filePath) files.push(filePath)
  }
  return files
}

function makeBackupTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0")
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/**
 * Copies modified tracked files to `.local-backups/<timestamp>/` so local edits
 * are preserved on disk in addition to `git stash`.
 * Never touches `.env.local`, `.docking-artifacts/`, or other ignored/untracked files.
 */
export function backupTrackedFiles(cwd, relativePaths, timestamp = makeBackupTimestamp()) {
  const backupRoot = path.join(cwd, ".local-backups", timestamp)
  mkdirSync(backupRoot, { recursive: true })
  const backedUp = []
  for (const rel of relativePaths) {
    const src = path.join(cwd, rel)
    if (!existsSync(src)) continue
    const dst = path.join(backupRoot, rel)
    mkdirSync(path.dirname(dst), { recursive: true })
    copyFileSync(src, dst)
    backedUp.push(rel)
  }
  return { backupDir: backupRoot, backedUp }
}

function promptYesNo(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    })
    rl.question(question, (answer) => {
      rl.close()
      const normalized = (answer || "").trim().toLowerCase()
      resolve(normalized === "y" || normalized === "yes")
    })
  })
}

export function formatDirtyTreeInstructions(dirtyFiles, remote = "origin", branch = "main") {
  const fileArgs = dirtyFiles.map((f) => (f.includes(" ") ? `"${f}"` : f)).join(" ")
  return [
    "Local uncommitted changes were detected in tracked files:",
    ...dirtyFiles.map((f) => `  - ${f}`),
    "",
    "Setup stopped BEFORE pulling so your local changes are never discarded or overwritten.",
    "Note: .env.local, database records, user uploads, and .docking-artifacts/ are untouched.",
    "",
    "Option 1 (Recommended — Safe automatic backup + stash, then sync):",
    "  ./setup.bat --stash",
    "",
    "Option 2 (Manual PowerShell commands):",
    `  git stash push -m "local-backup-before-pull" -- ${fileArgs || "."}`,
    `  git pull --ff-only ${remote} ${branch}`,
    "  ./setup.bat",
    "  # To inspect or restore your stashed changes later:",
    "  git stash list",
    "  git stash show -p",
    "",
    "Option 3 (Continue offline without syncing from Git — NOT recommended for updates):",
    "  ./setup.bat --skip-git",
  ].join("\n")
}

/**
 * Safely synchronizes a HEPATOTEA checkout with `origin/main`.
 *
 * Guarantees:
 * - Never discards, resets, or overwrites local modifications.
 * - Never touches `.env.local`, database credentials, uploads, or `.docking-artifacts/`.
 * - Stops and returns `{ ok: false }` if tracked local changes exist (unless user explicitly confirms stash or passes `allowStash: true`).
 * - Uses `git pull --ff-only` and verifies `HEAD === origin/main` after pulling.
 */
export async function syncGitRepository(options) {
  const {
    cwd,
    remote = "origin",
    branch = "main",
    skipGit = false,
    allowStash = false,
    interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
    promptConfirm = promptYesNo,
  } = options

  if (skipGit) {
    return {
      ok: true,
      skipped: true,
      synced: false,
      reason: "skipped_by_flag",
      message: "Git synchronization skipped (--skip-git). Local working tree may not match origin/main.",
    }
  }

  if (!existsSync(path.join(cwd, ".git"))) {
    return {
      ok: false,
      skipped: false,
      synced: false,
      reason: "not_a_git_repo",
      message: "This directory is not a Git repository (.git folder not found).",
      instructions:
        "Clone HEPATOTEA with Git or pass `./setup.bat --skip-git` if running from a source archive.",
    }
  }

  const gitVer = runGit(cwd, ["--version"])
  if (gitVer.status !== 0) {
    return {
      ok: false,
      skipped: false,
      synced: false,
      reason: "git_missing",
      message: "Git is not installed or not available in PATH.",
      instructions: "Install Git for Windows from https://git-scm.com/download/win and re-run `./setup.bat`.",
    }
  }

  // 1. Check current branch
  const branchRes = runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])
  const currentBranch = branchRes.stdout || "HEAD"
  if (branchRes.status !== 0) {
    return {
      ok: false,
      skipped: false,
      synced: false,
      reason: "git_status_failed",
      message: `Unable to determine active Git branch: ${branchRes.stderr || "unknown error"}`,
    }
  }

  // 2. Detect tracked uncommitted changes BEFORE attempting fetch/pull
  const statusRes = runGit(cwd, ["status", "--porcelain", "--untracked-files=no"])
  if (statusRes.status !== 0) {
    return {
      ok: false,
      skipped: false,
      synced: false,
      reason: "git_status_failed",
      message: `Unable to inspect Git working tree: ${statusRes.stderr || "unknown error"}`,
    }
  }

  const dirtyFiles = parseTrackedDirtyFiles(statusRes.rawStdout)
  let backupInfo = null
  let stashed = false

  if (dirtyFiles.length > 0) {
    let shouldStash = Boolean(allowStash)

    if (!shouldStash && interactive) {
      console.log("")
      console.log("  \x1b[33m[WARN]\x1b[0m Local uncommitted changes detected in tracked files:")
      for (const file of dirtyFiles) {
        console.log(`         - ${file}`)
      }
      console.log("         (.env.local, database data, and .docking-artifacts/ are never modified.)")
      shouldStash = await promptConfirm(
        "  Create a safe backup (.local-backups/) + git stash before pulling origin/main? [y/N]: ",
      )
    }

    if (!shouldStash) {
      return {
        ok: false,
        skipped: false,
        synced: false,
        reason: "dirty_working_tree",
        dirtyFiles,
        message: `Git pull blocked by uncommitted local changes in ${dirtyFiles.length} tracked file(s): ${dirtyFiles.join(", ")}`,
        instructions: formatDirtyTreeInstructions(dirtyFiles, remote, branch),
      }
    }

    // Safe backup on disk + tracked-only git stash (never touches untracked/ignored files)
    const stamp = makeBackupTimestamp()
    try {
      backupInfo = backupTrackedFiles(cwd, dirtyFiles, stamp)
    } catch (err) {
      return {
        ok: false,
        skipped: false,
        synced: false,
        reason: "backup_failed",
        dirtyFiles,
        message: `Failed to back up local changes before stashing: ${err instanceof Error ? err.message : String(err)}`,
        instructions:
          "Setup stopped before stashing or pulling so no local changes were lost. Check disk space and file permissions, then re-run `./setup.bat --stash`.",
      }
    }
    const stashRes = runGit(cwd, [
      "stash",
      "push",
      "-m",
      `hepatotea-setup-backup-${stamp}`,
      "--",
      ...dirtyFiles,
    ])
    if (stashRes.status !== 0) {
      return {
        ok: false,
        skipped: false,
        synced: false,
        reason: "stash_failed",
        dirtyFiles,
        backupDir: backupInfo.backupDir,
        message: `Failed to stash local changes: ${stashRes.stderr || stashRes.stdout}`,
        instructions: `Your files were safely copied to ${backupInfo.backupDir}. Inspect 'git status' and resolve before re-running ./setup.bat.`,
      }
    }
    stashed = true
  }

  // 3. Ensure we are on the expected branch before pulling
  if (currentBranch !== branch) {
    return {
      ok: false,
      skipped: false,
      synced: false,
      reason: "wrong_branch",
      currentBranch,
      expectedBranch: branch,
      message: `Current Git branch is '${currentBranch}', expected '${branch}'.`,
      instructions: [
        `Switch to '${branch}' before running setup:`,
        `  git checkout ${branch}`,
        `  ./setup.bat`,
      ].join("\n"),
    }
  }

  // 4. Fetch latest remote refs
  const fetchRes = runGit(cwd, ["fetch", remote, branch])
  if (fetchRes.status !== 0) {
    return {
      ok: false,
      skipped: false,
      synced: false,
      reason: "fetch_failed",
      message: `Failed to fetch ${remote}/${branch}: ${fetchRes.stderr || fetchRes.stdout}`,
      instructions: [
        "Check your internet connection and Git remote credentials, then retry:",
        `  git fetch ${remote} ${branch}`,
        "  ./setup.bat",
      ].join("\n"),
    }
  }

  // 5. Safe fast-forward pull (never silently overwrites or creates surprise merge commits)
  const pullRes = runGit(cwd, ["pull", "--ff-only", remote, branch])
  if (pullRes.status !== 0) {
    return {
      ok: false,
      skipped: false,
      synced: false,
      reason: "pull_failed",
      message: `git pull --ff-only ${remote} ${branch} failed: ${pullRes.stderr || pullRes.stdout}`,
      instructions: [
        `Your local '${branch}' branch could not fast-forward to ${remote}/${branch}.`,
        "Inspect the difference before updating (never use --hard without backing up):",
        `  git status`,
        `  git log --oneline --left-right --graph HEAD...${remote}/${branch}`,
        `  git pull --rebase ${remote} ${branch}`,
        "  ./setup.bat",
      ].join("\n"),
    }
  }

  // 6. Strictly verify HEAD === origin/main
  const localHead = runGit(cwd, ["rev-parse", "HEAD"])
  const remoteHead = runGit(cwd, ["rev-parse", `${remote}/${branch}`])
  if (localHead.status !== 0 || remoteHead.status !== 0 || !localHead.stdout || localHead.stdout !== remoteHead.stdout) {
    return {
      ok: false,
      skipped: false,
      synced: false,
      reason: "head_mismatch",
      localCommit: localHead.stdout || null,
      remoteCommit: remoteHead.stdout || null,
      message: `Local HEAD (${(localHead.stdout || "").slice(0, 7)}) does not match ${remote}/${branch} (${(remoteHead.stdout || "").slice(0, 7)}).`,
      instructions: [
        `Verify branch synchronization with:`,
        `  git status`,
        `  git log -n 3 --oneline`,
        `  git log -n 3 --oneline ${remote}/${branch}`,
      ].join("\n"),
    }
  }

  const shortSha = localHead.stdout.slice(0, 7)
  const subjectRes = runGit(cwd, ["log", "-1", "--pretty=%s"])

  return {
    ok: true,
    skipped: false,
    synced: true,
    reason: "synced",
    branch: currentBranch,
    remote: `${remote}/${branch}`,
    commit: localHead.stdout,
    shortCommit: shortSha,
    commitSubject: subjectRes.stdout || "",
    stashed,
    dirtyFiles,
    backupDir: backupInfo?.backupDir ?? null,
    message: `Synchronized with ${remote}/${branch} at ${shortSha}${subjectRes.stdout ? ` (${subjectRes.stdout})` : ""}.`,
  }
}
