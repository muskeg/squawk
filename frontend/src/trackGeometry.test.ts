import { describe, expect, it } from 'vitest'

import { buildTrackSegments, smoothTrackSegment } from './trackGeometry'

describe('smoothTrackSegment', () => {
  it('interpolates a continuous curve through every distinct observation', () => {
    const observations: [number, number][] = [
      [45.0, -73.0],
      [45.01, -72.99],
      [45.02, -72.96],
      [45.01, -72.93],
    ]

    const curve = smoothTrackSegment(observations)

    expect(curve.length).toBeGreaterThan(observations.length)
    expect(curve[0]).toEqual(observations[0])
    for (const observation of observations) {
      expect(curve.some((point) =>
        Math.abs(point[0] - observation[0]) < 1e-12 &&
        Math.abs(point[1] - observation[1]) < 1e-12,
      )).toBe(true)
    }
  })

  it('unwraps tracks crossing the antimeridian', () => {
    const curve = smoothTrackSegment([
      [0, 179.9],
      [0.01, -180],
      [0.02, -179.9],
    ])

    expect(curve.every((point, index) =>
      index === 0 || Math.abs(point[1] - curve[index - 1][1]) < 0.11,
    )).toBe(true)
    expect(curve[curve.length - 1][1]).toBeCloseTo(180.1, 10)
  })

  it('keeps duplicate-free sparse tracks linear', () => {
    expect(smoothTrackSegment([
      [45, -73],
      [45, -73],
      [45.01, -72.99],
    ])).toHaveLength(2)
  })

  it('follows reported headings through a turn without runaway overshoot', () => {
    const curve = smoothTrackSegment([
      [45, -73],
      [45.01, -73],
      [45.01, -72.99],
    ], [0, 0, 90])

    expect(curve[0]).toEqual([45, -73])
    expect(curve[curve.length - 1]).toEqual([45.01, -72.99])
    expect(curve.every((point) =>
      point[0] >= 45 - 1e-12 &&
      point[0] <= 45.0125 &&
      point[1] >= -73 - 1e-12 &&
      point[1] <= -72.9875,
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
    expect(segments[0][0]).toEqual([45, -73])
    expect(segments[1][0]).toEqual([45.002, -73])
    expect(segments[2][0]).toEqual([46, -73])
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
    expect(segments[0][segments[0].length - 1][0]).toBeCloseTo(45.001, 12)
  })
})
