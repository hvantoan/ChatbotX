---
name: comments
trigger: glob
description: >-
  Code comments are not allowed: only a JSDoc written in Vietnamese, tool
  directives (biome-ignore, @ts-expect-error, ...) and a license header survive
  `pnpm check:comments`. Read before writing any comment or JSDoc in apps/,
  packages/, integrations/ or scripts/.
globs: "**/apps/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}, **/packages/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}, **/integrations/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}, **/scripts/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"
---

# Comment Rule

A comment that explains *what the code does* is a symptom: the code should say
it. What survives is the reasoning the code cannot carry — a trap, an invariant,
a "why this order" — and that is written in **Vietnamese, as a JSDoc block**.

`pnpm check:comments` (`scripts/check-comments.mjs`) runs inside `pnpm lint` and
in the lefthook `pre-commit` hook. It reads the real parse tree (`oxc-parser`),
so `//` inside a string, template literal, regex or URL is never mistaken for a
comment.

## Allowed

| Kind | Example | Why |
| --- | --- | --- |
| JSDoc in Vietnamese | `/** Trả về null khi không tìm thấy. */` | The only prose comment allowed. |
| Tool directives | `// biome-ignore lint/…`, `// @ts-expect-error`, `/// <reference …`, `/*#__PURE__*/`, `// webpackChunkName: …` | A machine reads them; the trailing explanation may be English. |
| License header | `// Copyright (c) 2026 InboxOS` / `SPDX-License-Identifier: MIT` | In the first 20 lines of the file. |

A JSDoc counts as Vietnamese when its **descriptive prose** contains at least
one Vietnamese letter (`ă â đ ê ô ơ ư` or a tone-marked vowel). Type annotations
(`{string}`), `` `code` ``, URLs and tag lines (`@param`, `@returns`, `@see`) are
ignored when judging, so the description has to carry the Vietnamese itself.
A JSDoc made only of a bare `@internal`, `@deprecated`, `@public`, `@private`,
`@readonly` or `@type` tag is also allowed.

## Rejected

- `// …` anywhere, including a trailing comment at the end of a code line.
- `/* … */` that is not a JSDoc, and a JSX `{/* … */}`.
- A JSDoc with no description, and a JSDoc written in English.
- Commented-out code. Delete it; git remembers.

## How to fix a violation

1. **Delete it** when it restates the code. This is the usual answer.
2. **Rename or extract** so the name carries the meaning: `// retry twice` →
   `retryTwice()`.
3. **Keep the reason as a Vietnamese JSDoc**, but only when the code cannot show
   it — an ordering constraint, a vendor workaround, a data invariant.

```ts
// Trước — bị chặn
// Send the handoff before the message, otherwise a duplicate job double-sends.
await handoff.execute(conversation)

// Sau — được phép
/**
 * Phải bàn giao trước khi gửi tin: chỉ bên thắng cuộc bàn giao mới được gửi,
 * nếu gửi trước thì một job trùng sẽ gửi hai lần.
 */
await handoff.execute(conversation)
```

## Scope and modes

```bash
node scripts/check-comments.mjs --diff origin/main        # added/modified lines vs the merge base
node scripts/check-comments.mjs --staged '{staged_files}' # added/modified lines in the git index
node scripts/check-comments.mjs --all [--strict]          # whole repo; counts per package
```

Only lines an author adds or modifies are gated: the repository still holds tens
of thousands of legacy comments, and cleaning them up is out of scope. `--all`
reports the backlog and exits 0 unless `--strict` is passed.

Skipped paths: generated files (`@generated` / `DO NOT EDIT` in the first 20
lines), `*.d.ts`, `packages/database/drizzle/**`, and the directories
`biome.json` already ignores (`packages/ui/src/components/ui`, `data-table`,
`lib`, `hooks`), plus `node_modules`, `.next`, `dist`, `coverage`, `.turbo`,
`.claude`, `.codegraph` and `plans/`.

## Wiring

| Where | What it runs |
| --- | --- |
| `pnpm lint` | `pnpm check:comments` → `--diff origin/main` |
| `.github/workflows/ci.yml` (`Lint`) | `--diff origin/<PR base>` on `pull_request` |
| `lefthook.yml` (`pre-commit`) | `--staged {staged_files}` |
| `pnpm test:scripts` | `scripts/__tests__/check-comments.test.mjs` |

See `docs/developer/comment-policy.md` for the reasoning behind the policy and
the full allowlist.
