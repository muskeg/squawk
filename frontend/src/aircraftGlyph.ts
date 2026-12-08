import type { Aircraft } from './types'
import { categoryAircraftShape } from './aircraftShapes'

type AircraftKind = 'airplane' | 'rotorcraft' | 'glider' | 'balloon' | 'drone' | 'ground' | 'obstacle'

function categoryKind(category?: number): AircraftKind {
  if (category === 39) return 'rotorcraft'
  if (category === 25) return 'glider'
  if (category === 26) return 'balloon'
  if (category === 27 || category === 29) return 'drone'
  if (category === 17 || category === 18) return 'ground'
  if (category !== undefined && category >= 19 && category <= 21) return 'obstacle'
  return 'airplane'
}

const aircraftPaths: Record<AircraftKind, string> = {
  airplane: '<path d="M12 1.8 14.7 9 22 13.2v2l-7.3-1.8L14 21h-1.5l-1-7.6-7 1.8v-2L11.3 9z"/>',
  rotorcraft: '<path d="M10.5 6.5h8v4h-4l-1 2.5h5v2h-6.2l-1.8-2.1H7v-2h3.1zM7 4h14v1.5H7zM18.7 15l3.3-2v4l-3.3 1zM12 3v4.5h1.5V3z"/>',
  glider: '<path d="m12 3 1.3 8.5L23 13l-10 1.4L11.5 21h-1L10 14.5 1 13l9.1-1.5z"/>',
  balloon: '<path d="M12 2c5 0 7 3.7 7 7.5 0 4.8-4 8.2-5.3 9.5h-3.4C9 17.7 5 14.3 5 9.5 5 5.7 7 2 12 2zm-1.4 17h2.8l.6 3h-4z"/>',
  drone: '<circle cx="7" cy="7" r="3.5"/><circle cx="17" cy="7" r="3.5"/><circle cx="7" cy="17" r="3.5"/><circle cx="17" cy="17" r="3.5"/><path d="M8.5 8.5h7v7h-7z"/>',
  ground: '<path d="M4 13h16l-2-6h-4l-1-3h-2l-1 3H6zm0 2h16v3H4z"/><circle cx="7" cy="19" r="2"/><circle cx="17" cy="19" r="2"/>',
  obstacle: '<path d="m12 3 5 18H7zM8 15h8M9.5 10h5M12 3v18"/>',
}

export function aircraftGlyph(item: Aircraft) {
  const kind = categoryKind(item.category)
  const usesCategoryShape = item.category === undefined ||
    (item.category >= 32 && item.category <= 39) ||
    [25, 26, 28, 30].includes(item.category)
  return {
    viewBox: usesCategoryShape ? '-13.5 -11 27 22' : '0 0 24 24',
    shape: usesCategoryShape ? categoryAircraftShape(item.category) : aircraftPaths[kind],
  }
}
