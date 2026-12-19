import type { Aircraft, HistoryPoint } from './types'
import { aircraftGlyph } from './aircraftGlyph'
import { categoryHasHeading } from './aircraftShapes'
import { signalColor } from './signal'

const TILE_SIZE = 256
const MAX_OUTPUT_WIDTH = 1920
const MAX_TRACK_POINTS = 1500

type LatLng = { lat: number; lng: number }

export type AnimationExportOptions = {
  from: number
  to: number
  playbackSpeed: number
  width: number
  height: number
  center: LatLng
  zoom: number
  tileUrl: string
  labelTileUrl?: string
  attribution: string
  colorFor: (aircraft: Aircraft) => string
  staleAfterMs: number
  signal?: AbortSignal
  onProgress?: (progress: number) => void
}

type PositionedHistoryPoint = HistoryPoint & {
  latitude: number
  longitude: number
}

function worldPoint(latitude: number, longitude: number, zoom: number) {
  const worldSize = TILE_SIZE * 2 ** zoom
  const sinLatitude = Math.sin(Math.max(-85.0511, Math.min(85.0511, latitude)) * Math.PI / 180)
  return {
    x: ((longitude + 180) / 360) * worldSize,
    y: (0.5 - Math.log((1 + sinLatitude) / (1 - sinLatitude)) / (4 * Math.PI)) * worldSize,
  }
}

export function projectPoint(
  latitude: number,
  longitude: number,
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
  center: LatLng,
) {
  const point = worldPoint(latitude, longitude, zoom)
  const centerPoint = worldPoint(center.lat, center.lng, zoom)
  return {
    x: point.x - centerPoint.x + viewportWidth / 2,
    y: point.y - centerPoint.y + viewportHeight / 2,
  }
}

function trackTime(point: Aircraft) {
  const time = Date.parse(point.seen_at)
  return Number.isFinite(time) ? time : 0
}

function positionTime(point: Aircraft) {
  const time = Date.parse(point.position_seen_at ?? point.seen_at)
  return Number.isFinite(time) ? time : 0
}

function latestPoint(track: PositionedHistoryPoint[], at: number) {
  let low = 0
  let high = track.length - 1
  let result = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (trackTime(track[middle]) <= at) {
      result = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return result < 0 ? undefined : track[result]
}

function tileUrl(template: string, zoom: number, x: number, y: number) {
  const subdomain = ['a', 'b', 'c'][(x + y) % 3]
  return template
    .replace('{s}', subdomain)
    .replace('{z}', String(zoom))
    .replace('{x}', String(x))
    .replace('{y}', String(y))
}

function loadImage(url: string, signal?: AbortSignal) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.referrerPolicy = 'no-referrer'
    const abort = () => {
      image.src = ''
      reject(new DOMException('Animation export cancelled', 'AbortError'))
    }
    image.onload = () => {
      signal?.removeEventListener('abort', abort)
      resolve(image)
    }
    image.onerror = () => {
      signal?.removeEventListener('abort', abort)
      reject(new Error(`Unable to load map tile: ${url}`))
    }
    signal?.addEventListener('abort', abort, { once: true })
    image.src = url
  })
}

async function drawTileLayer(
  context: CanvasRenderingContext2D,
  options: AnimationExportOptions,
  template: string,
  outputScale: number,
) {
  const { center, zoom, width, height, signal } = options
  const centerPixel = worldPoint(center.lat, center.lng, zoom)
  const originX = centerPixel.x - width / 2
  const originY = centerPixel.y - height / 2
  const minX = Math.floor(originX / TILE_SIZE)
  const maxX = Math.floor((originX + width) / TILE_SIZE)
  const minY = Math.max(0, Math.floor(originY / TILE_SIZE))
  const maxY = Math.min(2 ** zoom - 1, Math.floor((originY + height) / TILE_SIZE))
  const requests: Promise<void>[] = []
  let loaded = 0

  for (let tileY = minY; tileY <= maxY; tileY += 1) {
    for (let tileX = minX; tileX <= maxX; tileX += 1) {
      const wrappedX = ((tileX % 2 ** zoom) + 2 ** zoom) % 2 ** zoom
      requests.push(loadImage(tileUrl(template, zoom, wrappedX, tileY), signal).then((image) => {
        context.drawImage(
          image,
          (tileX * TILE_SIZE - originX) * outputScale,
          (tileY * TILE_SIZE - originY) * outputScale,
          TILE_SIZE * outputScale,
          TILE_SIZE * outputScale,
        )
        loaded += 1
      }))
    }
  }

  const results = await Promise.allSettled(requests)
  if (signal?.aborted) throw new DOMException('Animation export cancelled', 'AbortError')
  if (loaded === 0) {
    const reason = results.find((result) => result.status === 'rejected')
    throw reason?.status === 'rejected' ? reason.reason : new Error('No basemap tiles loaded')
  }
}

