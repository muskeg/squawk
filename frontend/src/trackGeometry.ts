export type TrackCoordinate = [number, number]
export type ProjectedPoint = [number, number]
export type TrackSegment = {
  coordinates: TrackCoordinate[]
  headings: Array<number | undefined>
  timestamps: number[]
}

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

function squaredDistance(a: ProjectedPoint, b: ProjectedPoint) {
  return (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2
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
  const t01 = Math.max(0.000001, Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1])))
  const t12 = Math.sqrt(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]))
  const t23 = Math.max(0.000001, Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1])))
  if (t12 === 0) return lerp(p1, p2, amount)

  const t1 = t01
  const t2 = t1 + t12
  const t3 = t2 + t23
  const amountTime = t1 + amount * t12
  const a1 = lerp(p0, p1, (amountTime - 0) / t1)
  const a2 = lerp(p1, p2, (amountTime - t1) / t12)
  const a3 = lerp(p2, p3, (amountTime - t2) / t23)
  const b1 = lerp(a1, a2, amountTime / t2)
  const b2 = lerp(a2, a3, (amountTime - t1) / (t3 - t1))
  return lerp(b1, b2, (amountTime - t1) / t12)
}

function headingDelta(a: number, b: number) {
  return Math.abs(((b - a + 540) % 360) - 180)
}

function hermite(
  start: ProjectedPoint,
  end: ProjectedPoint,
  startHeading: number,
  endHeading: number,
  amount: number,
): ProjectedPoint {
  const distance = Math.hypot(end[0] - start[0], end[1] - start[1])
  const tangentScale = distance * 0.35
  const startRadians = startHeading * RADIANS
  const endRadians = endHeading * RADIANS
  const startTangent: ProjectedPoint = [
    Math.sin(startRadians) * tangentScale,
    -Math.cos(startRadians) * tangentScale,
  ]
  const endTangent: ProjectedPoint = [
    Math.sin(endRadians) * tangentScale,
    -Math.cos(endRadians) * tangentScale,
  ]
  const amount2 = amount ** 2
  const amount3 = amount ** 3
  return [
    (2 * amount3 - 3 * amount2 + 1) * start[0] +
      (amount3 - 2 * amount2 + amount) * startTangent[0] +
      (-2 * amount3 + 3 * amount2) * end[0] +
      (amount3 - amount2) * endTangent[0],
    (2 * amount3 - 3 * amount2 + 1) * start[1] +
      (amount3 - 2 * amount2 + amount) * startTangent[1] +
      (-2 * amount3 + 3 * amount2) * end[1] +
      (amount3 - amount2) * endTangent[1],
  ]
}

function compactProjectedPoints(
  points: ProjectedPoint[],
  headings: Array<number | undefined>,
  timestamps: number[],
) {
  return points.reduce<{
    points: ProjectedPoint[]
    headings: Array<number | undefined>
    timestamps: number[]
  }>((result, point, index) => {
    const previous = result.points[result.points.length - 1]
    if (previous && squaredDistance(previous, point) === 0) {
      result.headings[result.headings.length - 1] = headings[index]
      result.timestamps[result.timestamps.length - 1] = timestamps[index]
      return result
    }
    result.points.push(point)
    result.headings.push(headings[index])
    result.timestamps.push(timestamps[index])
    return result
  }, { points: [], headings: [], timestamps: [] })
}

