import { describe, expect, it } from 'vitest'
import { buildCalendarModel, buildHeatmapModel, isoDate } from './charts.js'

describe('heatmap на декартовой сетке (ADR-196)', () => {
  const rows = [
    { month: '1.2026', region: 'Юг', amount: 10 },
    { month: '1.2026', region: 'Восток', amount: 20 },
    { month: '2.2026', region: 'Юг', amount: 5 },
    { month: '2.2026', region: 'Восток', amount: null }
  ]
  const model = buildHeatmapModel(rows, { xField: 'month', yField: 'region', valueField: 'amount' })

  it('оси в порядке появления, пустые значения пропускаются', () => {
    expect(model.xs).toEqual(['1.2026', '2.2026'])
    expect(model.ys).toEqual(['Юг', 'Восток'])
    expect(model.cells.length).toBe(3)
    expect(model.min).toBe(5)
    expect(model.max).toBe(20)
  })

  it('ячейка знает свои индексы и подписи', () => {
    const cell = model.cells.find((c) => c.xLabel === '2.2026' && c.yLabel === 'Юг')
    expect(cell.x).toBe(1)
    expect(cell.y).toBe(0)
    expect(cell.value).toBe(5)
  })

  it('нечисловое и пустое не ломают модель', () => {
    const m = buildHeatmapModel([{ month: '', region: 'Юг', amount: 1 }, { month: '1', region: 'Юг', amount: 'abc' }], {
      xField: 'month', yField: 'region', valueField: 'amount'
    })
    expect(m.cells).toEqual([])
    expect(m.min).toBe(0)
    expect(m.max).toBe(0)
  })
})

describe('calendar heatmap (ADR-196)', () => {
  const rows = [
    { day: '2026-01-02', amount: 10 },
    { day: '2026-01-01', amount: 5 },
    { day: '2026-02-10 00:00:00', amount: 7 },
    { day: '2026-02-10', amount: 3 },
    { day: '', amount: 99 }
  ]
  const model = buildCalendarModel(rows, { dateField: 'day', valueField: 'amount' })

  it('даты сортируются, timestamp обрезается до дня, суммы за день складываются', () => {
    expect(model.data).toEqual([
      ['2026-01-01', 5],
      ['2026-01-02', 10],
      ['2026-02-10', 10]
    ])
    expect(model.start).toBe('2026-01-01')
    expect(model.end).toBe('2026-02-10')
    expect(model.years).toEqual(['2026'])
  })

  it('isoDate понимает date и timestamp, но не мусор', () => {
    expect(isoDate('2026-03-01')).toBe('2026-03-01')
    expect(isoDate('2026-03-01 12:30:00')).toBe('2026-03-01')
    expect(isoDate('')).toBe('')
    expect(isoDate(null)).toBe('')
  })

  it('пустой набор не ломает календарь', () => {
    const m = buildCalendarModel([], { dateField: 'day', valueField: 'amount' })
    expect(m.data).toEqual([])
    expect(m.start).toBe('')
  })
})
