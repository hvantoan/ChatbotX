// @vitest-environment node

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseToolsFromSpec } from "@inboxos.io/openapi-catalog"
import {
  compileToolInputSchema,
  validateToolArguments,
} from "@inboxos.io/openapi-catalog/validate"
import { OpenAPIGenerator } from "@orpc/openapi"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"
import { beforeAll, describe, expect, test, vi } from "vitest"
import {
  inferHitlPolicy,
  WORKSPACE_TOKEN_SECURITY_SCHEMES,
  withIdempotencyKeyHeader,
  withMcpHitlPolicy,
} from "@/lib/orpc/public-spec"

// Same side-effect-free import stubs as public-spec-operations.test.ts —
// `@/routers/public` transitively boots the real db client and better-auth
// stack, neither of which this test (route metadata only) ever calls.
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
  workspaceAuthorizedMidddleware: vi.fn(),
}))

vi.mock("@inboxos.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})

type McpOperationMeta = {
  visibility?: "default" | "hidden"
  alwaysVisible?: boolean
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  hitlPolicy?:
    | "none"
    | "confirm_diff"
    | "confirm_destructive"
    | "confirm_outbound"
  scope?: string
}

type McpSpecOperation = {
  operationId: string
  method: string
  path: string
  summary?: string
  description?: string
  security?: Record<string, string[]>[]
  "x-mcp"?: McpOperationMeta
}

// Every operation whose security includes a workspace-token scheme (i.e.
// `isWorkspaceTokenOperation` in `apps/mcp-server/src/openapi-loader.ts`
// would return true for it) must carry `x-mcp.scope` — that's the signal
// `oo.spec`-wrapping `requireTokenScope` in `apps/builder/src/orpc.ts`
// actually ran. A channel-token-only or unauthenticated operation is exempt:
// it never becomes an MCP tool, so it never needs a scope.
const workspaceTokenSecuritySchemeNames = new Set(
  Object.keys(WORKSPACE_TOKEN_SECURITY_SCHEMES),
)

function isWorkspaceTokenOperation(operation: McpSpecOperation): boolean {
  if (!operation.security) {
    return true
  }
  return operation.security.some((requirement) =>
    Object.keys(requirement).some((scheme) =>
      workspaceTokenSecuritySchemeNames.has(scheme),
    ),
  )
}

// POST-only computations explicitly documented as side-effect free. Each must
// remain an intentional exception rather than becoming an accidental policy
// hole when metadata changes.
const HITL_NONE_WRITE_ALLOWLIST: Record<string, true> = {
  "aiFiles.search": true,
  "aiPause.listConversationStates": true,
  "broadcasts.previewRecurrence": true,
  "contacts.search": true,
  "flows.validate": true,
  "inboundWebhooks.previewMapping": true,
  "masterAgent.sendMessage": true,
  "miniApps.validate": true,
  "templates.listLockedResources": true,
  "templates.previewDependencies": true,
}

// Guard against the default set silently growing back toward 346 — a
// deliberate cap, not a tuned performance number. Bump only alongside an
// explicit decision to add a tool to the default set (see the plan's P0.2
// table), never as a side effect of an unrelated change. Bumped 45 -> 48 when
// `connections.list`/`connections.create`/`connectionProviders.list`/
// `connectSessions.get`/`connectSessions.connectTargets` joined the default
// set so an agent can guide a user through connecting a new channel or
// integration without a `search_tools` round trip. Bumped 48 -> 52 when
// `pipelines.list`/`pipelines.listItems`/`pipelines.createItem`/
// `pipelines.moveItem` joined the default set so an agent can drive a CRM
// board without a `search_tools` round trip. Bumped 52 -> 54 when
// `masterAgent.sendMessage`/`masterAgent.getSession` joined the default set so
// an agent can draft a reminder broadcast from a Zoom summary and read the
// session back without a `search_tools` round trip. Bumped 54 -> 59 when
// `aiProviders.getDefaults`/`aiProviders.updateDefaults`/`aiProviders.listModels`
// and `masterAgent.listSessions`/`masterAgent.countPendingActions` joined the
// default set so an agent can point the Master Agent at real models and pick up
// its own waiting approvals without a `search_tools` round trip.
const MAX_DEFAULT_VISIBLE_OPERATIONS = 59

const MCP_SERVER_ROOT = join(import.meta.dirname, "..", "..", "mcp-server")
const MCP_README_PATH = join(MCP_SERVER_ROOT, "README.md")
const MCP_README_TOOLS_HEADING = "## Available tools"
const MCP_README_PREREQUISITES_HEADING = "## Prerequisites"

function sectionBetween(
  source: string,
  startHeading: string,
  endHeading: string,
): string {
  const start = source.indexOf(startHeading)
  const end = source.indexOf(endHeading, start + startHeading.length)
  if (start === -1 || end === -1) {
    throw new Error(
      `Could not find documentation section between "${startHeading}" and "${endHeading}".`,
    )
  }
  return source.slice(start, end)
}
function mcpToolNamesFromMarkdownTable(
  source: string,
  toolColumnIndex: number,
): Set<string> {
  const toolNames = new Set<string>()
  for (const row of source.split("\n")) {
    const cell = row.split("|")[toolColumnIndex]
    if (!cell) {
      continue
    }
    for (const match of cell.matchAll(/`([^`]+)`/g)) {
      toolNames.add(match[1].replace(/[._]/g, "").toLowerCase())
    }
  }
  return toolNames
}

let operations: McpSpecOperation[]
// The generated document itself, kept for the argument-schema compilation test
// (AC5) — regenerating it costs a full router walk.
let specDocument: Parameters<typeof parseToolsFromSpec>[0]

beforeAll(async () => {
  const { publicRouter } = await import("@/routers/public")
  const {
    publicSpecGenerateOptions,
    withChannelApiTokenSecurity,
    withMcpHitlPolicy,
  } = await import("@/lib/orpc/public-spec")

  const generator = new OpenAPIGenerator({
    schemaConverters: [new ZodToJsonSchemaConverter()],
  })

  const spec = withMcpHitlPolicy(
    withChannelApiTokenSecurity(
      await generator.generate(
        publicRouter,
        publicSpecGenerateOptions("public-spec-mcp.test"),
      ),
    ),
  )

  specDocument = spec as Parameters<typeof parseToolsFromSpec>[0]

  operations = []
  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(
      methods as Record<string, unknown>,
    )) {
      const op = operation as McpSpecOperation
      if (!op.operationId) {
        continue
      }
      operations.push({ ...op, method: method.toUpperCase(), path })
    }
  }

  operations.sort((a, b) => a.operationId.localeCompare(b.operationId))
}, 120_000)

describe("inferHitlPolicy", () => {
  test.each([
    ["post", "contacts.unblock", "confirm_diff"],
    ["post", "broadcasts.unschedule", "confirm_diff"],
    ["post", "flows.publish", "confirm_outbound"],
    ["post", "contacts.bulkDelete", "confirm_destructive"],
    ["post", "contacts.bulkAddTags", "confirm_diff"],
    ["post", "contacts.import", "confirm_diff"],
    ["post", "messengerChannels.updateHandoverResumeFlow", "confirm_diff"],
    ["post", "broadcasts.resume", "confirm_outbound"],
    ["post", "connections.disconnect", "confirm_destructive"],
    ["post", "contacts.clearCustomFields", "confirm_destructive"],
    ["post", "conversations.archive", "confirm_destructive"],
    ["post", "conversations.unarchive", "confirm_diff"],
    ["post", "contacts.bulkSubscribeSequences", "confirm_outbound"],
  ] as const)("%s %s -> %s", (method, operationId, expected) => {
    expect(inferHitlPolicy(method, operationId, undefined)).toBe(expected)
  })

  test("keeps reads and read-only writes unguarded", () => {
    expect(inferHitlPolicy("get", "contacts.delete", undefined)).toBe("none")
    expect(inferHitlPolicy("post", "files.search", true)).toBe("none")
  })
})

describe("x-mcp.scope coverage", () => {
  test("every workspace-token operation carries x-mcp.scope", () => {
    const missingScope = operations
      .filter(isWorkspaceTokenOperation)
      .filter((op) => !op["x-mcp"]?.scope)
      .map((op) => op.operationId)

    expect(missingScope).toEqual([])
  })
})

describe("x-mcp HITL policy coverage", () => {
  test("guards every workspace-token write and marks destructive writes", () => {
    const unguardedWrites = operations
      .filter(isWorkspaceTokenOperation)
      .filter((operation) => !["GET", "HEAD"].includes(operation.method))
      .filter(
        (operation) =>
          !operation["x-mcp"]?.hitlPolicy ||
          operation["x-mcp"]?.hitlPolicy === "none",
      )
      .filter(
        (operation) =>
          operation["x-mcp"]?.hitlPolicy !== "none" ||
          !HITL_NONE_WRITE_ALLOWLIST[operation.operationId],
      )
      .map((operation) => operation.operationId)

    const explicitNoneWrites = operations
      .filter(isWorkspaceTokenOperation)
      .filter((operation) => !["GET", "HEAD"].includes(operation.method))
      .filter((operation) => operation["x-mcp"]?.hitlPolicy === "none")
      .map((operation) => operation.operationId)
      .sort()

    const unmarkedDestructiveWrites = operations
      .filter(
        (operation) =>
          operation["x-mcp"]?.hitlPolicy === "confirm_destructive" &&
          operation["x-mcp"]?.destructiveHint !== true,
      )
      .map((operation) => operation.operationId)

    expect({
      explicitNoneWrites,
      unguardedWrites,
      unmarkedDestructiveWrites,
    }).toEqual({
      explicitNoneWrites: Object.keys(HITL_NONE_WRITE_ALLOWLIST).sort(),
      unguardedWrites: [],
      unmarkedDestructiveWrites: [],
    })
  })
})

describe("x-mcp outbound policy", () => {
  test("classifies a contact send as outbound", () => {
    const operation = operations.find(
      (candidate) => candidate.operationId === "contacts.sendMessage",
    )

    expect(operation?.["x-mcp"]?.hitlPolicy).toBe("confirm_outbound")
  })

  test("pins the complete outbound operation set", () => {
    const outboundOperationIds = operations
      .filter(
        (operation) => operation["x-mcp"]?.hitlPolicy === "confirm_outbound",
      )
      .map((operation) => operation.operationId)
      .sort()

    expect(outboundOperationIds).toEqual([
      "ads.publishCampaign",
      "appointments.book",
      "broadcasts.create",
      "broadcasts.resend",
      "broadcasts.resume",
      "broadcasts.schedule",
      "broadcasts.updateDraft",
      "channels.sendMessage",
      "contacts.bulkSubscribeSequences",
      "contacts.sendFlow",
      "contacts.sendMessage",
      "contacts.subscribeSequences",
      "contacts.triggerAutoReply",
      "conversations.enableBot",
      "conversations.threadControl",
      "coupons.issueCoupon",
      "facebookMarketingMessages.campaigns.resume",
      "facebookMarketingMessages.campaigns.send",
      "flows.publish",
      "instagramChannels.sendCapiTestEvent",
      "leaderboards.publish",
      "leaderboards.triggerRewards",
      "messages.create",
      "messages.resend",
      "messages.sendWhatsappTemplate",
      "messengerChannels.sendCapiTestEvent",
      "miniApps.publishWhatsapp",
      "miniApps.publishWhatsappDraft",
      "miniApps.pushWhatsappDraft",
      "whatsappChannels.sendCapiTestEvent",
      "workspaceMembers.createAccount",
    ])
  })
})

describe("x-mcp policy classifications", () => {
  test("marks the bulk AI pause lookup as read-only and unconfirmed", () => {
    const operation = operations.find(
      (candidate) => candidate.operationId === "aiPause.listConversationStates",
    )

    expect(operation?.method).toBe("POST")
    expect(operation?.["x-mcp"]).toMatchObject({
      readOnlyHint: true,
      hitlPolicy: "none",
    })

    const [tool] = parseToolsFromSpec(specDocument, {
      fallbackBaseUrl: "https://api.example.com",
      baseUrlOverride: "https://api.example.com",
      includeConfirmInput: true,
    }).filter(
      (candidate) => candidate.operationId === "aiPause.listConversationStates",
    )
    expect(tool).toMatchObject({
      hitlPolicy: "none",
      annotations: { readOnlyHint: true },
    })
    expect(tool?.inputSchema.properties).not.toHaveProperty("_confirm")
  })

  test("marks every DELETE operation as destructive", () => {
    const nonDestructiveDeletes = operations
      .filter(isWorkspaceTokenOperation)
      .filter((operation) => operation.method === "DELETE")
      .filter(
        (operation) => operation["x-mcp"]?.hitlPolicy !== "confirm_destructive",
      )
      .map((operation) => operation.operationId)

    expect(nonDestructiveDeletes).toEqual([])
  })

  test.each([
    ["flows.publish", "confirm_outbound"],
    ["contacts.bulkDelete", "confirm_destructive"],
    ["contacts.bulkAddTags", "confirm_diff"],
    ["contacts.import", "confirm_diff"],
    ["connections.disconnect", "confirm_destructive"],
    ["contacts.clearCustomFields", "confirm_destructive"],
    ["conversations.archive", "confirm_destructive"],
    ["contacts.bulkSubscribeSequences", "confirm_outbound"],
  ] as const)("classifies %s as %s in the generated spec", (operationId, policy) => {
    expect(
      operations.find((operation) => operation.operationId === operationId)?.[
        "x-mcp"
      ]?.hitlPolicy,
    ).toBe(policy)
  })

  test("preserves explicit hints and idempotency parameters across reruns", () => {
    const spec = {
      paths: {
        "/v1/example": {
          post: {
            operationId: "example.remove",
            responses: {},
            "x-mcp": { destructiveHint: false, hitlPolicy: "confirm_diff" },
          },
        },
      },
    }

    withMcpHitlPolicy(spec as never)
    withIdempotencyKeyHeader(spec as never)
    withIdempotencyKeyHeader(spec as never)

    const operation = spec.paths["/v1/example"]
      .post as (typeof spec.paths)["/v1/example"]["post"] & {
      parameters?: unknown[]
    }
    expect(operation["x-mcp"]).toMatchObject({
      destructiveHint: false,
      hitlPolicy: "confirm_diff",
    })
    expect(operation.parameters).toHaveLength(1)
  })

  test("does not advertise aiFiles.search to read-only tokens", () => {
    expect(
      operations.find(
        (operation) => operation.operationId === "aiFiles.search",
      )?.["x-mcp"]?.readOnlyHint,
    ).toBeUndefined()
  })
})

describe("default tool set", () => {
  const defaultOperations = () =>
    operations.filter((op) => op["x-mcp"]?.visibility === "default")

  test(`has at most ${MAX_DEFAULT_VISIBLE_OPERATIONS} operations`, () => {
    expect(defaultOperations().length).toBeLessThanOrEqual(
      MAX_DEFAULT_VISIBLE_OPERATIONS,
    )
  })

  test("the read-only Google Ads operations are hidden, not default", () => {
    const googleAds = operations.filter((op) =>
      op.operationId.startsWith("googleAds."),
    )

    expect(googleAds.map((op) => op.operationId).sort()).toEqual([
      "googleAds.getConnection",
      "googleAds.getStats",
      "googleAds.listEvents",
    ])
    expect(googleAds.map((op) => op["x-mcp"]?.visibility)).not.toContain(
      "default",
    )
  })

  test("contains no DELETE operation", () => {
    const deleteDefaults = defaultOperations()
      .filter((op) => op.method === "DELETE")
      .map((op) => op.operationId)

    expect(deleteDefaults).toEqual([])
  })

  test("every default operation has a useful MCP description", () => {
    const invalidDescriptions = defaultOperations().flatMap((operation) => {
      const description = operation.description
      if (!description || description.length < 80) {
        return operation.operationId
      }

      const referencedOperationIds = [
        ...description.matchAll(/\b[a-z][A-Za-z]+\.[a-z][A-Za-z]+\b/g),
      ].map(([operationId]) => operationId)
      return referencedOperationIds.some(
        (operationId) => operationId !== operation.operationId,
      )
        ? []
        : operation.operationId
    })

    expect(invalidDescriptions).toEqual([])
  })

  test("README lists exactly the default MCP tools", () => {
    const defaultToolNames = new Set(
      defaultOperations().map((operation) =>
        operation.operationId.replace(/[._]/g, "").toLowerCase(),
      ),
    )
    const documentedToolNames = mcpToolNamesFromMarkdownTable(
      sectionBetween(
        readFileSync(MCP_README_PATH, "utf8"),
        MCP_README_TOOLS_HEADING,
        MCP_README_PREREQUISITES_HEADING,
      ),
      1,
    )

    expect({
      documentedButNotDefault: [...documentedToolNames]
        .filter((toolName) => !defaultToolNames.has(toolName))
        .sort(),
      defaultButNotDocumented: [...defaultToolNames]
        .filter((toolName) => !documentedToolNames.has(toolName))
        .sort(),
    }).toEqual({
      documentedButNotDefault: [],
      defaultButNotDocumented: [],
    })
  })

  // A diff here means the default surface changed — intentional per P0.2's
  // curated table, never a byproduct of an unrelated route edit. Update the
  // snapshot only alongside a deliberate addition/removal.
  test("operation ids match the curated snapshot", () => {
    expect(
      defaultOperations()
        .map((op) => op.operationId)
        .sort(),
    ).toMatchSnapshot()
  })
})

/**
 * AC5 — the argument check the Master Agent runs on every `call_tool` is only
 * as good as the schemas it compiles. Every operation of the public spec must
 * produce an `inputSchema` that `@earendil-works/pi-schema` reads without
 * throwing; an operation it cannot read would be an operation the agent can
 * never call (or, worse, one validated by a rule nobody documented).
 *
 * The tools are parsed the way the worker parses them (`parseToolsFromSpec`),
 * so this covers exactly the schemas `runCatalogTool` validates — plus the
 * MCP server's variant, which adds the `_confirm` input.
 */
/**
 * Keywords that hold subschemas: their values are walked, and the keyword
 * itself is recorded. Every other key of a schema object is a keyword whose
 * value is data (`properties` keys are property names, not keywords, which is
 * why a plain recursive walk over the whole schema would drown the inventory
 * in field names).
 */
const SUBSCHEMA_KEYWORDS = new Set([
  "additionalProperties",
  "allOf",
  "anyOf",
  "else",
  "if",
  "items",
  "not",
  "$defs",
  "oneOf",
  "prefixItems",
  "properties",
  "patternProperties",
  "then",
])

const collectSchemaKeywords = (schema: unknown, into: Set<string>): void => {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    return
  }
  for (const [keyword, value] of Object.entries(schema)) {
    into.add(keyword)
    if (!SUBSCHEMA_KEYWORDS.has(keyword)) {
      continue
    }
    if (keyword === "properties" || keyword === "patternProperties") {
      for (const subschema of Object.values(
        (value ?? {}) as Record<string, unknown>,
      )) {
        collectSchemaKeywords(subschema, into)
      }
      continue
    }
    if (Array.isArray(value)) {
      for (const subschema of value) {
        collectSchemaKeywords(subschema, into)
      }
      continue
    }
    collectSchemaKeywords(value, into)
  }
}

/**
 * The JSON Schema vocabulary the generated public spec actually uses. Pinned on
 * purpose: a keyword the validator reads differently (or not at all) is a
 * validation bug nobody notices, because it silently never fires. Add a keyword
 * only together with its handling in `docs/master-agent.md`.
 */
const DOCUMENTED_SCHEMA_KEYWORDS = [
  // Assertions — all supported by pi-schema.
  "additionalProperties",
  "allOf",
  "anyOf",
  "const",
  "enum",
  "exclusiveMinimum",
  "items",
  "maxItems",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "multipleOf",
  "not",
  "pattern",
  "prefixItems",
  "properties",
  "propertyNames",
  "required",
  "type",
  // Annotations — never reject a value.
  "default",
  "description",
  "examples",
  // `format` is an annotation in draft 2020-12; pi-schema asserts it only when a
  // format map is passed, and the catalog compiles without one.
  "format",
  "title",
  // `x-native-type` is @orpc/zod's marker for a JS-only Zod type (date, bigint,
  // ...). pi-schema ignores unknown keywords, and the emitted `type` already
  // describes the JSON value the API receives.
  "x-native-type",
] as const

describe("call_tool argument schemas (AC5)", () => {
  test("compiles the inputSchema of every catalog tool the Master Agent validates", () => {
    const tools = parseToolsFromSpec(specDocument, {
      fallbackBaseUrl: "https://api.example.com",
      baseUrlOverride: "https://api.example.com",
      excludeOperationIdPrefixes: ["masterAgent."],
    })

    expect(tools.length).toBeGreaterThan(100)

    const failures: Array<{ operationId: string; error: string }> = []
    for (const tool of tools) {
      try {
        compileToolInputSchema(tool)
      } catch (error) {
        failures.push({
          operationId: tool.operationId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    expect(failures).toEqual([])
  })

  test("compiles the MCP variant, which adds the synthetic _confirm input", () => {
    const tools = parseToolsFromSpec(specDocument, {
      fallbackBaseUrl: "https://api.example.com",
      baseUrlOverride: "https://api.example.com",
      includeConfirmInput: true,
    })

    const failures: string[] = []
    for (const tool of tools) {
      try {
        compileToolInputSchema(tool)
      } catch (error) {
        failures.push(
          `${tool.operationId}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    expect(failures).toEqual([])
  })

  test("a schema-valid argument object passes and a wrong one is reported", () => {
    const tools = parseToolsFromSpec(specDocument, {
      fallbackBaseUrl: "https://api.example.com",
      baseUrlOverride: "https://api.example.com",
      excludeOperationIdPrefixes: ["masterAgent."],
    })
    const tool = tools.find(
      (candidate) => candidate.operationId === "contacts.addTagsByName",
    )

    expect(tool).toBeDefined()
    if (!tool) {
      return
    }

    expect(
      validateToolArguments(tool, { identifier: "id:1", tags: ["vip"] }),
    ).toEqual({ ok: true })

    const invalid = validateToolArguments(tool, { identifier: 1, tags: "vip" })
    expect(invalid.ok).toBe(false)
    expect(
      (invalid as { issues: Array<{ path: string }> }).issues.map(
        (issue) => issue.path,
      ),
    ).toEqual(["/identifier", "/tags"])
  })

  test("the keyword inventory of every tool schema stays a documented set", () => {
    const tools = parseToolsFromSpec(specDocument, {
      fallbackBaseUrl: "https://api.example.com",
      baseUrlOverride: "https://api.example.com",
      excludeOperationIdPrefixes: ["masterAgent."],
    })
    const keywords = new Set<string>()
    for (const tool of tools) {
      collectSchemaKeywords(tool.inputSchema, keywords)
    }

    expect([...keywords].sort()).toEqual([...DOCUMENTED_SCHEMA_KEYWORDS].sort())
  })
})

