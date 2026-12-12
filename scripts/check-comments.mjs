import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseSync } from "oxc-parser"

/**
 * Cổng chặn bình luận: mã nguồn chỉ được có JSDoc tiếng Việt, cùng các chỉ thị
 * công cụ (biome-ignore, @ts-expect-error, ...) và header bản quyền.
 *
 * `pnpm lint` chạy `--diff origin/main`, lefthook chạy `--staged`, nên chỉ những
 * dòng vừa thêm hoặc vừa sửa mới bị xét — kho mã cũ còn hàng chục nghìn bình
 * luận chưa dọn, và việc dọn chúng nằm ngoài phạm vi của cổng này.
 *
 * Việc phân loại dựa trên danh sách `comments` do oxc-parser trả về (offset
 * UTF-16), không dựa trên regex quét chuỗi, nên `//` nằm trong string, template
 * literal, regex hay URL không bị coi là bình luận.
 */

const root = process.cwd()

const SCAN_ROOTS = ["apps", "packages", "integrations", "scripts"]
const DEFAULT_BASE = "origin/main"

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
])

const PARSER_LANGUAGE = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".jsx": "jsx",
}

const DECLARATION_FILE = /\.d\.[cm]?ts$/

const EXCLUDED_SEGMENTS = new Set([
  "node_modules",
  ".next",
  "dist",
  "coverage",
  ".turbo",
  ".claude",
  ".codegraph",
  "plans",
])

const EXCLUDED_PREFIXES = [
  "packages/database/drizzle/",
  "packages/ui/src/components/data-table/",
  "packages/ui/src/components/ui/",
  "packages/ui/src/hooks/",
  "packages/ui/src/lib/",
]

const GENERATED_MARKER = /@generated|\bDO NOT EDIT\b/
const GENERATED_HEAD_LINES = 20
const LICENSE_MARKER = /\b(copyright|license|spdx)\b/i
const LICENSE_HEAD_LINES = 20

/**
 * Chỉ thị công cụ được phép giữ nguyên ngôn ngữ: phần đuôi giải thích có thể là
 * tiếng Anh, vì công cụ đọc phần đầu chứ không đọc phần đuôi.
 */
const DIRECTIVES = [
  /^biome-ignore\b/,
  /^@ts-(?:expect-error|ignore|nocheck|check)\b/,
  /^eslint-(?:disable|enable)/,
  /^prettier-ignore\b/,
  /^(?:istanbul|c8|v8)\s+ignore\b/,
  /^@vitest-environment\b/,
  /^@jsxImportSource\b/,
  /^\/\s*<reference\b/,
  /^!/,
  /^#__(?:PURE|NO_SIDE_EFFECTS)__/,
  /^@__(?:PURE|NO_SIDE_EFFECTS)__/,
  /^webpack[A-Z]/,
]

/**
 * Thẻ JSDoc được phép đứng một mình: `@deprecated`, `@internal`... không cần
 * thêm câu mô tả tiếng Việt vì bản thân chúng đã là thông tin máy đọc.
 */
const BARE_TAG = /^@(?:internal|deprecated|public|private|readonly|type)$/

const VIETNAMESE_LETTER =
  /[ăâđêôơưĂÂĐÊÔƠƯàáảãạÀÁẢÃẠằắẳẵặẰẮẲẴẶầấẩẫậẦẤẨẪẬèéẻẽẹÈÉẺẼẸềếểễệỀẾỂỄỆìíỉĩịÌÍỈĨỊòóỏõọÒÓỎÕỌồốổỗộỒỐỔỖỘờớởỡợỜỚỞỠỢùúủũụÙÚỦŨỤừứửữựỪỨỬỮỰỳýỷỹỵỲÝỶỸỴ]/u

const REASONS = {
  line: "line comment",
  block: "block comment",
  jsx: "JSX comment",
  noDescription: "JSDoc has no description",
  notVietnamese: "JSDoc is not written in Vietnamese",
}

const FIX_HINT =
  "Fix: delete the comment, rename or extract the code so it explains itself, or write a Vietnamese /** ... */ JSDoc. See .agents/rules/comments.md."

