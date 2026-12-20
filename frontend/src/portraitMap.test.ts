import { describe, expect, it } from 'vitest'

import { projectPortraitPosition } from './portraitMap'

describe('portrait map projection', () => {
  it('places CYUL at the center of the portrait background', () => {
    expect(projectPortraitPosition(45.470556, -73.740833)).toEqual([720, 1280])
  })

  it('projects east and north consistently with the Web Mercator background', () => {
    const [east, north] = projectPortraitPosition(45.480556, -73.730833)
    expect(east).toBeCloseTo(729.281, 2)
    expect(north).toBeCloseTo(1266.764, 2)
  })
})
