// Форматы отображения значений (ADR-23, расширение требований PO 2026-11-05).
// Один резолвер на весь отчёт: колонка задаёт формат, стиль колонки может его перекрыть.
// Формат — либо строка-псевдоним ('number' | 'integer' | 'percent' | 'currency' | 'date' | 'bool'),
// либо объект с параметрами разделителей, знаков и аффиксов.

export const FORMAT_STYLES = ['number', 'integer', 'percent', 'currency', 'date', 'bool']

// Символы булевой колонки (ADR-211). Пустое значение остаётся пустым, нераспознанное —
// печатается как есть, чтобы опечатка в данных была видна, а не превращалась в «✗».
export const BOOL_SYMBOLS = { true: '✓', false: '✗' }

const BOOL_TRUE = new Set(['true', 't', '1', 'yes', 'y', 'on', 'да'])
const BOOL_FALSE = new Set(['false', 'f', '0', 'no', 'n', 'off', 'нет'])

export function formatBool(value) {
  if (typeof value === 'boolean') return BOOL_SYMBOLS[value]
  if (typeof value === 'number') return value === 1 ? BOOL_SYMBOLS.true : value === 0 ? BOOL_SYMBOLS.false : String(value)
  const text = String(value).trim().toLowerCase()
  if (BOOL_TRUE.has(text)) return BOOL_SYMBOLS.true
  if (BOOL_FALSE.has(text)) return BOOL_SYMBOLS.false
  return String(value)
}

const NBSP = '\u00a0' // разделитель тысяч по умолчанию — как у Intl.NumberFormat('ru-RU')

/** Привести формат к полному объекту. decimals сохраняется как есть (undefined = по Intl). */
export function normalizeFormat(format, decimals) {
  if (format && typeof format === 'object') {
    return {
      // pattern подразумевает дату: «format: {pattern: "YYYY-MM-DD"}» без style — валидно
      style: format.style || (format.pattern ? 'date' : 'number'),
      decimals: format.decimals ?? decimals,
      group: format.group ?? NBSP,
      decimal: format.decimal ?? ',',
      prefix: format.prefix ?? '',
      suffix: format.suffix ?? '',
      negative: format.negative || 'minus',
      // шаблон даты: 'DD.MM.YYYY', 'YYYY-MM-DD HH:mm' (ADR-88); пусто — прежний вид
      pattern: format.pattern || '',
      // переводить время с явной зоной (Z/+03:00) в локальную зону браузера (ADR-218)
      utcToLocal: format.utcToLocal === true
    }
  }
  const style = format || 'number'
  return {
    style,
    decimals,
    group: NBSP,
    decimal: ',',
    prefix: '',
    suffix: '',
    negative: 'minus',
    pattern: '',
    utcToLocal: false
  }
}

// Токены шаблона даты (ADR-88). Порядок замены важен: длинные раньше коротких,
// 'MM' — месяц, 'mm' — минуты (регистр значим, как в Moment/date-fns).
export const DATE_PATTERN_TOKENS = ['YYYY', 'YY', 'MM', 'M', 'DD', 'D', 'HH', 'H', 'mm', 'ss']

export function formatDateByPattern(parts, pattern) {
  const date = `${parts.day}.${parts.month}.${parts.year}`
  if (!pattern) {
    return parts.hour ? `${date} ${parts.hour}:${parts.minute}` : date
  }
  const values = {
    YYYY: parts.year,
    YY: parts.year.slice(2),
    MM: parts.month,
    M: String(Number(parts.month)),
    DD: parts.day,
    D: String(Number(parts.day)),
    HH: parts.hour || '00',
    H: String(Number(parts.hour || 0)),
    mm: parts.minute || '00',
    ss: parts.second || '00'
  }
  return pattern.replace(/YYYY|YY|MM|M|DD|D|HH|H|mm|ss/g, (t) => values[t])
}

function groupDigits(intPart, separator) {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, separator)
}

function formatNumber(value, spec) {
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value)
  const digits = spec.style === 'integer' ? 0 : spec.decimals

  // Округление — десятичное (halfExpand), а не toFixed: toFixed округляет двоичное
  // представление, и 1.005.toFixed(2) даёт «1.00», 2.675 — «2.67» (ADR-201).
  // Intl округляет по десятичному значению числа, поэтому 1,01 и 2,68 получаются верно.
  const intl = new Intl.NumberFormat('en-US', {
    useGrouping: false,
    roundingMode: 'halfExpand',
    minimumFractionDigits: digits ?? 0,
    maximumFractionDigits: digits ?? 3
  })
  const raw = intl.format(Math.abs(n))
  const [intPart, fracPart] = raw.split('.')
  let body = groupDigits(intPart, spec.group) + (fracPart ? spec.decimal + fracPart : '')

  const text = `${spec.prefix}${body}${spec.suffix}`
  // Минус у нуля не печатаем: -1e-7 при двух знаках — это 0,00, а не «-0,00» (ADR-201)
  const isZero = !/[1-9]/.test(body)
  if (n >= 0 || isZero) return text
  return spec.negative === 'parentheses' ? `(${text})` : `-${text}`
}

