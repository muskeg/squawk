import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import { divIcon } from 'leaflet'
import type { Map as LeafletMap } from 'leaflet'
import { Circle, MapContainer, Marker, Polygon, Polyline, Popup, TileLayer, Tooltip } from 'react-leaflet'

import type {
  Aircraft,
  AircraftMetadataResult,
  AppConfig,
  FeedStatus,
  FlightRouteResult,
  HistoryPoint,
  ReceiverResponse,
  StorageResponse,
} from './types'
import {
  formatISO8601,
  formatISO8601Date,
  formatISO8601ForInput,
  formatISO8601Time,
  parseISO8601,
} from './dateTime'
import { buildTrackSegments, type TrackCoordinate, type TrackSegment } from './trackGeometry'
import { RawTrackPolyline } from './RawTrackPolyline'
import { categoryHasHeading } from './aircraftShapes'
import { aircraftGlyph } from './aircraftGlyph'
import { exportTimelineAnimation } from './animationExport'
import {
  aircraftColor,
  signalColor,
  signalLabel,
  type AircraftPalette,
} from './signal'

const HOUR_MS = 60 * 60 * 1000
const MIN_TIMELINE_WINDOW_MS = 60_000
const TIMELINE_CURSOR_RATIO = 0.88
const LIVE_SNAP_MS = 1500
const HISTORY_QUERY_BUCKET_MS = 5 * 60_000
const PLAYBACK_RENDER_INTERVAL_MS = 120
const TIMELINE_RANGE_MINUTES = [15, 30, 60, 180, 360, 720, 1440]
const TIMELINE_INTERVALS = [
  1_000,
  5_000,
  10_000,
  30_000,
  60_000,
  5 * 60_000,
  10 * 60_000,
  15 * 60_000,
  30 * 60_000,
  HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
  24 * HOUR_MS,
]

const LOCAL_TIMEZONE = 'local'
const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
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
const timezoneOptions = Array.from(new Set(['UTC', browserTimezone, ...supportedTimezones]))
  .filter(Boolean)
  .sort((left, right) => left.localeCompare(right))

function isValidTimezone(timeZone: string) {
  if (timeZone === LOCAL_TIMEZONE) return true
  try {
    new Intl.DateTimeFormat('en', { timeZone }).format()
    return true
  } catch {
    return false
  }
}

const number = (value: number | undefined, digits = 0) =>
  value === undefined ? '--' : value.toFixed(digits)

const hasPosition = (
  item: Aircraft,
): item is Aircraft & { latitude: number; longitude: number } =>
  typeof item.latitude === 'number' && typeof item.longitude === 'number'

async function fetchJSON<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`)
  }
  return response.json() as Promise<T>
}

function formatBytes(bytes: number) {
  if (bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** exponent).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`
}

function parseTimestamp(value?: string) {
  if (!value) return undefined
  const timestamp = parseISO8601(value)
  return timestamp !== undefined && timestamp > 0 ? timestamp : undefined
}

