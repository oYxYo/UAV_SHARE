import React from 'react'
import './uiPrimitives.css'

export type UiSegmentOption<T extends string> = {
  value: T
  label: React.ReactNode
  disabled?: boolean
}

export type UiSegmentedControlProps<T extends string> = {
  options: Array<UiSegmentOption<T>>
  value: T
  onChange: (value: T) => void
  'aria-label'?: string
  className?: string
}

function joinClass(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

/** Capsule segmented control for mutually exclusive filters / sources. */
export function UiSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel,
  className,
}: UiSegmentedControlProps<T>) {
  return (
    <div className={joinClass('ui-segmented', className)} role="group" aria-label={ariaLabel}>
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            className="ui-segmented__btn"
            aria-pressed={selected}
            disabled={option.disabled}
            onClick={() => {
              if (!option.disabled && option.value !== value) onChange(option.value)
            }}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
