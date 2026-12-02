import { normalizeSerialNumber } from './serialNumber'

/** 用 serialNumber 判断 WS 推送是否属于当前选中 UAV */
export function matchesUavSerial(
  data: { serialNumber?: unknown; sn?: unknown } | null | undefined,
  expectedSerial: string | null | undefined,
): boolean {
  const expected = normalizeSerialNumber(expectedSerial)
  if (!expected) return false
  const got = normalizeSerialNumber(
    data && (data.serialNumber != null ? data.serialNumber : (data as { sn?: unknown }).sn),
  )
  return Boolean(got && got === expected)
}
