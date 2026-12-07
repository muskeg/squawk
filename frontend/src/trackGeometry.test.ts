import { describe, expect, it } from 'vitest'

import { buildTrackSegments } from './trackGeometry'

describe('buildTrackSegments', () => {
  const start = Date.parse('2026-01-01T12:00:00Z')
  const point = (seconds: number, latitude: number, longitude = -73) => ({
    latitude,
    longitude,
    seen_at: new Date(start + seconds * 1000).toISOString(),
  })

  it('preserves every distinct raw fix in chronological order', () => {
    const observations = [
      point(20, 45.0006),
      point(0, 45),
      point(10, 45.0002),
    ]
    const segments = buildTrackSegments(observations, start + 20_000, false)

    expect(segments).toHaveLength(1)
    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.0002, -73],
      [45.0006, -73],
    ])
  })

  it('does not filter close but distinct ADS-B positions', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(1, 45.00001),
      point(2, 45.00002),
    ], start + 10_000, false)

    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.00001, -73],
      [45.00002, -73],
    ])
  })

  it('removes only immediately repeated coordinates', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(1, 45),
      point(2, 45.00001),
      point(3, 45),
      point(4, 45),
    ], start + 10_000, false)

    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.00001, -73],
      [45, -73],
    ])
  })

  it('removes an isolated teleport that immediately snaps back', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(1, 45.1),
      point(2, 45.0001),
      point(3, 45.0002),
    ], start + 10_000, false)

    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.0001, -73],
      [45.0002, -73],
    ])
  })

  it('preserves a sustained large movement instead of treating it as a teleport', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(1, 45.1),
      point(2, 45.2),
      point(3, 45.3),
    ], start + 10_000, false)

    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.1, -73],
      [45.2, -73],
      [45.3, -73],
    ])
  })

  it('keeps long reception gaps represented by separate track segments', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(10, 45.001),
      point(700, 45.002),
      point(710, 45.003),
    ], start + 1000_000, false)

    expect(segments).toHaveLength(2)
    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.001, -73],
    ])
    expect(segments[1].coordinates).toEqual([
      [45.002, -73],
      [45.003, -73],
    ])
  })

  it('ignores invalid observations and honors the historical display time', () => {
    const segments = buildTrackSegments([
      { latitude: 45, longitude: -73, seen_at: 'invalid' },
      { latitude: undefined, longitude: -73, seen_at: '2026-01-01T12:00:00Z' },
      point(0, 45),
      point(10, 45.001),
      point(20, 45.002),
    ], start + 10_000, false)

    expect(segments).toHaveLength(1)
    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.001, -73],
    ])
  })
})
