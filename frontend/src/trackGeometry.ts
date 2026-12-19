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
const TELEPORT_DISTANCE_KM = 5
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
  return Number.isFinite(point.latitude) && Number.isFinite(point.longitude)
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
    .sort((left, right) => left.timestamp - right.timestamp)
    .map((point) => ({
      point: [point.latitude, point.longitude] as TrackCoordinate,
      timestamp: point.timestamp,
    }))
    .filter((entry, index, entries) => {
      const previous = entries[index - 1]
      const following = entries[index + 1]
      if (!previous || !following) return true
      return !(
        distanceKm(previous.point, entry.point) > TELEPORT_DISTANCE_KM &&
        distanceKm(entry.point, following.point) > TELEPORT_DISTANCE_KM &&
        distanceKm(previous.point, following.point) <= TELEPORT_DISTANCE_KM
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
  // Centripetal parameterization (alpha = 0.5 -> distance^0.25) avoids cusps and overshoot.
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

    for (let step = 1; step < subdivisions; step++) {
      const t = t1 + ((t2 - t1) * step) / subdivisions
      smoothed.push(interpolateCatmullRom(p0, p1, p2, p3, t, t0, t1, t2, t3))
    }
    smoothed.push(p2)
  }
  return smoothed
}

export function buildTrackBridge(
  fromSegment: TrackSegment,
  toSegment: TrackSegment,
  steps = 20,
): TrackCoordinate[] {
  const fromCoords = fromSegment.coordinates
  const toCoords = toSegment.coordinates
  if (fromCoords.length === 0 || toCoords.length === 0) return []

  const p0 = fromCoords[fromCoords.length - 1]
  const p3 = toCoords[0]
  if (fromCoords.length < 2 || toCoords.length < 2 || steps <= 1) {
    return [p0, p3]
  }

  const fromPrev = fromCoords[fromCoords.length - 2]
  const toNext = toCoords[1]
  // Scale longitude by cos(lat) so tangent angles and handle lengths are isotropic.
  const cosLat = Math.max(0.1, Math.cos(((p0[0] + p3[0]) / 2) * RADIANS))
  const toPlane = (coord: TrackCoordinate): [number, number] => [coord[1] * cosLat, coord[0]]
  const fromPlane = (x: number, y: number): TrackCoordinate => [y, x / cosLat]

  const a0 = toPlane(fromPrev)
  const a1 = toPlane(p0)
  const b0 = toPlane(p3)
  const b1 = toPlane(toNext)

  const dx = b0[0] - a1[0]
  const dy = b0[1] - a1[1]
  const gapDist = Math.hypot(dx, dy)
  if (gapDist <= MIN_KNOT_DELTA) return [p0, p3]

  const normalize = (vx: number, vy: number): [number, number] | undefined => {
    const len = Math.hypot(vx, vy)
    return len > MIN_KNOT_DELTA ? [vx / len, vy / len] : undefined
  }
  const dirA = normalize(a1[0] - a0[0], a1[1] - a0[1])
  const dirB = normalize(b1[0] - b0[0], b1[1] - b0[1])
  if (!dirA || !dirB) return [p0, p3]

  const dot = Math.max(-1, Math.min(1, dirA[0] * dirB[0] + dirA[1] * dirB[1]))
  const handle = gapDist * (0.35 + 0.25 * (1 - dot) / 2)
  const p1x = a1[0] + dirA[0] * handle
  const p1y = a1[1] + dirA[1] * handle
  const p2x = b0[0] - dirB[0] * handle
  const p2y = b0[1] - dirB[1] * handle

  const bridge: TrackCoordinate[] = [p0]
  for (let step = 1; step < steps; step++) {
    const t = step / steps
    const u = 1 - t
    const x =
      u * u * u * a1[0] +
      3 * u * u * t * p1x +
      3 * u * t * t * p2x +
      t * t * t * b0[0]
    const y =
      u * u * u * a1[1] +
      3 * u * u * t * p1y +
      3 * u * t * t * p2y +
      t * t * t * b0[1]
    bridge.push(fromPlane(x, y))
  }
  bridge.push(p3)
  return bridge
}
