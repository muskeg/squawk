import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

import { PORTRAIT_MAP_CONFIG, projectPortraitPosition } from './portraitMap'
import { fetchJSON, hasPosition } from './format'
import type { Aircraft } from './types'

function StaticPortraitMap({ children }: { children: ReactNode }) {
  return (
    <div
      className="static-map static-map-portrait"
      style={{ width: PORTRAIT_MAP_CONFIG.width, height: PORTRAIT_MAP_CONFIG.height }}
    >
      <img
        className="pixel-map-image"
        src={PORTRAIT_MAP_CONFIG.assetRoot}
        alt=""
        draggable={false}
      />
      {children}
    </div>
  )
}

export function PortraitPage() {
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

  return (
    <main className="display-shell" aria-label="Portrait aircraft display">
      <div className="display-map display-map-portrait">
        <StaticPortraitMap>
          {positioned.map((item) => {
            const [x, y] = projectPortraitPosition(item.latitude, item.longitude)
            if (x < -24 || x > PORTRAIT_MAP_CONFIG.width + 24 || y < -24 || y > PORTRAIT_MAP_CONFIG.height + 24) return null
            return (
              <span
                key={item.hex}
                className="pixel-aircraft-marker"
                style={{ left: x, top: y }}
                aria-hidden="true"
              >
                <svg
                  viewBox="-2 -2 20 20"
                  shapeRendering="geometricPrecision"
                  style={{ transform: `rotate(${item.heading ?? 0}deg)` }}
                >
                  <path d="M7 0h2v5h1v1l4 2v2L9 9v3l3 1v2l-3-1v2H7v-2l-3 1v-2l3-1V9l-5 1V8l4-2V5h1z" />
                </svg>
              </span>
            )
          })}
        </StaticPortraitMap>
      </div>
    </main>
  )
}