function simplifyStraightJitter(points: ProjectedPoint[], tolerance = 2) {
  if (points.length < 3) return points
  const toleranceSquared = tolerance ** 2
  const turnThreshold = 8 * RADIANS
  const protectedIndexes = new Set([0, points.length - 1])

  for (let index = 1; index < points.length - 1; index++) {
    const previous = points[index - 1]
    const point = points[index]
    const following = points[index + 1]
    const incomingLength = Math.hypot(point[0] - previous[0], point[1] - previous[1])
    const outgoingLength = Math.hypot(following[0] - point[0], following[1] - point[1])
    if (incomingLength === 0 || outgoingLength === 0) {
      protectedIndexes.add(index)
      continue
    }
    const cosine =
      ((point[0] - previous[0]) * (following[0] - point[0]) +
        (point[1] - previous[1]) * (following[1] - point[1])) /
      (incomingLength * outgoingLength)
    if (Math.acos(Math.max(-1, Math.min(1, cosine))) > turnThreshold) {
      protectedIndexes.add(index)
    }
  }

  const keep = new Set(protectedIndexes)
  const rdp = (startIndex: number, endIndex: number) => {
    let maximumDistanceSquared = 0
    let maximumIndex = -1
    const start = points[startIndex]
    const end = points[endIndex]
    const segmentX = end[0] - start[0]
    const segmentY = end[1] - start[1]
    const segmentLengthSquared = segmentX ** 2 + segmentY ** 2

    for (let index = startIndex + 1; index < endIndex; index++) {
      const point = points[index]
      const distanceSquared = segmentLengthSquared === 0
        ? squaredDistance(point, start)
        : ((segmentX * (point[1] - start[1]) -
            segmentY * (point[0] - start[0])) ** 2) / segmentLengthSquared
      if (distanceSquared > maximumDistanceSquared) {
        maximumDistanceSquared = distanceSquared
        maximumIndex = index
      }
    }

    if (maximumIndex !== -1 && maximumDistanceSquared > toleranceSquared) {
      keep.add(maximumIndex)
      rdp(startIndex, maximumIndex)
      rdp(maximumIndex, endIndex)
    }
  }

  const boundaries = Array.from(protectedIndexes).sort((a, b) => a - b)
  for (let index = 0; index < boundaries.length - 1; index++) {
    rdp(boundaries[index], boundaries[index + 1])
  }
  return points.filter((_, index) => keep.has(index))
}

export function smoothProjectedTrack(
  points: ProjectedPoint[],
  headings: Array<number | undefined> = [],
  timestamps: number[] = [],
  subdivisions = 10,
) {
  const compact = compactProjectedPoints(points, headings, timestamps)
  if (compact.points.length < 3) return compact.points
  const filteredPoints = simplifyStraightJitter(compact.points)
  const retainedIndexes = new Map(filteredPoints.map((point) => [
    `${point[0]},${point[1]}`,
    compact.points.indexOf(point),
  ]))
  const projectedHeadings = filteredPoints.map((point) =>
    compact.headings[retainedIndexes.get(`${point[0]},${point[1]}`) ?? -1],
  )
  const projectedTimestamps = filteredPoints.map((point) =>
    compact.timestamps[retainedIndexes.get(`${point[0]},${point[1]}`) ?? -1],
  )
  const curve: ProjectedPoint[] = [filteredPoints[0]]

  for (let index = 0; index < filteredPoints.length - 1; index++) {
    const current = filteredPoints[index]
    const following = filteredPoints[index + 1]
    const currentHeading = projectedHeadings[index]
    const followingHeading = projectedHeadings[index + 1]
    const elapsed = (projectedTimestamps[index + 1] - projectedTimestamps[index]) / 1000
    const useHermite =
      Number.isFinite(currentHeading) &&
      Number.isFinite(followingHeading) &&
      (elapsed > 3 || headingDelta(currentHeading as number, followingHeading as number) > 30)

    for (let step = 1; step <= subdivisions; step++) {
      const amount = step / subdivisions
      if (useHermite) {
        curve.push(hermite(
          current,
          following,
          currentHeading as number,
          followingHeading as number,
          amount,
        ))
      } else {
        curve.push(catmullRom(
          filteredPoints[index - 1] ?? current,
          current,
          following,
          filteredPoints[index + 2] ?? following,
          amount,
        ))
      }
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
  const segments: TrackSegment[] = []
  let segment: Array<{ point: TrackCoordinate; heading?: number; timestamp: number }> = []

  const finishSegment = () => {
    if (segment.length > 1) {
      segments.push({
        coordinates: segment.map((entry) => entry.point),
        headings: segment.map((entry) => entry.heading),
        timestamps: segment.map((entry) => entry.timestamp),
      })
    }
    segment = []
  }

  for (const point of valid) {
    const coordinate: TrackCoordinate = [point.latitude, point.longitude]
    const previous = segment[segment.length - 1]
    if (previous) {
      const elapsedSeconds = Math.max(0, (point.timestamp - previous.timestamp) / 1000)
      const expectedDistance = Math.max(0.8, elapsedSeconds * MAX_SPEED_KM_PER_SECOND)
      if (
        elapsedSeconds > MAX_GAP_SECONDS ||
        distanceKm(previous.point, coordinate) > expectedDistance
      ) {
        finishSegment()
      }
    }
    segment.push({ point: coordinate, heading: point.heading, timestamp: point.timestamp })
  }
  finishSegment()
  return segments
}
