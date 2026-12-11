/**
 * Pure helpers behind the auto-release workflow (`auto-release.yml`).
 *
 * Nothing here touches git, the filesystem or the network, so every rule the
 * release depends on is unit-tested in `__tests__/lib.test.mjs`. The git/fs
 * side lives in `cli.mjs`.
 *
 * Version rule (the contract of the workflow):
 *   - any `!` in the conventional header, or a `BREAKING CHANGE:` /
 *     `BREAKING-CHANGE:` footer  -> major
 *   - otherwise any `feat`                                          -> minor
 *   - otherwise (fix, chore, ci, docs, a merge commit, a subject that is
 *     not conventional at all)                                     -> patch
 *
 * Non-conventional and merge subjects are deliberately patch-level: a release
 * must never fail because somebody merged a commit the parser does not
 * recognise.
 */

/** Conventional types accepted by `scripts/git-hooks/check-commit-msg.sh`. */
export const CONVENTIONAL_TYPES = new Set([
  "feat",
  "fix",
  "bugfix",
  "refactor",
  "docs",
  "style",
  "test",
  "chore",
  "ci",
  "perf",
  "build",
  "revert",
])

/** The `## [Unreleased]` slot every Keep a Changelog file starts with. */
export const UNRELEASED_HEADING = "## [Unreleased]"

/** Preamble used when `CHANGELOG.md` does not exist yet. */
export const DEFAULT_CHANGELOG_HEADER = [
  "# Changelog",
  "",
  "All notable changes to this project are documented in this file.",
  "",
  "The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),",
  "and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).",
].join("\n")

/** Changelog group order for a new release section. */
export const CHANGELOG_GROUPS = [
  { key: "added", title: "Added" },
  { key: "changed", title: "Changed" },
  { key: "fixed", title: "Fixed" },
  { key: "breaking", title: "Breaking Changes" },
]

// `type`, an optional `(scope)`, an optional `!`, then ": " and the subject.
// A merge commit ("Merge pull request #1 from x/y") never matches.
const HEADER_PATTERN =
  /^(?<type>[a-zA-Z]+)(?:\((?<scope>[^)]+)\))?(?<breaking>!)?: (?<description>\S.*)$/

const BREAKING_FOOTER_PATTERN = /^BREAKING[ -]CHANGE:/m

const RELEASE_COMMIT_PATTERN = /^chore\(release\): /

/** Leading `v` on a version, as in `v2.2.0`. */
const LEADING_V_PATTERN = /^v/

/** Trailing slashes on a repository URL. */
const TRAILING_SLASHES_PATTERN = /\/+$/

/** Regex metacharacters, for escaping a version in a dynamic pattern. */
const REGEX_SPECIAL_CHARACTERS_PATTERN = /[.*+?^${}()|[\]\\]/g

/** The first release heading in a Keep a Changelog file. */
const RELEASE_HEADING_PATTERN = /^## \[/m

/** A previous `## [Unreleased]` block, heading included. */
const UNRELEASED_BLOCK_PATTERN = /^## \[Unreleased\][^\n]*\n*/

const SEMVER_PATTERN =
  /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:-(?<pre>[\w.-]+))?$/

/**
 * Turns one commit into the shape every other helper expects.
 *
 * @param {{ sha?: string, subject?: string, body?: string } | string} commit
 * @returns {{ sha: string, subject: string, type: string, scope: string | null,
 *   description: string, breaking: boolean }}
 */
export function parseCommit(commit) {
  const raw = typeof commit === "string" ? { subject: commit } : commit || {}
  const subject = String(raw.subject || "").trim()
  const body = String(raw.body || "")
  const sha = String(raw.sha || "")
  const breakingFooter = BREAKING_FOOTER_PATTERN.test(body)
  const match = HEADER_PATTERN.exec(subject)

  if (!match?.groups) {
    return {
      sha,
      subject,
      type: "other",
      scope: null,
      description: subject,
      breaking: breakingFooter,
    }
  }

  const { type, scope, breaking, description } = match.groups
  const knownType = CONVENTIONAL_TYPES.has(type.toLowerCase())

  return {
    sha,
    subject,
    type: knownType ? type.toLowerCase() : "other",
    scope: scope || null,
    description,
    breaking: Boolean(breaking) || breakingFooter,
  }
}

/** @param {Array<object | string>} commits */
export function parseCommits(commits) {
  return commits.map(parseCommit)
}

/**
 * Drops the release commits themselves, so re-running a release never lists
 * `chore(release): vX.Y.Z` as a change of the next one.
 *
 * @param {Array<object>} entries
 */
export function withoutReleaseCommits(entries) {
  return entries.filter(
    (entry) => !RELEASE_COMMIT_PATTERN.test(entry.subject || ""),
  )
}

/**
 * Splits entries into the changelog groups. `other` (chore, ci, docs, merges,
 * non-conventional subjects) lands in "Changed": it is not a user-visible
 * addition or fix, but it must still be recorded somewhere.
 *
 * @param {Array<object>} entries
 * @returns {{ breaking: object[], added: object[], changed: object[], fixed: object[] }}
 */
