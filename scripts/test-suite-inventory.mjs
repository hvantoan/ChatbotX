// Test-suite inventory for per-module audits.
//
// Prints test file counts, lines of code, `it`/`test` cases and mock-assertion
// counts grouped by module, so an audit can be scoped to one module at a time
// instead of the whole 3000+ file suite.
//
//   node scripts/test-suite-inventory.mjs areas
//   node scripts/test-suite-inventory.mjs builder
//   node scripts/test-suite-inventory.mjs prefix apps/worker/__tests__/
//   node scripts/test-suite-inventory.mjs mocks

import { execSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const TEST_FILE_RE = /\.(test|spec)\.tsx?$|\.test-d\.ts$/
const NEWLINE_RE = /\r?\n/
const FEATURE_IMPORT_RE = /["']@\/features\/([a-z0-9-]+)/g
const LIB_IMPORT_RE = /["']@\/lib\/([a-z0-9-]+)/g
const APP_IMPORT_RE = /["']@\/app\/([a-z0-9-]+)/g
const CASE_RE = /(?:^|\s)(?:it|test)(?:\.each\([^)]*\))?\(\s*["'`]/g
const MOCK_ASSERT_RE =
  /expect\((?:mock|mocked|spy)\w*(?:\.\w+)*\)\.toHaveBeenCalled/g
const MOCK_RE = /\bvi\.mock\(/g
const SKIP_RE =
  /\b(?:it|test|describe)\.(?:skip|todo|only)\b|@pytest\.mark\.(?:skip|xfail)/g
const SKIP_IF_RE = /\b(?:it|test|describe)\.(?:skipIf|runIf)\b/g
const TEST_SUFFIX_RE = /\.(test|spec)\.tsx?$/
const TOKEN_SPLIT_RE = /-/
const PREFIX_NOT_A_TOKEN_RE = /^(test|spec)$/

const REPO = process.cwd()
const ALL_FILES = execSync("git ls-files", {
  encoding: "utf8",
  maxBuffer: 1e8,
}).split(NEWLINE_RE)

const WORKSPACE_PREFIXES = new Set(["apps", "packages", "integrations"])

function testFiles(prefix) {
  return ALL_FILES.filter((f) => f.startsWith(prefix) && TEST_FILE_RE.test(f))
}

function count(src, re) {
  re.lastIndex = 0
  return (src.match(re) || []).length
}

function fileStats(file) {
  const src = fs.readFileSync(path.join(REPO, file), "utf8")
  return {
    loc: src.split("\n").length,
    cases: count(src, CASE_RE),
    mockAsserts: count(src, MOCK_ASSERT_RE),
    mocks: count(src, MOCK_RE),
    skips: count(src, SKIP_RE),
    skipIfs: count(src, SKIP_IF_RE),
  }
}

function importsBy(src, re) {
  const acc = {}
  re.lastIndex = 0
  for (const m of src.matchAll(re)) {
    acc[m[1]] = (acc[m[1]] || 0) + 1
  }
  return acc
}

function topKey(acc) {
  const entries = Object.entries(acc).sort((a, b) => b[1] - a[1])
  return entries.length > 0 ? entries[0][0] : null
}

function builderBucket(file) {
  const src = fs.readFileSync(path.join(REPO, file), "utf8")
  const feature = topKey(importsBy(src, FEATURE_IMPORT_RE))
  if (feature) {
    return `features/${feature}`
  }
  const lib = topKey(importsBy(src, LIB_IMPORT_RE))
  if (lib) {
    return `lib/${lib}`
  }
  const app = topKey(importsBy(src, APP_IMPORT_RE))
  if (app) {
    return `app/${app}`
  }
  const parts = file.split("/").slice(3)
  if (parts.length > 1) {
    return `dir:${parts.slice(0, 2).join("/")}`
  }
  return "unmapped"
}

function prefixBucket(file) {
  const base = path.basename(file).replace(TEST_SUFFIX_RE, "")
  const token = base.split(TOKEN_SPLIT_RE)[0]
  return PREFIX_NOT_A_TOKEN_RE.test(token) ? "(flat)" : token
}

function workspaceBucket(file) {
  const parts = file.split("/")
  return WORKSPACE_PREFIXES.has(parts[0]) ? `${parts[0]}/${parts[1]}` : parts[0]
}

function add(buckets, key, stats) {
  const g = buckets[key] || {
    files: 0,
    loc: 0,
    cases: 0,
    mockAsserts: 0,
    mocks: 0,
    skips: 0,
    skipIfs: 0,
  }
  g.files += 1
  g.loc += stats.loc
  g.cases += stats.cases
  g.mockAsserts += stats.mockAsserts
  g.mocks += stats.mocks
  g.skips += stats.skips
  g.skipIfs += stats.skipIfs
  buckets[key] = g
}

function bucketize(files, keyFn) {
  const buckets = {}
  for (const f of files) {
    add(buckets, keyFn(f), fileStats(f))
  }
  return buckets
}

function total(buckets) {
  return Object.values(buckets).reduce(
    (a, v) => ({
      files: a.files + v.files,
      loc: a.loc + v.loc,
      cases: a.cases + v.cases,
      mockAsserts: a.mockAsserts + v.mockAsserts,
      skips: a.skips + v.skips,
      skipIfs: a.skipIfs + v.skipIfs,
    }),
    { files: 0, loc: 0, cases: 0, mockAsserts: 0, skips: 0, skipIfs: 0 },
  )
}

function report(title, buckets) {
  const rows = Object.entries(buckets).sort((a, b) => b[1].loc - a[1].loc)
  const t = total(buckets)
  console.log(
    `\n### ${title} — ${t.files} files / ${t.loc} LoC / ${t.cases} cases / ${t.mockAsserts} mock-asserts / ${t.skips} skips / ${t.skipIfs} skipIf\n`,
  )
  for (const [k, v] of rows) {
    console.log(
      `${k.padEnd(44)} ${String(v.files).padStart(4)}f ${String(v.loc).padStart(7)}l ${String(v.cases).padStart(5)}c mockA=${String(v.mockAsserts).padStart(3)} skip=${String(v.skips).padStart(2)} skipIf=${String(v.skipIfs).padStart(2)}`,
    )
  }
}

const [mode, arg] = process.argv.slice(2)

if (mode === "areas") {
  report(
    "all four areas",
    bucketize(
      ALL_FILES.filter((f) => TEST_FILE_RE.test(f)),
      workspaceBucket,
    ),
  )
} else if (mode === "builder") {
  report(
    "apps/builder by imported module",
    bucketize(testFiles("apps/builder/"), builderBucket),
  )
} else if (mode === "prefix") {
  report(`${arg} by filename prefix`, bucketize(testFiles(arg), prefixBucket))
} else if (mode === "mocks") {
  const byWorkspace = bucketize(
    ALL_FILES.filter((f) => TEST_FILE_RE.test(f)),
    workspaceBucket,
  )
  const ranked = Object.entries(byWorkspace)
    .filter(([, v]) => v.mockAsserts > 0)
    .sort((a, b) => b[1].mockAsserts - a[1].mockAsserts)
  for (const [k, v] of ranked) {
    console.log(
      `${k.padEnd(38)} mockA=${String(v.mockAsserts).padStart(5)} files=${v.files}`,
    )
  }
} else {
  console.log("usage: <areas|builder|prefix <path>|mocks>")
  process.exit(1)
}
