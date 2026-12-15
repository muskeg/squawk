import { memo, useMemo } from 'react'
import { divIcon } from 'leaflet'
import { Marker, Tooltip } from 'react-leaflet'

import type { Aircraft } from './types'
import { categoryHasHeading } from './aircraftShapes'
import { aircraftGlyph } from './aircraftGlyph'
import { aircraftColor, signalColor, type AircraftPalette } from './signal'
import { number } from './format'

function aircraftIcon(item: Aircraft, selected: boolean, palette: AircraftPalette, showId: boolean) {
  const glyph = aircraftGlyph(item)
  const rotation = categoryHasHeading(item.category) ? item.heading ?? 0 : 0
  const color = aircraftColor(item, palette)
  const signal = signalColor(item.rssi)
  const identifier = (item.callsign?.trim() || item.hex)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  return divIcon({
    className: 'aircraft-marker',
    html: `<span class="aircraft-symbol ${selected ? 'selected' : ''}" style="--marker-color:${color};--signal-color:${signal};--heading:${rotation}deg"><svg viewBox="${glyph.viewBox}" aria-hidden="true">${glyph.shape}</svg><i class="aircraft-signal" aria-hidden="true"></i></span>${showId ? `<span class="aircraft-id">${identifier}</span>` : ''}`,
    iconSize: selected ? [42, 42] : [36, 36],
    iconAnchor: selected ? [21, 21] : [18, 18],
  })
}

type AircraftMarkerProps = {
  item: Aircraft & { latitude: number; longitude: number }
  palette: AircraftPalette
  selected: boolean
  showId: boolean
  onSelect: (hex: string) => void
}

export const AircraftMarker = memo(function AircraftMarker({
  item,
  palette,
  selected,
  showId,
  onSelect,
}: AircraftMarkerProps) {
  const icon = useMemo(
    () => aircraftIcon(item, selected, palette, showId),
    [item, palette, selected, showId],
  )
  const eventHandlers = useMemo(
    () => ({ click: () => onSelect(item.hex) }),
    [item.hex, onSelect],
  )

  return (
    <Marker
      position={[item.latitude, item.longitude]}
      icon={icon}
      title={item.callsign?.trim() || item.hex}
      eventHandlers={eventHandlers}
    >
      <Tooltip>
        <strong>{item.callsign?.trim() || item.hex}</strong>
        <br />
        {item.altitude !== undefined ? `${number(item.altitude)} ft` : 'Altitude --'}
        <br />
        {item.rssi === undefined ? 'RSSI --' : `${item.rssi.toFixed(1)} dBFS`}
      </Tooltip>
    </Marker>
  )
}, (previous, next) =>
  previous.item.hex === next.item.hex &&
  previous.item.latitude === next.item.latitude &&
  previous.item.longitude === next.item.longitude &&
  previous.item.heading === next.item.heading &&
  previous.item.category === next.item.category &&
  previous.item.callsign === next.item.callsign &&
  previous.item.altitude === next.item.altitude &&
  previous.item.rssi === next.item.rssi &&
  previous.item.on_ground === next.item.on_ground &&
  previous.palette === next.palette &&
  previous.selected === next.selected &&
  previous.showId === next.showId &&
  previous.onSelect === next.onSelect,
)
