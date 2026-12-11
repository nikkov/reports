// Параметры date/datetime: пользователь выбирает локальное время, а в запрос
// подставляется UTC (ADR-219). Флаг localToUtc стоит у объявления параметра;
// без него значение уходит как выбрано.

const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i

function pad(n) {
  return String(n).padStart(2, '0')
}

function parseLocalDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0)
  return Number.isNaN(d.getTime()) ? null : d
}

function parseLocalDateTime(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text)
  if (!m) return null
  // значение с явной зоной уже однозначно; localToUtc всё равно приводит его к UTC
  const d = HAS_ZONE.test(text)
    ? new Date(text)
    : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0))
  return Number.isNaN(d.getTime()) ? null : d
}

export function localToUtcValue(param, value) {
  if (!param?.localToUtc) return value
  if (value === null || value === undefined || value === '') return value
  const text = String(value).trim()
  if (param.type === 'date') {
    const d = parseLocalDate(text)
    if (!d) return value
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  }
  if (param.type === 'datetime') {
    const d = parseLocalDateTime(text)
    if (!d) return value
    // UTC без суффикса Z: так параметр одинаково понимают ::timestamp и ::date
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
      d.getUTCHours()
    )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  }
  return value
}

export function requestParams(templateOrParams, values) {
  const params = Array.isArray(templateOrParams) ? templateOrParams : templateOrParams?.params || []
  if (!params.some((p) => p?.localToUtc)) return { ...values }
  const out = { ...values }
  for (const p of params) {
    if (p?.localToUtc && Object.prototype.hasOwnProperty.call(out, p.name)) {
      out[p.name] = localToUtcValue(p, out[p.name])
    }
  }
  return out
}
