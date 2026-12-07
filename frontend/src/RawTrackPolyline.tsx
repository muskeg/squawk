import type { PathOptions } from 'leaflet'
import { Polyline } from 'react-leaflet'

import type { TrackSegment } from './trackGeometry'

type RawTrackPolylineProps = {
  segment: TrackSegment
  pathOptions: PathOptions
}

export function RawTrackPolyline({ segment, pathOptions }: RawTrackPolylineProps) {
  return (
    <Polyline
      positions={segment.coordinates}
      smoothFactor={0}
      pathOptions={pathOptions}
    />
  )
}