async function fetchTracks(options: AnimationExportOptions) {
  const response = await fetch(
    `/api/tracks?all=true&from=${encodeURIComponent(new Date(options.from).toISOString())}` +
    `&to=${encodeURIComponent(new Date(options.to).toISOString())}&limit=10000`,
    { signal: options.signal },
  )
  if (!response.ok) throw new Error(`Track preload failed: ${response.status} ${response.statusText}`)
  const payload = await response.json() as { tracks?: Record<string, HistoryPoint[]> }
  return Object.entries(payload.tracks ?? {}).map(([hex, points]) => {
    const positioned = points.filter(
      (point): point is PositionedHistoryPoint =>
        typeof point.latitude === 'number' && typeof point.longitude === 'number',
    ).sort((left, right) => trackTime(left) - trackTime(right))
    const stride = Math.max(1, Math.ceil(positioned.length / MAX_TRACK_POINTS))
    return {
      hex,
      points: positioned.filter((_, index) =>
        index % stride === 0 || index === positioned.length - 1,
      ),
    }
  }).filter((track) => track.points.length > 0)
}

function drawAircraft(
  context: CanvasRenderingContext2D,
  point: PositionedHistoryPoint,
  options: AnimationExportOptions,
  glyphs: Map<string, HTMLImageElement>,
) {
  const position = projectPoint(
    point.latitude,
    point.longitude,
    options.zoom,
    options.width,
    options.height,
    options.center,
  )
  if (
    position.x < -80 || position.x > options.width + 80 ||
    position.y < -80 || position.y > options.height + 80
  ) return

  const glyph = glyphs.get(`${point.category ?? 'unknown'}:${options.colorFor(point)}`)
  context.save()
  context.translate(position.x, position.y)
  if (categoryHasHeading(point.category)) context.rotate((point.heading ?? 0) * Math.PI / 180)
  if (glyph) context.drawImage(glyph, -16, -16, 32, 32)
  context.restore()

  context.beginPath()
  context.arc(position.x + 11, position.y + 11, 3.5, 0, Math.PI * 2)
  context.fillStyle = signalColor(point.rssi)
  context.fill()
  context.strokeStyle = '#10150d'
  context.lineWidth = 1.5
  context.stroke()

  const callsign = point.callsign?.trim() || point.hex
  const altitude = point.altitude === undefined ? 'ALT --' : `${Math.round(point.altitude).toLocaleString()} ft`
  context.font = '600 11px "DM Mono", monospace'
  const boxWidth = Math.ceil(Math.max(context.measureText(callsign).width, context.measureText(altitude).width)) + 12
  const labelX = Math.max(6, Math.min(options.width - boxWidth - 6, position.x + 15))
  const labelY = Math.max(20, Math.min(options.height - 37, position.y - 14))
  context.fillStyle = 'rgba(10, 14, 9, .88)'
  context.fillRect(labelX, labelY, boxWidth, 34)
  context.strokeStyle = 'rgba(235, 241, 228, .22)'
  context.strokeRect(labelX + 0.5, labelY + 0.5, boxWidth - 1, 33)
  context.fillStyle = '#f3f7ed'
  context.fillText(callsign, labelX + 6, labelY + 13)
  context.fillStyle = '#d4f06f'
  context.font = '500 9px "DM Mono", monospace'
  context.fillText(altitude, labelX + 6, labelY + 27)
}

function drawFrame(
  context: CanvasRenderingContext2D,
  basemap: HTMLCanvasElement,
  tracks: Awaited<ReturnType<typeof fetchTracks>>,
  at: number,
  options: AnimationExportOptions,
  glyphs: Map<string, HTMLImageElement>,
) {
  context.clearRect(0, 0, options.width, options.height)
  context.drawImage(basemap, 0, 0, options.width, options.height)

  for (const track of tracks) {
    const visibleCount = track.points.findIndex((point) => trackTime(point) > at)
    const end = visibleCount < 0 ? track.points.length : visibleCount
    if (end < 2) continue
    let previousPosition: { x: number; y: number } | undefined
    for (let index = 0; index < end; index += 1) {
      const point = track.points[index]
      const previous = track.points[index - 1]
      if (previous && positionTime(point) - positionTime(previous) > 10 * 60_000) previousPosition = undefined
      const position = projectPoint(point.latitude, point.longitude, options.zoom, options.width, options.height, options.center)
      if (previousPosition) {
        const age = Math.max(0, at - positionTime(point))
        const opacity = Math.max(0, 0.68 * (1 - age / (10 * 60_000)))
        if (opacity > 0) {
          context.save()
          context.strokeStyle = options.colorFor(point)
          context.globalAlpha = opacity
          context.lineWidth = 2.5
          context.lineCap = 'round'
          context.beginPath()
          context.moveTo(previousPosition.x, previousPosition.y)
          context.lineTo(position.x, position.y)
          context.stroke()
          context.restore()
        }
      }
      previousPosition = position
    }
  }

  for (const track of tracks) {
    const point = latestPoint(track.points, at)
    if (point && at - positionTime(point) <= options.staleAfterMs) {
      drawAircraft(context, point, options, glyphs)
    }
  }

  const title = 'SQUAWK'
  const time = new Date(at).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
  const speed = `${options.playbackSpeed}×`
  context.font = '500 9px "DM Mono", monospace'
  const badgeWidth = Math.max(226, 36 + Math.ceil(context.measureText(time).width) + 52)
  context.fillStyle = 'rgba(10, 14, 9, .86)'
  context.fillRect(14, 14, badgeWidth, 52)
  context.fillStyle = '#d4f06f'
  context.font = '700 10px "DM Mono", monospace'
  context.fillText(title, 24, 34)
  context.fillStyle = '#f3f7ed'
  context.font = '500 11px "DM Mono", monospace'
  context.fillText(time, 24, 51)
  context.fillStyle = '#b4bcae'
  context.font = '500 9px "DM Mono", monospace'
  context.textAlign = 'right'
  context.fillText(speed, badgeWidth + 6, 34)
  context.textAlign = 'left'

  context.textAlign = 'right'
  context.fillStyle = 'rgba(10, 14, 9, .72)'
  context.fillRect(options.width - 330, options.height - 23, 330, 23)
  context.fillStyle = '#c5ccbf'
  context.font = '9px sans-serif'
  context.fillText(options.attribution.replace(/&copy;|&mdash;|<[^>]*>/g, ''), options.width - 7, options.height - 8)
  context.textAlign = 'left'
}

