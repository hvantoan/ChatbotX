/**
 * Argument validation for catalog tools, compiled with
 * `@earendil-works/pi-schema` (JSON Schema, no eval, errors as JSON Pointers).
 *
 * A model that calls a tool with the wrong shape gets one actionable error
 * naming each offending field instead of an opaque API rejection, and the call
 * never reaches the wire — see `docs/master-agent.md`.
 *
 * Kept on its own subpath (`@inboxos.io/openapi-catalog/validate`) so the MCP
 * server and the CLI do not pull the validator into their bundles: the
 * server-side hitl gate is what protects them, and the Master Agent worker is
 * the only consumer that validates arguments before executing.
 */
import {
  compile,
  type ValidationError,
  type Validator,
} from "@earendil-works/pi-schema"
import type { DynamicTool } from "./types"

/** One failing keyword, located by a JSON Pointer ("" is the arguments object). */
export type ToolArgumentIssue = {
  path: string
  keyword: string
  message: string
}

export type ToolArgumentValidation =
  | {
      ok: true
      /**
       * Set when the schema could not be compiled, so the arguments were not
       * checked and the call proceeds unvalidated. The caller must log it: a
       * silently skipped validation is the failure mode AC5 exists to prevent.
       */
      skipped?: string
    }
  | { ok: false; issues: ToolArgumentIssue[] }

/**
 * `unresolvedRefs: "reject"` instead of the default `"throw"`: the schemas
 * come from a generated document, and a dangling `$ref` must fail the values
 * at that place rather than making the whole operation uncallable.
 */
const COMPILE_OPTIONS = { unresolvedRefs: "reject" } as const

/**
 * Compiles one tool's `inputSchema`. Throws on a malformed schema — the AC5
 * test compiles every operation of the public spec, so a schema this cannot
 * read is caught before it reaches a turn.
 */
export function compileToolInputSchema(tool: DynamicTool): Validator {
  return compile(tool.inputSchema, COMPILE_OPTIONS)
}

/**
 * Compiled validators, keyed by the `DynamicTool` object itself. The spec
 * loader rebuilds every tool object when a refresh returns a new document
 * (ETag 200), so the cache follows the catalog's lifetime: a re-parsed schema
 * is never validated by a validator compiled from the previous one, and the
 * entries of a replaced catalog are collected with their tools. Compiling by
 * `operationId` would keep validating against a stale schema forever.
 */
const validators = new WeakMap<DynamicTool, Validator | Error>()

const validatorFor = (tool: DynamicTool): Validator | Error => {
  const cached = validators.get(tool)
  if (cached) {
    return cached
  }
  let entry: Validator | Error
  try {
    entry = compileToolInputSchema(tool)
  } catch (error) {
    // Cached too: an operation whose schema cannot be compiled must not
    // re-compile (and re-log) on every call.
    entry = error instanceof Error ? error : new Error(String(error))
  }
  validators.set(tool, entry)
  return entry
}

/**
 * Validates `args` against the tool's `inputSchema`. Strict: no coercion, so a
 * numeric string where the schema declares an integer is an error the model
 * fixes, not a value silently rewritten on its behalf.
 */
export function validateToolArguments(
  tool: DynamicTool,
  args: Record<string, unknown>,
): ToolArgumentValidation {
  const validator = validatorFor(tool)
  if (validator instanceof Error) {
    return {
      ok: true,
      skipped: `could not compile inputSchema for ${tool.operationId}: ${validator.message}`,
    }
  }
  const issues = validator.errors(args)
  return issues.length === 0
    ? { ok: true }
    : { ok: false, issues: issues.map(toIssue) }
}

const toIssue = (error: ValidationError): ToolArgumentIssue => ({
  path: error.path,
  keyword: error.keyword,
  message: error.message,
})

/**
 * How many issues one error message lists. A model that sends a wholly wrong
 * payload would otherwise get a wall of text back; the first fields are the
 * ones it has to fix anyway.
 */
const MAX_REPORTED_ISSUES = 10

/**
 * The message a model reads. Every line names the JSON Pointer and the failing
 * keyword so the fix is mechanical, and the last line states that nothing ran —
 * the model must not retry with a confirmation, only with corrected arguments.
 */
export function formatToolArgumentError(
  tool: DynamicTool,
  issues: ToolArgumentIssue[],
): string {
  const reported = issues.slice(0, MAX_REPORTED_ISSUES)
  const lines = reported.map((issue) => {
    const pointer = issue.path === "" ? "(root)" : issue.path
    return `- ${pointer}: ${issue.message} (${issue.keyword})`
  })
  const remaining = issues.length - reported.length
  if (remaining > 0) {
    lines.push(`- ...and ${remaining} more error(s)`)
  }
  return [
    `Invalid arguments for "${tool.name}":`,
    ...lines,
    "Fix these fields and call call_tool again. No action was executed or queued.",
  ].join("\n")
}
