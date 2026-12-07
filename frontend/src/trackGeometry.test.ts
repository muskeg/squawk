import { describe, expect, it } from 'vitest'

import {
  buildTrackSegments,
  projectMercator,
  unprojectMercator,
  updateTrackCurveCache,
  type TrackCoordinate,
} from './trackGeometry'

describe('updateTrackCurveCache', () => {
  it('uses stable Mercator coordinates and eight subdivisions per segment', () => {
    const observations: TrackCoordinate[] = [
      [45, -73],
      [45.001, -72.999],
      [45.002, -72.997],
    ]

    const curve = updateTrackCurveCache(observations)

    expect(curve.smoothed).toHaveLength(17)
    expect(curve.smoothed[0]).toEqual(projectMercator(observations[0]))
    expect(curve.smoothed[8]).toEqual(projectMercator(observations[1], -73))
    expect(unprojectMercator(curve.smoothed[8])[0]).toBeCloseTo(observations[1][0], 10)
    expect(unprojectMercator(curve.smoothed[8])[1]).toBeCloseTo(observations[1][1], 10)
    expect(curve.smoothed[16]).toEqual(projectMercator(observations[2], -72.999))
  })

  it('keeps collinear projected fixes on a clean straight line', () => {
    const observations: TrackCoordinate[] = [
      [0, 0],
      [0, 0.001],
      [0, 0.002],
      [0, 0.003],
    ]
    const curve = updateTrackCurveCache(observations)

    for (const point of curve.smoothed) {
      expect(Math.abs(point[1])).toBeLessThan(0.000001)
    }
  })

  it('preserves the unchanged prefix when a new fix is appended', () => {
    const initial: TrackCoordinate[] = [
      [45, -73],
      [45.001, -72.999],
      [45.002, -72.997],
      [45.002, -72.995],
    ]
    const cached = updateTrackCurveCache(initial)
    const extended = updateTrackCurveCache([
      ...initial,
      [45.001, -72.993],
    ], cached)

    expect(extended.smoothed).toHaveLength(33)
    for (let index = 0; index < 17; index++) {
      expect(extended.smoothed[index]).toBe(cached.smoothed[index])
    }
  })

  it('handles a track crossing the antimeridian continuously', () => {
    const curve = updateTrackCurveCache([
      [0, 179.999],
      [0.001, -179.999],
    ])

    expect(curve.smoothed.every((point, index) =>
      index === 0 || point[0] > curve.smoothed[index - 1][0],
    )).toBe(true)
    expect(unprojectMercator(curve.smoothed[8])[1]).toBeCloseTo(180.001, 10)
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

  it('filters fixes less than 40 meters from the last accepted point', () => {
    const start = Date.parse('2026-01-01T12:00:00Z')
    const segments = buildTrackSegments([
      { latitude: 45, longitude: -73, seen_at: new Date(start).toISOString() },
      { latitude: 45.0002, longitude: -73, seen_at: new Date(start + 1000).toISOString() },
      { latitude: 45.0006, longitude: -73, seen_at: new Date(start + 2000).toISOString() },
    ], start + 10_000, false)

    expect(segments).toHaveLength(1)
    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.0006, -73],
    ])
  })
})
