import type { Aircraft } from './types'

export type AircraftPalette = 'radar' | 'aurora' | 'signal'

const paletteColors: Record<AircraftPalette, string[]> = {
  radar: ['#fb7185', '#f97316', '#facc15', '#a3e635', '#22d3ee'],
  aurora: ['#f472b6', '#c084fc', '#818cf8', '#2dd4bf', '#6ee7b7'],
  signal: ['#ef4444', '#f97316', '#eab308', '#84cc16', '#22c55e'],
}

export function signalColor(rssi: number | undefined, palette: AircraftPalette) {
  if (rssi === undefined || !Number.isFinite(rssi)) return '#94a3b8'
  const normalized = Math.max(0, Math.min(1, (rssi + 30) / 27))
  return paletteColors[palette][Math.round(normalized * (paletteColors[palette].length - 1))]
}

export function aircraftColor(item: Aircraft, palette: AircraftPalette) {
  return signalColor(item.rssi, palette)
}

export function signalLabel(rssi?: number) {
  if (rssi === undefined || !Number.isFinite(rssi)) return 'No signal'
  if (rssi >= -6) return 'Excellent'
  if (rssi >= -12) return 'Strong'
  if (rssi >= -20) return 'Good'
  if (rssi >= -27) return 'Weak'
  return 'Faint'
}

