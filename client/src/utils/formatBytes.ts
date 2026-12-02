export type FormatBytesOptions = {
  /** 1024 for KiB-style, 1000 for SI-style */
  base?: 1024 | 1000
  /** Locale passed to Intl.NumberFormat */
  locale?: string
}

/**
 * Format bytes into a human-readable string (B/KB/MB/GB/TB...).
 * Uses base-1024 by default to match common OS file sizes.
 */
export function formatBytes(bytes: number, options: FormatBytesOptions = {}): string {
  const { base = 1024, locale } = options
  if (!Number.isFinite(bytes)) return '—'
  const b = Math.max(0, bytes)

  const units = base === 1000 ? ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'] : ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB']
  if (b < base) return `${Math.round(b)} B`

  let unitIndex = 0
  let value = b
  while (value >= base && unitIndex < units.length - 1) {
    value /= base
    unitIndex++
  }

  const maxFractionDigits = value < 10 ? 2 : value < 100 ? 1 : 0
  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: maxFractionDigits,
    minimumFractionDigits: 0,
  }).format(value)

  return `${formatted} ${units[unitIndex]}`
}

