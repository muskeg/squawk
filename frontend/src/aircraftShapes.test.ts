import { describe, expect, it } from 'vitest'

import {
  categoryAircraftShape,
  categoryHasHeading,
  normalizeAdsbCategory,
} from './aircraftShapes'

describe('aircraft shapes', () => {
  it('normalizes numeric ADS-B emitter categories to shape codes', () => {
    expect(normalizeAdsbCategory(33)).toBe('A1')
    expect(normalizeAdsbCategory(35)).toBe('A3')
    expect(normalizeAdsbCategory(39)).toBe('A7')
    expect(normalizeAdsbCategory(25)).toBe('B1')
    expect(normalizeAdsbCategory(30)).toBe('B6')
  })

  it('falls back to the generic directional chevron', () => {
    expect(normalizeAdsbCategory(undefined)).toBe('A0')
    expect(normalizeAdsbCategory(17)).toBe('A0')
    expect(categoryAircraftShape(undefined)).toContain('vector-effect="non-scaling-stroke"')
  })

  it('renders a distinct extracted silhouette for every supported category', () => {
    const categories = [32, 33, 34, 35, 36, 37, 38, 39, 25, 26, 28, 30]

    expect(new Set(categories.map((category) => categoryAircraftShape(category))).size).toBe(
      categories.length,
    )
  })

  it('rotates directional aircraft shapes but not ground vehicles or obstacles', () => {
    expect(categoryHasHeading(35)).toBe(true)
    expect(categoryHasHeading(39)).toBe(true)
    expect(categoryHasHeading(25)).toBe(true)
    expect(categoryHasHeading(17)).toBe(false)
    expect(categoryHasHeading(19)).toBe(false)
  })
})
