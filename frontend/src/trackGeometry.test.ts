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

  it('removes a smaller impossible spike based on elapsed position time', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(1, 45.02),
      point(2, 45.0002),
      point(3, 45.0003),
    ], start + 10_000, false)

    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.0002, -73],
      [45.0003, -73],
    ])
  })

  it('does not classify a plausible long-distance turn as a teleport', () => {
    const segments = buildTrackSegments([
      point(0, 45),
      point(30, 45.06),
      point(60, 45.0001),
    ], start + 60_000, false)

    expect(segments[0].coordinates).toEqual([
      [45, -73],
      [45.06, -73],
      [45.0001, -73],
    ])
  })

  it('ignores conflicting positions with the same position timestamp', () => {
    const first = point(0, 45)
    const segments = buildTrackSegments([
      { ...point(5, 45.001), position_seen_at: first.seen_at },
      first,
      point(10, 45.002),
    ], start + 20_000, false)

    expect(segments[0].coordinates).toEqual([[45, -73], [45.002, -73]])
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
      point(5, 91),
      point(6, 45, -181),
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

  it('does not overshoot or double back between closely spaced fixes', () => {
    const raw: [number, number][] = [
      [45, -73],
      [45.01, -73],
      [45.010001, -72.999999],
      [45.02, -73.02],
    ]
    const smoothed = smoothTrackCoordinates(raw, 12)
    const start = smoothed.indexOf(raw[1])
    const end = smoothed.indexOf(raw[2])
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const dx = (raw[2][1] - raw[1][1]) * Math.cos(45 * Math.PI / 180)
    const dy = raw[2][0] - raw[1][0]
    let previous = 0
    for (const [lat, lon] of smoothed.slice(start + 1, end + 1)) {
      const x = (lon - raw[1][1]) * Math.cos(45 * Math.PI / 180)
      const y = lat - raw[1][0]
      const progress = (x * dx + y * dy) / (dx * dx + dy * dy)
      const lateral = Math.abs(x * dy - y * dx) / (dx * dx + dy * dy)
      expect(progress).toBeGreaterThanOrEqual(previous - 1e-6)
      expect(progress).toBeLessThanOrEqual(1 + 1e-6)
      expect(lateral).toBeLessThanOrEqual(0.5 + 1e-6)
      previous = progress
    }
  })
})

describe('buildTrackBridge', () => {
  it('curves between gap endpoints when the surrounding tracks suggest a turn', () => {
    const outbound = {
      coordinates: [[45.55, -73.75], [45.60, -73.70]] as [number, number][],
    }
    const inbound = {
      coordinates: [[45.58, -73.58], [45.53, -73.63]] as [number, number][],
    }
    const bridge = buildTrackBridge(outbound, inbound)
    expect(bridge).toHaveLength(21)
    expect(bridge[0]).toEqual(outbound.coordinates[1])
    expect(bridge[20]).toEqual(inbound.coordinates[0])
    expect(bridge[10][0]).toBeGreaterThan(45.59)
  })

  it('keeps forward progress and bounded curvature when endpoint directions conflict', () => {
    const outbound = {
      coordinates: [[45.55, -73.75], [45.60, -73.70]] as [number, number][],
    }
    const inbound = {
      coordinates: [[45.60, -73.69], [45.55, -73.74]] as [number, number][],
    }
    const bridge = buildTrackBridge(outbound, inbound)
    let previousLongitude = -73.70
    for (const [latitude, longitude] of bridge) {
      expect(longitude).toBeGreaterThanOrEqual(previousLongitude - 1e-10)
      expect(longitude).toBeLessThanOrEqual(-73.69 + 1e-10)
      expect(Math.abs(latitude - 45.60)).toBeLessThan(0.005)
      previousLongitude = longitude
    }
  })

  it('does not invent a loop when gap endpoints coincide', () => {
    const start = { coordinates: [[45.01, -73], [45, -73]] as [number, number][] }
    const end = { coordinates: [[45, -73], [45, -73.01]] as [number, number][] }
    expect(buildTrackBridge(start, end)).toEqual([[45, -73], [45, -73]])
  })

  it('does not draw a bridge when either segment is empty', () => {
    const empty = { coordinates: [] }
    const segment = { coordinates: [[45, -73]] as [number, number][] }
    expect(buildTrackBridge(empty, segment)).toEqual([])
    expect(buildTrackBridge(segment, empty)).toEqual([])
  })
})
