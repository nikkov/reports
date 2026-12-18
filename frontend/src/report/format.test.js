import { describe, expect, it } from 'vitest'
import { columnFormat, formatBool, formatCell, normalizeFormat, emptyOverrideText } from './format.js'

const NBSP = '\u00a0'

describe('formatCell: UTC → локальное время (ADR-218)', () => {
  const pad = (n) => String(n).padStart(2, '0')
  const local = (value) => {
    const d = new Date(value)
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  it('с флагом переводит явную зону в локальную', () => {
    const value = '2026-12-10T07:30:47Z'
    expect(formatCell({ style: 'date', pattern: 'DD.MM.YYYY HH:mm', utcToLocal: true }, undefined, value)).toBe(
      local(value)
    )
    const offset = '2026-12-10T07:30:47+03:00'
    expect(formatCell({ style: 'date', pattern: 'DD.MM.YYYY HH:mm', utcToLocal: true }, undefined, offset)).toBe(
      local(offset)
    )
  })

  it('без флага оставляет время как вернул запрос', () => {
    expect(formatCell({ style: 'date', pattern: 'DD.MM.YYYY HH:mm' }, undefined, '2026-12-10T07:30:47Z')).toBe(
      '10.12.2026 07:30'
    )
  })

  it('без зоны при флаге считает значение UTC (timestamp without time zone)', () => {
    const naive = '2026-12-10 07:30:47'
    const expected = local(naive.replace(' ', 'T') + 'Z')
    expect(
      formatCell({ style: 'date', pattern: 'DD.MM.YYYY HH:mm', utcToLocal: true }, undefined, naive)
    ).toBe(expected)
    expect(
      formatCell({ style: 'date', pattern: 'DD.MM.YYYY HH:mm', utcToLocal: true }, undefined, '2026-12-10T07:30:47')
    ).toBe(expected)
    expect(
      formatCell({ style: 'date', pattern: 'DD.MM.YYYY', utcToLocal: true }, undefined, '2026-12-10')
    ).toBe(local('2026-12-10T00:00:00Z').slice(0, 10))
  })
})

describe('formatCell: булевы значения (ADR-211)', () => {
  it('true и false показываются символами', () => {
    expect(formatBool(true)).toBe('✓')
    expect(formatBool(false)).toBe('✗')
    expect(formatCell('bool', undefined, true)).toBe('✓')
    expect(formatCell('bool', undefined, false)).toBe('✗')
  })

  it('принимает представления PostgreSQL, REST и JSON', () => {
    for (const value of ['t', 'true', 'TRUE', '1', 1, 'yes', 'on']) expect(formatBool(value)).toBe('✓')
    for (const value of ['f', 'false', 'FALSE', '0', 0, 'no', 'off']) expect(formatBool(value)).toBe('✗')
  })

  it('пустое значение не рисуется, нераспознанное — как есть', () => {
    expect(formatCell('bool', undefined, null)).toBeNull()
    expect(formatCell('bool', undefined, undefined)).toBeNull()
    expect(formatCell('bool', undefined, '')).toBeNull()
    expect(formatBool('может быть')).toBe('может быть')
  })

  it('колонка типа bool получает формат символов, явный формат сильнее', () => {
    expect(columnFormat({ field: 'big', type: 'bool' })).toEqual({ format: 'bool', decimals: undefined })
    expect(columnFormat({ field: 'big', type: 'bool' }, { format: 'integer' })).toEqual({
      format: 'integer',
      decimals: undefined
    })
  })
})

describe('formatCell: числа', () => {
  it('по умолчанию — разделитель тысяч и запятая', () => {
    expect(formatCell('number', undefined, 1356707500)).toBe('1' + NBSP + '356' + NBSP + '707' + NBSP + '500')
    expect(formatCell('number', undefined, 0.25)).toBe('0,25')
  })

  it('integer отбрасывает дробную часть', () => {
    expect(formatCell('integer', undefined, 252.4)).toBe('252')
    expect(formatCell('integer', 2, 252.4)).toBe('252')
  })

  it('decimals задаёт число знаков', () => {
    expect(formatCell('number', 2, 1234.5)).toBe('1' + NBSP + '234,50')
    expect(formatCell('number', 0, 1234.5)).toBe('1' + NBSP + '235')
  })

  it('отрицательные: минус или скобки', () => {
    expect(formatCell('number', 0, -1500)).toBe('-1' + NBSP + '500')
    expect(formatCell({ style: 'number', decimals: 0, negative: 'parentheses' }, undefined, -1500)).toBe(
      '(1' + NBSP + '500)'
    )
  })

  it('свои разделители, префикс и суффикс', () => {
    expect(
      formatCell({ style: 'number', decimals: 2, group: ' ', decimal: '.', prefix: '$' }, undefined, 1234.5)
    ).toBe('$1 234.50')
    expect(formatCell({ style: 'number', decimals: 0, suffix: ' шт.' }, undefined, 42)).toBe('42 шт.')
  })

  it('проценты умножают на 100, по умолчанию 1 знак', () => {
    expect(formatCell('percent', undefined, 0.2054)).toBe('20,5 %')
    expect(formatCell('percent', 2, 0.2054)).toBe('20,54 %')
    expect(formatCell({ style: 'percent', decimals: 0 }, undefined, 0.99)).toBe('99 %')
  })

  it('валюта: две знака и знак рубля по умолчанию', () => {
    // один разделитель перед ₽: раньше был пробел + NBSP и получалось два пробела (ADR-201)
    expect(formatCell('currency', undefined, 1234.5)).toBe('1' + NBSP + '234,50' + NBSP + '₽')
  })

  it('даты: ISO → 05.03.2026, с временем — добавляет часы', () => {
    expect(formatCell('date', undefined, '2026-03-05')).toBe('05.03.2026')
    expect(formatCell('date', undefined, '2026-03-05T14:30:00')).toBe('05.03.2026 14:30')
    expect(formatCell('date', undefined, 'не дата')).toBe('не дата')
  })

  it('шаблон даты из шаблона отчёта (ADR-88)', () => {
    expect(formatCell({ style: 'date', pattern: 'YYYY-MM-DD' }, undefined, '2026-03-05')).toBe('2026-03-05')
    expect(formatCell({ style: 'date', pattern: 'DD.MM.YY' }, undefined, '2026-03-05')).toBe('05.03.26')
    expect(formatCell({ style: 'date', pattern: 'D.M' }, undefined, '2026-03-05')).toBe('5.3')
    expect(formatCell({ pattern: 'DD/MM/YYYY' }, undefined, '2026-03-05')).toBe('05/03/2026')
    expect(formatCell({ style: 'date', pattern: 'DD.MM.YYYY HH:mm' }, undefined, '2026-03-05T14:30:00')).toBe(
      '05.03.2026 14:30'
    )
    expect(formatCell({ style: 'date', pattern: 'YYYY-MM-DD HH:mm:ss' }, undefined, '2026-03-05T14:30:07')).toBe(
      '2026-03-05 14:30:07'
    )
    // минут нет (только дата) — получаем «00:00», а не пустоту
    expect(formatCell({ style: 'date', pattern: 'DD.MM.YYYY HH:mm' }, undefined, '2026-03-05')).toBe('05.03.2026 00:00')
  })

  it('пустые значения не форматируются', () => {
    expect(formatCell('number', undefined, null)).toBeNull()
    expect(formatCell('number', undefined, '')).toBeNull()
  })
})

describe('columnFormat: источник формата', () => {
  it('формат стиля колонки сильнее формата колонки', () => {
    const col = { format: 'number', decimals: 0 }
    expect(columnFormat(col, { format: { style: 'currency', decimals: 2 } }).format).toEqual({
      style: 'currency',
      decimals: 2
    })
  })

  it('тип даты даёт формат даты, агрегатная колонка — число', () => {
    expect(columnFormat({ type: 'date' }).format).toBe('date')
    expect(columnFormat({ aggregate: 'sum' }).format).toBe('number')
    expect(columnFormat({})).toBeNull()
  })
})

describe('normalizeFormat', () => {
  it('строка превращается в объект с умолчаниями', () => {
    expect(normalizeFormat('percent', 2)).toMatchObject({ style: 'percent', decimals: 2, decimal: ',' })
  })
})

describe('ADR-201: десятичное округление и точность', () => {
  it('округляет по десятичным цифрам, а не по двоичному значению', () => {
    // toFixed давал 1,00 и 2,67 — половина «терялась» в двоичном представлении
    expect(formatCell('number', 2, 1.005)).toBe('1,01')
    expect(formatCell('number', 2, 2.675)).toBe('2,68')
    expect(formatCell('number', 2, 0.005)).toBe('0,01')
    expect(formatCell('number', 0, 2.5)).toBe('3')
    expect(formatCell('number', 0, -2.5)).toBe('-3')
    expect(formatCell('number', 2, 0.1 + 0.2)).toBe('0,30')
  })

  it('большие числа не переходят в экспоненту и не теряют цифры', () => {
    expect(formatCell('number', 3, 1234567.891)).toBe('1' + NBSP + '234' + NBSP + '567,891')
    expect(formatCell('number', 2, 999999999999.995)).toBe('1' + NBSP + '000' + NBSP + '000' + NBSP + '000' + NBSP + '000,00')
    expect(formatCell('number', 2, 1e-7)).toBe('0,00')
  })

  it('не печатает минус у нуля', () => {
    expect(formatCell('number', 2, -0.004)).toBe('0,00')
    expect(formatCell('percent', 1, -1e-7)).toBe('0,0 %')
    expect(formatCell('percent', 2, 0.2054)).toBe('20,54 %')
  })

  it('decimals без format включает числовой формат', () => {
    const col = { field: 'val', type: 'float', decimals: 2 }
    expect(columnFormat(col, undefined)).toEqual({ format: 'number', decimals: 2 })
    expect(formatCell(columnFormat(col).format, columnFormat(col).decimals, 1.005)).toBe('1,01')
  })
})


describe('emptyOverrideText: nullText колонки (ADR-234)', () => {
  it('строка выводится как есть, число — по формату колонки', () => {
    expect(emptyOverrideText({ nullText: 'нет данных' }, null)).toBe('нет данных')
    expect(emptyOverrideText({ nullText: '' }, null)).toBe('')
    expect(emptyOverrideText({ nullText: 0, format: 'number', decimals: 2 }, null)).toBe('0,00')
    expect(emptyOverrideText({ nullText: 0, format: 'percent', decimals: 0 }, null)).toBe('0 %')
    expect(emptyOverrideText({}, null)).toBeNull()
  })
})
