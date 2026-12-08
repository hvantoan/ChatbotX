---
name: autocomplete-over-select
trigger: glob
description: >-
  Pick-one-from-a-list controls must be an Autocomplete (ComboboxField in a
  react-hook-form field, Autocomplete elsewhere), never Select/SelectField.
  Read before adding or editing a provider, model, connection, or any other
  value picker in apps/builder.
globs: "**/apps/builder/**/*.tsx, **/packages/ui/**/*.tsx"
---

# Autocomplete Over Select

Every control that picks **one value from a list** is an Autocomplete: the
trigger opens a searchable list, typing filters it, and ↑/↓ + Enter picks.

| Where the field lives | Component |
| --- | --- |
| A react-hook-form field (`name` + `control` in scope) | `ComboboxField` — `@inboxos.io/ui/components/form/combobox-field` |
| Plain state, table row, dialog-local value | `Autocomplete` — `@inboxos.io/ui/components/form/autocomplete` |
| Multiple values | `MultiSelectField` (unchanged; `ComboboxField` is single-value only) |

## Rule

Do **not** use `Select` (`@inboxos.io/ui/components/ui/select`) or `SelectField`
(`@inboxos.io/ui/components/form/select-field`) for a value picker — neither in
new code nor in a file you are already editing. `SelectField` stays in the UI
package because existing call sites import it; it is not the pattern to copy.

This covers provider pickers, model pickers, connection pickers, and every other
list-backed field (flow, contact, tag, custom field, folder): the list grows and
a plain dropdown cannot be searched or driven by keyboard.

## How

```tsx
// react-hook-form field — was <SelectField name="model" options={...} />, now:
<ComboboxField
  emptyText={t("actions.noRecordFound")}
  label={t("fields.model.label")}
  name="model"
  options={modelOptions} // { value, label, disabled?, children? }[]
  placeholder={t("actions.pleaseSelect")}
  required
  searchPlaceholder={t("actions.search")}
/>

// Plain state — no form context:
<Autocomplete
  ariaLabel={t("models.pick")}
  emptyText={t("actions.noRecordFound")}
  onValueChange={setModel}
  options={models.map((model) => ({ label: model.label, value: model.id }))}
  placeholder={t("models.pick")}
  searchPlaceholder={t("actions.search")}
  value={model}
/>
```

- Keep the persisted value format. The picker changes how a value is chosen,
  never what is stored: `openaiCompatible:<integrationId>`, `provider:<name>`,
  a raw model id, an id, etc. stay byte-identical, so old rows keep loading.
- A per-option `disabled` greys out the row; `disableValues` (form field only)
  does the same by value.
- Cleared selection: pass `allowClear` + `clearLabel` (and `emptyValue` on
  `ComboboxField` when the form wants `null` instead of `undefined`).
- Strings come from `useTranslations()`: `emptyText={t("actions.noRecordFound")}`,
  `searchPlaceholder={t("actions.search")}`,
  `placeholder={t("actions.pleaseSelect")}`. Do not hardcode "No record found".

## Exceptions

- A control owned by a third-party component you do not render yourself — e.g.
  the `data-table` page-size selector — is out of reach; leave it.
- Two-state or "pick a mode" controls that are not a list lookup keep their
  proper component: `Switch`, `Checkbox`, `RadioGroup`, or a `Select` rendered
  by a library. When in doubt, ask whether a user would ever need to search the
  list; if the answer is no and the list is a fixed 2–4 value enum, a picker is
  still preferred but not worth breaking a surrounding library control for.
- Existing `Select`/`SelectField` call sites outside the file you are touching
  are not a cleanup licence: convert the field you came to edit (and its
  siblings in that component) rather than sweeping the repo.

## Why

- **Discoverability**: model catalogs are provider-defined and long (tens of
  entries per provider, plus OpenAI-compatible connections); scrolling a
  dropdown to find `gpt-5-mini` is the slow path.
- **Keyboard**: a filtered list keeps selection usable without a pointer, which
  is what the flow editor and dialog-heavy screens are driven by.
- **Consistency**: `ComboboxField` and `Autocomplete` share one trigger, list,
  empty state, and clear behaviour, so a picker looks the same everywhere.