const USAGE = `Usage:
  node scripts/check-comments.mjs --diff <base>        # added/modified lines vs \`git merge-base <base> HEAD\`
  node scripts/check-comments.mjs --staged [files...]  # added/modified lines in the git index
  node scripts/check-comments.mjs --all [--strict]     # whole repo; counts per package, exit 0 unless --strict`

const TAG_LINE = /^@/
const JSDOC_DECORATION = /^\s*\*+\s?/
const WHITESPACE = /\s/
const JSDOC_TYPE = /\{[^{}]*\}/g
const FENCED_CODE = /```[\s\S]*?(?:```|$)/g
const INLINE_CODE = /`[^`\n]*`/g
const URL_PATTERN = /\b(?:https?|ftp|mailto):\S+/gi
const JSX_FILE = /\.(?:tsx|jsx)$/
const DIFF_B_PREFIX = /^b\//
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/

/**
 * Đọc tham số dòng lệnh. Ba chế độ loại trừ nhau; `--diff` không kèm ref sẽ
 * dùng `origin/main`, còn các đường dẫn phía sau `--staged` do lefthook truyền
 * vào để giới hạn phạm vi.
 */
const parseArguments = (argv) => {
  const options = { mode: null, base: DEFAULT_BASE, strict: false, files: [] }

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]

    if (argument === "--all") {
      options.mode = "all"
      continue
    }

    if (argument === "--strict") {
      options.strict = true
      continue
    }

    if (argument === "--staged") {
      options.mode = "staged"
      continue
    }

    if (argument === "--diff") {
      options.mode = "diff"
      const next = argv[index + 1]

      if (next && !next.startsWith("-")) {
        options.base = next
        index += 1
      }

      continue
    }

    if (argument.startsWith("-")) {
      throw new Error(`Unknown option \`${argument}\`.\n\n${USAGE}`)
    }

    options.files.push(normalizePath(argument))
  }

  if (!options.mode) {
    throw new Error(`Pick one mode.\n\n${USAGE}`)
  }

  return options
}

const normalizePath = (file) =>
  path.relative(root, path.resolve(root, file)).split(path.sep).join("/")

const git = (args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })

const refExists = (ref) => {
  try {
    execFileSync(
      "git",
      ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
      {
        cwd: root,
        stdio: ["ignore", "ignore", "ignore"],
      },
    )

    return true
  } catch {
    return false
  }
}

/**
 * Có thuộc phạm vi quét hay không: bốn thư mục gốc, đúng phần mở rộng mã nguồn,
 * và không nằm trong các thư mục đã được biome.json bỏ qua (UI copy từ shadcn,
 * thư mục migration sinh tự động, các thư mục build).
 */
const isScannedPath = (file) => {
  const normalized = file.replace(/\\/g, "/")

  if (DECLARATION_FILE.test(normalized)) {
    return false
  }

  const segments = normalized.split("/")

  if (!SCAN_ROOTS.includes(segments[0]) || segments.length < 2) {
    return false
  }

  if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))) {
    return false
  }

  if (EXCLUDED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return false
  }

  return SOURCE_EXTENSIONS.has(path.extname(normalized))
}

const hasGeneratedMarker = (source) =>
  GENERATED_MARKER.test(source.split("\n", GENERATED_HEAD_LINES).join("\n"))

const buildLineStarts = (source) => {
  const starts = [0]

  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) {
      starts.push(index + 1)
    }
  }

  return starts
}

const lineAt = (starts, offset) => {
  let low = 0
  let high = starts.length - 1

  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2)

    if (starts[middle] <= offset) {
      low = middle
    } else {
      high = middle - 1
    }
  }

  return low + 1
}

/**
 * Đọc danh sách bình luận qua oxc. Một file không parse được (cú pháp hỏng) chỉ
 * bị bỏ qua kèm cảnh báo: type-check là cổng bắt lỗi cú pháp, không phải script
 * này.
 */
const readComments = (file, source) => {
  const language = PARSER_LANGUAGE[path.extname(file)]

  try {
    return parseSync(file, source, { lang: language }).comments
  } catch (error) {
    console.warn(
      `check-comments: could not parse ${file} (${
        error instanceof Error ? error.message : error
      }) — skipping`,
    )

    return []
  }
}

/**
 * Bỏ phần trang trí JSDoc, phần `{type}` và code trong dấu backtick để chỉ còn
 * lại phần mô tả thật sự — đó mới là phần phải viết bằng tiếng Việt.
 */
