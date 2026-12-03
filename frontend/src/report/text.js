// Текст отчёта: подстановки и гиперссылки (ADR-101).
//
// В тексте допустимы:
//   {{param}}        — подпись значения параметра (как раньше, ADR-86);
//   {{param | date:DD.MM.YYYY}} — значение с форматом (ADR-204):
//                      date, datetime, time, long, iso или свой паттерн после «:»;
//   {{data.column}}  — значение колонки из строки запроса, связанного с блоком (dataKey);
//   {{data.column | date}} — то же с форматом;
//   [текст](адрес)   — гиперссылка; http/https/mailto, якорь или путь внутри приложения
//                      (javascript:, data:, vbscript:, file: ссылкой не становятся).
// Всё остальное остаётся обычным текстом; HTML не поддерживается — Vue экранирует значения.

const LINK_RE = /\[([^\]\n]+)\]\(([^)\s]+)\)/g
// Ссылка допустима, если это http/https/mailto, якорь или путь внутри приложения.
// Активные схемы (javascript:, data:, vbscript:, file:) отсекаем — они не станут ссылкой.
const UNSAFE_SCHEME = /^\s*(javascript|data|vbscript|file):/i
const isSafeHref = (href) => Boolean(href) && !UNSAFE_SCHEME.test(href)

// Месяцы в родительном падеже: «1 марта 2026» — так пишут в подписях и письмах (ADR-204)
const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
]
const MONTHS_SHORT = MONTHS_GENITIVE.map((m) => m.slice(0, 3))

// Форматы по умолчанию для коротких имён фильтра
const DATE_PRESETS = {
  date: 'DD.MM.YYYY',
  datetime: 'DD.MM.YYYY HH:mm',
  time: 'HH:mm',
  iso: 'YYYY-MM-DD',
  long: 'D MMMM YYYY'
}

// Порядок важен: длинные токены раньше коротких (MMMM раньше MMM, MM раньше M)
const PATTERN_TOKENS = ['YYYY', 'YY', 'MMMM', 'MMM', 'MM', 'M', 'DD', 'D', 'HH', 'H', 'mm', 'ss']

/**
 * Разобрать значение в дату: ISO («2026-03-01», «2026-03-01T14:30:00»), «01.03.2026»,
 * «01.03.2026 14:30», число (ms) или Date. Возвращает null, если это не дата.
 */
export function parseDateValue(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'number') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const text = String(value).trim()
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (m) {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0))
  }
  m = text.match(/^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}):(\d{2}))?/)
  if (m) {
    return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0))
  }
  return null
}

const pad2 = (n) => String(n).padStart(2, '0')

/** Отформатировать дату по паттерну: YYYY, YY, MMMM, MMM, MM, M, DD, D, HH, H, mm, ss. */
export function formatDateByPattern(date, pattern) {
  const values = {
    YYYY: String(date.getFullYear()),
    YY: String(date.getFullYear()).slice(2),
    MMMM: MONTHS_GENITIVE[date.getMonth()],
    MMM: MONTHS_SHORT[date.getMonth()],
    MM: pad2(date.getMonth() + 1),
    M: String(date.getMonth() + 1),
    DD: pad2(date.getDate()),
    D: String(date.getDate()),
    HH: pad2(date.getHours()),
    H: String(date.getHours()),
    mm: pad2(date.getMinutes()),
    ss: pad2(date.getSeconds())
  }
  return pattern.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|HH|H|mm|ss/g, (t) => values[t])
}

/**
 * Применить фильтр к значению. Неизвестный фильтр или неразобранная дата — значение
 * остаётся как есть (подстановка не ломается из-за опечатки в паттерне).
 */
export function applyTextFilter(value, filter) {
  if (!filter) return value
  const [kind, ...rest] = filter.split(':')
  const name = kind.trim().toLowerCase()
  const pattern = rest.join(':').trim() || DATE_PRESETS[name]
  if (!pattern) return value
  const date = parseDateValue(value)
  if (!date) return value
  return formatDateByPattern(date, pattern)
}

/** Разобрать «{{ что-то }}»: выражение и фильтр после «|». */
function splitExpression(raw) {
  const parts = String(raw).split('|')
  return { key: parts[0].trim(), filter: parts.slice(1).join('|').trim() }
}

/** Подстановки: {{name}} и {{data.column}}; неизвестное оставляем как написали. */
export function substituteText(text, { labels = {}, data = null } = {}) {
  return String(text ?? '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (whole, raw) => {
    const { key, filter } = splitExpression(raw)
    if (key.startsWith('data.')) {
      const field = key.slice(5).trim()
      if (!data || !field) return ''
      const value = data[field]
      return value === undefined || value === null ? '' : applyTextFilter(String(value), filter)
    }
    // подпись параметра: NAME в интерфейсе, VALUE в SQL (ADR-86)
    if (Object.prototype.hasOwnProperty.call(labels, key)) {
      return applyTextFilter(String(labels[key]), filter)
    }
    return whole
  })
}

/**
 * Разбить текст на части для шаблона: обычный текст и ссылки.
 * Ссылки только http/https/mailto — javascript:, data: и относительные адреса остаются текстом.
 * @returns {{type: 'text'|'link', text: string, href?: string}[]}
 */
export function textParts(text, context = {}) {
  const source = substituteText(text, context)
  const parts = []
  let last = 0
  for (const match of source.matchAll(LINK_RE)) {
    const [whole, label, href] = match
    const start = match.index ?? 0
    if (start > last) parts.push({ type: 'text', text: source.slice(last, start) })
    if (isSafeHref(href)) {
      parts.push({ type: 'link', text: label, href })
    } else {
      // небезопасная схема — показываем как есть, а не делаем ссылкой
      parts.push({ type: 'text', text: whole })
    }
    last = start + whole.length
  }
  if (last < source.length) parts.push({ type: 'text', text: source.slice(last) })
  return parts.length ? parts : [{ type: 'text', text: '' }]
}
