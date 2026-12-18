// Параметры date/datetime: пользователь выбирает локальное время, а в запрос
// подставляется UTC (ADR-219). Флаг localToUtc стоит у объявления параметра;
// без него значение уходит как выбрано. Расчет параметра (calc, ADR-236) выполняется
// до localToUtc: к выбранной дате/времени прибавляются смещения value+3h и т.п.
import { applyCalcSteps, parseParamCalc } from '../template/dates.js'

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
    // calc мог превратить дату в дату-время (value+3h): такой результат тоже переводим в UTC
    if (/[T ]\d{2}:\d{2}/.test(text)) {
      const dt = parseLocalDateTime(text)
      if (!dt) return value
      return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}T${pad(
        dt.getUTCHours()
      )}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`
    }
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

// Расчет значения датового параметра по calc (ADR-236): value + смещения.
// Результат — локальная строка; если появилось время (datetime или смещение h/min) —
// формат даты-времени YYYY-MM-DDTHH:mm, иначе YYYY-MM-DD.
export function calcParamValue(param, value) {
  if (!param?.calc) return value
  if (value === null || value === undefined || value === '') return value
  if (param.type !== 'date' && param.type !== 'datetime') return value
  const parsed = parseParamCalc(param.calc)
  if (!parsed.ok) return value
  const text = String(value).trim()
  const hadTime = /[T ]\d{2}:\d{2}/.test(text)
  const base = param.type === 'date' ? parseLocalDate(text) : parseLocalDateTime(text)
  if (!base) return value
  const shifted = applyCalcSteps(base, parsed.steps)
  const day = `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}-${pad(shifted.getDate())}`
  const withTime = param.type === 'datetime' || parsed.hasTime || hadTime
  return withTime ? `${day}T${pad(shifted.getHours())}:${pad(shifted.getMinutes())}` : day
}

export function requestParams(templateOrParams, values) {
  const params = Array.isArray(templateOrParams) ? templateOrParams : templateOrParams?.params || []
  if (!params.some((p) => p?.localToUtc || p?.calc)) return { ...values }
  const out = { ...values }
  for (const p of params) {
    if (!Object.prototype.hasOwnProperty.call(out, p.name)) continue
    let v = out[p.name]
    if (p?.calc) v = calcParamValue(p, v)
    if (p?.localToUtc) v = localToUtcValue(p, v)
    out[p.name] = v
  }
  return out
}
