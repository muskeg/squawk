import { describe, expect, it } from 'vitest'

import {
  buildTrackSegments,
  smoothProjectedTrack,
  type ProjectedPoint,
} from './trackGeometry'

describe('smoothProjectedTrack', () => {
  it('subdivides projected observations while preserving every turn fix', () => {
    const observations: ProjectedPoint[] = [
      [0, 0],
      [20, 0],
      [40, 20],
      [40, 60],
    ]

    const curve = smoothProjectedTrack(observations)

    expect(curve.length).toBeGreaterThan(observations.length)
    expect(curve[0]).toEqual(observations[0])
    for (const observation of observations) {
      expect(curve).toContainEqual(observation)
    }
  })

  it('uses sparse duplicate-free points without adding degenerate segments', () => {
    const curve = smoothProjectedTrack([
      [0, 0],
      [0, 0],
      [10, 0],
    ])

    expect(curve).toEqual([[0, 0], [10, 0]])
  })

  it('reduces only nearly collinear long-run jitter in screen space', () => {
    const curve = smoothProjectedTrack([
      [0, 0],
      [10, 0.5],
      [20, 0],
      [30, 0.5],
      [40, 0],
    ])

    expect(curve.length).toBeLessThan(41)
    expect(curve[0]).toEqual([0, 0])
    expect(curve[curve.length - 1]).toEqual([40, 0])
  })

  it('uses heading-aware tangents across a wide turn gap', () => {
    const curve = smoothProjectedTrack(
      [[0, 0], [20, 20], [40, 20]],
      [90, 0, 270],
      [0, 4000, 5000],
    )

    expect(curve[0]).toEqual([0, 0])
    expect(curve[curve.length - 1]).toEqual([40, 20])
    expect(curve.every(([x, y]) =>
      Number.isFinite(x) && Number.isFinite(y) && x >= -1 && x <= 45 && y >= -1 && y <= 45,
    )).toBe(true)
  })
})

describe('buildTrackSegments', () => {
  it('does not bridge long reception gaps or implausible jumps', () => {
    const start = Date.parse('2026-01-01T12:00:00Z')
    const point = (seconds: number, latitude: number) => ({
      latitude,
      longitude: -73,
      seen_at: new Date(start + seconds * 1000).toISOString(),
    })

    const segments = buildTrackSegments([
      point(0, 45),
      point(10, 45.001),
      point(700, 45.002),
      point(710, 45.003),
      point(711, 46),
      point(712, 46.001),
    ], start + 1000_000, false)

    expect(segments).toHaveLength(3)
    expect(segments[0].coordinates[0]).toEqual([45, -73])
    expect(segments[1].coordinates[0]).toEqual([45.002, -73])
    expect(segments[2].coordinates[0]).toEqual([46, -73])
  })

  it('ignores invalid observations and honors the historical display time', () => {
    const segments = buildTrackSegments([
      { latitude: 45, longitude: -73, seen_at: 'invalid' },
      { latitude: undefined, longitude: -73, seen_at: '2026-01-01T12:00:00Z' },
      { latitude: 45, longitude: -73, seen_at: '2026-01-01T12:00:00Z' },
      { latitude: 45.001, longitude: -73, seen_at: '2026-01-01T12:00:10Z' },
      { latitude: 45.002, longitude: -73, seen_at: '2026-01-01T12:00:20Z' },
    ], Date.parse('2026-01-01T12:00:10Z'), false)

    expect(segments).toHaveLength(1)
    const lastPoint = segments[0].coordinates[segments[0].coordinates.length - 1]
    expect(lastPoint[0]).toBeCloseTo(45.001, 12)
  })
})
