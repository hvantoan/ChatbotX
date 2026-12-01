import { describe, expect, test } from "vitest"

import type { DynamicTool } from "../src/types"
import {
  compileToolInputSchema,
  formatToolArgumentError,
  validateToolArguments,
} from "../src/validate"

const makeTool = (inputSchema: DynamicTool["inputSchema"]): DynamicTool => ({
  alwaysVisible: false,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
    readOnlyHint: false,
    title: "Add tags by name",
  },
  baseUrl: "https://api.example.com",
  bodyParamNames: Object.keys(inputSchema.properties),
  description: "Add tags by name",
  hitlPolicy: "none",
  inputSchema,
  method: "POST",
  name: "contacts_add_tags_by_name",
  operationId: "contacts.addTagsByName",
  pathParamNames: [],
  pathTemplate: "/v1/contacts/add-tags-by-name",
  queryParamNames: [],
  tags: ["Contacts"],
  visibility: "default",
})

const CONTACT_SCHEMA: DynamicTool["inputSchema"] = {
  type: "object",
  properties: {
    identifier: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["identifier", "tags"],
}

describe("validateToolArguments", () => {
  test("accepts arguments that match the schema", () => {
    expect(
      validateToolArguments(makeTool(CONTACT_SCHEMA), {
        identifier: "id:1",
        tags: ["vip", "lead"],
      }),
    ).toEqual({ ok: true })
  })

  test("reports every failing field by JSON Pointer", () => {
    const result = validateToolArguments(makeTool(CONTACT_SCHEMA), {
      identifier: 42,
      tags: ["vip", 7],
    })

    expect(result.ok).toBe(false)
    const { issues } = result as { issues: Array<{ path: string }> }
    expect(issues.map((issue) => issue.path)).toEqual([
      "/identifier",
      "/tags/1",
    ])
  })

  test("reports a missing required field at the field itself", () => {
    const result = validateToolArguments(makeTool(CONTACT_SCHEMA), {
      identifier: "id:1",
    })

    expect(result.ok).toBe(false)
    const { issues } = result as {
      issues: Array<{ path: string; keyword: string }>
    }
    expect(issues).toEqual([
      { path: "/tags", keyword: "required", message: "missing" },
    ])
  })

  test("uses the schema of the current tool object after a catalog refresh", () => {
    // R3: the loader replaces every tool object when the spec document
    // changes. A cache keyed by operationId would keep validating against the
    // old schema; keyed by the object, the refreshed tool is compiled afresh.
    const before = makeTool({
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    })
    expect(validateToolArguments(before, { id: 1 }).ok).toBe(false)

    const after: DynamicTool = {
      ...before,
      inputSchema: {
        type: "object",
        properties: { id: { type: "number" } },
        required: ["id"],
      },
    }
    expect(validateToolArguments(after, { id: 1 }).ok).toBe(true)
  })

  test("treats `format` as an annotation, so the API stays the format authority", () => {
    // Documented in `docs/master-agent.md`: no format map is passed to
    // `compile`, which is draft 2020-12 behaviour. A malformed email reaches
    // the API, whose own schema rejects it — the argument check must not
    // become a second, drifting source of format rules.
    const emailTool = makeTool({
      type: "object",
      properties: { email: { type: "string", format: "email" } },
      required: ["email"],
    })

    expect(validateToolArguments(emailTool, { email: "not-an-email" })).toEqual(
      {
        ok: true,
      },
    )
    expect(validateToolArguments(emailTool, { email: 7 }).ok).toBe(false)
  })

  test("applies the assertion keywords the catalog actually uses", () => {
    // The vocabulary is pinned in
    // `apps/builder/__tests__/public-spec-mcp.test.ts`; this exercises the
    // semantics of the assertion classes that pin covers, so a keyword that
    // compiles but never fires cannot slip through.
    const constrained = makeTool({
      type: "object",
      properties: {
        mode: { enum: ["fast", "slow"] },
        code: { type: "string", pattern: "^[A-Z]{3}$" },
        limit: { type: "integer", minimum: 1, maximum: 10 },
        tags: { type: "array", items: { type: "string" }, minItems: 1 },
      },
      required: ["mode", "code", "limit", "tags"],
    })

    expect(
      validateToolArguments(constrained, {
        mode: "fast",
        code: "ABC",
        limit: 5,
        tags: ["vip"],
      }),
    ).toEqual({ ok: true })

    const invalid = validateToolArguments(constrained, {
      mode: "medium",
      code: "abc",
      limit: 11,
      tags: [],
    })
    expect(invalid.ok).toBe(false)
    const issues = (invalid as { issues: Array<{ path: string }> }).issues
    expect(issues.map((issue) => issue.path)).toEqual([
      "/mode",
      "/code",
      "/limit",
      "/tags",
    ])
  })

  test("skips validation instead of failing the call when the schema cannot compile", () => {
    // A schema the validator cannot read must not make a working operation
    // uncallable — but it must not be silent either, so the result carries the
    // reason for the caller to log.
    const broken = makeTool({
      type: "object",
      properties: { id: { type: "string", pattern: "([a-z" } },
    })

    const result = validateToolArguments(broken, { id: "anything" })

    expect(result.ok).toBe(true)
    expect((result as { skipped?: string }).skipped).toContain(
      "could not compile inputSchema for contacts.addTagsByName",
    )
  })
})

describe("formatToolArgumentError", () => {
  test("names the tool, every pointer and that nothing ran", () => {
    const message = formatToolArgumentError(makeTool(CONTACT_SCHEMA), [
      { path: "/identifier", keyword: "type", message: "expected string" },
      { path: "", keyword: "type", message: "expected object" },
    ])

    expect(message).toBe(
      [
        'Invalid arguments for "contacts_add_tags_by_name":',
        "- /identifier: expected string (type)",
        "- (root): expected object (type)",
        "Fix these fields and call call_tool again. No action was executed or queued.",
      ].join("\n"),
    )
  })

  test("caps the listed issues so one wrong payload cannot flood the reply", () => {
    const issues = Array.from({ length: 13 }, (_, index) => ({
      path: `/field${index}`,
      keyword: "type",
      message: "expected string",
    }))

    const message = formatToolArgumentError(makeTool(CONTACT_SCHEMA), issues)

    expect(message).toContain("/field9")
    expect(message).not.toContain("/field10")
    expect(message).toContain("...and 3 more error(s)")
  })
})

describe("compileToolInputSchema", () => {
  test("compiles the object schema a catalog tool carries", () => {
    const validator = compileToolInputSchema(makeTool(CONTACT_SCHEMA))

    expect(validator.check({ identifier: "id:1", tags: [] })).toBe(true)
    expect(validator.check({ identifier: 1, tags: [] })).toBe(false)
  })
})