type TimelinePointer = { x: number; y: number }
type TimelineGesture =
  | {
    kind: 'pan'
    pointerId: number
    x: number
    start: number
    end: number
    moved: boolean
    lastX: number
    lastAt: number
    velocity: number
  }
  | {
    kind: 'pinch'
    distance: number
    start: number
    end: number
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

function categoryName(category?: number) {
  if (!category) return 'Unknown'
  return categoryNames[category] ?? `Emitter category ${category}`
}

type MapTheme = 'monochrome' | 'midnight' | 'standard'

const mapThemes: Record<MapTheme, { url: string; attribution: string }> = {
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

const mapLabelUrl =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}'

function aircraftIcon(item: Aircraft, selected: boolean, palette: AircraftPalette, showId: boolean) {
  const glyph = aircraftGlyph(item)
  const rotation = categoryHasHeading(item.category) ? item.heading ?? 0 : 0
  const color = aircraftColor(item, palette)
  const identifier = (item.callsign?.trim() || item.hex)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  return divIcon({
    className: 'aircraft-marker',
    html: `<span class="aircraft-symbol ${selected ? 'selected' : ''}" style="--marker-color:${color};--heading:${rotation}deg"><svg viewBox="${glyph.viewBox}" aria-hidden="true">${glyph.shape}</svg></span>${showId ? `<span class="aircraft-id">${identifier}</span>` : ''}`,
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

const AircraftMarker = memo(function AircraftMarker({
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

export default function App() {
  const [liveAircraft, setLiveAircraft] = useState<Aircraft[]>([])
  const [historicalAircraft, setHistoricalAircraft] = useState<Aircraft[]>([])
  const [selectedHex, setSelectedHex] = useState<string>()
  const [aircraftMetadata, setAircraftMetadata] = useState<AircraftMetadataResult>()
  const [metadataLoading, setMetadataLoading] = useState(false)
  const [metadataUnavailable, setMetadataUnavailable] = useState(false)
  const [flightRoute, setFlightRoute] = useState<FlightRouteResult>()
  const [history, setHistory] = useState<HistoryPoint[]>([])
  const [connected, setConnected] = useState(false)
  const [feed, setFeed] = useState<FeedStatus>()
  const [apiError, setApiError] = useState('')
  const [receiverLat, setReceiverLat] = useState(45.5017)
  const [receiverLon, setReceiverLon] = useState(-73.5673)
  const [maxRangeKm, setMaxRangeKm] = useState(800)
  const [staleAfterSeconds, setStaleAfterSeconds] = useState(120)
  const [storage, setStorage] = useState<StorageResponse>()
  const [receiver, setReceiver] = useState<ReceiverResponse>()
  const [showAppMenu, setShowAppMenu] = useState(false)
  const [mapTheme, setMapTheme] = useState<MapTheme>(() =>
    (localStorage.getItem('squawk.mapTheme') as MapTheme | null) ?? 'midnight',
  )
  const [aircraftPalette, setAircraftPalette] = useState<AircraftPalette>(() =>
    (localStorage.getItem('squawk.aircraftPalette') as AircraftPalette | null) ?? 'radar',
  )
  const [showAllPaths, setShowAllPaths] = useState(() =>
    localStorage.getItem('squawk.showAllPaths') === 'true',
  )
  const [showAircraftIds, setShowAircraftIds] = useState(() =>
    localStorage.getItem('squawk.showAircraftIds') === 'true',
  )
  const [showReceiverRange, setShowReceiverRange] = useState(() =>
    localStorage.getItem('squawk.showReceiverRange') === 'true',
  )
  const [showCoverage, setShowCoverage] = useState(() =>
    localStorage.getItem('squawk.showCoverage') !== 'false',
  )
  const [allPaths, setAllPaths] = useState<Record<string, HistoryPoint[]>>({})
  const [historyWindowHours, setHistoryWindowHours] = useState(3)
  const [customRangeStart, setCustomRangeStart] = useState<number>()
  const [customRangeEnd, setCustomRangeEnd] = useState<number>()
  const [showRangePicker, setShowRangePicker] = useState(false)
  const [displayTimezone, setDisplayTimezone] = useState(() => {
    const saved = localStorage.getItem('squawk.displayTimezone') ?? LOCAL_TIMEZONE
    return isValidTimezone(saved) ? saved : LOCAL_TIMEZONE
  })
  const selectedTimezone = displayTimezone === LOCAL_TIMEZONE ? undefined : displayTimezone
  const [rangeInputValue, setRangeInputValue] = useState(
    formatISO8601ForInput(
      Date.now(),
      displayTimezone === LOCAL_TIMEZONE ? undefined : displayTimezone,
    ),
  )
  const [rangeInputError, setRangeInputError] = useState('')
  const [timelineAt, setTimelineAt] = useState(Date.now())
  const [timelineNow, setTimelineNow] = useState(Date.now())
  const [isLive, setIsLive] = useState(true)
  const [isPlaying, setIsPlaying] = useState(false)
  const [playbackSpeed, setPlaybackSpeed] = useState(10)
  const [historicalLoading, setHistoricalLoading] = useState(false)
  const [exportProgress, setExportProgress] = useState<number>()
  const [exportRange, setExportRange] = useState<{ start?: number; end?: number }>()
  const mapRef = useRef<LeafletMap | null>(null)
  const exportAbortRef = useRef<AbortController>()
  const timelineRulerRef = useRef<HTMLDivElement | null>(null)
  const timelineAtRef = useRef(timelineAt)
  const isLiveRef = useRef(isLive)
  const isPlayingRef = useRef(isPlaying)
  const latestLiveRef = useRef<{
    aircraft: Aircraft[]
    feed?: FeedStatus
  }>({ aircraft: [] })
  const timelinePointersRef = useRef(new Map<number, TimelinePointer>())
  const timelineGestureRef = useRef<TimelineGesture>()
  const timelineFlickFrameRef = useRef(0)
  const draggingExportHandleRef = useRef<'start' | 'end'>()
  isLiveRef.current = isLive
  isPlayingRef.current = isPlaying
  const selectAircraft = useCallback((hex: string) => setSelectedHex(hex), [])
  const targetAircraft = useCallback((item: Aircraft) => {
    selectAircraft(item.hex)
    if (hasPosition(item)) {
      mapRef.current?.flyTo(
        [item.latitude, item.longitude],
        Math.max(mapRef.current.getZoom(), 10),
        { duration: 0.45 },
      )
    }
  }, [selectAircraft])

  useEffect(() => {
    localStorage.setItem('squawk.mapTheme', mapTheme)
  }, [mapTheme])

  useEffect(() => {
    localStorage.setItem('squawk.aircraftPalette', aircraftPalette)
  }, [aircraftPalette])

  useEffect(() => {
    localStorage.setItem('squawk.showAllPaths', String(showAllPaths))
  }, [showAllPaths])

  useEffect(() => {
    localStorage.setItem('squawk.showAircraftIds', String(showAircraftIds))
  }, [showAircraftIds])

  useEffect(() => {
    localStorage.setItem('squawk.showReceiverRange', String(showReceiverRange))
  }, [showReceiverRange])

  useEffect(() => {
    localStorage.setItem('squawk.showCoverage', String(showCoverage))
  }, [showCoverage])

  useEffect(() => {
    localStorage.setItem('squawk.displayTimezone', displayTimezone)
  }, [displayTimezone])

  useEffect(() => {
    const controller = new AbortController()
    fetchJSON<AppConfig>('/api/config', controller.signal)
      .then((config) => {
        setReceiverLat(config.receiver_lat)
        setReceiverLon(config.receiver_lon)
        setMaxRangeKm(config.max_range_km)
        setStaleAfterSeconds(config.stale_after_seconds)
      })
      .catch((error: Error) => {
        if (error.name !== 'AbortError') setApiError(`Configuration unavailable: ${error.message}`)
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    let disposed = false
    const controller = new AbortController()
    const refresh = () => {
      fetchJSON<ReceiverResponse>('/api/receiver', controller.signal)
        .then((payload) => {
          if (!disposed) setReceiver(payload)
        })
        .catch((error: Error) => {
          if (!disposed && error.name !== 'AbortError') {
            setApiError(`Receiver statistics unavailable: ${error.message}`)
          }
        })
    }
    refresh()
    const interval = window.setInterval(refresh, 5000)
    return () => {
      disposed = true
      controller.abort()
      window.clearInterval(interval)
    }
  }, [])

  useEffect(() => {
    let disposed = false
    const refresh = async () => {
      try {
        const payload = await fetchJSON<{ aircraft?: Aircraft[]; feed?: FeedStatus }>('/api/aircraft')
        if (!disposed) {
          latestLiveRef.current = { aircraft: payload.aircraft ?? [], feed: payload.feed }
          if (isLiveRef.current) {
            setLiveAircraft(latestLiveRef.current.aircraft)
            setFeed(latestLiveRef.current.feed)
          }
          setConnected(true)
          setApiError('')
        }
      } catch (error) {
        if (!disposed) {
          setConnected(false)
          setApiError(`Live data unavailable: ${(error as Error).message}`)
        }
      }
    }
    refresh()

    const events = new EventSource('/api/events')
    events.onopen = () => setConnected(true)
    events.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as { aircraft?: Aircraft[]; feed?: FeedStatus }
        latestLiveRef.current = { aircraft: payload.aircraft ?? [], feed: payload.feed }
        if (isLiveRef.current) {
          setLiveAircraft(latestLiveRef.current.aircraft)
          setFeed(latestLiveRef.current.feed)
        }
        setApiError('')
      } catch (error) {
        setApiError(`Invalid live update: ${(error as Error).message}`)
      }
    }
    events.onerror = () => {
      setConnected(false)
      setApiError('Live stream disconnected; reconnecting…')
    }
    return () => {
      disposed = true
      events.close()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      fetchJSON<StorageResponse>('/api/storage', controller.signal)
        .then((payload) => setStorage(payload))
        .catch((error: Error) => {
          if (error.name !== 'AbortError') setApiError(`Storage estimate unavailable: ${error.message}`)
        })
    }, 250)
    const interval = window.setInterval(() => {
      fetchJSON<StorageResponse>('/api/storage')
        .then(setStorage)
        .catch((error: Error) => {
          if (error.name !== 'AbortError') setApiError(`Storage estimate refresh failed: ${error.message}`)
        })
    }, 60_000)
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
      window.clearInterval(interval)
    }
  }, [])

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (isLiveRef.current || isPlayingRef.current) setTimelineNow(Date.now())
    }, 1000)
    return () => window.clearInterval(interval)
  }, [])

  const oldestStored = parseTimestamp(storage?.oldest)
  const availableStart = oldestStored ?? timelineNow - 24 * HOUR_MS
  const requestedLiveWindow = historyWindowHours * HOUR_MS
  const liveStart = customRangeStart ?? timelineNow - requestedLiveWindow * TIMELINE_CURSOR_RATIO
  const liveWindow = Math.max(
    MIN_TIMELINE_WINDOW_MS,
    (timelineNow - liveStart) / TIMELINE_CURSOR_RATIO,
  )
  const timelineEnd = customRangeEnd ?? (isLive
    ? timelineNow + liveWindow * (1 - TIMELINE_CURSOR_RATIO)
    : timelineNow)
  const timelineStart = isLive
    ? liveStart
    : customRangeStart ?? Math.max(availableStart, timelineEnd - requestedLiveWindow)
  const timelineWindow = timelineEnd - timelineStart
  const selectedTimelineRange = TIMELINE_RANGE_MINUTES.reduce((closest, minutes) =>
    Math.abs(timelineWindow - minutes * 60_000) <
      Math.abs(timelineWindow - closest * 60_000)
      ? minutes
      : closest,
  )
  const historyQueryEnd = Math.min(
    timelineNow,
    Math.ceil(Math.min(timelineNow, timelineEnd) / HISTORY_QUERY_BUCKET_MS) *
      HISTORY_QUERY_BUCKET_MS,
  )
  const historyQueryStart = Math.max(
    availableStart,
    Math.floor(timelineStart / HISTORY_QUERY_BUCKET_MS) * HISTORY_QUERY_BUCKET_MS,
  )
  timelineAtRef.current = timelineAt

  useEffect(() => {
    if (isLive) {
      setIsPlaying(false)
      setHistoricalAircraft([])
      setTimelineAt(timelineNow)
      return
    }
    if (isLive) return

    let stopped = false
    let busy = false
    let lastQueried = -1
    let hasLoaded = false
    const sample = async () => {
      const at = timelineAtRef.current
      if (busy || at === lastQueried) return
      busy = true
      lastQueried = at
      const initialLoad = !hasLoaded
      if (initialLoad) setHistoricalLoading(true)
      try {
        const payload = await fetchJSON<{ aircraft?: Aircraft[] }>(
          `/api/aircraft?at=${encodeURIComponent(new Date(at).toISOString())}`,
        )
        if (!stopped) setHistoricalAircraft(payload.aircraft ?? [])
      } catch (error) {
        if (!stopped) setApiError(`Historical query failed: ${(error as Error).message}`)
      } finally {
        busy = false
        if (!stopped && initialLoad) {
          hasLoaded = true
          setHistoricalLoading(false)
        }
      }
    }
    void sample()
    const interval = window.setInterval(sample, 120)
    return () => {
      stopped = true
      window.clearInterval(interval)
    }
  }, [isLive])

  useEffect(() => {
    if (!isPlaying || isLive) return
    let animationFrame = 0
    let previous = performance.now()
    let lastRender = previous
    const tick = (now: number) => {
      const elapsed = Math.min(now - previous, 100)
      previous = now
      const next = Math.min(timelineNow, timelineAtRef.current + elapsed * playbackSpeed)
      timelineAtRef.current = next
      if (now - lastRender >= PLAYBACK_RENDER_INTERVAL_MS || next >= timelineNow) {
        lastRender = now
        setTimelineAt(next)
        setCustomRangeStart(next - timelineWindow * TIMELINE_CURSOR_RATIO)
        setCustomRangeEnd(next + timelineWindow * (1 - TIMELINE_CURSOR_RATIO))
      }
      if (next >= timelineNow) {
        setIsPlaying(false)
        return
      }
      animationFrame = requestAnimationFrame(tick)
    }
    animationFrame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(animationFrame)
  }, [isLive, isPlaying, playbackSpeed, timelineNow, timelineWindow])

  useEffect(() => {
    if (!selectedHex) {
      setHistory([])
      setAircraftMetadata(undefined)
      setMetadataUnavailable(false)
      return
    }
    const controller = new AbortController()
    const to = new Date(historyQueryEnd).toISOString()
    const from = new Date(historyQueryStart).toISOString()
    fetchJSON<{ points?: HistoryPoint[] }>(
      `/api/aircraft/${selectedHex}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=5000`,
      controller.signal,
    )
      .then((payload) => setHistory(payload.points ?? []))
      .catch((error: Error) => {
        if (error.name !== 'AbortError') {
          setHistory([])
          setApiError(`Track history unavailable: ${error.message}`)
        }
      })
    return () => controller.abort()
  }, [selectedHex, historyQueryStart, historyQueryEnd])

  useEffect(() => {
    if (!selectedHex) {
      setAircraftMetadata(undefined)
      setMetadataLoading(false)
      setMetadataUnavailable(false)
      return
    }
    const controller = new AbortController()
    setAircraftMetadata(undefined)
    setMetadataLoading(true)
    setMetadataUnavailable(false)
    fetchJSON<AircraftMetadataResult>(
      `/api/metadata/aircraft/${encodeURIComponent(selectedHex)}`,
      controller.signal,
    )
      .then((payload) => setAircraftMetadata(payload))
      .catch((error: Error) => {
        if (error.name !== 'AbortError') setMetadataUnavailable(true)
      })
      .finally(() => {
        if (!controller.signal.aborted) setMetadataLoading(false)
      })
    return () => controller.abort()
  }, [selectedHex])

  const aircraft = isLive ? liveAircraft : historicalAircraft
  const detectedAircraft = useMemo(() =>
    [...aircraft].sort((left, right) => {
      const leftId = left.callsign?.trim() || left.hex
      const rightId = right.callsign?.trim() || right.hex
      return leftId.localeCompare(rightId)
    }),
  [aircraft])
  const selected = useMemo(
    () => aircraft.find((item) => item.hex === selectedHex),
    [aircraft, selectedHex],
  )
  const selectedCallsign = selected?.callsign?.trim()
  const selectedObservationTime = selected
    ? parseISO8601(selected.seen_at)
    : undefined

  useEffect(() => {
    if (!selectedCallsign) {
      setFlightRoute(undefined)
      return
    }
    const controller = new AbortController()
    setFlightRoute(undefined)
    fetchJSON<FlightRouteResult>(
      `/api/metadata/callsign/${encodeURIComponent(selectedCallsign)}`,
      controller.signal,
    )
      .then(setFlightRoute)
      .catch((error: Error) => {
        if (error.name !== 'AbortError') setFlightRoute(undefined)
      })
    return () => controller.abort()
  }, [selectedCallsign])

  const positioned = useMemo(() => aircraft.filter(hasPosition), [aircraft])
  const positionedIds = positioned.map((item) => item.hex).sort().join(',')
  const displayTime = isLive ? timelineNow : timelineAt
  const trackDisplayTime = isLive ? Number.POSITIVE_INFINITY : displayTime
  const selectedTrackSegments = useMemo(
    () => buildTrackSegments(history, trackDisplayTime, isLive),
    [history, isLive, trackDisplayTime],
  )
  const mapZoom = Math.max(
    3,
    Math.min(12, Math.round(Math.log2(40075016.686 / (maxRangeKm * 2000)))),
  )
  const timelineTickInterval = TIMELINE_INTERVALS.find(
    (interval) => interval >= timelineWindow / 6,
  ) ?? TIMELINE_INTERVALS[TIMELINE_INTERVALS.length - 1]
  const firstTimelineTick = Math.floor(timelineStart / timelineTickInterval) * timelineTickInterval
  const timelineTicks = Array.from(
    { length: Math.ceil((timelineEnd - firstTimelineTick) / timelineTickInterval) + 1 },
    (_, index) => firstTimelineTick + index * timelineTickInterval,
  )
  const jumpToTime = (value: string) => {
    const timestamp = parseISO8601(value)
    if (timestamp === undefined) {
      setRangeInputError('Enter a timestamp, for example 2026-12-06 13:07:08 -05:00.')
      return
    }
    setRangeInputError('')
    enterHistory(timestamp)
  }

  const openRangePicker = () => {
    if (!showRangePicker) {
      setRangeInputValue(formatISO8601ForInput(
        isLive ? timelineNow : timelineAt,
        selectedTimezone,
      ))
      setRangeInputError('')
    }
    setShowRangePicker((open) => !open)
  }

  const setTimelineViewport = (start: number, end: number, moveCursor = true) => {
    const maximumWindow = Math.max(MIN_TIMELINE_WINDOW_MS, timelineNow - availableStart)
    const requestedWindow = Math.max(MIN_TIMELINE_WINDOW_MS, Math.min(end - start, maximumWindow))
    const selectedTime = Math.min(
      timelineNow,
      Math.max(
        availableStart,
        moveCursor
          ? start + requestedWindow * TIMELINE_CURSOR_RATIO
          : timelineAt,
      ),
    )
    if (selectedTime >= timelineNow - LIVE_SNAP_MS) {
      setCustomRangeStart(undefined)
      setCustomRangeEnd(undefined)
      timelineAtRef.current = timelineNow
      setTimelineAt(timelineNow)
      setIsLive(true)
      setIsPlaying(false)
      return
    }
    setCustomRangeStart(selectedTime - requestedWindow * TIMELINE_CURSOR_RATIO)
    setCustomRangeEnd(selectedTime + requestedWindow * (1 - TIMELINE_CURSOR_RATIO))
    timelineAtRef.current = selectedTime
    setTimelineAt(selectedTime)
    setIsLive(false)
    setIsPlaying(false)
  }

  const zoomTimeline = (_ratio: number, zoomFactor: number) => {
    const nextWindow = Math.max(
      MIN_TIMELINE_WINDOW_MS,
      Math.min(timelineWindow * zoomFactor, timelineNow - availableStart),
    )
    if (isLive) {
      setCustomRangeStart(timelineNow - nextWindow * TIMELINE_CURSOR_RATIO)
      setCustomRangeEnd(undefined)
      setIsPlaying(false)
      return
    }
    const anchor = timelineAt
    setTimelineViewport(
      anchor - nextWindow * TIMELINE_CURSOR_RATIO,
      anchor + nextWindow * (1 - TIMELINE_CURSOR_RATIO),
      false,
    )
  }

  const setTimelineZoom = (windowMs: number) => {
    if (isLive) {
      setCustomRangeStart(timelineNow - windowMs * TIMELINE_CURSOR_RATIO)
      setCustomRangeEnd(undefined)
      setIsPlaying(false)
      return
    }
    setTimelineViewport(
      timelineAt - windowMs * TIMELINE_CURSOR_RATIO,
      timelineAt + windowMs * (1 - TIMELINE_CURSOR_RATIO),
      false,
    )
  }

  const seekTimeline = (clientX: number, element: HTMLElement) => {
    const bounds = element.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width))
    const timestamp = timelineStart + ratio * timelineWindow
    setTimelineViewport(
      timestamp - timelineWindow * TIMELINE_CURSOR_RATIO,
      timestamp + timelineWindow * (1 - TIMELINE_CURSOR_RATIO),
    )
    setIsPlaying(false)
  }

  const timelineTimeAt = (clientX: number, element: HTMLElement) => {
    const bounds = element.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width))
    return Math.min(timelineNow, timelineStart + ratio * timelineWindow)
  }

  const selectExportRangePoint = (clientX: number, element: HTMLElement) => {
    const timestamp = timelineTimeAt(clientX, element)
    setIsPlaying(false)
    setExportRange((range) => {
      if (range?.start === undefined) return { start: timestamp }
      if (range.end === undefined) {
        return timestamp < range.start
          ? { start: timestamp, end: range.start }
          : { start: range.start, end: timestamp }
      }
      return { start: timestamp }
    })
  }

  useEffect(() => {
    const ruler = timelineRulerRef.current
    if (!ruler) return
    const handleWheel = (event: WheelEvent) => {
      event.stopPropagation()
      const bounds = ruler.getBoundingClientRect()
      const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
      zoomTimeline(ratio, Math.exp(event.deltaY * 0.0015))
    }
    ruler.addEventListener('wheel', handleWheel)
    return () => ruler.removeEventListener('wheel', handleWheel)
  }, [availableStart, timelineStart, timelineEnd, timelineNow, timelineWindow])

  const handleTimelinePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    cancelAnimationFrame(timelineFlickFrameRef.current)
    if (exportRange !== undefined) {
      event.preventDefault()
      const target = event.target as HTMLElement
      const handle = target.closest<HTMLElement>('[data-export-handle]')?.dataset.exportHandle
      if (handle === 'start' || handle === 'end') {
        draggingExportHandleRef.current = handle
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    timelinePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const pointers = [...timelinePointersRef.current.values()]
    if (pointers.length === 2) {
      timelineGestureRef.current = {
        kind: 'pinch',
        distance: Math.max(1, Math.hypot(
          pointers[1].x - pointers[0].x,
          pointers[1].y - pointers[0].y,
        )),
        start: timelineStart,
        end: timelineEnd,
      }
      return
    }
    timelineGestureRef.current = {
      kind: 'pan',
      pointerId: event.pointerId,
      x: event.clientX,
      start: timelineStart,
      end: timelineEnd,
      moved: false,
      lastX: event.clientX,
      lastAt: performance.now(),
      velocity: 0,
    }
  }

  const handleTimelinePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (exportRange !== undefined) {
      const handle = draggingExportHandleRef.current
      if (!handle) return
      const timestamp = timelineTimeAt(event.clientX, event.currentTarget)
      setExportRange((range) => {
        if (!range?.start || range.end === undefined) return range
        if (handle === 'start') return {
          start: Math.min(timestamp, range.end - 1),
          end: range.end,
        }
        return {
          start: range.start,
          end: Math.max(timestamp, range.start + 1),
        }
      })
      return
    }
    if (!timelinePointersRef.current.has(event.pointerId)) return
    timelinePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const gesture = timelineGestureRef.current
    if (!gesture) return

    const pointers = [...timelinePointersRef.current.values()]
    if (pointers.length >= 2 && gesture.kind === 'pinch') {
      const bounds = event.currentTarget.getBoundingClientRect()
      const center = (pointers[0].x + pointers[1].x) / 2
      const ratio = Math.min(1, Math.max(0, (center - bounds.left) / bounds.width))
      const distance = Math.max(1, Math.hypot(
        pointers[1].x - pointers[0].x,
        pointers[1].y - pointers[0].y,
      ))
      const gestureWindow = gesture.end - gesture.start
      const nextWindow = gestureWindow * gesture.distance / distance
      const anchor = gesture.start + gestureWindow * ratio
      setTimelineViewport(
        anchor - nextWindow * TIMELINE_CURSOR_RATIO,
        anchor + nextWindow * (1 - TIMELINE_CURSOR_RATIO),
      )
      return
    }

    if (gesture.kind === 'pan' && gesture.pointerId === event.pointerId) {
      const deltaX = event.clientX - gesture.x
      gesture.moved = gesture.moved || Math.abs(deltaX) > 4
      if (!gesture.moved) return
      const bounds = event.currentTarget.getBoundingClientRect()
      const shift = -deltaX / bounds.width * (gesture.end - gesture.start)
      const now = performance.now()
      const elapsed = Math.max(1, now - gesture.lastAt)
      const instantVelocity = -(event.clientX - gesture.lastX) /
        bounds.width * (gesture.end - gesture.start) / elapsed
      gesture.velocity = gesture.velocity * 0.55 + instantVelocity * 0.45
      gesture.lastX = event.clientX
      gesture.lastAt = now
      setTimelineViewport(gesture.start + shift, gesture.end + shift)
    }
  }

  const handleTimelinePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (exportRange !== undefined) {
      if (draggingExportHandleRef.current) {
        draggingExportHandleRef.current = undefined
        event.currentTarget.releasePointerCapture(event.pointerId)
      } else {
        selectExportRangePoint(event.clientX, event.currentTarget)
      }
      return
    }
    const gesture = timelineGestureRef.current
    if (
      gesture?.kind === 'pan' &&
      gesture.pointerId === event.pointerId &&
      !gesture.moved
    ) {
      seekTimeline(event.clientX, event.currentTarget)
    }
    if (gesture?.kind === 'pan' && gesture.moved && Math.abs(gesture.velocity) > 0.02) {
      const startVelocity = gesture.velocity
      let velocity = startVelocity
      let previous = performance.now()
      const flick = (now: number) => {
        const elapsed = Math.min(32, now - previous)
        previous = now
        velocity *= Math.exp(-elapsed / 220)
        const next = Math.min(timelineNow, Math.max(availableStart, timelineAtRef.current + velocity * elapsed))
        enterHistory(next)
        if (Math.abs(velocity) > 0.015 && next > availableStart && next < timelineNow) {
          timelineFlickFrameRef.current = requestAnimationFrame(flick)
        }
      }
      timelineFlickFrameRef.current = requestAnimationFrame(flick)
    }
    timelinePointersRef.current.delete(event.pointerId)
    timelineGestureRef.current = undefined
  }

  const handleTimelineKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const shift = timelineWindow / 10
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      enterHistory(timelineAt + (event.key === 'ArrowLeft' ? -60_000 : 60_000))
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault()
      setTimelineViewport(
        timelineStart + (event.key === 'PageUp' ? -shift : shift),
        timelineEnd + (event.key === 'PageUp' ? -shift : shift),
      )
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      enterHistory(event.key === 'Home' ? availableStart : timelineNow)
    }
  }

  useEffect(() => {
    if (!showAllPaths || positionedIds.length === 0) {
      setAllPaths({})
      return
    }
    const controller = new AbortController()
    const ids = positionedIds.split(',').filter(Boolean)
    fetchJSON<{ tracks?: Record<string, HistoryPoint[]> }>(
      `/api/tracks?hex=${encodeURIComponent(ids.join(','))}` +
      `&from=${encodeURIComponent(new Date(historyQueryStart).toISOString())}` +
      `&to=${encodeURIComponent(new Date(historyQueryEnd).toISOString())}&limit=2500`,
      controller.signal,
    )
      .then((payload) => setAllPaths(payload.tracks ?? {}))
      .catch((error: Error) => {
        if (error.name !== 'AbortError') setApiError(`Flight paths unavailable: ${error.message}`)
      })
    return () => controller.abort()
  }, [showAllPaths, positionedIds, historyQueryStart, historyQueryEnd])

  const visiblePaths = useMemo(() => {
    const result: Record<string, TrackSegment[]> = {}
    if (!showAllPaths) return result
    for (const id of positionedIds.split(',').filter(Boolean)) {
      if (id === selectedHex) continue
      result[id] = buildTrackSegments(allPaths[id] ?? [], trackDisplayTime, isLive)
    }
    return result
  }, [allPaths, isLive, positionedIds, selectedHex, showAllPaths, trackDisplayTime])

  const coveragePositions = useMemo(() => {
    if (!showCoverage || !receiver?.coverage.length) return []
    const sectors = new Map(
      receiver.coverage.map((sector) => [Math.round(sector.bearing_degrees / 10), sector]),
    )
    return Array.from({ length: 36 }, (_, index) => {
      const sector = sectors.get(index)
      if (!sector?.distance_km) return [receiverLat, receiverLon] as [number, number]
      const angularDistance = sector.distance_km / 6371
      const bearing = sector.bearing_degrees * Math.PI / 180
      const latitude1 = receiverLat * Math.PI / 180
      const longitude1 = receiverLon * Math.PI / 180
      const latitude2 = Math.asin(
        Math.sin(latitude1) * Math.cos(angularDistance) +
        Math.cos(latitude1) * Math.sin(angularDistance) * Math.cos(bearing),
      )
      const longitude2 = longitude1 + Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude1),
        Math.cos(angularDistance) - Math.sin(latitude1) * Math.sin(latitude2),
      )
      return [
        latitude2 * 180 / Math.PI,
        ((longitude2 * 180 / Math.PI + 540) % 360) - 180,
      ] as [number, number]
    })
  }, [receiver, receiverLat, receiverLon, showCoverage])
  const coverageAverageRssi = receiver?.coverage.length
    ? receiver.coverage.reduce((sum, sector) => sum + sector.rssi * sector.samples, 0) /
      receiver.coverage.reduce((sum, sector) => sum + sector.samples, 0)
    : undefined

  const trackBridges = (segments: TrackSegment[]) =>
    segments.slice(1).map((segment, index) => [
      segments[index].coordinates[segments[index].coordinates.length - 1],
      segment.coordinates[0],
    ] as TrackCoordinate[])

  const enterHistory = (timestamp = timelineAt) => {
    const clamped = Math.min(timelineNow, Math.max(availableStart, timestamp))
    setTimelineViewport(
      clamped - timelineWindow * TIMELINE_CURSOR_RATIO,
      clamped + timelineWindow * (1 - TIMELINE_CURSOR_RATIO),
    )
  }

  const togglePlayback = () => {
    if (isLive) enterHistory(timelineStart)
    setIsPlaying((playing) => !playing)
  }

  const returnToLive = () => {
    cancelAnimationFrame(timelineFlickFrameRef.current)
    setCustomRangeStart(undefined)
    setCustomRangeEnd(undefined)
    setLiveAircraft(latestLiveRef.current.aircraft)
    setFeed(latestLiveRef.current.feed)
    setExportRange(undefined)
    setIsLive(true)
  }

  useEffect(() => () => cancelAnimationFrame(timelineFlickFrameRef.current), [])

  const fitAircraft = () => {
    if (!mapRef.current || positioned.length === 0) return
    mapRef.current.fitBounds(
      positioned.map((item) => [item.latitude, item.longitude]),
      { padding: [36, 36], maxZoom: 10 },
    )
  }

  const stats = storage?.stats
  const usedPercent = stats && stats.max_database_bytes > 0
    ? (stats.database_bytes / stats.max_database_bytes) * 100
    : 0

  const exportAnimation = async (from: number, to: number) => {
    const map = mapRef.current
    if (!map || exportProgress !== undefined) return
    if (to <= from) {
      setApiError('Select a historical time range before exporting an animation.')
      return
    }
    const controller = new AbortController()
    exportAbortRef.current = controller
    setExportProgress(0)
    setApiError('')
    const bounds = map.getContainer().getBoundingClientRect()
    const center = map.getCenter()
    try {
      await exportTimelineAnimation({
        from,
        to,
        playbackSpeed,
        width: Math.max(320, Math.round(bounds.width)),
        height: Math.max(240, Math.round(bounds.height)),
        center: { lat: center.lat, lng: center.lng },
        zoom: map.getZoom(),
        tileUrl: mapThemes[mapTheme].url,
        labelTileUrl: mapTheme === 'monochrome'
          ? 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}'
          : mapTheme === 'midnight'
            ? mapLabelUrl
            : undefined,
        attribution: mapThemes[mapTheme].attribution,
        colorFor: (aircraft) => aircraftColor(aircraft, aircraftPalette),
        staleAfterMs: staleAfterSeconds * 1000,
        signal: controller.signal,
        onProgress: setExportProgress,
      })
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        setApiError(`Animation export failed: ${(error as Error).message}`)
      }
    } finally {
      exportAbortRef.current = undefined
      setExportProgress(undefined)
      setExportRange(undefined)
    }
  }

  useEffect(() => () => exportAbortRef.current?.abort(), [])

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">S</span>
          <div>
            <strong>Squawk</strong>
            <span>Live aircraft timeline</span>
          </div>
        </div>
        <div className="status">
          <span className={connected && feed?.healthy ? 'status-dot online' : 'status-dot'} />
          {!connected
            ? 'API disconnected'
            : feed?.healthy
              ? `${positioned.length} positioned · ${isLive ? 'Live feed' : 'Historical'}`
              : `${positioned.length} positioned · Feed unavailable`}
        </div>
        <button
          className="menu-button"
          onClick={() => {
            setShowRangePicker(false)
            setShowAppMenu((open) => !open)
          }}
          aria-label="Open application menu"
          aria-expanded={showAppMenu}
        >
          <span aria-hidden="true">⋮</span>
        </button>
      </header>

      <section className="workspace">
        <div className="map-panel">
          <MapContainer
            ref={mapRef}
            key={`${receiverLat}-${receiverLon}-${mapZoom}`}
            center={[receiverLat, receiverLon]}
            zoom={mapZoom}
            minZoom={3}
            maxZoom={18}
            scrollWheelZoom
            preferCanvas
            className={`map map-theme-${mapTheme}`}
          >
            <TileLayer
              key={mapTheme}
              attribution={mapThemes[mapTheme].attribution}
              url={mapThemes[mapTheme].url}
            />
            {(mapTheme === 'midnight' || mapTheme === 'monochrome') && (
              <TileLayer
                key={`${mapTheme}-labels`}
                attribution={mapThemes[mapTheme].attribution}
                url={mapTheme === 'midnight'
                  ? mapLabelUrl
                  : 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}'}
                pane="overlayPane"
                opacity={0.92}
                zIndex={250}
              />
            )}
            {showReceiverRange && (
              <Circle
                center={[receiverLat, receiverLon]}
                radius={maxRangeKm * 1000}
                pathOptions={{ color: '#38bdf8', fillOpacity: 0.03, weight: 1, dashArray: '6 6' }}
              />
            )}
            {coveragePositions.length >= 3 && (
              <Polygon
                positions={coveragePositions}
                pathOptions={{
                  color: signalColor(coverageAverageRssi, aircraftPalette),
                  fillColor: signalColor(coverageAverageRssi, aircraftPalette),
                  fillOpacity: 0.055,
                  opacity: 0.48,
                  weight: 1.5,
                  dashArray: '3 5',
                }}
              />
            )}
            <Marker
              position={[receiverLat, receiverLon]}
              zIndexOffset={-100}
              icon={divIcon({
                className: 'home-marker',
                html: '<span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 11.2 12 4l9 7.2v9.3a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg></span>',
                iconSize: [26, 26],
                iconAnchor: [13, 13],
              })}
              title="Receiver station (home)"
            >
              <Popup className="receiver-popup" minWidth={240}>
                <div className="receiver-popup-heading">
                  <span>HOME · 1090 MHz receiver</span>
                  <strong>{receiver?.feed.healthy ? 'Connected' : 'Feed unavailable'}</strong>
                </div>
                <div className="receiver-popup-grid">
                  <span>Maximum distance</span>
                  <strong>{number(receiver?.max_distance_km, 1)} km</strong>
                  <span>Messages received</span>
                  <strong>{receiver?.messages.toLocaleString() ?? '--'}</strong>
                  <span>Mean RSSI</span>
                  <strong>
                    {coverageAverageRssi === undefined
                      ? '--'
                      : `${coverageAverageRssi.toFixed(1)} dBFS`}
                  </strong>
                  <span>Tracked aircraft</span>
                  <strong>{receiver?.positioned_tracks ?? '--'} / {receiver?.tracks ?? '--'}</strong>
                  <span>Coordinates</span>
                  <strong>{receiverLat.toFixed(4)}, {receiverLon.toFixed(4)}</strong>
                  <span>Source</span>
                  <strong>{receiver?.host ?? 'Configured receiver'}:{receiver?.port ?? '--'}</strong>
                </div>
                <p>Maximum distance includes retained history. Other counters cover this run.</p>
              </Popup>
            </Marker>
            {positioned.map((item) => (
              <AircraftMarker
                key={item.hex}
                item={item}
                selected={selectedHex === item.hex}
                palette={aircraftPalette}
                showId={showAircraftIds}
                onSelect={selectAircraft}
              />
            ))}
            {selectedHex && selectedTrackSegments.map((track, index) => (
              <RawTrackPolyline
                key={`selected-track-${index}`}
                segment={track}
                pathOptions={{
                  color: signalColor(selected?.rssi, aircraftPalette),
                  weight: 3,
                  opacity: 0.9,
                  lineCap: 'round',
                  lineJoin: 'round',
                }}
              />
            ))}
            {selectedHex && trackBridges(selectedTrackSegments).map((bridge, index) => (
              <Polyline
                key={`selected-gap-${index}`}
                positions={bridge}
                smoothFactor={0}
                pathOptions={{
                  color: signalColor(selected?.rssi, aircraftPalette),
                  weight: 2,
                  opacity: 0.42,
                  dashArray: '3 7',
                  lineCap: 'round',
                  lineJoin: 'round',
                }}
              />
            ))}
            {showAllPaths && positioned
              .filter((item) => item.hex !== selectedHex)
              .flatMap((item) =>
                (visiblePaths[item.hex] ?? []).map((track, index) => (
                  <RawTrackPolyline
                    key={`track-${item.hex}-${index}`}
                    segment={track}
                    pathOptions={{
                      color: aircraftColor(item, aircraftPalette),
                      weight: 2.3,
                      opacity: 0.58,
                      lineCap: 'round',
                      lineJoin: 'round',
                    }}
                  />
                )),
              )}
            {showAllPaths && positioned
              .filter((item) => item.hex !== selectedHex)
              .flatMap((item) =>
                trackBridges(visiblePaths[item.hex] ?? []).map((bridge, index) => (
                  <Polyline
                    key={`track-gap-${item.hex}-${index}`}
                    positions={bridge}
                    smoothFactor={0}
                    pathOptions={{
                      color: aircraftColor(item, aircraftPalette),
                      weight: 1.8,
                      opacity: 0.34,
                      dashArray: '3 7',
                      lineCap: 'round',
                      lineJoin: 'round',
                    }}
                  />
                )),
              )}
          </MapContainer>

          <div className="map-actions" aria-label="Map controls">
            <button onClick={fitAircraft} disabled={positioned.length === 0}>Fit aircraft</button>
            <button onClick={() => mapRef.current?.setView([receiverLat, receiverLon], mapZoom)}>Home</button>
          </div>
          <div className="signal-legend" aria-label="Aircraft RSSI color legend">
            <span>Signal</span>
            {[-30, -24, -18, -10, -3].map((rssi) => (
              <i key={rssi} style={{ background: signalColor(rssi, aircraftPalette) }} />
            ))}
            <small>weak → strong</small>
          </div>

          <aside
            className={`aircraft-list ${showAppMenu ? 'panel-obscured' : ''}`}
            aria-label={`${isLive ? 'Currently detected' : 'Historical'} aircraft`}
          >
            <div className="aircraft-list-heading">
              <div>
                <span className="eyebrow">{isLive ? 'Live targets' : 'Targets at time'}</span>
                <strong>{detectedAircraft.length} detected</strong>
              </div>
            </div>
            <div className="aircraft-list-items">
              {detectedAircraft.map((item) => {
                const glyph = aircraftGlyph(item)
                const identifier = item.callsign?.trim() || item.hex
                const rotation = categoryHasHeading(item.category) ? item.heading ?? 0 : 0
                const selected = item.hex === selectedHex
                return (
                  <button
                    key={item.hex}
                    className={`aircraft-list-item ${selected ? 'selected' : ''}`}
                    onClick={() => targetAircraft(item)}
                    aria-pressed={selected}
                    aria-label={`Target ${identifier}${hasPosition(item) ? '' : ', no position available'}`}
                    title={hasPosition(item) ? `Target ${identifier}` : `${identifier} has no position`}
                  >
                    <span
                      className="aircraft-list-symbol"
                      style={{
                        '--marker-color': aircraftColor(item, aircraftPalette),
                        '--heading': `${rotation}deg`,
                      } as CSSProperties}
                      aria-hidden="true"
                    >
                      <svg
                        viewBox={glyph.viewBox}
                        dangerouslySetInnerHTML={{ __html: glyph.shape }}
                      />
                    </span>
                    <span className="aircraft-list-identity">
                      <strong>{identifier}</strong>
                      <small>{identifier === item.hex ? 'ICAO' : item.hex}</small>
                    </span>
                    <span className="aircraft-list-data">
                      <strong>{item.altitude === undefined ? '--' : `${number(item.altitude)} ft`}</strong>
                      <small>
                        {item.on_ground ? 'Ground' : hasPosition(item) ? 'Position' : 'No position'}
                        {' · '}
                        {item.rssi === undefined ? 'RSSI --' : `${item.rssi.toFixed(1)} dBFS`}
                      </small>
                    </span>
                  </button>
                )
              })}
              {detectedAircraft.length === 0 && (
                <div className="aircraft-list-empty">
                  <span aria-hidden="true">⌁</span>
                  <p>{historicalLoading ? 'Loading aircraft…' : 'No aircraft detected'}</p>
                </div>
              )}
            </div>
          </aside>

          {!isLive && (
            <div className="historical-banner" aria-live="polite">
              <span className="historical-banner-status">
                {historicalLoading ? 'Loading…' : `${positioned.length} aircraft`}
              </span>
              <span>at</span>
              <time dateTime={new Date(displayTime).toISOString()}>
                {formatISO8601(displayTime, selectedTimezone)}
              </time>
            </div>
          )}

          <div className="timeline-panel">
            <button
              className="timeline-date"
              onClick={openRangePicker}
              aria-expanded={showRangePicker}
            >
              <span className="eyebrow">
                {formatISO8601Date(timelineStart, selectedTimezone) === formatISO8601Date(timelineEnd, selectedTimezone)
                  ? formatISO8601Date(timelineEnd, selectedTimezone)
                  : `${formatISO8601Date(timelineStart, selectedTimezone)} — ${formatISO8601Date(timelineEnd, selectedTimezone)}`}
              </span>
              <strong>{formatISO8601Time(timelineStart, false, selectedTimezone)} — {formatISO8601Time(timelineEnd, false, selectedTimezone)}</strong>
              <span className="date-chevron" aria-hidden="true">⌄</span>
            </button>

            <div
              ref={timelineRulerRef}
              className={`timeline-ruler ${isLive ? 'at-live-edge' : ''} ${exportRange !== undefined ? 'selecting-export' : ''}`}
              role="slider"
              tabIndex={0}
              aria-label="Historical timeline. Drag to pan, scroll to zoom, or click to seek."
              aria-valuemin={timelineStart}
              aria-valuemax={timelineEnd}
              aria-valuenow={Math.min(timelineEnd, Math.max(timelineStart, timelineAt))}
              onPointerDown={handleTimelinePointerDown}
              onPointerMove={handleTimelinePointerMove}
              onPointerUp={handleTimelinePointerUp}
              onPointerCancel={(event) => {
                draggingExportHandleRef.current = undefined
                timelinePointersRef.current.delete(event.pointerId)
                timelineGestureRef.current = undefined
              }}
              onKeyDown={handleTimelineKeyDown}
            >
              <div className="timeline-ticks" aria-hidden="true">
                {timelineTicks.map((tick) => (
                  <span
                    key={tick}
                    style={{ left: `${((tick - timelineStart) / timelineWindow) * 100}%` }}
                  >
                    <i />
                    <small>{formatISO8601Time(tick, false, selectedTimezone)}</small>
                  </span>
                ))}
              </div>
              <div className="timeline-rail" aria-hidden="true" />
              {exportRange?.start !== undefined && (
                <div
                  className="timeline-export-range"
                  style={{
                    left: `${Math.min(100, Math.max(0, ((exportRange.start - timelineStart) / timelineWindow) * 100))}%`,
                    width: `${Math.min(100, Math.max(0, (
                      ((exportRange.end ?? exportRange.start) - exportRange.start) / timelineWindow
                    ) * 100))}%`,
                  }}
                >
                  <button
                    className="export-range-start"
                    data-export-handle="start"
                    aria-label={`Drag animation start, ${formatISO8601Time(exportRange.start, true, selectedTimezone)}`}
                  />
                  {exportRange.end !== undefined && (
                    <button
                      className="export-range-end"
                      data-export-handle="end"
                      aria-label={`Drag animation end, ${formatISO8601Time(exportRange.end, true, selectedTimezone)}`}
                    />
                  )}
                </div>
              )}
              <div
                className="timeline-playhead"
                style={{ left: `${TIMELINE_CURSOR_RATIO * 100}%` }}
                aria-hidden="true"
              >
                <span className="timeline-time-label">
                  {isLive ? 'LIVE' : formatISO8601Time(timelineAt, true, selectedTimezone)}
                </span>
              </div>
            </div>

            <div className="timeline-controls">
              <button className="transport-step" onClick={() => enterHistory(timelineAt - 60_000)} disabled={isLive} aria-label="Back one minute">‹</button>
              <button className="primary-control transport-play" onClick={togglePlayback} aria-label={isPlaying ? 'Pause playback' : 'Start playback'}>
                {isPlaying ? 'Ⅱ' : '▶'}
              </button>
              <button className="transport-step" onClick={() => enterHistory(timelineAt + 60_000)} disabled={isLive} aria-label="Forward one minute">›</button>
              <select
                value={playbackSpeed}
                onChange={(event) => setPlaybackSpeed(Number(event.target.value))}
                aria-label="Playback speed"
              >
                <option value={1}>1×</option>
                <option value={5}>5×</option>
                <option value={10}>10×</option>
                <option value={30}>30×</option>
                <option value={60}>60×</option>
              </select>
              <select
                className="timeline-range"
                value={selectedTimelineRange}
                onChange={(event) => setTimelineZoom(Number(event.target.value) * 60_000)}
                aria-label="Visible timeline range"
                title="Visible timeline range"
              >
                {TIMELINE_RANGE_MINUTES.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes < 60 ? `${minutes}m` : `${minutes / 60}h`} range
                  </option>
                ))}
              </select>
              <button className={isLive ? 'active-control' : ''} onClick={returnToLive}>Live</button>
              <button
                className={`export-control ${exportRange !== undefined ? 'selecting' : ''}`}
                onClick={() => {
                  if (exportProgress !== undefined) {
                    exportAbortRef.current?.abort()
                  } else if (exportRange === undefined) {
                    setIsPlaying(false)
                    setExportRange({})
                  } else if (exportRange.start !== undefined && exportRange.end !== undefined) {
                    void exportAnimation(exportRange.start, exportRange.end)
                  }
                }}
                title={exportProgress === undefined
                  ? exportRange?.end !== undefined
                    ? `Record selected range at ${playbackSpeed}× playback`
                    : 'Select an animation range on the timeline'
                  : 'Cancel animation export'}
              >
                {exportProgress !== undefined
                  ? `Cancel ${Math.round(exportProgress * 100)}%`
                  : exportRange === undefined
                    ? 'Export'
                    : exportRange.start === undefined
                      ? 'Select start'
                      : exportRange.end === undefined
                        ? 'Select end'
                        : 'Record range'}
              </button>
              {exportRange !== undefined && exportProgress === undefined && (
                <button
                  className="export-cancel"
                  onClick={() => setExportRange(undefined)}
                  aria-label="Cancel export range selection"
                  title="Cancel export range selection"
                >
                  ×
                </button>
              )}
            </div>
          </div>

          {exportRange !== undefined && exportProgress === undefined && (
            <div className="export-range-hint" role="status">
              <span className="eyebrow">Export animation</span>
              <strong>
                {exportRange.start === undefined
                  ? 'Click the timeline to choose the start'
                  : exportRange.end === undefined
                    ? `Start ${formatISO8601Time(exportRange.start, true, selectedTimezone)} · choose the end`
                    : `${formatISO8601Time(exportRange.start, true, selectedTimezone)} — ${formatISO8601Time(exportRange.end, true, selectedTimezone)}`}
              </strong>
              {exportRange.end !== undefined && <small>Click Record range to create the video.</small>}
            </div>
          )}

          {showRangePicker && (
            <section className="range-picker" aria-label="Timeline range">
              <div className="range-picker-heading">
                <div>
                  <span className="eyebrow">Timeline</span>
                  <h2>Jump to time</h2>
                </div>
                <button className="icon-button" onClick={() => setShowRangePicker(false)} aria-label="Close timeline range">×</button>
              </div>
              <label>
                <span>Date and time</span>
                <input
                  type="text"
                  value={rangeInputValue}
                  placeholder="2026-12-06 13:07:08 -05:00"
                  spellCheck={false}
                  aria-invalid={rangeInputError !== ''}
                  aria-describedby={rangeInputError ? 'range-input-error' : undefined}
                  onChange={(event) => {
                    setRangeInputValue(event.target.value)
                    setRangeInputError('')
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') jumpToTime(rangeInputValue)
                  }}
                />
              </label>
              {rangeInputError && (
                <p id="range-input-error" className="range-input-error" role="alert">
                  {rangeInputError}
                </p>
              )}
              <button onClick={() => jumpToTime(rangeInputValue)}>Jump to timestamp</button>
              <button className="range-done" onClick={() => returnToLive()}>Jump to live</button>
            </section>
          )}
        </div>

        <aside className={`${selected ? 'details open' : 'details'} ${showAppMenu ? 'panel-obscured' : ''}`}>
          {selected ? (
            <>
              <div className="detail-heading">
                <div>
                  <span className="eyebrow">{isLive ? 'Live aircraft' : 'Historical aircraft'}</span>
                  <h1>{selected.callsign?.trim() || selected.hex}</h1>
                </div>
                <button className="icon-button" onClick={() => setSelectedHex(undefined)} aria-label="Close details">
                  ×
                </button>
              </div>
              <div className="observation-time">
                <span>Observation:</span>
                <time dateTime={selected.seen_at}>
                  {selectedObservationTime !== undefined
                    ? formatISO8601(selectedObservationTime, selectedTimezone)
                    : 'Invalid timestamp'}
                </time>
              </div>
              {flightRoute?.found && flightRoute.route && (
                <section className="route-card" aria-label="Flight route">
                  <div className="route-airport route-origin">
                    <span>From</span>
                    <strong>{flightRoute.route.origin?.iata_code || flightRoute.route.origin?.icao_code || '—'}</strong>
                    <p>{flightRoute.route.origin?.municipality || flightRoute.route.origin?.name || 'Unknown origin'}</p>
                  </div>
                  <div className="route-track" aria-hidden="true">
                    <i />
                    <span>✈</span>
                    <i />
                  </div>
                  <div className="route-airport route-destination">
                    <span>To</span>
                    <strong>{flightRoute.route.destination?.iata_code || flightRoute.route.destination?.icao_code || '—'}</strong>
                    <p>{flightRoute.route.destination?.municipality || flightRoute.route.destination?.name || 'Unknown destination'}</p>
                  </div>
                  <div className="route-source">
                    {flightRoute.route.airline?.name || selectedCallsign}
                    <a href="https://www.adsbdb.com/" target="_blank" rel="noreferrer">
                      adsbdb{flightRoute.stale ? ' · cached' : ''}
                    </a>
                  </div>
                </section>
              )}
              {metadataLoading && (
                <div className="registry-card registry-loading" aria-label="Loading aircraft registry details">
                  <span className="registry-photo-placeholder" />
                  <span>
                    <i />
                    <i />
                    <i />
                  </span>
                </div>
              )}
              {aircraftMetadata?.found && aircraftMetadata.aircraft && (
                <section className="registry-card" aria-label="Aircraft registry">
                  {(aircraftMetadata.aircraft.url_photo_thumbnail || aircraftMetadata.aircraft.url_photo) && (
                    <img
                      src={aircraftMetadata.aircraft.url_photo_thumbnail || aircraftMetadata.aircraft.url_photo}
                      alt={`${aircraftMetadata.aircraft.registration || aircraftMetadata.aircraft.type || selected.hex} aircraft`}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={(event) => { event.currentTarget.style.display = 'none' }}
                    />
                  )}
                  <div className="registry-copy">
                    <span className="registry-label">
                      {aircraftMetadata.aircraft.registration || 'Registered aircraft'}
                    </span>
                    <strong>{aircraftMetadata.aircraft.type || aircraftMetadata.aircraft.icao_type || 'Aircraft on registry'}</strong>
                    {aircraftMetadata.aircraft.manufacturer && (
                      <p>{aircraftMetadata.aircraft.manufacturer}</p>
                    )}
                    {aircraftMetadata.aircraft.registered_owner && (
                      <p className="registry-owner">{aircraftMetadata.aircraft.registered_owner}</p>
                    )}
                    {aircraftMetadata.aircraft.registered_owner_country_name && (
                      <p>{aircraftMetadata.aircraft.registered_owner_country_name}</p>
                    )}
                    <a href="https://www.adsbdb.com/" target="_blank" rel="noreferrer">
                      adsbdb
                      {aircraftMetadata.stale ? ' · cached' : ''}
                    </a>
                  </div>
                </section>
              )}
              {aircraftMetadata && !aircraftMetadata.found && (
                <div className="registry-status">
                  No aircraft registry record for {selected.hex}
                  <a href="https://www.adsbdb.com/" target="_blank" rel="noreferrer">adsbdb</a>
                </div>
              )}
              {metadataUnavailable && (
                <div className="registry-status registry-unavailable">
                  Registry details are temporarily unavailable.
                  <a href="https://www.adsbdb.com/" target="_blank" rel="noreferrer">adsbdb</a>
                </div>
              )}
              <div className="detail-grid">
                <Metric label="ICAO" value={selected.hex} />
                <Metric label="Squawk" value={selected.squawk || 'Not broadcast'} />
                <Metric label="ADS-B category" value={categoryName(selected.category)} />
                <Metric label="Altitude" value={selected.altitude === undefined ? '--' : `${number(selected.altitude)} ft`} />
                <Metric label="Geometric altitude" value={selected.geometric_altitude === undefined ? 'Not broadcast' : `${number(selected.geometric_altitude)} ft`} />
                <Metric label="Ground speed" value={selected.speed === undefined ? '--' : `${number(selected.speed)} km/h`} />
                <Metric label="Heading" value={selected.heading === undefined ? '--' : `${number(selected.heading)}°`} />
                <Metric label="Vertical rate" value={selected.vertical_rate === undefined ? '--' : `${number(selected.vertical_rate)} ft/min`} />
                <Metric label="MCP/FCU altitude" value={selected.selected_altitude_mcp === undefined ? 'Not broadcast' : `${number(selected.selected_altitude_mcp)} ft`} />
                <Metric label="FMS altitude" value={selected.selected_altitude_fms === undefined ? 'Not broadcast' : `${number(selected.selected_altitude_fms)} ft`} />
                <Metric label="Selected heading" value={selected.selected_heading === undefined ? 'Not broadcast' : `${number(selected.selected_heading)}°`} />
                <Metric label="Altimeter QNH" value={selected.qnh_hpa === undefined ? 'Not broadcast' : `${number(selected.qnh_hpa, 1)} hPa`} />
                <Metric label="Position source" value={selected.position_source || '--'} />
                <Metric label="RSSI" value={selected.rssi === undefined ? 'Not available' : `${selected.rssi.toFixed(1)} dBFS · ${signalLabel(selected.rssi)}`} />
              </div>
              {(selected.nav_modes?.length || selected.emergency || selected.adsb_version !== undefined) && (
                <div className="metadata-note">
                  <strong>Transmitted automation</strong>
                  {selected.nav_modes?.length ? <p>Modes: {selected.nav_modes.join(', ')}</p> : null}
                  {selected.target_altitude_source ? <p>Target altitude source: {selected.target_altitude_source}</p> : null}
                  {selected.emergency ? <p>Emergency: {selected.emergency}</p> : null}
                  {selected.adsb_version !== undefined ? <p>ADS-B version: {selected.adsb_version}</p> : null}
                </div>
              )}
            </>
          ) : (
            <div className="empty-details">
              <span className="eyebrow">Aircraft detail</span>
              <p>Select a target on the map to inspect it.</p>
            </div>
          )}

        </aside>

        {showAppMenu && (
          <>
            <button
              className="panel-scrim"
              onClick={() => setShowAppMenu(false)}
              aria-label="Close application menu"
            />
            <aside className="app-menu" aria-label="Application menu">
            <div className="app-menu-heading">
              <div>
                <span className="eyebrow">Application</span>
                <h2>Settings</h2>
              </div>
              <button
                className="icon-button"
                onClick={() => setShowAppMenu(false)}
                aria-label="Close application menu"
              >
                ×
              </button>
            </div>
            <section className="menu-section">
              <h3>Date and time</h3>
              <label>
                Display timezone
                <select
                  value={displayTimezone}
                  onChange={(event) => {
                    const nextTimezone = event.target.value
                    setDisplayTimezone(nextTimezone)
                    setRangeInputValue(formatISO8601ForInput(
                      isLive ? timelineNow : timelineAt,
                      nextTimezone === LOCAL_TIMEZONE ? undefined : nextTimezone,
                    ))
                    setRangeInputError('')
                  }}
                >
                  <option value={LOCAL_TIMEZONE}>Local ({browserTimezone})</option>
                  {timezoneOptions.map((timezone) => (
                    <option key={timezone} value={timezone}>
                      {timezone.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </label>
            </section>
            <section className="menu-section">
              <h3>Map appearance</h3>
              <label>
                Basemap
                <select value={mapTheme} onChange={(event) => setMapTheme(event.target.value as MapTheme)}>
                  <option value="monochrome">Monochrome contrast</option>
                  <option value="midnight">Midnight</option>
                  <option value="standard">Standard color</option>
                </select>
              </label>
              <label>
                Aircraft palette
                <select
                  value={aircraftPalette}
                  onChange={(event) => setAircraftPalette(event.target.value as AircraftPalette)}
                >
                  <option value="radar">Radar</option>
                  <option value="aurora">Aurora</option>
                  <option value="signal">Signal</option>
                </select>
              </label>
              <label className="menu-toggle">
                <span>Show all flight paths</span>
                <input
                  type="checkbox"
                  checked={showAllPaths}
                  onChange={(event) => setShowAllPaths(event.target.checked)}
                />
              </label>
              <label className="menu-toggle">
                <span>Show aircraft IDs</span>
                <input
                  type="checkbox"
                  checked={showAircraftIds}
                  onChange={(event) => setShowAircraftIds(event.target.checked)}
                />
              </label>
              <label className="menu-toggle">
                <span>Show configured range</span>
                <input
                  type="checkbox"
                  checked={showReceiverRange}
                  onChange={(event) => setShowReceiverRange(event.target.checked)}
                />
              </label>
              <label className="menu-toggle">
                <span>Show observed coverage</span>
                <input
                  type="checkbox"
                  checked={showCoverage}
                  onChange={(event) => setShowCoverage(event.target.checked)}
                />
              </label>
            </section>
            <section className="menu-section">
              <h3>Storage</h3>
            <div className="capacity-hero">
              <span>Estimated retained history</span>
              <strong>
                {stats?.estimated_hours_at_size_limit
                  ? `${number(stats.estimated_hours_at_size_limit / 24, 1)} days`
                  : 'Measuring…'}
              </strong>
              <p>at the current observation rate</p>
            </div>
            <div className="capacity-track">
              <span style={{ width: `${Math.min(100, Math.max(0, usedPercent))}%` }} />
            </div>
            <div className="storage-stat">
              <span>Current use</span>
              <strong>{formatBytes(stats?.database_bytes ?? 0)}</strong>
            </div>
            <div className="storage-stat">
              <span>Storage cap</span>
              <strong>{formatBytes(stats?.max_database_bytes ?? 0)}</strong>
            </div>
            <div className="storage-stat">
              <span>Observed rate</span>
              <strong>{stats?.observations_per_hour ? `${number(stats.observations_per_hour)} observations/hour` : 'Measuring…'}</strong>
            </div>
            <div className="storage-stat">
              <span>Stored observations</span>
              <strong>{stats?.observations.toLocaleString() ?? '0'}</strong>
            </div>
            </section>
            </aside>
          </>
        )}

        {apiError && <div className="error-toast" role="status">{apiError}</div>}
      </section>
    </main>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className={`metric ${value === 'Not broadcast' ? 'metric-unavailable' : ''}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}
