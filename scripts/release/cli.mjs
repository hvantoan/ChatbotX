#!/usr/bin/env node
/**
 * Command-line half of the auto-release workflow: reads git, writes the
 * version bump and `CHANGELOG.md`. All decision logic lives in `lib.mjs`.
 *
 *   node scripts/release/cli.mjs plan  [--plan-file p] [--section-file s]
 *   node scripts/release/cli.mjs apply --version X.Y.Z [--date YYYY-MM-DD]
 *                                      [--dry-run]
 *
 * `plan` never writes to the repository; it only reports what the release
 * would be, which is what `workflow_dispatch` with `dry_run: true` prints.
 */

import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildChangelogSection,
  DEFAULT_CHANGELOG_HEADER,
  formatDate,
  nextVersion,
  parseCommits,
  resolveBump,
  upsertChangelog,
  withoutReleaseCommits,
} from "./lib.mjs"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const CHANGELOG_PATH = join(REPO_ROOT, "CHANGELOG.md")
const ROOT_MANIFEST = join(REPO_ROOT, "package.json")

/** The `"version": "…"` field of a manifest. */
const VERSION_FIELD_PATTERN = /"version"\s*:\s*"[^"]*"/

/** The `"name": "…",` line, used only when a manifest has no version yet. */
const NAME_FIELD_PATTERN = /("name"\s*:\s*"[^"]*",)/

/** Leading `v` on a release tag, as in `v2.2.0`. */
const LEADING_V_PATTERN = /^v/

/** @param {string[]} args */
function git(args) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })
}

/** Nearest `v*` tag reachable from HEAD, or `null` before the first release. */
function latestReleaseTag() {
  try {
    return git([
      "describe",
      "--tags",
      "--abbrev=0",
      "--match",
      "v[0-9]*",
    ]).trim()
  } catch {
    return null
  }
}

/** @param {string} range e.g. `v2.2.0..HEAD` */
function readCommits(range) {
  const FIELD = "\u001f"
  const RECORD = "\u001e"
  const raw = git(["log", `--format=%h${FIELD}%s${FIELD}%b${RECORD}`, range])

  return raw
    .split(RECORD)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [sha, subject, body] = chunk.split(FIELD)
      return { sha: sha || "", subject: subject || "", body: body || "" }
    })
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"))
}

/** Version of the last release, used only before the first `v*` tag exists. */
function currentVersionFromRepo() {
  const manifest = readJson(ROOT_MANIFEST)
  return String(manifest.version || "0.0.0")
}

/** Every `apps/<name>/package.json` — the manifests a release writes. */
function appManifests() {
  const appsDir = join(REPO_ROOT, "apps")
  if (!existsSync(appsDir)) {
    return []
  }
  return readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(appsDir, entry.name, "package.json"))
    .filter((path) => existsSync(path))
    .sort()
}

/**
 * Rewrites only the `version` line, so a release commit never reformats a
 * manifest. Falls back to inserting the field after `name`.
 */
function setManifestVersion(text, version) {
  if (VERSION_FIELD_PATTERN.test(text)) {
    return text.replace(VERSION_FIELD_PATTERN, `"version": "${version}"`)
  }
  return text.replace(NAME_FIELD_PATTERN, `$1\n  "version": "${version}",`)
}

/** @param {string} version */
function writePackageVersions(version, { dryRun = false } = {}) {
  const written = []
  for (const path of [ROOT_MANIFEST, ...appManifests()]) {
    const before = readFileSync(path, "utf8")
    const after = setManifestVersion(before, version)
    if (after !== before && !dryRun) {
      writeFileSync(path, after)
    }
    written.push(path.replace(`${REPO_ROOT}/`, ""))
  }
  return written
}

/** @param {{ version: string, date: string }} release */
function writeChangelog({ version, section }, { dryRun = false } = {}) {
  const existing = existsSync(CHANGELOG_PATH)
    ? readFileSync(CHANGELOG_PATH, "utf8")
    : DEFAULT_CHANGELOG_HEADER
  const { content, changed } = upsertChangelog(existing, { version, section })
  if (changed && !dryRun) {
    writeFileSync(CHANGELOG_PATH, content)
  }
  return { changed, path: "CHANGELOG.md" }
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const [command = "plan", ...rest] = argv
  const flags = { command, dryRun: false }
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    if (arg === "--dry-run") {
      flags.dryRun = true
      continue
    }
    const value = rest[index + 1]
    if (arg === "--version") {
      flags.version = value
    } else if (arg === "--date") {
      flags.date = value
    } else if (arg === "--plan-file") {
      flags.planFile = value
    } else if (arg === "--section-file") {
      flags.sectionFile = value
    } else if (arg === "--repo-url") {
      flags.repoUrl = value
    } else {
      continue
    }
    index += 1
  }
  return flags
}

function buildPlan({ repoUrl }) {
  const tag = latestReleaseTag()
  const baseVersion = tag
    ? tag.replace(LEADING_V_PATTERN, "")
    : currentVersionFromRepo()
  const commits = readCommits(tag ? `${tag}..HEAD` : "HEAD")
  const entries = withoutReleaseCommits(parseCommits(commits))
  const bump = resolveBump(entries)
  const version = nextVersion(baseVersion, bump)
  const date = formatDate()
  const section = buildChangelogSection({ version, date, entries, repoUrl })

  return {
    baseTag: tag,
    baseVersion,
    bump,
    version,
    tag: `v${version}`,
    date,
    commitCount: entries.length,
    breakingCommits: entries
      .filter((entry) => entry.breaking)
      .map((entry) => `${entry.sha} ${entry.subject}`),
    section,
  }
}

function runPlan(flags) {
  const repoUrl = flags.repoUrl || process.env.REPO_URL || ""
  const plan = buildPlan({ repoUrl })
  const { section, ...summary } = plan

  if (flags.planFile) {
    writeFileSync(flags.planFile, `${JSON.stringify(plan, null, 2)}\n`)
  }
  if (flags.sectionFile) {
    writeFileSync(flags.sectionFile, section)
  }

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  process.stdout.write(`\n${section}`)
  return plan
}

function runApply(flags) {
  if (!flags.version) {
    throw new Error("apply requires --version X.Y.Z")
  }
  const date = formatDate(flags.date)
  const entries = withoutReleaseCommits(
    parseCommits(
      readCommits(latestReleaseTag() ? `${latestReleaseTag()}..HEAD` : "HEAD"),
    ),
  )
  const section = buildChangelogSection({
    version: flags.version,
    date,
    entries,
    repoUrl: flags.repoUrl || process.env.REPO_URL || "",
  })

  const manifests = writePackageVersions(flags.version, {
    dryRun: flags.dryRun,
  })
  const changelog = writeChangelog(
    { version: flags.version, section },
    { dryRun: flags.dryRun },
  )

  process.stdout.write(
    `${JSON.stringify(
      {
        version: flags.version,
        date,
        dryRun: flags.dryRun,
        manifests,
        changelog,
      },
      null,
      2,
    )}\n`,
  )
}

const flags = parseArgs(process.argv.slice(2))

try {
  if (flags.command === "plan") {
    runPlan(flags)
  } else if (flags.command === "apply") {
    runApply(flags)
  } else {
    throw new Error(`Unknown command "${flags.command}" (expected plan|apply)`)
  }
} catch (error) {
  process.stderr.write(`::error::${error.message}\n`)
  process.exit(1)
}