// При utcToLocal значение считается UTC и переводится в локальную зону браузера.
// Для PostgreSQL timestamp without time zone строка приходит без суффикса зоны
// ('2026-12-10 07:30:47') — её тоже трактуем как UTC, раз флаг выставлен (ADR-220).
const HAS_TIME_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i
const NAIVE_DATE = /^\d{4}-\d{2}-\d{2}$/
const NAIVE_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/

function localDateParts(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const pad = (n) => String(n).padStart(2, '0')
  return {
    year: String(date.getFullYear()),
    month: pad(date.getMonth() + 1),
    day: pad(date.getDate()),
    hour: pad(date.getHours()),
    minute: pad(date.getMinutes()),
    second: pad(date.getSeconds())
  }
}

function utcToLocalParts(text) {
  let iso = text.replace(' ', 'T')
  if (!HAS_TIME_ZONE.test(iso)) {
    if (NAIVE_DATE.test(iso)) iso += 'T00:00:00Z'
    else if (NAIVE_DATETIME.test(iso)) iso += 'Z'
    else return null
  }
  return localDateParts(iso)
}

/**
 * Отформатировать значение ячейки.
 * @param {string|object} format строка-псевдоним или объект формата
 * @param {number|string|undefined} decimals переопределение знаков (legacy columns[].decimals)
 * @param {*} value значение
 * @returns {string|null} null — если форматировать нечего (пустое значение)
 */
export function formatCell(format, decimals, value) {
  if (value === null || value === undefined || value === '') return null
  const spec = normalizeFormat(format, decimals)

  if (spec.style === 'bool') return formatBool(value)

  if (spec.style === 'date') {
    const text = String(value).trim()
    if (spec.utcToLocal) {
      const local = utcToLocalParts(text)
      if (local) return formatDateByPattern(local, spec.pattern)
    }
    const m = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/)
    if (!m) return String(value)
    return formatDateByPattern(
      { year: m[1], month: m[2], day: m[3], hour: m[4], minute: m[5], second: m[6] },
      spec.pattern
    )
  }

  if (spec.style === 'percent') {
    const n = Number(value)
    if (!Number.isFinite(n)) return String(value)
    const digits = spec.decimals === undefined ? 1 : spec.decimals
    const scaled = n * 100
    const text = new Intl.NumberFormat('en-US', {
      useGrouping: false,
      roundingMode: 'halfExpand',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    }).format(Math.abs(scaled)).replace('.', spec.decimal)
    // Процент от -1e-7 — это 0,0 %, без минуса (ADR-201)
    const sign = scaled < 0 && /[1-9]/.test(text) ? '-' : ''
    return `${sign}${text} %`
  }

  if (spec.style === 'currency') {
    const n = Number(value)
    if (!Number.isFinite(n)) return String(value)
    return formatNumber(n, { ...spec, decimals: spec.decimals ?? 2, suffix: spec.suffix || `${NBSP}₽` })
  }

  return formatNumber(value, spec)
}

/** Какой формат применится к колонке: стиль колонки сильнее самой колонки. */
export function columnFormat(col, styleColumn) {
  const format = styleColumn?.format ?? col?.format
  if (format) return { format, decimals: (typeof format === 'object' ? format.decimals : undefined) ?? col?.decimals }
  if (col?.type === 'date') return { format: 'date', decimals: undefined }
    // Булева колонка без своего формата показывает символы, а не 1/0 из Number(true) (ADR-211)
  if (col?.type === 'bool') return { format: 'bool', decimals: undefined }
  // decimals сам по себе включает числовой формат: без этого «1e-07» и «1.23457e+06»
  // печатались как есть, хотя шаблон просил 0…4 знака (ADR-201)
  if (col?.aggregate || col?.decimals !== undefined) return { format: 'number', decimals: col?.decimals }
  return null
}

/**
 * Текст для пустой ячейки с учётом переопределения колонки (nullText, ADR-234):
 * строка печатается как есть, число — по формату колонки. null — переопределения нет.
 */
export function emptyOverrideText(col, styleColumn) {
  const raw = col?.nullText
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const spec = columnFormat(col, styleColumn)
    if (spec) {
      const text = formatCell(spec.format, spec.decimals, raw)
      if (text !== null) return text
    }
    return String(raw)
  }
  return String(raw)
}
