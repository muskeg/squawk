export const PORTRAIT_MAP_CONFIG = {
  center: [45.470556, -73.740833] as [number, number],
  zoom: 10.35,
  width: 1440,
  height: 2560,
  assetRoot: '/pixel-maps/montreal-portrait.png?v=2',
}

function worldPixel(latitude: number, longitude: number, zoom: number) {
  const scale = 256 * (2 ** zoom)
  const x = (longitude + 180) / 360 * scale
  const latitudeRadians = latitude * Math.PI / 180
  const y = (1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2 * scale
  return [x, y] as [number, number]
}

export function projectPortraitPosition(latitude: number, longitude: number) {
  const { center, zoom, width, height } = PORTRAIT_MAP_CONFIG
  const origin = worldPixel(center[0], center[1], zoom)
  const point = worldPixel(latitude, longitude, zoom)
  return [point[0] - origin[0] + width / 2, point[1] - origin[1] + height / 2] as [number, number]
}
