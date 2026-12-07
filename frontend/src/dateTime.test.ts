import { describe, expect, it } from 'vitest'

import {
  formatISO8601,
  formatISO8601Date,
  formatISO8601ForInput,
  formatISO8601Time,
  parseISO8601,
} from './dateTime'

describe('ISO 8601 date formatting', () => {
  it('formats dates in a requested local offset', () => {
    const timestamp = Date.parse('2026-12-06T18:07:08.009Z')

    expect(formatISO8601(timestamp, 'America/Toronto'))
      .toBe('2026-12-06 13:07:08 -05:00')
    expect(formatISO8601Date(timestamp, 'America/Toronto')).toBe('2026-12-06')
    expect(formatISO8601Time(timestamp, false, 'America/Toronto')).toBe('13:07')
    expect(formatISO8601Time(timestamp, true, 'America/Toronto')).toBe('13:07:08')
    expect(formatISO8601ForInput(timestamp, 'America/Toronto'))
      .toBe('2026-12-06 13:07:08 -05:00')
  })

  it('uses UTC suffix for a zero offset', () => {
    expect(formatISO8601(Date.parse('2026-12-06T18:07:08Z'), 'UTC'))
      .toBe('2026-12-06 18:07:08 Z')
    expect(parseISO8601('2026-12-06 18:07:08 Z'))
      .toBe(Date.parse('2026-12-06T18:07:08Z'))
  })

  it('applies daylight-saving offsets for each timestamp', () => {
    expect(formatISO8601(Date.parse('2026-07-06T18:07:08Z'), 'America/Toronto'))
      .toBe('2026-07-06 14:07:08 -04:00')
  })

  it('normalizes timestamps with offsets to UTC', () => {
    const timestamp = parseISO8601('2026-12-06T13:07:08-05:00')

    expect(timestamp).toBe(Date.parse('2026-12-06T18:07:08Z'))
    expect(parseISO8601('2026-12-06 13:07:08 -05:00')).toBe(timestamp)
  })

  it('rejects localized and timezone-less date strings', () => {
    expect(parseISO8601('12/06/2026 1:07 PM')).toBeUndefined()
    expect(parseISO8601('2026-12-06T13:07:08')).toBeUndefined()
    expect(parseISO8601('2026-02-30T13:07:08Z')).toBeUndefined()
    expect(parseISO8601('2026-12-06T24:07:08Z')).toBeUndefined()
    expect(parseISO8601('invalid')).toBeUndefined()
  })
})
