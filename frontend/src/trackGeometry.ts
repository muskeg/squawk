export type TrackCoordinate = [number, number]
export type TrackSegment = {
  coordinates: TrackCoordinate[]
}

type TrackPoint = {
  latitude?: number
  longitude?: number
  seen_at: string
  position_seen_at?: string
}

const EARTH_RADIUS_KM = 6371
const RADIANS = Math.PI / 180
const MAX_GAP_SECONDS = 60
const MAX_POSITION_SPEED_KMH = 1200
const POSITION_TOLERANCE_KM = 1
const DEFAULT_SPLINE_SUBDIVISIONS = 6
const MIN_KNOT_DELTA = 1e-6

export function distanceKm(a: TrackCoordinate, b: TrackCoordinate) {
  const latitudeDelta = (b[0] - a[0]) * RADIANS
  const longitudeDelta = (b[1] - a[1]) * RADIANS
  const latitude1 = a[0] * RADIANS
  const latitude2 = b[0] * RADIANS
  const haversine = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
}

function hasPosition(point: TrackPoint): point is TrackPoint & {
  latitude: number
  longitude: number
} {
  return typeof point.latitude === 'number' && typeof point.longitude === 'number' &&
    Number.isFinite(point.latitude) && Number.isFinite(point.longitude) &&
    point.latitude >= -90 && point.latitude <= 90 &&
    point.longitude >= -180 && point.longitude <= 180
}

function plausibleMovement(
  from: { point: TrackCoordinate; timestamp: number },
  to: { point: TrackCoordinate; timestamp: number },
) {
  const hours = (to.timestamp - from.timestamp) / 3_600_000
  return distanceKm(from.point, to.point) <= POSITION_TOLERANCE_KM + MAX_POSITION_SPEED_KMH * hours
}

export function appendTrackPosition<T extends TrackPoint>(points: T[], next: T, limit: number): T[] {
  const timestamp = Date.parse(next.position_seen_at ?? next.seen_at)
  if (!Number.isFinite(timestamp)) return points
  const last = points[points.length - 1]
  const lastTimestamp = last ? Date.parse(last.position_seen_at ?? last.seen_at) : -Infinity
  if (timestamp <= lastTimestamp) return points
  const updated = [...points, next]
  return updated.length > limit ? updated.slice(updated.length - limit) : updated
}

export function buildTrackSegments(
  points: TrackPoint[],
  displayTime: number,
  isLive: boolean,
) {
  const valid = points
    .filter(hasPosition)
    .map((point) => ({
      ...point,
      observationTime: Date.parse(point.seen_at),
      timestamp: Date.parse(point.position_seen_at ?? point.seen_at),
    }))
    .filter((point) =>
      Number.isFinite(point.timestamp) && Number.isFinite(point.observationTime) &&
      (isLive || point.observationTime <= displayTime),
    )
    .sort((left, right) =>
      left.timestamp - right.timestamp || left.observationTime - right.observationTime,
    )
    .map((point) => ({
      point: [point.latitude, point.longitude] as TrackCoordinate,
      timestamp: point.timestamp,
    }))
    .filter((entry, index, entries) => index === 0 || entry.timestamp !== entries[index - 1].timestamp)
    .filter((entry, index, entries) => {
      const previous = entries[index - 1]
      const following = entries[index + 1]
      if (!previous || !following) return true
      return !(
        !plausibleMovement(previous, entry) &&
        !plausibleMovement(entry, following) &&
        plausibleMovement(previous, following)
      )
    })
  const segments: TrackSegment[] = []
  let segment: Array<{ point: TrackCoordinate; timestamp: number }> = []

  const finishSegment = () => {
    if (segment.length > 1) {
      segments.push({
        coordinates: segment.map((entry) => entry.point),
      })
    }
    segment = []
  }

  for (const point of valid) {
    const previous = segment[segment.length - 1]
    if (previous) {
      const elapsedSeconds = Math.max(0, (point.timestamp - previous.timestamp) / 1000)
      if (elapsedSeconds > MAX_GAP_SECONDS) finishSegment()
      else if (point.point[0] === previous.point[0] && point.point[1] === previous.point[1]) {
        previous.timestamp = point.timestamp
        continue
      }
    }
    segment.push(point)
  }
  finishSegment()
  return segments
}

function catmullRomKnotInterval(a: TrackCoordinate, b: TrackCoordinate) {
  const distanceSquared = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2
  // Centripetal parameterization (alpha = 0.5 -> distance^0.25) reduces cusps.
  return Math.max(MIN_KNOT_DELTA, distanceSquared ** 0.25)
}

