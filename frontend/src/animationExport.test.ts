import { describe, expect, it } from 'vitest'

import { projectPoint } from './animationExport'

describe('projectPoint', () => {
  it('centers the selected map location', () => {
    const point = projectPoint(45.5, -73.56, 8, 800, 500, { lat: 45.5, lng: -73.56 })
    expect(point).toEqual({ x: 400, y: 250 })
  })

  it('moves eastward aircraft to the right of the viewport center', () => {
    const point = projectPoint(45.5, -73.4, 8, 800, 500, { lat: 45.5, lng: -73.56 })
    expect(point.x).toBeGreaterThan(400)
    expect(point.y).toBe(250)
  })
})
