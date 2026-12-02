import { describe, expect, it } from 'vitest'
import {
  collectCollisionWaypointIds,
  sampleCollisionIntervalPolyline,
  sampleTrajectoryPolyline,
  type TrajectoryCoefficients,
} from '../route/sampleTrajectory'

/** Straight-line poly along X: p(t) = [t, 0, 1] for duration 2 → c = [0,0,0,0,1,0] etc. */
function makeStraightTrajectory(): TrajectoryCoefficients {
  return {
    format: 'tkfly_trajectory_coefficients_json',
    version: 1,
    trajectories: [
      {
        trajectoryIndex: 0,
        polynomials: [
          {
            polynomialIndex: 0,
            duration: 2,
            coefficients: [
              [0, 0, 0, 0, 1, 0],
              [0, 0, 0, 0, 0, 0],
              [0, 0, 0, 0, 0, 1],
            ],
          },
        ],
      },
    ],
  }
}

describe('sampleTrajectoryPolyline', () => {
  it('samples a quintic polynomial along the path', () => {
    const pts = sampleTrajectoryPolyline(makeStraightTrajectory(), 0.5)
    expect(pts.length).toBeGreaterThanOrEqual(5)
    expect(pts[0]).toEqual([0, 0, 1])
    expect(pts[pts.length - 1]).toEqual([2, 0, 1])
  })
})

describe('sampleCollisionIntervalPolyline', () => {
  it('resamples collision span from coefficients when samples are omitted', () => {
    const pts = sampleCollisionIntervalPolyline(
      makeStraightTrajectory(),
      {
        trajectoryIndex: 0,
        polynomialIndex: 0,
        polynomialTime: { start: 0.5, end: 1.5 },
        startPosition: [0.5, 0, 1],
        endPosition: [1.5, 0, 1],
      },
      0.25,
    )
    expect(pts[0]?.[0]).toBeCloseTo(0.5, 6)
    expect(pts[pts.length - 1]?.[0]).toBeCloseTo(1.5, 6)
  })

  it('falls back to start/end positions', () => {
    const pts = sampleCollisionIntervalPolyline(null, {
      startPosition: [1, 2, 3],
      endPosition: [4, 5, 6],
    })
    expect(pts).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ])
  })
})

describe('collectCollisionWaypointIds', () => {
  it('unions sourceWaypointIds across intervals', () => {
    const ids = collectCollisionWaypointIds([
      { sourceWaypointIds: [1, 2] },
      { sourceWaypointIds: [2, 4] },
    ])
    expect([...ids].sort((a, b) => a - b)).toEqual([1, 2, 4])
  })
})
