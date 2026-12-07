import { useMemo, useRef } from 'react'
import type { PathOptions } from 'leaflet'
import { Polyline } from 'react-leaflet'

import {
  unprojectMercator,
  updateTrackCurveCache,
  type TrackCurveCache,
  type TrackSegment,
} from './trackGeometry'

type SmoothPolylineProps = {
  segment: TrackSegment
  pathOptions: PathOptions
}

export function SmoothPolyline({ segment, pathOptions }: SmoothPolylineProps) {
  const cache = useRef<TrackCurveCache>()
  const positions = useMemo(() => {
    cache.current = updateTrackCurveCache(segment.coordinates, cache.current)
    return cache.current.smoothed.map(unprojectMercator)
  }, [segment])

  return (
    <Polyline
      positions={positions}
      smoothFactor={0}
      pathOptions={pathOptions}
    />
  )
}
