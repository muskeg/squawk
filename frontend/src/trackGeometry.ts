export type TrackCoordinate = [number, number]
export type ProjectedPoint = [number, number]
export type TrackSegment = {
  coordinates: TrackCoordinate[]
}
export type TrackCurveCache = {
  coordinates: TrackCoordinate[]
  projected: ProjectedPoint[]
  smoothed: ProjectedPoint[]
}

type TrackPoint = {
  latitude?: number
  longitude?: number
  seen_at: string
}

const EARTH_RADIUS_KM = 6371
const EARTH_RADIUS_METERS = EARTH_RADIUS_KM * 1000
const RADIANS = Math.PI / 180
const MAX_GAP_SECONDS = 10 * 60
const MAX_SPEED_KM_PER_SECOND = 0.5
const MIN_FIX_SEPARATION_KM = 0.04
const MERCATOR_MAX_LATITUDE = 85.0511287798
const TRACK_SUBDIVISIONS = 8

export function distanceKm(a: TrackCoordinate, b: TrackCoordinate) {
  const latitudeDelta = (b[0] - a[0]) * RADIANS
  const longitudeDelta = (b[1] - a[1]) * RADIANS
  const latitude1 = a[0] * RADIANS
  const latitude2 = b[0] * RADIANS
  const haversine = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
}

function lerp(a: ProjectedPoint, b: ProjectedPoint, amount: number): ProjectedPoint {
  return [
    a[0] + (b[0] - a[0]) * amount,
    a[1] + (b[1] - a[1]) * amount,
  ]
}

function catmullRom(
  p0: ProjectedPoint,
  p1: ProjectedPoint,
  p2: ProjectedPoint,
  p3: ProjectedPoint,
  amount: number,
): ProjectedPoint {
  const t1 = Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]))
  const t12 = Math.sqrt(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]))
  const t2 = t1 + t12
  const t3 = t2 + Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]))
  if (t12 === 0) return p2

  const time = t1 + amount * t12
  const a1 = t1 === 0 ? p1 : lerp(p0, p1, time / t1)
  const a2 = lerp(p1, p2, (time - t1) / t12)
  const a3 = t3 === t2 ? p2 : lerp(p2, p3, (time - t2) / (t3 - t2))
  const b1 = t2 === 0 ? a2 : lerp(a1, a2, time / t2)
  const b2 = t3 === t1 ? a2 : lerp(a2, a3, (time - t1) / (t3 - t1))
  return lerp(b1, b2, (time - t1) / t12)
}

export function projectMercator(
  [latitude, longitude]: TrackCoordinate,
  previousLongitude = longitude,
): ProjectedPoint {
  const unwrappedLongitude =
    longitude + Math.round((previousLongitude - longitude) / 360) * 360
  const clampedLatitude = Math.max(
    -MERCATOR_MAX_LATITUDE,
    Math.min(MERCATOR_MAX_LATITUDE, latitude),
  )
  return [
    EARTH_RADIUS_METERS * unwrappedLongitude * RADIANS,
    EARTH_RADIUS_METERS * Math.log(Math.tan(
      Math.PI / 4 + clampedLatitude * RADIANS / 2,
    )),
  ]
}

export function unprojectMercator([x, y]: ProjectedPoint): TrackCoordinate {
  return [
    (2 * Math.atan(Math.exp(y / EARTH_RADIUS_METERS)) - Math.PI / 2) / RADIANS,
    x / (EARTH_RADIUS_METERS * RADIANS),
  ]
}

function coordinatesSharePrefix(
  previous: TrackCoordinate[],
  next: TrackCoordinate[],
) {
  const commonLength = Math.min(previous.length, next.length)
  for (let index = 0; index < commonLength; index++) {
    if (
      previous[index][0] !== next[index][0] ||
      previous[index][1] !== next[index][1]
    ) {
      return false
    }
  }
  return true
}

export function updateTrackCurveCache(
  coordinates: TrackCoordinate[],
  previous?: TrackCurveCache,
): TrackCurveCache {
  if (previous && coordinates.length === previous.coordinates.length &&
    coordinatesSharePrefix(previous.coordinates, coordinates)) {
    return previous
  }

  const sharesPrefix = previous !== undefined &&
    coordinates.length > previous.coordinates.length &&
    coordinatesSharePrefix(previous.coordinates, coordinates)
  const projected = sharesPrefix
    ? previous.projected.slice()
    : coordinates.length > 0
      ? [projectMercator(coordinates[0])]
      : []
  const projectFrom = sharesPrefix ? previous.coordinates.length : 1

  for (let index = projectFrom; index < coordinates.length; index++) {
    const previousLongitude = coordinates[index - 1][1]
    projected.push(projectMercator(coordinates[index], previousLongitude))
  }
  if (coordinates.length < 2) {
    return { coordinates, projected, smoothed: projected.slice() }
  }

  let startSegment = 0
  const smoothed = sharesPrefix
    ? (() => {
        startSegment = Math.max(0, previous.coordinates.length - 2)
        return previous.smoothed.slice(0, startSegment * TRACK_SUBDIVISIONS + 1)
      })()
    : [projected[0]]

  for (let index = startSegment; index < projected.length - 1; index++) {
    for (let step = 1; step <= TRACK_SUBDIVISIONS; step++) {
      smoothed.push(catmullRom(
        projected[index - 1] ?? projected[index],
        projected[index],
        projected[index + 1],
        projected[index + 2] ?? projected[index + 1],
        step / TRACK_SUBDIVISIONS,
      ))
    }
  }

  return { coordinates, projected, smoothed }
}

function hasPosition(point: TrackPoint): point is TrackPoint & {
  latitude: number
  longitude: number
} {
  return Number.isFinite(point.latitude) && Number.isFinite(point.longitude)
}

export function buildTrackSegments(
  points: TrackPoint[],
  displayTime: number,
  isLive: boolean,
) {
  const valid = points
    .filter(hasPosition)
    .map((point) => ({ ...point, timestamp: Date.parse(point.seen_at) }))
    .filter((point) =>
      Number.isFinite(point.timestamp) && (isLive || point.timestamp <= displayTime),
    )
    .sort((left, right) => left.timestamp - right.timestamp)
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
    const coordinate: TrackCoordinate = [point.latitude, point.longitude]
    const previous = segment[segment.length - 1]
    if (previous) {
      if (distanceKm(previous.point, coordinate) < MIN_FIX_SEPARATION_KM) continue
      const elapsedSeconds = Math.max(0, (point.timestamp - previous.timestamp) / 1000)
      const expectedDistance = Math.max(0.8, elapsedSeconds * MAX_SPEED_KM_PER_SECOND)
      if (
        elapsedSeconds > MAX_GAP_SECONDS ||
        distanceKm(previous.point, coordinate) > expectedDistance
      ) {
        finishSegment()
      }
    }
    segment.push({ point: coordinate, timestamp: point.timestamp })
  }
  finishSegment()
  return segments
}
