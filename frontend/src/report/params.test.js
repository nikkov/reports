import { describe, expect, it } from 'vitest'
import { localToUtcValue, requestParams } from './params.js'

const pad = (n) => String(n).padStart(2, '0')
const utcText = (d) =>
  `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes()
  )}:${pad(d.getUTCSeconds())}`

describe('localToUtcValue (ADR-219)', () => {
  it('datetime-local переводится в UTC', () => {
    const local = new Date(2026, 11, 10, 7, 30, 0)
    expect(localToUtcValue({ type: 'datetime', localToUtc: true }, '2026-12-10T07:30')).toBe(utcText(local))
  })

  it('date переводится от локальной полуночи', () => {
    const local = new Date(2026, 11, 10, 0, 0, 0)
    expect(localToUtcValue({ type: 'date', localToUtc: true }, '2026-12-10')).toBe(
      `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`
    )
  })

  it('без флага и для не-датовых параметров значение не меняется', () => {
    expect(localToUtcValue({ type: 'datetime' }, '2026-12-10T07:30')).toBe('2026-12-10T07:30')
    expect(localToUtcValue({ type: 'text', localToUtc: true }, '2026-12-10')).toBe('2026-12-10')
  })

  it('значение с явной зоной тоже приводится к UTC', () => {
    expect(localToUtcValue({ type: 'datetime', localToUtc: true }, '2026-12-10T07:30:00Z')).toBe(
      '2026-12-10T07:30:00'
    )
  })

  it('requestParams конвертирует только помеченные параметры', () => {
    const params = [
      { name: 'at', type: 'datetime', localToUtc: true },
      { name: 'plain', type: 'datetime' }
    ]
    const out = requestParams(params, { at: '2026-12-10T07:30', plain: '2026-12-10T07:30' })
    expect(out.at).not.toBe('2026-12-10T07:30')
    expect(out.plain).toBe('2026-12-10T07:30')
  })
})
