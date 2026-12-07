export type TrackCoordinate = [number, number]

type TrackPoint = {
  latitude?: number
  longitude?: number
  heading?: number
  seen_at: string
}

const EARTH_RADIUS_KM = 6371
const RADIANS = Math.PI / 180
const MAX_GAP_SECONDS = 10 * 60
const MAX_SPEED_KM_PER_SECOND = 0.5

export function distanceKm(a: TrackCoordinate, b: TrackCoordinate) {
  const latitudeDelta = (b[0] - a[0]) * RADIANS
  const longitudeDelta = (b[1] - a[1]) * RADIANS
  const latitude1 = a[0] * RADIANS
  const latitude2 = b[0] * RADIANS
  const haversine = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
}

type ProjectedPoint = [number, number]

function squaredDistance(a: ProjectedPoint, b: ProjectedPoint) {
  return (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2
}

function normalize(vector: ProjectedPoint): ProjectedPoint {
  const length = Math.hypot(vector[0], vector[1])
  if (length === 0) return [0, 0]
  return [vector[0] / length, vector[1] / length]
}

function headingVector(heading: number): ProjectedPoint {
  const radians = heading * RADIANS
  return [Math.sin(radians), Math.cos(radians)]
}

function cubicBezier(
  start: ProjectedPoint,
  control1: ProjectedPoint,
  control2: ProjectedPoint,
  end: ProjectedPoint,
  amount: number,
): ProjectedPoint {
  const inverse = 1 - amount
  return [
    inverse ** 3 * start[0] +
      3 * inverse ** 2 * amount * control1[0] +
      3 * inverse * amount ** 2 * control2[0] +
      amount ** 3 * end[0],
    inverse ** 3 * start[1] +
      3 * inverse ** 2 * amount * control1[1] +
      3 * inverse * amount ** 2 * control2[1] +
      amount ** 3 * end[1],
  ]
}

function unwrapLongitude(longitude: number, origin: number) {
  return longitude + Math.round((origin - longitude) / 360) * 360
}

export function smoothTrackSegment(points: TrackCoordinate[], headings: Array<number | undefined> = []) {
  const compact = points.filter((point, index) =>
    index === 0 || point[0] !== points[index - 1][0] || point[1] !== points[index - 1][1],
  )
  if (compact.length < 3) return compact

  const originLongitude = compact[0][1]
  const longitudeScale = Math.max(0.01, Math.cos(compact[0][0] * RADIANS))
  const projected = compact.map(([latitude, longitude]): ProjectedPoint => [
    (unwrapLongitude(longitude, originLongitude) - originLongitude) * longitudeScale,
    latitude - compact[0][0],
  ])
  const compactHeadings = points.reduce<Array<number | undefined>>((result, point, index) => {
    if (index === 0 || point[0] !== points[index - 1][0] || point[1] !== points[index - 1][1]) {
      result.push(headings[index])
    }
    return result
  }, [])
  const tangents = projected.map((point, index): ProjectedPoint => {
    const heading = compactHeadings[index]
    if (heading !== undefined && Number.isFinite(heading)) return headingVector(heading)

    const previous = projected[index - 1]
    const following = projected[index + 1]
    if (!previous && following) return normalize([following[0] - point[0], following[1] - point[1]])
    if (previous && !following) return normalize([point[0] - previous[0], point[1] - previous[1]])
    if (previous && following) {
      const incoming = normalize([point[0] - previous[0], point[1] - previous[1]])
      const outgoing = normalize([following[0] - point[0], following[1] - point[1]])
      return normalize([incoming[0] + outgoing[0], incoming[1] + outgoing[1]])
    }
    return [0, 0]
  })
  const curve: TrackCoordinate[] = [compact[0]]

  for (let index = 0; index < projected.length - 1; index++) {
    const current = projected[index]
    const following = projected[index + 1]
    const kilometers = distanceKm(compact[index], compact[index + 1])
    const controlLength = Math.sqrt(squaredDistance(current, following)) / 3
    const control1: ProjectedPoint = [
      current[0] + tangents[index][0] * controlLength,
      current[1] + tangents[index][1] * controlLength,
    ]
    const control2: ProjectedPoint = [
      following[0] - tangents[index + 1][0] * controlLength,
      following[1] - tangents[index + 1][1] * controlLength,
    ]
    const steps = Math.min(24, Math.max(2, Math.ceil(kilometers / 0.15)))

    for (let step = 1; step <= steps; step++) {
      const amount = step / steps
      const point = cubicBezier(current, control1, control2, following, amount)
      curve.push([
        Math.max(-90, Math.min(90, compact[0][0] + point[1])),
        originLongitude + point[0] / longitudeScale,
      ])
    }
  }

  return curve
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
  const segments: TrackCoordinate[][] = []
  let segment: Array<{ point: TrackCoordinate; heading?: number; time: number }> = []

  const finishSegment = () => {
    if (segment.length > 1) {
      segments.push(smoothTrackSegment(
        segment.map((entry) => entry.point),
        segment.map((entry) => entry.heading),
      ))
    }
    segment = []
  }

  for (const point of valid) {
    const coordinate: TrackCoordinate = [point.latitude, point.longitude]
    const previous = segment[segment.length - 1]
    if (previous) {
      const elapsedSeconds = Math.max(0, (point.timestamp - previous.time) / 1000)
      const expectedDistance = Math.max(0.8, elapsedSeconds * MAX_SPEED_KM_PER_SECOND)
      if (
        elapsedSeconds > MAX_GAP_SECONDS ||
        distanceKm(previous.point, coordinate) > expectedDistance
      ) {
        finishSegment()
      }
    }
    segment.push({ point: coordinate, heading: point.heading, time: point.timestamp })
  }
  finishSegment()
  return segments
}
