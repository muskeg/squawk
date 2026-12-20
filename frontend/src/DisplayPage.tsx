import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

import { projectDisplayPosition, STATIC_MAP_CONFIG, type DisplayMode } from './displayMap'
import { fetchJSON, hasPosition } from './format'
import type { Aircraft } from './types'

type DisplayPageProps = {
  mode: DisplayMode
}

function StaticPixelMap({ mode, children }: DisplayPageProps & { children: ReactNode }) {
  const config = STATIC_MAP_CONFIG[mode]
  return (
    <div
      className={`static-map static-map-${mode}`}
      style={{ width: config.width, height: config.height }}
    >
      <img
        className="pixel-map-image"
        src={config.assetRoot}
        alt=""
        draggable={false}
      />
      {children}
    </div>
  )
}

export function DisplayPage({ mode }: DisplayPageProps) {
  const [aircraft, setAircraft] = useState<Aircraft[]>([])

  useEffect(() => {
    let disposed = false

    const refresh = async () => {
      try {
        const payload = await fetchJSON<{ aircraft?: Aircraft[] }>('/api/aircraft')
        if (!disposed) setAircraft(payload.aircraft ?? [])
      } catch {
        if (!disposed) setAircraft([])
      }
    }

    void refresh()
    const refreshInterval = window.setInterval(refresh, 5000)
    const events = new EventSource('/api/events')
    events.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as { aircraft?: Aircraft[] }
        if (!disposed) setAircraft(payload.aircraft ?? [])
      } catch {
        // Ignore malformed stream updates.
      }
    }

    return () => {
      disposed = true
      window.clearInterval(refreshInterval)
      events.close()
    }
  }, [])

  const positioned = useMemo(() => aircraft.filter(hasPosition), [aircraft])
  const config = STATIC_MAP_CONFIG[mode]
  const project = (latitude: number, longitude: number) => {
    return projectDisplayPosition(mode, latitude, longitude)
  }
  const markerMargin = mode === 'portrait' ? 24 : 20

  return (
    <main className="display-shell" aria-label={mode === 'tiny' ? 'Montreal tiny aircraft display' : 'Portrait aircraft display'}>
      <div className={`display-map display-map-${mode}`}>
        <StaticPixelMap mode={mode}>
          {positioned.map((item) => {
            const [x, y] = project(item.latitude, item.longitude)
            if (x < -markerMargin || x > config.width + markerMargin || y < -markerMargin || y > config.height + markerMargin) return null
            return (
              <span
                key={item.hex}
                className="pixel-aircraft-marker"
                style={{
                  left: x,
                  top: y,
                }}
                aria-hidden="true"
              >
                <svg
                  viewBox="-2 -2 20 20"
                  shapeRendering="crispEdges"
                  style={{ transform: `rotate(${item.heading ?? 0}deg)` }}
                >
                  <path d="M7 0h2v5h1v1l4 2v2L9 9v3l3 1v2l-3-1v2H7v-2l-3 1v-2l3-1V9l-5 1V8l4-2V5h1z" />
                </svg>
              </span>
            )
          })}
        </StaticPixelMap>
        <a className="display-attribution" href="https://www.openstreetmap.org/copyright">
          © OpenStreetMap contributors
        </a>
      </div>
    </main>
  )
}