/**
 * The public API declares pagination and other query scalars as integers and
 * booleans (`z.coerce.number()` in the request schema, emitted as
 * `type: "integer"`), and the HTTP layer coerces the string it receives. The
 * argument check is deliberately **strict**: it validates against what the
 * spec documents, not against what the transport happens to tolerate, so a
 * model that sends `"20"` gets `/perPage: expected integer` and retries once
 * with a number.
 *
 * This is an intentional behaviour change (such a call used to reach the API
 * and succeed) and is recorded in `docs/master-agent.md`. Lenient coercion
 * here would be worse: it would also wave through `{ identifier: 123 }` for a
 * `type: "string"` field — the most common model mistake, and exactly the one
 * the pointers exist to catch — and would queue a pending action for a call
 * the API then rejects after a human approved it.
 */
describe("argument validation strictness (documented behaviour)", () => {
  const toolsFor = () =>
    parseToolsFromSpec(specDocument, {
      fallbackBaseUrl: "https://api.example.com",
      baseUrlOverride: "https://api.example.com",
      excludeOperationIdPrefixes: ["masterAgent."],
    })

  test("a numeric query scalar must be a JSON number, not a string", () => {
    const tool = toolsFor().find(
      (candidate) => candidate.operationId === "contacts.list",
    )
    expect(tool).toBeDefined()
    if (!tool) {
      return
    }

    // `anyOf: [integer, null]` — nullable in the request schema.
    expect(JSON.stringify(tool.inputSchema.properties.perPage)).toContain(
      '"integer"',
    )

    const asString = validateToolArguments(tool, { perPage: "20" })
    expect(asString.ok).toBe(false)
    expect(
      (asString as { issues: Array<{ path: string }> }).issues.map(
        (issue) => issue.path,
      ),
    ).toEqual(["/perPage"])

    expect(validateToolArguments(tool, { perPage: 20 })).toEqual({ ok: true })
  })

  test("a numeric string for a string field is rejected, not coerced", () => {
    const tool = toolsFor().find(
      (candidate) => candidate.operationId === "contacts.addTagsByName",
    )
    expect(tool).toBeDefined()
    if (!tool) {
      return
    }

    const result = validateToolArguments(tool, {
      identifier: 123,
      tags: ["vip"],
    })
    expect(result.ok).toBe(false)
    expect(
      (result as { issues: Array<{ path: string }> }).issues.map(
        (issue) => issue.path,
      ),
    ).toEqual(["/identifier"])
  })
})
