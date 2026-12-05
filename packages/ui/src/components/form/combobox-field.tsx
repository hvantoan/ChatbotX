"use client"

import { useMemo } from "react"
import type { FieldPath, FieldValues } from "react-hook-form"
import { Autocomplete } from "./autocomplete"
import { FormFieldWrapper } from "./field-wrapper"
import type { SelectOption } from "./select-field"

export type ComboboxFieldProps<T extends FieldValues> = {
  name: FieldPath<T>
  label?: string
  required?: boolean
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  description?: string
  descriptionType?: "inline" | "tooltip"
  hideMessage?: boolean
  formItemClassName?: string
  options: SelectOption[]
  className?: string
  popoverClassName?: string
  side?: React.ComponentProps<typeof Autocomplete>["side"]
  triggerValueChange?: (value: string) => void
  disableValues?: string[]
  portal?: boolean
  allowClear?: boolean
  clearLabel?: string
  emptyValue?: null | undefined
  disabled?: boolean
}

/**
 * A react-hook-form field whose value is picked from a list with type-to-filter
 * (an Autocomplete). Use this instead of `SelectField` for every value picker:
 * a long provider/model/list stays reachable by typing, and keyboard only.
 */
export function ComboboxField<T extends FieldValues>({
  className,
  popoverClassName,
  name,
  label,
  required,
  placeholder,
  searchPlaceholder,
  emptyText,
  description,
  descriptionType = "inline",
  hideMessage,
  formItemClassName,
  options,
  side,
  triggerValueChange,
  disableValues,
  portal,
  allowClear,
  clearLabel,
  emptyValue,
  disabled,
}: ComboboxFieldProps<T>) {
  // `disableValues` is the older form-field way to grey out options; fold it
  // into the option list so `Autocomplete` only has to read `option.disabled`.
  const optionsWithDisabled = useMemo(() => {
    const disable = (option: SelectOption): SelectOption => ({
      ...option,
      disabled: option.disabled ?? disableValues?.includes(option.value),
      children: option.children?.map(disable),
    })
    return options.map(disable)
  }, [options, disableValues])

  return (
    <FormFieldWrapper<T>
      description={description}
      descriptionType={descriptionType}
      formItemClassName={formItemClassName}
      hideMessage={hideMessage}
      label={label}
      name={name}
      required={required}
    >
      {(field) => (
        <Autocomplete
          allowClear={allowClear}
          ariaLabel={label}
          className={className}
          clearLabel={clearLabel}
          disabled={disabled}
          emptyText={emptyText}
          onClear={() => {
            field.onChange(emptyValue as T[FieldPath<T>])
            triggerValueChange?.("")
          }}
          onValueChange={(value) => {
            field.onChange(value as T[FieldPath<T>])
            triggerValueChange?.(value)
          }}
          options={optionsWithDisabled}
          placeholder={placeholder}
          popoverClassName={popoverClassName}
          portal={portal}
          searchPlaceholder={searchPlaceholder}
          side={side}
          value={field.value}
        />
      )}
    </FormFieldWrapper>
  )
}
