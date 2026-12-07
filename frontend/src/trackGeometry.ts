export type TrackCoordinate = [number, number]
export type TrackSegment = {
  coordinates: TrackCoordinate[]
}

type TrackPoint = {
  latitude?: number
  longitude?: number
  seen_at: string
}

const EARTH_RADIUS_KM = 6371
const RADIANS = Math.PI / 180
const MAX_GAP_SECONDS = 10 * 60
const TELEPORT_DISTANCE_KM = 5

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
    .map((point) => ({
      point: [point.latitude, point.longitude] as TrackCoordinate,
      timestamp: point.timestamp,
    }))
    .filter((entry, index, entries) =>
      index === 0 ||
      entry.point[0] !== entries[index - 1].point[0] ||
      entry.point[1] !== entries[index - 1].point[1],
    )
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
    }
    segment.push(point)
  }
  finishSegment()
  return segments
}