const normalizeDescription = (text) =>
  text
    .replace(FENCED_CODE, " ")
    .replace(INLINE_CODE, " ")
    .replace(JSDOC_TYPE, " ")
    .replace(URL_PATTERN, " ")
    .replace(/\s+/g, " ")
    .trim()

const classifyJsdoc = (value) => {
  const description = []
  const tags = []

  for (const rawLine of value.slice(1).split("\n")) {
    const line = rawLine.replace(JSDOC_DECORATION, "").trim()

    if (!line) {
      continue
    }

    if (TAG_LINE.test(line)) {
      tags.push(line)
      continue
    }

    description.push(line)
  }

  const text = normalizeDescription(description.join(" "))

  if (!text) {
    const onlyBareTags =
      tags.length > 0 && tags.every((tag) => BARE_TAG.test(tag))

    return onlyBareTags ? null : REASONS.noDescription
  }

  return VIETNAMESE_LETTER.test(text) ? null : REASONS.notVietnamese
}

const isJsxComment = (file, source, comment) => {
  if (!JSX_FILE.test(file)) {
    return false
  }

  let index = comment.start - 1

  while (index >= 0 && WHITESPACE.test(source[index])) {
    index -= 1
  }

  return index >= 0 && source[index] === "{"
}

/**
 * Trả về lý do vi phạm, hoặc `null` khi bình luận được phép giữ.
 */
const classifyComment = ({ file, source, comment, firstLine }) => {
  const raw = source.slice(comment.start, comment.end)
  const body = comment.value.trim()

  if (firstLine <= LICENSE_HEAD_LINES && LICENSE_MARKER.test(raw)) {
    return null
  }

  if (DIRECTIVES.some((pattern) => pattern.test(body))) {
    return null
  }

  if (comment.type === "Line") {
    return REASONS.line
  }

  if (isJsxComment(file, source, comment)) {
    return REASONS.jsx
  }

  if (!comment.value.startsWith("*")) {
    return REASONS.block
  }

  return classifyJsdoc(comment.value)
}

const spanOf = (starts, comment) => ({
  from: lineAt(starts, comment.start),
  to: lineAt(starts, Math.max(comment.start, comment.end - 1)),
})

const touchesAddedLines = (span, ranges) =>
  ranges.some((range) => range.from <= span.to && range.to >= span.from)

/**
 * Lõi dùng chung cho cả ba chế độ. `addedLines` là `null` khi quét toàn bộ file;
 * khi có, một bình luận chỉ bị xét nếu ít nhất một dòng của nó vừa được thêm
 * hoặc sửa.
 */
const checkSource = ({ file, source, addedLines }) => {
  if (!source.trim() || hasGeneratedMarker(source)) {
    return []
  }

  const comments = readComments(file, source)

  if (comments.length === 0) {
    return []
  }

  const starts = buildLineStarts(source)
  const violations = []

  for (const comment of comments) {
    const span = spanOf(starts, comment)

    if (addedLines && !touchesAddedLines(span, addedLines)) {
      continue
    }

    const reason = classifyComment({
      file,
      source,
      comment,
      firstLine: span.from,
    })

    if (reason) {
      violations.push({ file, line: span.from, reason })
    }
  }

  return violations
}

/**
 * Dựng bản đồ `file -> các khoảng dòng được thêm` từ `git diff -U0`. Vùng `+c,d`
 * là vùng duy nhất đáng xét, nên chỉ cần đọc phần đầu hunk là đủ.
 */
const parseAddedLines = (diffText) => {
  const added = new Map()
  let current = null

  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim()

      current = null

      if (target !== "/dev/null") {
        current = unquotePath(target).replace(DIFF_B_PREFIX, "")
      }

      if (current) {
        added.set(current, [])
      }

      continue
    }

    const match = HUNK_HEADER.exec(line)

    if (!(match && current)) {
      continue
    }

    const start = Number(match[1])
    const count = match[2] === undefined ? 1 : Number(match[2])

    if (count > 0) {
      added.get(current).push({ from: start, to: start + count - 1 })
    }
  }

  return added
}

const unquotePath = (target) => {
  if (!target.startsWith('"')) {
    return target
  }

  return target.slice(1, -1).replace(/\\(.)/g, "$1")
}

