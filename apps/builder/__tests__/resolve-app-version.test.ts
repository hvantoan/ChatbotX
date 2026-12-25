// @vitest-environment node
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, test } from "vitest"

const script = resolve(import.meta.dirname, "../docker/resolve-version.sh")

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
}

describe("resolve-version.sh", () => {
  let repo: string

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "resolve-version-"))
    git(repo, "init", "-q")
    git(repo, "config", "user.email", "test@example.com")
    git(repo, "config", "user.name", "Test")
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ version: "2.3.0" }),
    )
    git(repo, "add", "package.json")
    git(repo, "commit", "-q", "-m", "init")
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  const resolveVersion = () =>
    execFileSync("sh", [script], { cwd: repo, encoding: "utf8" }).trim()

  test("uses the exact tag at HEAD without the v prefix", () => {
    git(repo, "tag", "-a", "v1.2.0", "-m", "release")

    expect(resolveVersion()).toBe("1.2.0")
  })

  test("appends the short sha to package.json version off-tag", () => {
    git(repo, "tag", "v1.2.0")
    writeFileSync(join(repo, "next.txt"), "x")
    git(repo, "add", "next.txt")
    git(repo, "commit", "-q", "-m", "next")

    expect(resolveVersion()).toBe(
      `2.3.0+${git(repo, "rev-parse", "--short=7", "HEAD")}`,
    )
  })
})
