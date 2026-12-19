import { describe, expect, it } from 'vitest'

import {
  appendTrackPosition,
  buildTrackBridge,
  buildTrackSegments,
  smoothTrackCoordinates,
} from './trackGeometry'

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

  it('does not turn repeated stationary fixes into a reception gap', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(50, 45),
      point(100, 45),
      point(110, 45.001),
    ], start + 200_000, false)

    expect(segments).toEqual([{ coordinates: [[45, -73], [45.001, -73]] }])
  })

  it('retains new stationary live fixes but ignores non-position messages', () => {
    const first = { ...point(0, 45), position_seen_at: point(0, 45).seen_at }
    const message = { ...point(50, 45), position_seen_at: first.position_seen_at }
    const stationary = { ...point(100, 45), position_seen_at: point(100, 45).seen_at }
    const existing = [first]
    expect(appendTrackPosition(existing, message, 10)).toBe(existing)
    const updated = appendTrackPosition(existing, stationary, 10)
    expect(updated).toEqual([first, stationary])
  })

  it('uses position timestamps rather than later non-position observations', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(10, 45.001),
      { ...point(100, 45.001), position_seen_at: point(10, 45.001).seen_at },
      point(110, 45.002),
      point(120, 45.003),
    ], start + 200_000, false)

    expect(segments).toEqual([
      { coordinates: [[45, -73], [45.001, -73]] },
      { coordinates: [[45.002, -73], [45.003, -73]] },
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

  it('splits reception gaps longer than 60 seconds into separate segments', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(10, 45.001),
      point(100, 45.002),
      point(110, 45.003),
    ], start + 200_000, false)

    expect(segments).toHaveLength(2)
  })
})

describe('smoothTrackCoordinates', () => {
  it('returns segments with fewer than three points unchanged', () => {
    const twoPoints: [number, number][] = [[45, -73], [45.01, -72.99]]
    expect(smoothTrackCoordinates(twoPoints)).toEqual(twoPoints)
  })

  it('interpolates smooth intermediate points while preserving raw vertices', () => {
    const raw: [number, number][] = [
      [45.0, -73.1],
      [45.01, -73.05],
      [45.0, -73.0],
    ]
    const smoothed = smoothTrackCoordinates(raw, 4)

    // 2 spans * 4 subdivisions + 1 endpoint = 9 points
    expect(smoothed).toHaveLength(9)
    expect(smoothed[0]).toEqual(raw[0])
    expect(smoothed[4]).toEqual(raw[1])
    expect(smoothed[8]).toEqual(raw[2])
    for (const [lat, lon] of smoothed) {
      expect(Number.isFinite(lat)).toBe(true)
      expect(Number.isFinite(lon)).toBe(true)
    }
    // Midpoint of the first span curves above the straight chord (45.005)
    expect(smoothed[2][0]).toBeGreaterThan(45.005)
  })
})

describe('buildTrackBridge', () => {
  it('curves smoothly along entry and exit headings across a U-turn gap', () => {
    const outbound = {
      coordinates: [[45.55, -73.75], [45.60, -73.70]] as [number, number][],
    }
    const inbound = {
      coordinates: [[45.58, -73.58], [45.53, -73.63]] as [number, number][],
    }
    const bridge = buildTrackBridge(outbound, inbound, 10)

    expect(bridge).toHaveLength(11)
    expect(bridge[0]).toEqual([45.60, -73.70])
    expect(bridge[10]).toEqual([45.58, -73.58])
    // Midpoint arcs north of the straight chord between 45.60 and 45.58
    expect(bridge[5][0]).toBeGreaterThan(45.60)
  })
})
