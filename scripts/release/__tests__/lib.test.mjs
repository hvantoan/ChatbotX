import { describe, expect, it } from "vitest"
import {
  buildChangelogSection,
  classifyCommits,
  DEFAULT_CHANGELOG_HEADER,
  formatDate,
  nextVersion,
  parseCommit,
  parseCommits,
  renderEntry,
  resolveBump,
  upsertChangelog,
  withoutReleaseCommits,
} from "../lib.mjs"
import {
  countTypes,
  HISTORY_SINCE_V2_2_0,
} from "./fixtures/history-since-v2-2-0.mjs"

const SECTION_DATE = "2026-12-11"

/** `)!: ` in a subject, i.e. a scope followed by the breaking marker. */
const BREAKING_MARKER_PATTERN = /\)!: /

/** The message `nextVersion` throws for a non-semver input. */
const SEMVER_ERROR_PATTERN = /expected <major>\.<minor>/

describe("parseCommit", () => {
  it("splits a conventional subject into type, scope and description", () => {
    expect(parseCommit("feat(ai-pause): resolve state (#51)")).toMatchObject({
      type: "feat",
      scope: "ai-pause",
      description: "resolve state (#51)",
      breaking: false,
    })
  })

  it("accepts a scope-less subject", () => {
    expect(parseCommit("fix: handle null response")).toMatchObject({
      type: "fix",
      scope: null,
      description: "handle null response",
    })
  })

  it("marks a `!` header as breaking", () => {
    expect(parseCommit("feat(license)!: remove license keys")).toMatchObject({
      type: "feat",
      scope: "license",
      breaking: true,
    })
  })

  it("marks a BREAKING CHANGE footer as breaking", () => {
    const entry = parseCommit({
      subject: "feat(api): drop v1 routes",
      body: "BREAKING CHANGE: /v1 is gone",
    })
    expect(entry.breaking).toBe(true)
  })

  it("marks a BREAKING-CHANGE footer as breaking", () => {
    const entry = parseCommit({
      subject: "refactor: rename the config key",
      body: "BREAKING-CHANGE: IMAGE_TAG is now INBOXOS_IMAGE_TAG",
    })
    expect(entry.breaking).toBe(true)
  })

  it("treats a merge commit as a patch-level change, not an error", () => {
    expect(parseCommit("Merge pull request #62 from x/y")).toMatchObject({
      type: "other",
      scope: null,
      breaking: false,
    })
  })

  it("treats an unknown conventional type as a patch-level change", () => {
    expect(parseCommit("wip(redis): try a new key layout")).toMatchObject({
      type: "other",
      breaking: false,
    })
  })
})

describe("resolveBump", () => {
  it("resolves the current history (35 commits since v2.2.0) to a major bump", () => {
    // Two of the 35 subjects carry a `!`: 3df335f (`feat(license)!: remove
    // enterprise license verification and keys`) and ec7f9cf (`feat(license)!:
    // enable enterprise on a self-signed license without vendor call-home`).
    // SemVer therefore asks for 3.0.0, not 2.3.0 — see the next test for the
    // 2.3.0 arithmetic and docs/deploy/release-flow.md for the decision.
    const entries = parseCommits(HISTORY_SINCE_V2_2_0)

    expect(entries).toHaveLength(35)
    expect(countTypes(HISTORY_SINCE_V2_2_0)).toEqual({
      feat: 21,
      fix: 11,
      chore: 3,
    })
    expect(
      entries.filter((entry) => entry.breaking).map((entry) => entry.sha),
    ).toEqual(["3df335f", "ec7f9cf"])
    expect(resolveBump(entries)).toBe("major")
    expect(nextVersion("2.2.0", resolveBump(entries))).toBe("3.0.0")
  })

  it("resolves the same 35 commits to 2.3.0 when no subject is marked breaking", () => {
    // The brief's arithmetic (21 feat / 11 fix / 3 chore -> minor). It holds
    // only once the two `!` markers above are gone, which is why the release
    // dry-run must be read before merging a breaking change.
    const withoutBang = HISTORY_SINCE_V2_2_0.map((commit) => ({
      ...commit,
      subject: commit.subject.replace(BREAKING_MARKER_PATTERN, "): "),
    }))
    const entries = parseCommits(withoutBang)

    expect(entries.filter((entry) => entry.breaking)).toHaveLength(0)
    expect(resolveBump(entries)).toBe("minor")
    expect(nextVersion("2.2.0", resolveBump(entries))).toBe("2.3.0")
  })

  it("resolves a breaking-change fixture to a major bump", () => {
    const entries = parseCommits([
      { sha: "aaa1111", subject: "fix(api): keep the response shape" },
      { sha: "bbb2222", subject: "refactor(core)!: drop the legacy helpers" },
    ])

    expect(resolveBump(entries)).toBe("major")
    expect(nextVersion("1.4.2", resolveBump(entries))).toBe("2.0.0")
  })

  it("resolves a chore-only fixture to a patch bump", () => {
    const entries = parseCommits([
      {
        sha: "ccc3333",
        subject: "chore(deps): bump next from 16.1.7 to 16.2.4",
      },
      { sha: "ddd4444", subject: "chore(ci): bump caching-for-turbo" },
      { sha: "eee5555", subject: "Merge branch 'main' into feat/x" },
    ])

    expect(resolveBump(entries)).toBe("patch")
    expect(nextVersion("2.2.0", resolveBump(entries))).toBe("2.2.1")
  })

  it("resolves an empty range to a patch bump", () => {
    expect(resolveBump(parseCommits([]))).toBe("patch")
  })
})

