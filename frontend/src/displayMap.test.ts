import { describe, expect, it } from 'vitest'

import { projectDisplayPosition } from './displayMap'

describe('display map projection', () => {
  it('places CYUL at the center of the portrait background', () => {
    expect(projectDisplayPosition('portrait', 45.470556, -73.740833)).toEqual([720, 1280])
  })

  it('centers the tiny map slightly west of downtown Montréal', () => {
    expect(projectDisplayPosition('tiny', 45.5017, -73.64)).toEqual([160, 120])
    expect(projectDisplayPosition('tiny', 45.5017, -73.5673)[0]).toBeCloseTo(186.469, 2)
  })

  it('projects east and north consistently with the Web Mercator background', () => {
    const [east, north] = projectDisplayPosition('portrait', 45.480556, -73.730833)
    expect(east).toBeCloseTo(729.281, 2)
    expect(north).toBeCloseTo(1266.764, 2)
  })
})