function interpolateCatmullRom(
  p0: TrackCoordinate,
  p1: TrackCoordinate,
  p2: TrackCoordinate,
  p3: TrackCoordinate,
  t: number,
  t0: number,
  t1: number,
  t2: number,
  t3: number,
): TrackCoordinate {
  const lerpPoint = (
    a: TrackCoordinate,
    b: TrackCoordinate,
    ta: number,
    tb: number,
  ): TrackCoordinate => {
    const span = tb - ta
    if (span <= MIN_KNOT_DELTA) return a
    const w1 = (tb - t) / span
    const w2 = (t - ta) / span
    return [a[0] * w1 + b[0] * w2, a[1] * w1 + b[1] * w2]
  }

  const a1 = lerpPoint(p0, p1, t0, t1)
  const a2 = lerpPoint(p1, p2, t1, t2)
  const a3 = lerpPoint(p2, p3, t2, t3)
  const b1 = lerpPoint(a1, a2, t0, t2)
  const b2 = lerpPoint(a2, a3, t1, t3)
  return lerpPoint(b1, b2, t1, t2)
}

export function smoothTrackCoordinates(
  coordinates: TrackCoordinate[],
  subdivisions = DEFAULT_SPLINE_SUBDIVISIONS,
): TrackCoordinate[] {
  if (coordinates.length < 3 || subdivisions <= 1) return coordinates

  const smoothed: TrackCoordinate[] = [coordinates[0]]
  for (let index = 0; index < coordinates.length - 1; index++) {
    const p1 = coordinates[index]
    const p2 = coordinates[index + 1]
    const p0: TrackCoordinate = index === 0
      ? [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]]
      : coordinates[index - 1]
    const p3: TrackCoordinate = index === coordinates.length - 2
      ? [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]]
      : coordinates[index + 2]

    const t0 = 0
    const t1 = t0 + catmullRomKnotInterval(p0, p1)
    const t2 = t1 + catmullRomKnotInterval(p1, p2)
    const t3 = t2 + catmullRomKnotInterval(p2, p3)

    const span: TrackCoordinate[] = []
    const cosLat = Math.max(0.1, Math.cos(((p1[0] + p2[0]) / 2) * RADIANS))
    const dx = (p2[1] - p1[1]) * cosLat
    const dy = p2[0] - p1[0]
    const lengthSquared = dx * dx + dy * dy
    let previousProgress = 0
    let safe = lengthSquared > 0
    for (let step = 1; safe && step < subdivisions; step++) {
      const t = t1 + ((t2 - t1) * step) / subdivisions
      const point = interpolateCatmullRom(p0, p1, p2, p3, t, t0, t1, t2, t3)
      const x = (point[1] - p1[1]) * cosLat
      const y = point[0] - p1[0]
      const progress = (x * dx + y * dy) / lengthSquared
      const lateral = Math.abs(x * dy - y * dx) / lengthSquared
      if (progress < previousProgress - 1e-9 || progress > 1 + 1e-9 || lateral > 0.5) {
        safe = false
      } else {
        span.push(point)
        previousProgress = progress
      }
    }
    // An unsafe span is drawn straight rather than inventing a reversal or detour.
    if (safe) smoothed.push(...span)
    smoothed.push(p2)
  }
  return smoothed
}

export function buildTrackBridge(
  fromSegment: TrackSegment,
  toSegment: TrackSegment,
): TrackCoordinate[] {
  const fromCoords = fromSegment.coordinates
  const toCoords = toSegment.coordinates
  if (fromCoords.length === 0 || toCoords.length === 0) return []
  const start = fromCoords[fromCoords.length - 1]
  const end = toCoords[0]
  if (fromCoords.length < 2 || toCoords.length < 2) return [start, end]

  const cosLat = Math.max(0.1, Math.cos(((start[0] + end[0]) / 2) * RADIANS))
  const dx = (end[1] - start[1]) * cosLat
  const dy = end[0] - start[0]
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared < MIN_KNOT_DELTA ** 2) return [start, end]

  const slope = (from: TrackCoordinate, to: TrackCoordinate) => {
    const x = (to[1] - from[1]) * cosLat
    const y = to[0] - from[0]
    const forward = (x * dx + y * dy) / lengthSquared
    const lateral = (y * dx - x * dy) / lengthSquared
    if (forward <= 0) return 0
    return Math.max(-1, Math.min(1, lateral / forward))
  }
  const startSlope = slope(fromCoords[fromCoords.length - 2], start)
  const endSlope = slope(end, toCoords[1])
  const bridge: TrackCoordinate[] = [start]
  const steps = 20
  // Keep forward progress monotonic and limit tangent slopes to avoid invented loops.
  for (let step = 1; step < steps; step++) {
    const t = step / steps
    const offset = (1 - t) ** 2 * t * startSlope - (1 - t) * t ** 2 * endSlope
    bridge.push([
      start[0] + dy * t + dx * offset,
      start[1] + (dx * t - dy * offset) / cosLat,
    ])
  }
  bridge.push(end)
  return bridge
}
