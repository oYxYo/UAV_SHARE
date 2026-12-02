/** Protocol-frame XYZ from trajectory coefficient JSON (same frame as route waypoints). */
export type ProtocolVec3 = [number, number, number]

export type TrajectoryPolynomial = {
  polynomialIndex?: number
  duration?: number
  coefficients?: number[][]
}

export type TrajectorySegment = {
  trajectoryIndex?: number
  polynomials?: TrajectoryPolynomial[]
}

export type TrajectoryCoefficients = {
  format?: string
  version?: number
  totalDuration?: number | null
  trajectories?: TrajectorySegment[]
}

export type CollisionIntervalSampleInput = {
  trajectoryIndex?: number
  polynomialIndex?: number
  polynomialTime?: { start?: number; end?: number }
  startPosition?: ProtocolVec3 | number[]
  endPosition?: ProtocolVec3 | number[]
  samples?: Array<{ position?: ProtocolVec3 | number[] }>
}

function evaluateAxis(c: number[], t: number): number {
  return ((((c[0] * t + c[1]) * t + c[2]) * t + c[3]) * t + c[4]) * t + c[5]
}

function evaluatePosition(coefficients: number[][], localTime: number): ProtocolVec3 | null {
  if (!Array.isArray(coefficients) || coefficients.length < 3) return null
  const x = evaluateAxis(coefficients[0], localTime)
  const y = evaluateAxis(coefficients[1], localTime)
  const z = evaluateAxis(coefficients[2], localTime)
  if (![x, y, z].every((n) => Number.isFinite(n))) return null
  return [x, y, z]
}

function asVec3(raw: ProtocolVec3 | number[] | undefined | null): ProtocolVec3 | null {
  if (!raw || raw.length < 3) return null
  const x = Number(raw[0])
  const y = Number(raw[1])
  const z = Number(raw[2])
  if (![x, y, z].every((n) => Number.isFinite(n))) return null
  return [x, y, z]
}

function pushUnique(pts: ProtocolVec3[], next: ProtocolVec3) {
  const prev = pts[pts.length - 1]
  if (prev && prev[0] === next[0] && prev[1] === next[1] && prev[2] === next[2]) return
  pts.push(next)
}

function findPolynomial(
  trajectory: TrajectoryCoefficients | null | undefined,
  trajectoryIndex: number,
  polynomialIndex: number,
): TrajectoryPolynomial | null {
  const segments = trajectory?.trajectories
  if (!Array.isArray(segments)) return null
  const segment =
    segments.find((s) => s.trajectoryIndex === trajectoryIndex) ?? segments[trajectoryIndex] ?? null
  const polys = segment?.polynomials
  if (!Array.isArray(polys)) return null
  return polys.find((p) => p.polynomialIndex === polynomialIndex) ?? polys[polynomialIndex] ?? null
}

/** Dense protocol-frame polyline for the full optimized trajectory. */
export function sampleTrajectoryPolyline(
  trajectory: TrajectoryCoefficients | null | undefined,
  periodSec = 0.05,
): ProtocolVec3[] {
  const pts: ProtocolVec3[] = []
  const period = Number.isFinite(periodSec) && periodSec > 0 ? periodSec : 0.05
  for (const segment of trajectory?.trajectories || []) {
    for (const poly of segment.polynomials || []) {
      const duration = Number(poly.duration)
      const coeffs = poly.coefficients
      if (!(duration > 0) || !coeffs) continue
      const steps = Math.max(1, Math.ceil(duration / period))
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * duration
        const p = evaluatePosition(coeffs, t)
        if (p) pushUnique(pts, p)
      }
    }
  }
  return pts
}

/**
 * Protocol-frame polyline for one collision interval.
 * Prefers report samples, then coefficient resampling, then start/end endpoints.
 */
export function sampleCollisionIntervalPolyline(
  trajectory: TrajectoryCoefficients | null | undefined,
  interval: CollisionIntervalSampleInput,
  periodSec = 0.02,
): ProtocolVec3[] {
  if (Array.isArray(interval.samples) && interval.samples.length > 0) {
    const fromSamples: ProtocolVec3[] = []
    for (const sample of interval.samples) {
      const p = asVec3(sample.position)
      if (p) pushUnique(fromSamples, p)
    }
    if (fromSamples.length >= 2) return fromSamples
  }

  const trajIndex = Number(interval.trajectoryIndex)
  const polyIndex = Number(interval.polynomialIndex)
  const t0 = Number(interval.polynomialTime?.start)
  const t1 = Number(interval.polynomialTime?.end)
  if (
    Number.isInteger(trajIndex) &&
    Number.isInteger(polyIndex) &&
    Number.isFinite(t0) &&
    Number.isFinite(t1) &&
    t1 >= t0
  ) {
    const poly = findPolynomial(trajectory, trajIndex, polyIndex)
    const coeffs = poly?.coefficients
    const duration = Number(poly?.duration)
    if (coeffs && duration > 0) {
      const start = Math.max(0, Math.min(t0, duration))
      const end = Math.max(start, Math.min(t1, duration))
      const period = Number.isFinite(periodSec) && periodSec > 0 ? periodSec : 0.02
      const steps = Math.max(1, Math.ceil((end - start) / period))
      const pts: ProtocolVec3[] = []
      for (let i = 0; i <= steps; i++) {
        const t = start + ((end - start) * i) / steps
        const p = evaluatePosition(coeffs, t)
        if (p) pushUnique(pts, p)
      }
      if (pts.length >= 2) return pts
    }
  }

  const a = asVec3(interval.startPosition)
  const b = asVec3(interval.endPosition)
  if (a && b) return [a, b]
  if (a) return [a]
  if (b) return [b]
  return []
}

export function collectCollisionWaypointIds(
  intervals: Array<{ sourceWaypointIds?: number[] }> | null | undefined,
): Set<number> {
  const ids = new Set<number>()
  for (const interval of intervals || []) {
    for (const id of interval.sourceWaypointIds || []) {
      if (Number.isInteger(id)) ids.add(id)
    }
  }
  return ids
}
