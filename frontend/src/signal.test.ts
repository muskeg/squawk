import { describe, expect, it } from 'vitest'

import { aircraftColor, signalColor, signalLabel } from './signal'

describe('signal colors', () => {
  it('maps weak to strong signal without changing outside the range', () => {
    expect(signalColor(-30)).toBe(signalColor(-99))
    expect(signalColor(-3)).toBe(signalColor(5))
    expect(signalColor(-30)).not.toBe(signalColor(-3))
    expect(signalColor(undefined)).toBe('#94a3b8')
  })

  it('keeps aircraft identity colors stable as RSSI changes', () => {
    const weak = aircraftColor(
      { hex: 'ABC123', on_ground: false, seen_at: '2026-01-01', rssi: -30 },
      'radar',
    )
    const strong = aircraftColor(
      { hex: 'abc123', on_ground: false, seen_at: '2026-01-02', rssi: -3 },
      'radar',
    )
    expect(weak).toBe(strong)
    expect(aircraftColor(
      { hex: 'DEF456', on_ground: false, seen_at: '2026-01-01', rssi: -30 },
      'radar',
    )).not.toBe(weak)
    expect(signalLabel(-10)).toBe('Strong')
  })
})