describe("nextVersion", () => {
  it("bumps each level from a plain version", () => {
    expect(nextVersion("2.2.0", "patch")).toBe("2.2.1")
    expect(nextVersion("2.2.0", "minor")).toBe("2.3.0")
    expect(nextVersion("2.2.0", "major")).toBe("3.0.0")
  })

  it("accepts a leading v", () => {
    expect(nextVersion("v2.2.0", "minor")).toBe("2.3.0")
  })

  it("drops a prerelease suffix", () => {
    expect(nextVersion("2.2.0-rc.1", "patch")).toBe("2.2.1")
  })

  it("treats the 0.0.0-dev placeholder as a prerelease of 0.0.0", () => {
    expect(nextVersion("0.0.0-dev", "patch")).toBe("0.0.1")
  })

  it("rejects anything that is not semver", () => {
    expect(() => nextVersion("latest", "patch")).toThrow(SEMVER_ERROR_PATTERN)
    expect(() => nextVersion("", "patch")).toThrow(SEMVER_ERROR_PATTERN)
  })
})

describe("formatDate", () => {
  it("renders the UTC day", () => {
    expect(formatDate(new Date("2026-12-11T23:30:00Z"))).toBe("2026-12-11")
    expect(formatDate("2026-01-02T00:00:00Z")).toBe("2026-01-02")
  })
})

describe("classifyCommits", () => {
  it("groups feat, fix, refactor/perf and everything else", () => {
    const groups = classifyCommits(
      parseCommits([
        "feat(ui): add a badge",
        "fix(api): stop the 500",
        "bugfix(db): repair the cursor",
        "refactor(worker): split the handler",
        "perf(ai): cache the prompt",
        "chore(deps): bump next",
        "Merge pull request #1 from x/y",
        "an unconventional subject",
      ]),
    )

    expect(groups.added).toHaveLength(1)
    expect(groups.fixed).toHaveLength(2)
    expect(groups.changed.map((entry) => entry.subject)).toEqual([
      "refactor(worker): split the handler",
      "perf(ai): cache the prompt",
      "chore(deps): bump next",
      "Merge pull request #1 from x/y",
      "an unconventional subject",
    ])
    expect(groups.breaking).toHaveLength(0)
  })

  it("lists a breaking feat under both its group and Breaking Changes", () => {
    const groups = classifyCommits(
      parseCommits(["feat(license)!: remove keys"]),
    )

    expect(groups.added).toHaveLength(1)
    expect(groups.breaking).toHaveLength(1)
  })
})

describe("withoutReleaseCommits", () => {
  it("drops commit(release) entries so a re-run cannot list itself", () => {
    const entries = withoutReleaseCommits(
      parseCommits([
        "chore(release): v2.3.0 [skip ci]",
        "feat(ui): add a badge",
      ]),
    )

    expect(entries.map((entry) => entry.subject)).toEqual([
      "feat(ui): add a badge",
    ])
  })
})

describe("renderEntry", () => {
  const entry = parseCommit({
    sha: "c2201e473",
    subject: "feat(worker): retry 3x",
  })

  it("renders scope, description and the short sha", () => {
    expect(renderEntry(entry)).toBe("- **worker**: retry 3x (`c2201e4`)")
  })

  it("links the sha when the repository is known", () => {
    expect(renderEntry(entry, "https://github.com/hvantoan/ChatbotX")).toBe(
      "- **worker**: retry 3x ([`c2201e4`](https://github.com/hvantoan/ChatbotX/commit/c2201e4))",
    )
  })
})

