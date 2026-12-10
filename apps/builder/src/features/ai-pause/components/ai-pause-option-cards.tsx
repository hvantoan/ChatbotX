"use client"

import { FormField } from "@inboxos.io/ui/components/ui/form"
import {
  RadioGroup,
  RadioGroupItem,
} from "@inboxos.io/ui/components/ui/radio-group"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useId } from "react"
import { useFormContext } from "react-hook-form"
import type { AiPauseSettingsFormValues } from "../lib/settings"

type AiPauseOptionCardsProps = {
  name: "scheduleDirection" | "defaultMode"
  /** Accessible name of the group; the rule's title already shows it. */
  label: string
  options: { value: string; label: string; description: string }[]
  disabled?: boolean
}

/**
 * A pick-one choice drawn as two side-by-side cards with a sentence each, so an
 * admin reads what each option does before choosing. Stacks on narrow screens.
 */
export function AiPauseOptionCards({
  name,
  label,
  options,
  disabled = false,
}: AiPauseOptionCardsProps) {
  const form = useFormContext<AiPauseSettingsFormValues>()
  // The workspace form stays mounted under the channel dialog, so radio ids
  // must be unique per instance or a card's label targets the other form.
  const instanceId = useId()

  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <RadioGroup
          aria-label={label}
          className="grid gap-3 sm:grid-cols-2"
          disabled={disabled}
          onValueChange={field.onChange}
          value={field.value ?? null}
        >
          {options.map((option) => {
            const id = `${instanceId}-${name}-${option.value}`
            const selected = field.value === option.value
            return (
              <label
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors",
                  selected && "border-primary bg-primary/5 ring-1 ring-primary",
                  disabled && "cursor-not-allowed opacity-60",
                )}
                htmlFor={id}
                key={option.value}
              >
                <RadioGroupItem
                  aria-describedby={`${id}-description`}
                  className="mt-0.5"
                  id={id}
                  value={option.value}
                />
                <span className="flex flex-col gap-1">
                  <span className="font-medium text-sm">{option.label}</span>
                  <span
                    className="text-muted-foreground text-sm"
                    id={`${id}-description`}
                  >
                    {option.description}
                  </span>
                </span>
              </label>
            )
          })}
        </RadioGroup>
      )}
    />
  )
}
