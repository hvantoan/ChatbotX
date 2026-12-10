"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@inboxos.io/ui/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@inboxos.io/ui/components/ui/popover"
import { cn } from "@inboxos.io/ui/lib/utils"
import { Check, ChevronsUpDown } from "lucide-react"
import { useMemo, useState } from "react"
import { CLEAR_VALUE } from "./constants"
import type { SelectOption } from "./select-field"

type OptionItemProps = {
  option: SelectOption
  selectedValue: string | undefined
  onSelect: (value: string) => void
  disabled?: boolean
  groupLabel?: string
}

const OptionItem = ({
  option,
  selectedValue,
  onSelect,
  disabled,
  groupLabel,
}: OptionItemProps) => {
  const isSelected = option.value === selectedValue
  return (
    <CommandItem
      disabled={disabled}
      keywords={groupLabel ? [option.label, groupLabel] : [option.label]}
      onSelect={() => onSelect(option.value)}
      value={option.value}
    >
      {option.icon && <option.icon className="h-4 w-4" />}
      {option.label}
      <Check
        className={cn(
          "ms-auto h-4 w-4",
          isSelected ? "opacity-100" : "opacity-0",
        )}
      />
    </CommandItem>
  )
}

export type AutocompleteProps = {
  /** Current value; the matching option's label is what the trigger shows. */
  value: string | undefined
  onValueChange: (value: string) => void
  options: SelectOption[]
  id?: string
  /** Shown as the trigger's `aria-label`; the accessible name of the control. */
  ariaLabel?: string
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  disabled?: boolean
  className?: string
  popoverClassName?: string
  side?: React.ComponentProps<typeof PopoverContent>["side"]
  portal?: boolean
  /** Render a "none" row that clears the selection through `onClear`. */
  allowClear?: boolean
  clearLabel?: string
  onClear?: () => void
}

/**
 * A value picker with type-to-filter (an Autocomplete), for callers that are
 * not a react-hook-form field. `ComboboxField` wraps this for form fields, so
 * both look and behave the same.
 *
 * Options are `{ value, label }` (or grouped through `children`); the trigger
 * shows the selected option's label and falls back to `placeholder`.
 */
export function Autocomplete({
  value,
  onValueChange,
  options,
  id,
  ariaLabel,
  placeholder,
  searchPlaceholder,
  emptyText,
  disabled,
  className,
  popoverClassName,
  side,
  portal,
  allowClear,
  clearLabel,
  onClear,
}: AutocompleteProps) {
  const [open, setOpen] = useState(false)

  const flattenedOptions = useMemo(
    () => options.flatMap((option) => option.children ?? [option]),
    [options],
  )

  const optionMap = useMemo(
    () =>
      new Map(flattenedOptions.map((option) => [option.value, option.label])),
    [flattenedOptions],
  )

  const selectedLabel = optionMap.get(value ?? "") ?? null

  // Start the command on the saved option so reopening a populated picker and
  // pressing Enter keeps it, instead of activating the first row (which may be
  // the clear row) the way cmdk does by default.
  const initialActiveValue = useMemo(() => {
    if (!value) {
      return
    }
    const current = flattenedOptions.find((option) => option.value === value)
    return current && !current.disabled ? current.value : undefined
  }, [flattenedOptions, value])

  const handleSelect = (next: string) => {
    if (next === CLEAR_VALUE) {
      onClear?.()
      setOpen(false)
      return
    }
    onValueChange(next)
    setOpen(false)
  }

  return (
    <Popover modal={true} onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-expanded={open}
            aria-label={ariaLabel || "Select option"}
            className={cn(
              "w-full justify-between",
              className,
              !value && "text-muted-foreground",
            )}
            disabled={disabled}
            id={id}
            role="combobox"
            variant="outline"
          >
            <span className="min-w-0 truncate">
              {selectedLabel || placeholder || "Please select..."}
            </span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
          </Button>
        }
      />
      <PopoverContent
        align="start"
        className={cn(
          "w-(--anchor-width) min-w-50 overflow-hidden p-0",
          popoverClassName,
        )}
        portal={portal}
        side={side}
        style={{ maxHeight: "var(--available-height)" }}
      >
        <Command defaultValue={initialActiveValue}>
          <CommandInput
            className="h-9"
            placeholder={searchPlaceholder ?? "Search..."}
          />
          <CommandList className="max-h-[calc(var(--available-height)-3.5rem)]">
            <CommandEmpty>{emptyText ?? "No record found."}</CommandEmpty>
            {allowClear && (
              <CommandItem
                className="text-muted-foreground"
                onSelect={() => handleSelect(CLEAR_VALUE)}
                value={clearLabel || "----"}
              >
                {clearLabel || "----"}
                <Check
                  className={cn(
                    "ms-auto h-4 w-4",
                    value ? "opacity-0" : "opacity-100",
                  )}
                />
              </CommandItem>
            )}
            {options.map((option) =>
              option.children ? (
                <CommandGroup heading={option.label} key={option.value}>
                  {option.children.map((child) => (
                    <OptionItem
                      disabled={child.disabled}
                      groupLabel={option.label}
                      key={child.value}
                      onSelect={handleSelect}
                      option={child}
                      selectedValue={value}
                    />
                  ))}
                </CommandGroup>
              ) : (
                <OptionItem
                  disabled={option.disabled}
                  key={option.value}
                  onSelect={handleSelect}
                  option={option}
                  selectedValue={value}
                />
              ),
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