const branchDiff = (base) => {
  if (!refExists(base)) {
    console.warn(
      `check-comments: base ref \`${base}\` is not available locally — skipping the check (fetch it, or pass another --diff base).`,
    )

    return null
  }

  let mergeBase

  try {
    mergeBase = git(["merge-base", base, "HEAD"]).trim()
  } catch {
    console.warn(
      `check-comments: cannot compute a merge base with \`${base}\` — skipping the check.`,
    )

    return null
  }

  return parseAddedLines(git(["diff", "-U0", "--no-color", mergeBase]))
}

const stagedDiff = () =>
  parseAddedLines(git(["diff", "--cached", "-U0", "--no-color"]))

const requestedFiles = (options) =>
  options.files.length > 0 ? new Set(options.files) : null

const report = (violations, scanned) => {
  if (violations.length === 0) {
    console.log(`Checked ${scanned} file(s) — comment policy holds`)

    return 0
  }

  violations.sort(
    (left, right) =>
      left.file.localeCompare(right.file) || left.line - right.line,
  )

  console.error(
    `Comment policy violated (${violations.length} comment(s) in ${scanned} file(s)):`,
  )

  for (const { file, line, reason } of violations) {
    console.error(`  ${file}:${line}: ${reason}`)

    if (process.env.GITHUB_ACTIONS) {
      console.error(`::error file=${file},line=${line}::${reason}`)
    }
  }

  console.error(FIX_HINT)

  return 1
}

const runChangedLines = async (options) => {
  const addedByFile =
    options.mode === "staged" ? stagedDiff() : branchDiff(options.base)

  if (addedByFile === null) {
    return 0
  }

  const only = requestedFiles(options)
  const targets = [...addedByFile.entries()]
    .filter(([file, ranges]) => ranges.length > 0 && isScannedPath(file))
    .map(([file]) => file)
    .filter((file) => !only || only.has(file))

  const violations = []

  for (const file of targets) {
    const absolute = path.join(root, file)

    if (!existsSync(absolute)) {
      continue
    }

    const source = await readFile(absolute, "utf8")
    violations.push(
      ...checkSource({ file, source, addedLines: addedByFile.get(file) }),
    )
  }

  return report(violations, targets.length)
}

const packageOf = (file) => {
  const [area, name] = file.split("/")

  return area === "scripts" ? area : `${area}/${name}`
}

const listTrackedFiles = () =>
  git(["ls-files", "-z", "--", ...SCAN_ROOTS])
    .split("\0")
    .filter((file) => file && isScannedPath(file))

const runFullScan = async (options) => {
  const counts = new Map()
  let violations = 0
  let scanned = 0

  for (const file of listTrackedFiles()) {
    const absolute = path.join(root, file)

    if (!existsSync(absolute)) {
      continue
    }

    const source = await readFile(absolute, "utf8")

    if (!source.trim() || hasGeneratedMarker(source)) {
      continue
    }

    scanned += 1
    const found = checkSource({ file, source, addedLines: null })

    if (found.length === 0) {
      continue
    }

    violations += found.length
    const group = packageOf(file)
    counts.set(group, (counts.get(group) ?? 0) + found.length)
  }

  console.log(
    `Scanned ${scanned} file(s); ${violations} comment(s) violate the policy today:`,
  )

  for (const [group, count] of [...counts.entries()].sort(
    (left, right) => right[1] - left[1],
  )) {
    console.log(`  ${group}: ${count}`)
  }

  if (violations === 0) {
    return 0
  }

  console.log(
    "--all never fails on its own; --diff and --staged gate new lines. Pass --strict to fail on the backlog.",
  )

  return options.strict ? 1 : 0
}

const main = (argv) => {
  const options = parseArguments(argv)

  return options.mode === "all"
    ? runFullScan(options)
    : runChangedLines(options)
}

const isEntryPoint = () =>
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href ===
    pathToFileURL(fileURLToPath(import.meta.url)).href

export {
  checkSource,
  classifyJsdoc,
  hasGeneratedMarker,
  isScannedPath,
  normalizeDescription,
  packageOf,
  parseAddedLines,
  parseArguments,
}

if (isEntryPoint()) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 2
  }
}