function preferredMimeType() {
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ]
  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate))
}

export async function exportTimelineAnimation(options: AnimationExportOptions) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
    throw new Error('Animation export is not supported in this browser. Try a recent Chrome, Edge, or Firefox.')
  }
  options.signal?.throwIfAborted()
  options.onProgress?.(0)
  const outputScale = Math.min(1, MAX_OUTPUT_WIDTH / options.width)
  const outputWidth = Math.max(2, Math.round(options.width * outputScale))
  const outputHeight = Math.max(2, Math.round(options.height * outputScale))
  const canvas = document.createElement('canvas')
  canvas.width = outputWidth
  canvas.height = outputHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Unable to create the animation canvas')
  context.scale(outputScale, outputScale)

  const basemap = document.createElement('canvas')
  basemap.width = outputWidth
  basemap.height = outputHeight
  const baseContext = basemap.getContext('2d')
  if (!baseContext) throw new Error('Unable to create the basemap canvas')
  await drawTileLayer(baseContext, options, options.tileUrl, outputScale)
  if (options.labelTileUrl) {
    await drawTileLayer(baseContext, options, options.labelTileUrl, outputScale)
  }
  options.onProgress?.(0.1)
  const tracks = await fetchTracks(options)
  if (tracks.length === 0) throw new Error('No flight paths were recorded in the selected time range.')
  await document.fonts.ready
  const glyphs = new Map<string, HTMLImageElement>()
  const glyphPoints = new Map<string, PositionedHistoryPoint>()
  for (const track of tracks) {
    for (const point of track.points) {
      glyphPoints.set(`${point.category ?? 'unknown'}:${options.colorFor(point)}`, point)
    }
  }
  await Promise.all([...glyphPoints].map(([key, point]) => {
    const color = options.colorFor(point)
    const shape = aircraftGlyph(point)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${shape.viewBox}"><g fill="${color}" stroke="#10150d" stroke-width=".8">${shape.shape}</g></svg>`
    const image = new Image()
    return new Promise<void>((resolve, reject) => {
      image.onload = () => {
        glyphs.set(key, image)
        resolve()
      }
      image.onerror = () => reject(new Error('Unable to render aircraft icon for animation'))
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    })
  }))
  options.onProgress?.(0.18)

  const mimeType = preferredMimeType()
  if (!mimeType) throw new Error('This browser cannot encode a supported video format.')
  const stream = canvas.captureStream(30)
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 })
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data)
  }
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve()
    recorder.onerror = () => reject(new Error('The browser failed while encoding the animation.'))
  })

  const duration = options.to - options.from
  const wallDuration = Math.max(250, duration / options.playbackSpeed)
  const startedAt = performance.now()
  recorder.start(250)
  await new Promise<void>((resolve, reject) => {
    const render = (now: number) => {
      if (options.signal?.aborted) {
        recorder.stop()
        reject(new DOMException('Animation export cancelled', 'AbortError'))
        return
      }
      const elapsed = Math.min(1, (now - startedAt) / wallDuration)
      drawFrame(context, basemap, tracks, options.from + duration * elapsed, options, glyphs)
      options.onProgress?.(0.18 + elapsed * 0.82)
      if (elapsed >= 1) {
        recorder.stop()
        resolve()
        return
      }
      requestAnimationFrame(render)
    }
    requestAnimationFrame(render)
  }).catch((error) => {
    stream.getTracks().forEach((track) => track.stop())
    throw error
  })
  await stopped
  stream.getTracks().forEach((track) => track.stop())
  const blob = new Blob(chunks, { type: mimeType })
  const extension = mimeType.includes('mp4') ? 'mp4' : 'webm'
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  const timestamp = new Date(options.from).toISOString().replace(/[:.]/g, '-')
  anchor.href = url
  anchor.download = `squawk-${timestamp}.${extension}`
  anchor.click()
  URL.revokeObjectURL(url)
  options.onProgress?.(1)
}