describe("buildChangelogSection", () => {
  const section = buildChangelogSection({
    version: "2.3.0",
    date: SECTION_DATE,
    entries: parseCommits([
      { sha: "aaa1111", subject: "feat(ui): add a badge" },
      { sha: "bbb2222", subject: "refactor(worker): split the handler" },
      { sha: "ccc3333", subject: "fix(api): stop the 500" },
      { sha: "ddd4444", subject: "feat(license)!: remove keys" },
      { sha: "eee5555", subject: "chore(deps): bump next" },
    ]),
  })

  it("starts with a Keep a Changelog heading", () => {
    expect(section.split("\n")[0]).toBe("## [2.3.0] - 2026-12-11")
  })

  it("renders the four groups in order with their entries", () => {
    const headings = section.match(/^### .+$/gm)

    expect(headings).toEqual([
      "### Added",
      "### Changed",
      "### Fixed",
      "### Breaking Changes",
    ])
    expect(section).toContain("- **ui**: add a badge (`aaa1111`)")
    expect(section).toContain("- **worker**: split the handler (`bbb2222`)")
    expect(section).toContain("- **api**: stop the 500 (`ccc3333`)")
    expect(section).toContain("- **license**: remove keys (`ddd4444`)")
    expect(section).toContain("- **deps**: bump next (`eee5555`)")
  })

  it("omits a group that has no commit", () => {
    const onlyFixes = buildChangelogSection({
      version: "2.2.1",
      date: SECTION_DATE,
      entries: parseCommits(["fix(api): stop the 500"]),
    })

    expect(onlyFixes).not.toContain("### Added")
    expect(onlyFixes).toContain("### Fixed")
  })
})

describe("upsertChangelog", () => {
  const section = buildChangelogSection({
    version: "2.3.0",
    date: SECTION_DATE,
    entries: parseCommits([
      { sha: "aaa1111", subject: "feat(ui): add a badge" },
    ]),
  })
  const existing = [
    "# Changelog",
    "",
    "All notable changes to this project are documented in this file.",
    "",
    "## [Unreleased]",
    "",
    "## [2.2.0] - 2026-11-30",
    "",
    "### Added",
    "",
    "- **stack**: run published ci images (`abc1234`)",
    "",
  ].join("\n")

  it("creates the file from the default header when the changelog is missing", () => {
    const { content, changed } = upsertChangelog("", {
      version: "2.3.0",
      section,
    })

    expect(changed).toBe(true)
    expect(content.startsWith(DEFAULT_CHANGELOG_HEADER)).toBe(true)
    expect(content).toContain("## [Unreleased]\n\n## [2.3.0] - 2026-12-11")
  })

  it("keeps Unreleased on top and prepends the new release below it", () => {
    const { content } = upsertChangelog(existing, { version: "2.3.0", section })
    const order = [
      content.indexOf("## [Unreleased]"),
      content.indexOf("## [2.3.0]"),
      content.indexOf("## [2.2.0]"),
    ]

    expect(order[0]).toBeGreaterThan(-1)
    expect(order[0]).toBeLessThan(order[1])
    expect(order[1]).toBeLessThan(order[2])
    expect(content.match(/## \[Unreleased\]/g)).toHaveLength(1)
  })

  it("is idempotent: re-running the same version changes nothing", () => {
    const once = upsertChangelog(existing, { version: "2.3.0", section })
    const twice = upsertChangelog(once.content, { version: "2.3.0", section })

    expect(twice.changed).toBe(false)
    expect(twice.content).toBe(once.content)
    expect(twice.content.match(/## \[2\.3\.0\]/g)).toHaveLength(1)
  })

  it("does not lose older release sections", () => {
    const { content } = upsertChangelog(existing, { version: "2.3.0", section })

    expect(content).toContain("## [2.2.0] - 2026-11-30")
    expect(content).toContain(
      "- **stack**: run published ci images (`abc1234`)",
    )
  })

  it("adds the Unreleased slot to a changelog that has none", () => {
    const withoutUnreleased =
      "# Changelog\n\n## [2.2.0] - 2026-11-30\n\n### Fixed\n\n- x\n"
    const { content } = upsertChangelog(withoutUnreleased, {
      version: "2.3.0",
      section,
    })

    expect(content).toContain("## [Unreleased]")
    expect(content.indexOf("## [2.3.0]")).toBeLessThan(
      content.indexOf("## [2.2.0]"),
    )
  })

  it("creates the first release when the file has only the header", () => {
    const { content } = upsertChangelog(DEFAULT_CHANGELOG_HEADER, {
      version: "2.3.0",
      section,
    })

    expect(content).toContain("## [Unreleased]")
    expect(content).toContain("## [2.3.0] - 2026-12-11")
  })
})
