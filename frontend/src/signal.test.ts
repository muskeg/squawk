import { describe, expect, it } from 'vitest'

import { aircraftColor, signalColor, signalLabel } from './signal'

describe('signal colors', () => {
  it('maps every palette from weak to strong without changing at unknown values', () => {
    for (const palette of ['radar', 'aurora', 'signal'] as const) {
      expect(signalColor(-30, palette)).toBe(signalColor(-99, palette))
      expect(signalColor(-3, palette)).toBe(signalColor(5, palette))
      expect(signalColor(-30, palette)).not.toBe(signalColor(-3, palette))
      expect(signalColor(undefined, palette)).toBe('#94a3b8')
    }
  })

  it('uses the latest aircraft RSSI', () => {
    expect(aircraftColor({ hex: 'ABC123', on_ground: false, seen_at: '2026-01-01', rssi: -4 }, 'signal'))
      .toBe(signalColor(-4, 'signal'))
    expect(signalLabel(-10)).toBe('Strong')
  })
})
