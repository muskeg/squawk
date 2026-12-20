export type DisplayMode = 'tiny' | 'portrait'

type StaticMapConfig = {
  center: [number, number]
  zoom: number
  width: number
  height: number
  assetRoot: string
}

export const STATIC_MAP_CONFIG: Record<DisplayMode, StaticMapConfig> = {
  tiny: {
    center: [45.5017, -73.64],
    zoom: 9,
    width: 320,
    height: 240,
    assetRoot: '/pixel-maps/montreal-tiny.png',
  },
  portrait: {
    center: [45.470556, -73.740833],
    zoom: 10.35,
    width: 1440,
    height: 2560,
    assetRoot: '/pixel-maps/montreal-portrait.png?v=2',
  },
}

function worldPixel(latitude: number, longitude: number, zoom: number) {
  const scale = 256 * (2 ** zoom)
  const x = (longitude + 180) / 360 * scale
  const latitudeRadians = latitude * Math.PI / 180
  const y = (1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2 * scale
  return [x, y] as [number, number]
}

export function projectDisplayPosition(mode: DisplayMode, latitude: number, longitude: number) {
  const { center, zoom, width, height } = STATIC_MAP_CONFIG[mode]
  const origin = worldPixel(center[0], center[1], zoom)
  const point = worldPixel(latitude, longitude, zoom)
  return [point[0] - origin[0] + width / 2, point[1] - origin[1] + height / 2] as [number, number]
}
