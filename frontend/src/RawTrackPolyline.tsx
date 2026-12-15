import { useMemo } from 'react'
import type { PathOptions } from 'leaflet'
import { Polyline } from 'react-leaflet'

import { smoothTrackCoordinates, type TrackSegment } from './trackGeometry'

type RawTrackPolylineProps = {
  segment: TrackSegment
  pathOptions: PathOptions
}

export function RawTrackPolyline({ segment, pathOptions }: RawTrackPolylineProps) {
  const positions = useMemo(
    () => smoothTrackCoordinates(segment.coordinates),
    [segment.coordinates],
  )
  return (
    <Polyline
      positions={positions}
      smoothFactor={0}
      pathOptions={pathOptions}
    />
  )
}
