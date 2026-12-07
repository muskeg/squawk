import { useMemo, useState } from 'react'
import type { PathOptions } from 'leaflet'
import { Polyline, useMapEvents } from 'react-leaflet'

import {
  smoothProjectedTrack,
  type TrackCoordinate,
  type TrackSegment,
} from './trackGeometry'

type SmoothPolylineProps = {
  segment: TrackSegment
  pathOptions: PathOptions
}

export function SmoothPolyline({ segment, pathOptions }: SmoothPolylineProps) {
  const [renderVersion, setRenderVersion] = useState(0)
  const map = useMapEvents({
    moveend: () => setRenderVersion((version) => version + 1),
    zoomend: () => setRenderVersion((version) => version + 1),
  })

  const positions = useMemo<TrackCoordinate[]>(() => {
    let previousLongitude = segment.coordinates[0]?.[1] ?? 0
    const projected = segment.coordinates.map(([latitude, longitude]) => {
      const unwrappedLongitude =
        longitude + Math.round((previousLongitude - longitude) / 360) * 360
      previousLongitude = unwrappedLongitude
      return map.latLngToLayerPoint([latitude, unwrappedLongitude])
    })
    const smoothed = smoothProjectedTrack(
      projected.map((point) => [point.x, point.y]),
      segment.headings,
      segment.timestamps,
    )
    return smoothed.map(([x, y]) => {
      const coordinate = map.layerPointToLatLng([x, y])
      return [coordinate.lat, coordinate.lng]
    })
  }, [map, renderVersion, segment])

  return (
    <Polyline
      positions={positions}
      smoothFactor={0}
      pathOptions={pathOptions}
    />
  )
}