export function classifyCommits(entries) {
  const groups = { breaking: [], added: [], changed: [], fixed: [] }

  for (const entry of entries) {
    if (entry.breaking) {
      groups.breaking.push(entry)
    }
    if (entry.type === "feat") {
      groups.added.push(entry)
    } else if (entry.type === "fix" || entry.type === "bugfix") {
      groups.fixed.push(entry)
    } else {
      groups.changed.push(entry)
    }
  }

  return groups
}

/**
 * @param {Array<object>} entries
 * @returns {"major" | "minor" | "patch"}
 */
export function resolveBump(entries) {
  if (entries.some((entry) => entry.breaking)) {
    return "major"
  }
  if (entries.some((entry) => entry.type === "feat")) {
    return "minor"
  }
  return "patch"
}

/**
 * @param {string} baseVersion last released version, with or without a `v`
 * @param {"major" | "minor" | "patch"} bump
 * @returns {string}
 */
export function nextVersion(baseVersion, bump) {
  const match = SEMVER_PATTERN.exec(
    String(baseVersion).replace(LEADING_V_PATTERN, ""),
  )
  if (!match?.groups) {
    throw new Error(
      `Cannot bump "${baseVersion}": expected <major>.<minor>.<patch>`,
    )
  }

  const major = Number(match.groups.major)
  const minor = Number(match.groups.minor)
  const patch = Number(match.groups.patch)

  if (bump === "major") {
    return `${major + 1}.0.0`
  }
  if (bump === "minor") {
    return `${major}.${minor + 1}.0`
  }
  return `${major}.${minor}.${patch + 1}`
}

/**
 * Normalises a date (or nothing) to the `YYYY-MM-DD` a changelog heading uses.
 *
 * @param {Date | string} [date]
 * @returns {string}
 */
export function formatDate(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(value.getTime())) {
    throw new Error(`Cannot format "${date}" as a date`)
  }
  return value.toISOString().slice(0, 10)
}

/**
 * One changelog bullet per commit: `- **scope**: description (sha)`.
 *
 * @param {object} entry
 * @param {string} entry.description
 * @param {string | null} entry.scope
 * @param {string} entry.sha
 * @param {string} [repoUrl] e.g. https://github.com/owner/repo
 * @returns {string}
 */
export function renderEntry(entry, repoUrl) {
  const shortSha = String(entry.sha || "").slice(0, 7)
  const scope = entry.scope ? `**${entry.scope}**: ` : ""
  let reference = shortSha ? `\`${shortSha}\`` : ""
  if (shortSha && repoUrl) {
    reference = `[\`${shortSha}\`](${repoUrl.replace(TRAILING_SLASHES_PATTERN, "")}/commit/${shortSha})`
  }
  const description = entry.description || entry.subject || ""
  return `- ${scope}${description}${reference ? ` (${reference})` : ""}`
}

/**
 * The `## [X.Y.Z] - YYYY-MM-DD` block of one release.
 *
 * @param {{ version: string, date: string | Date, entries: object[],
 *   repoUrl?: string }} release
 * @returns {string}
 */
export function buildChangelogSection({ version, date, entries, repoUrl }) {
  // Accept raw subjects/commits too: the git side already hands us objects,
  // and a test may pass a bare string.
  const parsed = parseCommits(entries)
  const groups = classifyCommits(parsed)
  const lines = [`## [${version}] - ${formatDate(date)}`]

  for (const group of CHANGELOG_GROUPS) {
    const items = groups[group.key]
    if (!items || items.length === 0) {
      continue
    }
    lines.push("", `### ${group.title}`, "")
    for (const entry of items) {
      lines.push(renderEntry(entry, repoUrl))
    }
  }

  return `${lines.join("\n")}\n`
}

/**
 * Inserts (or refreshes) the `## [Unreleased]` slot and prepends the new
 * release section. Re-running with a version that is already in the file
 * returns the input untouched, which is what makes the workflow re-runnable.
 *
 * @param {string} [existing] current CHANGELOG.md contents
 * @param {{ version: string, section: string }} release
 * @returns {{ content: string, changed: boolean }}
 */
export function upsertChangelog(existing, { version, section }) {
  const source = String(existing ?? "").trim()
    ? String(existing)
    : DEFAULT_CHANGELOG_HEADER
  const text = source.replace(/\r\n/g, "\n").trimEnd()
  const escaped = version.replace(REGEX_SPECIAL_CHARACTERS_PATTERN, "\\$&")

  if (new RegExp(`^## \\[${escaped}\\]`, "m").test(text)) {
    return { content: `${text}\n`, changed: false }
  }

  const firstHeading = text.search(RELEASE_HEADING_PATTERN)
  const preamble =
    firstHeading === -1 ? text : text.slice(0, firstHeading).trimEnd()
  const releases = firstHeading === -1 ? "" : text.slice(firstHeading)
  // Drop the previous Unreleased block: it is re-inserted above the new
  // release, and keeping the old copy would leave two of them.
  const olderReleases = releases.replace(UNRELEASED_BLOCK_PATTERN, "").trimEnd()

  const blocks = [UNRELEASED_HEADING, section.trimEnd()]
  if (olderReleases) {
    blocks.push(olderReleases)
  }

  return {
    content: `${preamble}\n\n${blocks.join("\n\n")}\n`,
    changed: true,
  }
}
