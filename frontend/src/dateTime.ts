const ISO_8601_WITH_ZONE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)? ?(?:Z|([+-])(\d{2}):(\d{2}))$/

export function parseISO8601(value: string): number | undefined {
  const match = ISO_8601_WITH_ZONE.exec(value)
  if (!match) return undefined

  const [, yearValue, monthValue, dayValue, hourValue, minuteValue, secondValue = '0',
    offsetSign, offsetHourValue = '0', offsetMinuteValue = '0'] = match
  const year = Number(yearValue)
  const month = Number(monthValue)
  const day = Number(dayValue)
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

  if (
    month < 1 || month > 12 ||
    day < 1 || day > daysInMonth[month - 1] ||
    Number(hourValue) > 23 ||
    Number(minuteValue) > 59 ||
    Number(secondValue) > 59 ||
    (offsetSign !== undefined && (
      Number(offsetHourValue) > 23 || Number(offsetMinuteValue) > 59
    ))
  ) {
    return undefined
  }

  const timestamp = Date.parse(
    value
      .replace(' ', 'T')
      .replace(/ ([+-]\d{2}:\d{2}|Z)$/, '$1'),
  )
  return Number.isFinite(timestamp) ? timestamp : undefined
}

function pad(value: number) {
  return String(value).padStart(2, '0')
}

function formatOffset(offsetMinutes: number) {
  if (offsetMinutes === 0) return 'Z'
  const sign = offsetMinutes < 0 ? '-' : '+'
  const absoluteMinutes = Math.abs(offsetMinutes)
  return `${sign}${pad(Math.floor(absoluteMinutes / 60))}:${pad(absoluteMinutes % 60)}`
}

function timezoneParts(timestamp: number, timeZone?: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(timestamp)).map(({ type, value }) => [type, value]),
  )
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  }
}

export function formatISO8601(
  timestamp: number | Date,
  timeZone?: string,
): string {
  const milliseconds = new Date(timestamp).getTime()
  const wholeSeconds = Math.floor(milliseconds / 1000) * 1000
  const parts = timezoneParts(wholeSeconds, timeZone)
  const localAsUTC = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  )
  const offsetMinutes = Math.round((localAsUTC - wholeSeconds) / 60_000)
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}` +
    ` ${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)} ` +
    formatOffset(offsetMinutes)
}

export function formatISO8601Date(timestamp: number | Date, timeZone?: string): string {
  return formatISO8601(timestamp, timeZone).slice(0, 10)
}

export function formatISO8601Time(
  timestamp: number | Date,
  includeSeconds = false,
  timeZone?: string,
): string {
  return formatISO8601(timestamp, timeZone).slice(11, includeSeconds ? 19 : 16)
}

export function formatISO8601ForInput(
  timestamp: number | Date,
  timeZone?: string,
): string {
  return formatISO8601(timestamp, timeZone)
}
