import type { Aircraft } from './types'

export type AircraftPalette = 'radar' | 'aurora' | 'signal'

const paletteColors: Record<AircraftPalette, string[]> = {
  radar: ['#fb7185', '#f97316', '#facc15', '#a3e635', '#2dd4bf', '#22d3ee', '#60a5fa', '#a78bfa'],
  aurora: ['#f472b6', '#e879f9', '#c084fc', '#a78bfa', '#818cf8', '#38bdf8', '#2dd4bf', '#6ee7b7'],
  signal: ['#f87171', '#fb923c', '#facc15', '#bef264', '#4ade80', '#34d399', '#2dd4bf', '#22d3ee'],
}

const signalColors = ['#ef4444', '#f97316', '#eab308', '#84cc16', '#22c55e']

export function signalColor(rssi: number | undefined) {
  if (rssi === undefined || !Number.isFinite(rssi)) return '#94a3b8'
  const normalized = Math.max(0, Math.min(1, (rssi + 30) / 27))
  return signalColors[Math.round(normalized * (signalColors.length - 1))]
}

export function aircraftColor(item: Aircraft, palette: AircraftPalette) {
  let hash = 2166136261
  for (const character of item.hex.trim().toUpperCase()) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return paletteColors[palette][(hash >>> 0) % paletteColors[palette].length]
}

export function signalLabel(rssi?: number) {
  if (rssi === undefined || !Number.isFinite(rssi)) return 'No signal'
  if (rssi >= -6) return 'Excellent'
  if (rssi >= -12) return 'Strong'
  if (rssi >= -20) return 'Good'
  if (rssi >= -27) return 'Weak'
  return 'Faint'
}

