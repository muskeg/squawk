import type { Aircraft } from './types'
import { parseISO8601 } from './dateTime'

export const LOCAL_TIMEZONE = 'local'
export const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone

const supportedTimezones = (() => {
  const supportedValuesOf = (
    Intl as typeof Intl & {
      supportedValuesOf?: (key: 'timeZone') => string[]
    }
  ).supportedValuesOf
  if (!supportedValuesOf) {
    return [
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'America/New_York',
      'America/Toronto',
      'America/Vancouver',
      'Asia/Kolkata',
      'Asia/Tokyo',
      'Australia/Sydney',
      'Europe/Berlin',
      'Europe/London',
      'Europe/Paris',
    ]
  }
  return supportedValuesOf('timeZone')
})()

export const timezoneOptions = Array.from(new Set(['UTC', browserTimezone, ...supportedTimezones]))
  .filter(Boolean)
  .sort((left, right) => left.localeCompare(right))

export function isValidTimezone(timeZone: string) {
  if (timeZone === LOCAL_TIMEZONE) return true
  try {
    new Intl.DateTimeFormat('en', { timeZone }).format()
    return true
  } catch {
    return false
  }
}

export const number = (value: number | undefined, digits = 0) =>
  value === undefined ? '--' : value.toFixed(digits)

export const hasPosition = (
  item: Aircraft,
): item is Aircraft & { latitude: number; longitude: number } =>
  typeof item.latitude === 'number' && typeof item.longitude === 'number'

export async function fetchJSON<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`)
  }
  return response.json() as Promise<T>
}

export function formatBytes(bytes: number) {
  if (bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** exponent).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`
}

export function parseTimestamp(value?: string) {
  if (!value) return undefined
  const timestamp = parseISO8601(value)
  return timestamp !== undefined && timestamp > 0 ? timestamp : undefined
}

const categoryNames: Record<number, string> = {
  8: 'D0 · Reserved',
  16: 'C0 · Surface, no category',
  17: 'C1 · Emergency vehicle',
  18: 'C2 · Service vehicle',
  19: 'C3 · Point obstacle',
  20: 'C4 · Cluster obstacle',
  21: 'C5 · Line obstacle',
  24: 'B0 · No category',
  25: 'B1 · Glider / sailplane',
  26: 'B2 · Lighter-than-air',
  27: 'B3 · Parachutist',
  28: 'B4 · Ultralight',
  29: 'B5 · Unmanned aircraft',
  30: 'B6 · Space vehicle',
  32: 'A0 · No category',
  33: 'A1 · Light airplane',
  34: 'A2 · Small airplane',
  35: 'A3 · Large airplane',
  36: 'A4 · High-vortex large airplane',
  37: 'A5 · Heavy airplane',
  38: 'A6 · High-performance airplane',
  39: 'A7 · Rotorcraft',
}

export function categoryName(category?: number) {
  if (!category) return 'Unknown'
  return categoryNames[category] ?? `Emitter category ${category}`
}

export type MapTheme = 'monochrome' | 'midnight' | 'standard'

export const mapThemes: Record<MapTheme, { url: string; attribution: string }> = {
  monochrome: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, USGS, NGA, EPA, USDA',
  },
  midnight: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, USGS, NGA, EPA, USDA',
  },
  standard: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
  },
}

export const mapLabelUrl =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}'
