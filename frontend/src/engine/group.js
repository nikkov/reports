// Ядро табличной модели отчёта (Ф2a): дерево группировок, агрегаты по областям,
// строки подытогов и общий итог, вычисляемые колонки. Один источник истины (ADR-1):
// всё, включая объединения, выводится из массива строк.
import { evaluate } from './expr.js'
import { columnFormat, emptyOverrideText, formatCell } from '../report/format.js'

const FUNCS = new Set(['sum', 'avg', 'min', 'max', 'count', 'countDistinct', 'groupSum', 'groupAvg', 'groupMin', 'groupMax', 'groupCount', 'groupCountDistinct'])

const SEP = '\u0001'

function isNullKey(v) {
  return v === null || v === undefined || v === ''
}

// Уровни группировки: обычная группа открывает уровень, groupTogether добавляет колонку
// в текущий уровень — значения пары образуют одну группу (ADR-212). groupWith добавляет
// колонку в уровень уже объявленной выше групповой колонки (ADR-232): её значения
// группируются по этой колонке, даже если между ними стоит другая группа.
export function groupLevelsOf(columns) {
  const levels = []
  const levelByIndex = new Map()
  const groupIndexByName = new Map()
  columns.forEach((col, index) => {
    if (!col || !col.group) return
    for (const name of [col.field, col.key, col.title]) {
      if (typeof name === 'string' && name && !groupIndexByName.has(name)) groupIndexByName.set(name, index)
    }
  })
  columns.forEach((col, index) => {
    if (!col || !col.group) return
    const anchorName = typeof col.groupWith === 'string' ? col.groupWith.trim() : ''
    let level = null
    if (anchorName) {
      const anchorIndex = groupIndexByName.get(anchorName)
      if (anchorIndex !== undefined && anchorIndex < index) level = levelByIndex.get(anchorIndex) || null
    } else if (col.groupTogether && levels.length) {
      level = levels[levels.length - 1]
    }
    if (!level) {
      level = { columns: [], subtotal: false }
      levels.push(level)
    }
    level.columns.push({ col, index })
    levelByIndex.set(index, level)
    if (col.subtotal) level.subtotal = true
  })
  return levels
}

const LEVEL_SEP = '\u0002'

function levelValues(level, row, nullLabel, rowIndex, groupValues) {
  return level.columns.map(({ col, index }) => {
    // Групповая колонка может быть вычисляемой (ADR-227); значения expression-групп
    // предвычислены с областью групп (ADR-229), чтобы groupSum/групповые функции работали.
    let raw
    if (typeof col.expression === 'string' && col.expression) {
      const precomputed = groupValues?.get(index)
      raw = precomputed ? precomputed[rowIndex] : evaluateRowExpression(col.expression, row)
    } else {
      raw = row[col.field]
    }
    return isNullKey(raw) ? nullLabel : String(raw)
  })
}

function buildTree(rows, levels, nullLabel, groupValues = new Map()) {
  const root = { level: -1, path: [], displayPath: [], children: new Map(), details: [] }
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]
    let node = root
    for (let d = 0; d < levels.length; d++) {
      const values = levelValues(levels[d], row, nullLabel, rowIndex, groupValues)
      const key = values.join(LEVEL_SEP)
      let child = node.children.get(key)
      if (!child) {
        child = {
          level: d,
          key,
          values,
          displayPath: node.displayPath.concat([values]),
          path: node.path.concat(key),
          parent: node,
          children: new Map(),
          details: []
        }
        node.children.set(key, child)
      }
      node = child
    }
    node.details.push(row)
  }
  return root
}

// Поля, по которым нужны агрегаты: колонки с aggregate и всё, что стоит внутри sum()/avg()/... в выражениях.
function aggregateFields(columns, resolveRef) {
  const fields = new Set()
  for (const col of columns) {
    if (col.field && col.aggregate) fields.add(col.field)
    if (col.expression) {
      for (const m of col.expression.matchAll(/(?:groupSum|groupAvg|groupMin|groupMax|groupCount|groupCountDistinct|sum|avg|min|max|count|countDistinct)\s*\(\s*([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
        const ref = resolveRef ? resolveRef(m[1]) : null
        if (ref) {
          if (ref.col.field) fields.add(ref.col.field)
        } else {
          fields.add(m[1])
        }
      }
    }
  }
  return fields
}

function aggregateNode(node, fields) {
  const acc = {}
  for (const f of fields) acc[f] = { sum: 0, count: 0, min: Infinity, max: -Infinity, seen: new Set() }

  const visit = (n) => {
    for (const row of n.details) {
      for (const f of fields) {
        const v = Number(row[f])
        const a = acc[f]
        if (!Number.isFinite(v)) continue
        a.sum += v
        a.count++
        if (v < a.min) a.min = v
        if (v > a.max) a.max = v
        a.seen.add(v)
      }
    }
    for (const child of n.children.values()) visit(child)
  }
  visit(node)

  for (const f of fields) acc[f].distinct = acc[f].seen.size
  return acc
}

function aggValue(acc, fn, field) {
  const a = acc[field]
  if (!a || a.count === 0) return fn === 'count' || fn === 'countDistinct' ? 0 : null
  switch (fn) {
    case 'sum':
      return a.sum
    case 'avg':
      return a.sum / a.count
    case 'min':
      return a.min
    case 'max':
      return a.max
    case 'count':
      return a.count
    case 'countDistinct':
      return a.distinct
    default:
      return null
  }
}

function evalExpression(expression, rowScope, acc, groupAcc, resolveGroup, resolveValue) {
  // Обычные агрегаты берут acc области (в детальной строке — саму строку), groupSum()
  // без уровня — ближайшую группу строки (ADR-223), с уровнем — итог указанной группы (ADR-224).
  const normalAcc = acc || (rowScope ? rowAccumulator(expression, rowScope) : null)
  try {
    return evaluate(expression, {
      field: (name) => (resolveValue ? resolveValue(name, rowScope) : rowScope ? rowScope[name] : undefined),
      agg: (fn, name) => (normalAcc ? aggValue(normalAcc, fn, name) : undefined),
      groupAgg: (fn, name, level) => {
        if (level) {
          const a = resolveGroup ? resolveGroup(level, name) : null
          return a ? aggValue(a, fn, name) : undefined
        }
        const a = groupAcc || normalAcc
        return a ? aggValue(a, fn, name) : undefined
      }
    })
  } catch {
    return null
  }
}

/**
 * @param {Array<Object>} rows       сырые строки из API
 * @param {Array<Object>} columns    колонки шаблона (group/groupTogether/subtotal/aggregate/expression/format)
 * @param {{expanded?: Set<string>, grandTotal?: boolean, nullLabel?: string}} opts
 */
export function buildTableModel(rows, columns, opts = {}) {
  const started = performance.now()
  const nullLabel = opts.nullLabel || '(пусто)'
  const collapsed = opts.collapsed
  const grandTotal = opts.grandTotal !== false
  // Подписи строк итогов (ADR-188): шаблон может задать свои тексты.
  // В subtotalLabel подставляется значение группы: «Итого: {value}».
  const grandTotalLabel = typeof opts.grandTotalLabel === 'string' && opts.grandTotalLabel
    ? opts.grandTotalLabel
    : 'ИТОГО'
  const subtotalLabel = typeof opts.subtotalLabel === 'string' && opts.subtotalLabel
    ? opts.subtotalLabel
    : 'Итого {value}'
  // нет {value} — значение группы дописывается в конец (так же на сервере, ADR-188)
  const subtotalText = (value) =>
    subtotalLabel.includes('{value}')
      ? subtotalLabel.split('{value}').join(value ?? '')
      : `${subtotalLabel} ${value ?? ''}`.trim()

  // скрытые колонки группировки остаются в модели: по ним строятся группы и подытоги,
  // но их ячейки не показываются, поэтому подпись итога уходит в первую видимую (ADR-191)
  const firstVisible = columns.findIndex((c) => !c.hidden)
  const labelTarget = (index) => (columns[index] && columns[index].hidden ? (firstVisible >= 0 ? firstVisible : 0) : index)

  const levels = groupLevelsOf(columns)
  const groupFields = levels.flatMap((level) => level.columns.map(({ col }) => col.field))
  const subtotalLevels = new Set(
    levels.map((level, i) => (level.subtotal ? i : -1)).filter((i) => i >= 0)
  )
  const columnKeyIndex = new Map()
  const fieldColumnIndex = new Map()
  columns.forEach((col, index) => {
    if (!col) return
    if (typeof col.key === 'string' && col.key && !columnKeyIndex.has(col.key)) columnKeyIndex.set(col.key, { col, index })
    if (typeof col.field === 'string' && col.field && !fieldColumnIndex.has(col.field)) fieldColumnIndex.set(col.field, { col, index })
  })
  const resolveColumnRef = (name) => columnKeyIndex.get(name) || fieldColumnIndex.get(name)
  const fields = aggregateFields(columns, resolveColumnRef)

  // Аккумулятор значений выражения для подытогов: те же правила sum/avg/min/max/count,
  // что и у полей, но по значению expression в каждой детальной строке группы.
  const emptyAcc = () => ({ sum: 0, count: 0, min: Infinity, max: -Infinity, seen: new Set() })
  const addAccValue = (acc, raw) => {
    if (raw === null || raw === undefined || raw === '') return
    const v = Number(raw)
    if (!Number.isFinite(v)) return
    acc.sum += v
    acc.count++
    if (v < acc.min) acc.min = v
    if (v > acc.max) acc.max = v
    acc.seen.add(v)
  }
  const mergeAcc = (into, from) => {
    if (!from.count) return
    into.sum += from.sum
    into.count += from.count
    if (from.min < into.min) into.min = from.min
    if (from.max > into.max) into.max = from.max
    for (const v of from.seen) into.seen.add(v)
  }
  const aggAccValue = (acc, fn) => {
    if (!acc || !acc.count) return fn === 'count' || fn === 'countDistinct' ? 0 : null
    switch (fn) {
      case 'sum': return acc.sum
      case 'avg': return acc.sum / acc.count
      case 'min': return acc.min
      case 'max': return acc.max
      case 'count': return acc.count
      case 'countDistinct': return acc.seen.size
      default: return null
    }
  }

  const aggCols = columns.filter((c) => c.aggregate && c.field)
  const exprCols = columns.filter((c) => c.expression)
  const groupLevelByField = new Map()
  const groupColumnInfo = new Map()
  levels.forEach((level, li) => {
    level.columns.forEach(({ col, index }, pos) => {
      if (col.field && !groupLevelByField.has(col.field)) groupLevelByField.set(col.field, li)
      groupColumnInfo.set(index, { level: li, pos, index })
    })
  })
  const hasGroupTotalMode = (col) =>
    !col.group &&
    (col.groupTotal === true || (typeof col.groupTotalLevel === 'string' && col.groupTotalLevel.trim() !== '')) &&
    (col.aggregate || col.expression)
  const groupTotalCols = columns.filter(hasGroupTotalMode)
  // Вычисляемые колонки с aggregate: подытоги/общий итог агрегируют значения выражения,
  // посчитанные по детальным строкам группы (ADR-225).
  const exprAggCols = columns
    .map((col, index) => ({ col, index }))
    .filter(({ col }) => col && col.expression && col.aggregate && !col.group)
  // Итог ближайшей группы нужен и для groupTotal, и для выражений с groupSum()/groupAvg()… (ADR-223)
  const GROUP_AGG_RE = /\bgroup(?:Sum|Avg|Min|Max|Count|CountDistinct)\s*\(/
  const needsGroupAcc =
    groupTotalCols.length > 0 ||
    exprAggCols.length > 0 ||
    columns.some((c) => typeof c.expression === 'string' && GROUP_AGG_RE.test(c.expression))

  const groupFieldInfo = new Map()
  levels.forEach((level, li) => {
    level.columns.forEach(({ col, index }, pos) => {
      if (col.field && !groupFieldInfo.has(col.field)) groupFieldInfo.set(col.field, { level: li, pos, index, col, field: col.field })
    })
  })

  // Предвычисление expression-колонок группировки (ADR-229): их ключи могут зависеть
  // от итогов вышестоящих групп (groupSum(..., level)); считаем по уровням сверху вниз.
  const rowCount = rows.length
  const rowIndexById = new Map(rows.map((r, i) => [r, i]))
  const groupValues = new Map()
  const pathKeyForRow = (rowIndex, lastLevel) => {
    const parts = []
    for (let l = 0; l <= lastLevel; l++) {
      const vals = []
      for (const { col, index } of levels[l].columns) {
        let raw
        if (typeof col.expression === 'string' && col.expression) {
          const arr = groupValues.get(index)
          if (!arr) continue
          raw = arr[rowIndex]
        } else {
          raw = rows[rowIndex][col.field]
        }
        vals.push(isNullKey(raw) ? nullLabel : String(raw))
      }
      parts.push(vals.join(LEVEL_SEP))
    }
    return parts.join(SEP)
  }
  const levelFieldAccCache = new Map()
  const levelFieldAccMap = (targetLevel) => {
    if (levelFieldAccCache.has(targetLevel)) return levelFieldAccCache.get(targetLevel)
    const map = new Map()
    for (let i = 0; i < rowCount; i++) {
      const key = pathKeyForRow(i, targetLevel)
      let acc = map.get(key)
      if (!acc) {
        acc = {}
        for (const f of fields) acc[f] = emptyAcc()
        map.set(key, acc)
      }
      for (const f of fields) addAccValue(acc[f], rows[i][f])
    }
    for (const acc of map.values()) for (const f of fields) acc[f].distinct = acc[f].seen.size
    levelFieldAccCache.set(targetLevel, map)
    return map
  }
  const groupColumnAccCache = new Map()
  const groupColumnAccMap = (targetLevel, info) => {
    const ck = `${targetLevel}:${info.index}`
    if (groupColumnAccCache.has(ck)) return groupColumnAccCache.get(ck)
    const map = new Map()
    const seen = new Map()
    for (let i = 0; i < rowCount; i++) {
      const tkey = pathKeyForRow(i, targetLevel)
      const nkey = pathKeyForRow(i, info.level)
      let set = seen.get(tkey)
      if (!set) {
        set = new Set()
        seen.set(tkey, set)
      }
      if (set.has(nkey)) continue
      set.add(nkey)
      let acc = map.get(tkey)
      if (!acc) {
        acc = emptyAcc()
        map.set(tkey, acc)
      }
      const raw = info.col.expression ? groupValues.get(info.index)?.[i] : rows[i][info.field]
      addAccValue(acc, raw)
    }
    for (const acc of map.values()) acc.distinct = acc.seen.size
    groupColumnAccCache.set(ck, map)
    return map
  }
  const exprGroupAccCache = new Map()
  const exprGroupAccMap = (targetLevel, info) => {
    const ck = `${targetLevel}:${info.index}`
    if (exprGroupAccCache.has(ck)) return exprGroupAccCache.get(ck)
    const map = new Map()
    const seen = new Map()
    const arr = groupValues.get(info.index)
    for (let i = 0; i < rowCount; i++) {
      const tkey = pathKeyForRow(i, targetLevel)
      const nkey = pathKeyForRow(i, info.level)
      let set = seen.get(tkey)
      if (!set) {
        set = new Set()
        seen.set(tkey, set)
      }
      if (set.has(nkey)) continue
      set.add(nkey)
      let acc = map.get(tkey)
      if (!acc) {
        acc = emptyAcc()
        map.set(tkey, acc)
      }
      addAccValue(acc, arr?.[i])
    }
    for (const acc of map.values()) acc.distinct = acc.seen.size
    exprGroupAccCache.set(ck, map)
    return map
  }
  levels.forEach((level, d) => {
    for (const { col, index } of level.columns) {
      if (typeof col.expression !== 'string' || !col.expression) continue
      const arr = new Array(rowCount)
      for (let i = 0; i < rowCount; i++) {
        const resolveGroupForRow = (levelField, name) => {
          const k = groupLevelByField.get(levelField)
          if (k === undefined || k >= d) return null
          const ref = resolveColumnRef(name)
          let fieldName = ref?.col?.field || name
          if (ref?.col?.expression) {
            const info = groupColumnInfo.get(ref.index)
            if (info && info.level <= d && info.level >= k && groupValues.has(ref.index)) {
              const acc = exprGroupAccMap(k, info).get(pathKeyForRow(i, k))
              return acc ? { [name]: acc } : null
            }
            return null
          }
          const ginfo = groupFieldInfo.get(fieldName)
          if (ginfo && ginfo.level >= k) {
            // Поле групповой колонки может стоять на уровне ниже текущего expression-уровня
            // (колонка перенесена выше): его значения берутся из строк, а не из tree-узлов;
            // expression-колонки без предвычисленного значения в ключе узла пропускаются.
            if (ginfo.col.expression && !groupValues.has(ginfo.index)) return null
            const map = groupColumnAccMap(k, ginfo)
            const acc = map.get(pathKeyForRow(i, k))
            return acc ? { [name]: acc } : null
          }
          const map = levelFieldAccMap(k)
          const acc = map.get(pathKeyForRow(i, k)) || null
          if (!acc) return null
          if (fieldName !== name) return acc[fieldName] ? { [name]: acc[fieldName] } : null
          return acc
        }
        const resolvePreValue = (name) => {
          const ref = resolveColumnRef(name)
          if (!ref) return rows[i]?.[name]
          if (!ref.col.expression) return rows[i]?.[ref.col.field]
          const arr = groupValues.get(ref.index)
          return arr ? arr[i] : undefined
        }
        arr[i] = evalExpression(col.expression, rows[i], null, null, resolveGroupForRow, resolvePreValue)
      }
      groupValues.set(index, arr)
    }
  })

  const root = buildTree(rows, levels, nullLabel, groupValues)
  // Аккумуляторы узлов считаем один раз: итог вышестоящей группы (ADR-224) берётся
  // подъёмом по parent, а не пересчётом всего поддерева на каждую строку.
  const accCache = new Map()
  const accOf = (node) => {
    if (!node) return null
    if (accCache.has(node)) return accCache.get(node)
    const a = aggregateNode(node, fields)
    accCache.set(node, a)
    return a
  }
  const rootAcc = accOf(root)
  const leafNodeByRow = new Map()
  const mapLeafNodes = (n) => {
    for (const r of n.details || []) leafNodeByRow.set(r, n)
    for (const ch of n.children.values()) mapLeafNodes(ch)
  }
  mapLeafNodes(root)

  const targetNodeFor = (node, levelField) => {
    if (typeof levelField !== 'string' || !levelField) return null
    const k = groupLevelByField.get(levelField)
    if (k === undefined) return null
    // у общего итога нет узла группы; у подытога уровня L нет групп глубже L
    if (!node || typeof node.level !== 'number' || node.level < 0 || k > node.level) return null
    let n = node
    while (n && n.level > k) n = n.parent
    return n && n.level === k ? n : null
  }
  const targetAcc = (node, levelField) => {
    const n = targetNodeFor(node, levelField)
    return n ? accOf(n) : null
  }

  const evalDetailExpr = (col, rowScope, node, groupAcc) => {
    const explicitLevel =
      typeof col.groupTotalLevel === 'string' && col.groupTotalLevel.trim() !== '' ? col.groupTotalLevel : null
    const nearest = groupAcc ?? (node ? accOf(node) : null)
    const resolveGroup = (levelField, name) => resolveGroupForNode(node, levelField, name)
    const resolveValue = (name, row) => resolveRowReference(name, row, node)
    if (explicitLevel) {
      const target = targetAcc(node, explicitLevel)
      return target ? evalExpression(col.expression, rowScope, target, target, resolveGroup, resolveValue) : null
    }
    const exprAcc = col.groupTotal ? nearest : null
    return evalExpression(col.expression, rowScope, exprAcc, nearest, resolveGroup, resolveValue)
  }

  const exprAccCache = new Map()
  const exprAccOf = (node, col, colIndex) => {
    let byCol = exprAccCache.get(node)
    if (!byCol) {
      byCol = new Map()
      exprAccCache.set(node, byCol)
    }
    if (byCol.has(colIndex)) return byCol.get(colIndex)
    const acc = emptyAcc()
    if (node.details && node.details.length) {
      const groupAcc = accOf(node)
      for (const r of node.details) addAccValue(acc, evalDetailExpr(col, r, node, groupAcc))
    }
    for (const child of node.children.values()) {
      mergeAcc(acc, exprAccOf(child, col, colIndex))
    }
    const out = { ...acc, seen: acc.seen, distinct: acc.seen.size }
    byCol.set(colIndex, out)
    return out
  }

  // Итог по групповой колонке на строке предка: значение ключа группы считается один раз
  // на узел своего уровня (ADR-227), а не на каждую детальную строку внутри группы.
  const groupLevelAccRaw = (source, colLevel, pos) => {
    const acc = emptyAcc()
    const walk = (n) => {
      for (const child of n.children.values()) {
        if (child.level === colLevel) {
          addAccValue(acc, child.values?.[pos])
        } else if (child.level < colLevel) {
          walk(child)
        }
      }
    }
    walk(source)
    acc.distinct = acc.seen.size
    return acc
  }
  const groupLevelAgg = (source, colLevel, pos, fn) => aggAccValue(groupLevelAccRaw(source, colLevel, pos), fn)

  // Агрегат по полю групповой колонки в выражении (ADR-229): если name — поле групповой
  // колонки, groupSum(comp_value, group_id) суммирует значения групп этой колонки по одному
  // разу на узел (как и итог группы), а не дублирует строки.
  const forEachRowInSubtree = (source, cb) => {
    for (const r of source.details || []) cb(r)
    for (const child of source.children.values()) forEachRowInSubtree(child, cb)
  }

  // Значение для сравнения min/max: число, дата/время (ISO/Date) или строка.
  const comparableTime = (raw) => {
    if (raw instanceof Date) return raw.getTime()
    const text = String(raw).trim()
    if (/^-?\d+(?:[.,]\d+)?$/.test(text)) return Number(text.replace(',', '.'))
    const ms = Date.parse(text.includes(' ') ? text.replace(' ', 'T') : text)
    return Number.isFinite(ms) ? ms : null
  }
  // Подстановки aggregateText (ADR-235): {value} — значение группы; {min:field} и
  // {max:field} — минимальное/максимальное значение поля по строкам группы.
  // Для max пустое значение считается максимумом (незавершённое приготовление).
  const renderAggregateText = (tpl, node, kind) => {
    const groupValue = node && node.level >= 0 ? node.values?.[0] ?? '' : ''
    if (tpl.includes('{value}') && !groupValue) return ''
    let text = tpl.includes('{value}') ? tpl.split('{value}').join(groupValue) : tpl
    const source = kind === 'grandtotal' || !node || node.level < 0 ? root : node
    return text.replace(/\{(min|max):([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, op, name) => {
      const target = resolveColumnRef(name)?.col || null
      const fieldName = target?.field || name
      let chosen = null
      let hasValue = false
      let hasEmpty = false
      forEachRowInSubtree(source, (row) => {
        const raw = row?.[fieldName]
        if (raw === null || raw === undefined || raw === '') {
          hasEmpty = true
          return
        }
        hasValue = true
        if (chosen === null) {
          chosen = raw
          return
        }
        const a = comparableTime(raw)
        const b = comparableTime(chosen)
        const isLess = a !== null && b !== null ? a < b : String(raw) < String(chosen)
        const isGreater = a !== null && b !== null ? a > b : String(raw) > String(chosen)
        if (op === 'min' ? isLess : isGreater) chosen = raw
      })
      if (op === 'max' && hasEmpty) chosen = null
      if (!hasValue) chosen = null
      if (chosen === null || chosen === undefined || chosen === '') {
        const override = target ? emptyOverrideText(target, null) : null
        return override !== null ? override : ''
      }
      if (target) {
        const spec = columnFormat(target, null)
        if (spec) {
          const formatted = formatCell(spec.format, spec.decimals, chosen)
          if (formatted !== null) return formatted
        }
      }
      return String(chosen)
    })
  }

  const resolveRowReference = (name, row, leafNode) => {
    const ref = resolveColumnRef(name)
    if (!ref) return row?.[name]
    const rc = ref.col
    if (!rc.expression) return row?.[rc.field]
    if (groupValues.has(ref.index)) {
      const arr = groupValues.get(ref.index)
      const idx = rowIndexById.get(row)
      return arr && idx !== undefined ? arr[idx] : undefined
    }
    return evalExprColumnRow(ref.index, row, leafNode)
  }

  const evaluateExpressionValue = (col, row, leafNode, nearest) => {
    const explicitLevel =
      typeof col.groupTotalLevel === 'string' && col.groupTotalLevel.trim() !== '' ? col.groupTotalLevel : null
    const resolveGroup = (levelField, name) => resolveGroupForNode(leafNode, levelField, name)
    const resolveValue = (name, rowScope) => resolveRowReference(name, rowScope, leafNode)
    if (explicitLevel) {
      const target = targetAcc(leafNode, explicitLevel)
      return target ? evalExpression(col.expression, row, target, target, resolveGroup, resolveValue) : null
    }
    const exprAcc = col.groupTotal ? nearest : null
    return evalExpression(col.expression, row, exprAcc, nearest, resolveGroup, resolveValue)
  }

  const rowExprCache = new Map()
  const rowExprVisiting = new Map()
  const evalExprColumnRow = (colIndex, row, leafNode) => {
    const col = columns[colIndex]
    if (!col || !col.expression) return row?.[col?.field]
    if (groupValues.has(colIndex)) {
      const arr = groupValues.get(colIndex)
      const idx = rowIndexById.get(row)
      if (idx !== undefined) return arr[idx]
    }
    const nearest = leafNode ? accOf(leafNode) : levels.length ? null : rootAcc
    let byRow = rowExprCache.get(row)
    if (!byRow) {
      byRow = new Map()
      rowExprCache.set(row, byRow)
    }
    if (byRow.has(colIndex)) return byRow.get(colIndex)
    let visiting = rowExprVisiting.get(row)
    if (!visiting) {
      visiting = new Set()
      rowExprVisiting.set(row, visiting)
    }
    if (visiting.has(colIndex)) return null
    visiting.add(colIndex)
    const value = evaluateExpressionValue(col, row, leafNode || null, nearest)
    visiting.delete(colIndex)
    byRow.set(colIndex, value)
    return value
  }

  const resolveGroupForNode = (node, levelField, name) => {
    const target = targetNodeFor(node, levelField)
    if (!target) return null
    const ref = resolveColumnRef(name)
    if (ref) {
      const rc = ref.col
      if (rc.expression) {
        const info = groupColumnInfo.get(ref.index)
        if (info && info.level > target.level) {
          const acc = groupLevelAccRaw(target, info.level, info.pos)
          return { [name]: acc }
        }
        // expression-колонка не-групповая: агрегат по значениям выражения в строках группы
        const acc = emptyAcc()
        forEachRowInSubtree(target, (row) => {
          const leaf = leafNodeByRow.get(row) || target
          addAccValue(acc, evalExprColumnRow(ref.index, row, leaf))
        })
        acc.distinct = acc.seen.size
        return { [name]: acc }
      }
      const fieldName = rc.field || name
      const ginfo = groupFieldInfo.get(fieldName)
      if (ginfo && ginfo.level > target.level) {
        const acc = groupLevelAccRaw(target, ginfo.level, ginfo.pos)
        return { [name]: acc }
      }
      const acc = accOf(target)
      if (fieldName !== name) return { [name]: acc?.[fieldName] }
      return acc
    }
    const ginfo = groupFieldInfo.get(name)
    if (ginfo && ginfo.level > target.level) {
      const acc = groupLevelAccRaw(target, ginfo.level, ginfo.pos)
      return { [name]: acc }
    }
    return accOf(target)
  }

  const parseFallbackValue = (raw) => {
    if (typeof raw === 'number') return raw
    if (raw === null || raw === undefined || raw === '') return null
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  }
  // Значение поля групповой колонки для строки итога: на своём уровне — значение узла,
  // выше уровня группы — значение узла-предка; в общем итоге/выше уровня — сумма уникальных
  // значений групп этого уровня (как aggregate у групповой колонки).
  const fallbackGroupField = (node, kind, fieldName) => {
    const ginfo = groupFieldInfo.get(fieldName)
    if (!ginfo || !ginfo.col?.group) return undefined
    if (node && typeof node.level === 'number' && node.level >= 0) {
      if (node.level === ginfo.level) return parseFallbackValue(node.values?.[ginfo.pos])
      if (node.level > ginfo.level) {
        let n = node
        while (n && n.level > ginfo.level) n = n.parent
        return n && n.level === ginfo.level ? parseFallbackValue(n.values?.[ginfo.pos]) : null
      }
    }
    const source = kind === 'grandtotal' || !node || node.level < 0 ? root : node
    return groupLevelAgg(source, ginfo.level, ginfo.pos, 'sum')
  }
  // aggregateFallback (ADR-231): значение в итоге группы, когда агрегат выражения пуст
  // (все значения выражения в строках пустые). Выражение считается в области групповых
  // полей строки итога, например prod_value или константа 1.
  const fallbackAggregateValue = (col, node, kind) => {
    const expr = typeof col.aggregateFallback === 'string' ? col.aggregateFallback.trim() : ''
    if (!expr) return null
    const resolveValue = (name) => {
      const ref = resolveColumnRef(name)
      const fieldName = ref && !ref.col.expression ? ref.col.field : ref ? undefined : name
      if (ref?.col?.expression) return undefined
      const groupValue = fallbackGroupField(node, kind, fieldName)
      return groupValue !== undefined ? groupValue : undefined
    }
    return evalExpression(expr, {}, null, null, null, resolveValue)
  }
  const emptyAggregateValue = (val) => val === null || val === undefined || val === ''

  const flat = []

  // Группа раскрыта, если её нет в множестве свёрнутых.
  const isOpen = (path) => !collapsed || !collapsed.has(path.join(SEP))

  // Строка группы: предки держат свои значения, в своей колонке — подпись итога.
  // У пары (groupTogether) значения обеих колонок видны, подпись — в первой (ADR-212).
  const fillGroupCells = (row, node, level) => {
    // hideInSubtotal (ADR-228): колонка не выводится в строках подытогов/итогов;
    // подпись уровня ищет первую видимую колонку без этого флага.
    for (let l = 0; l < level; l++) {
      levels[l].columns.forEach(({ index }, pos) => {
        if (columns[index].hideInSubtotal) return
        row.values[index] = node.displayPath[l][pos]
      })
    }
    const own = levels[level].columns
    own.forEach(({ index }, pos) => {
      if (columns[index].hideInSubtotal) return
      // скрытая групповая колонка остаётся пустой: подпись уходит в первую видимую (ADR-191)
      if (!columns[index].hidden) row.values[index] = node.values[pos]
    })
    const ownLabel = own.filter(({ index }) => !columns[index].hideInSubtotal)
    const labelCell = ownLabel.find(({ index }) => !columns[index].hidden) || ownLabel[0]
    if (labelCell) row.values[labelTarget(labelCell.index)] = subtotalText(node.values[0])
  }

  // groupTotal (ADR-221): в детальной строке считаем колонку по ближайшей группе строки,
  // а не по самой строке; groupTotalLevel / второй аргумент groupSum() выбирают группу
  // вышестоящего уровня (ADR-224). Строка подытога уровня L видит уровни <= L, общий итог
  // для явного уровня пуст; без уровня действует прежняя семантика.
  const makeRow = (kind, level, node, acc, rowScope, groupAcc) => {
    const values = new Array(columns.length)
    const totalAcc = acc || (rowScope ? groupAcc : null)
    const explicitLevelOf = (col) =>
      typeof col.groupTotalLevel === 'string' && col.groupTotalLevel.trim() !== '' ? col.groupTotalLevel : null
    const resolveGroup = (levelField, name) => resolveGroupForNode(node, levelField, name)
    columns.forEach((col, i) => {
      const explicitLevel = explicitLevelOf(col)
      if (col.group) {
        // детальная строка несёт своё значение (объединение покажет его на первой строке блока);
        // в строках итогов значения групп заполняет fillGroupCells
        if (rowScope) {
          if (col.expression) {
            const arr = groupValues.get(i)
            const idx = rowIndexById.get(rowScope)
            values[i] = arr && idx !== undefined ? arr[idx] : evaluateRowExpression(col.expression, rowScope)
          } else values[i] = col.field ? rowScope[col.field] : null
        } else {
          const info = groupColumnInfo.get(i)
          const aggText = col.aggregateText ?? col.aggregate_text
          if (col.hideInSubtotal) {
            values[i] = ''
          } else if (aggText !== undefined && (kind === 'grandtotal' || (info && node && node.level < info.level))) {
            // Текст в строке итога у групповой колонки-потомка (ADR-228, ADR-235):
            // {value} — значение группы-предка, {min:field}/{max:field} — границы по строкам группы.
            values[i] = renderAggregateText(String(aggText), node, kind)
          } else if (info && col.aggregate) {
            let totalValue
            if (kind === 'grandtotal') {
              totalValue = groupLevelAgg(root, info.level, info.pos, col.aggregate)
            } else if (node && typeof node.level === 'number' && node.level >= 0 && node.level < info.level) {
              totalValue = groupLevelAgg(node, info.level, info.pos, col.aggregate)
            } else {
              totalValue = ''
            }
            if (emptyAggregateValue(totalValue) && typeof col.aggregateFallback === 'string' && col.aggregateFallback.trim()) {
              totalValue = fallbackAggregateValue(col, node, kind)
            }
            values[i] = totalValue
          } else {
            values[i] = ''
          }
        }
      } else if (!rowScope && (col.aggregateText || col.aggregate_text)) {
        // В строке итога вместо агрегата или выражения — текст из шаблона (ADR-190, ADR-235);
        // {value} — значение группы, {min:field}/{max:field} — границы по строкам группы.
        values[i] = renderAggregateText(String(col.aggregateText ?? col.aggregate_text), node, kind)
      } else if (col.expression) {
        const exprNode = kind === 'grandtotal' ? root : node
        if (kind !== 'detail' && col.aggregate) {
          // Подытог/общий итог вычисляемой колонки: агрегируем значения выражения по
          // детальным строкам группы, как это делают колонки со значениями (ADR-225).
          const source = explicitLevel ? targetNodeFor(exprNode, explicitLevel) : exprNode
          let totalValue = source ? aggAccValue(exprAccOf(source, col, i), col.aggregate) : null
          if (emptyAggregateValue(totalValue) && typeof col.aggregateFallback === 'string' && col.aggregateFallback.trim()) {
            totalValue = fallbackAggregateValue(col, node, kind)
          }
          values[i] = totalValue
        } else if (explicitLevel) {
          const target = targetAcc(node, explicitLevel)
          // нет группы выбранного уровня у этой строки — ячейка пустая
          const resolveValue = rowScope ? (name, row) => resolveRowReference(name, row, node) : undefined
          values[i] = target
            ? evalExpression(col.expression, rowScope, target, target, resolveGroup, resolveValue)
            : null
        } else {
          const exprAcc = col.groupTotal && rowScope ? totalAcc : acc
          const resolveValue = rowScope ? (name, row) => resolveRowReference(name, row, node) : undefined
          values[i] = evalExpression(col.expression, rowScope, exprAcc, totalAcc, resolveGroup, resolveValue)
        }
      } else if (rowScope) {
        if (explicitLevel) {
          const target = targetAcc(node, explicitLevel)
          values[i] = target && col.aggregate ? aggValue(target, col.aggregate, col.field) : null
        } else if (col.groupTotal && col.aggregate && totalAcc) {
          values[i] = aggValue(totalAcc, col.aggregate, col.field)
        } else {
          // у колонки-«только текст» нет field: в детальной строке ячейка пустая (ADR-190)
          values[i] = col.field ? rowScope[col.field] : null
        }
      } else if (col.aggregate) {
        if (explicitLevel) {
          const target = targetAcc(node, explicitLevel)
          values[i] = target ? aggValue(target, col.aggregate, col.field) : null
        } else {
          values[i] = aggValue(acc, col.aggregate, col.field)
        }
      } else {
        values[i] = null
      }
    })
    return {
      kind,
      level,
      groupId: node ? node.path.join(SEP) : 'grand',
      groupPath: node ? node.path : [],
      values,
      totals: acc
    }
  }

  const pushSubtotal = (node) => {
    const acc = accOf(node)
    const row = makeRow('subtotal', node.level, node, acc, null)
    fillGroupCells(row, node, node.level)
    flat.push(row)
  }

  const walk = (node, visible) => {
    const isLeaf = node.children.size === 0
    const childrenVisible = visible && isOpen(node.path)

    // Детали, подгруженные по требованию (ADR-65): у серверной агрегации в модели одна
    // строка на группу, раскрывать нечего. Загруженные строки показываем как детальные,
    // а итог группы берём из серверной строки — он посчитан по всем строкам, а не по
    // загруженной части (она может быть обрезана лимитом).
    const lazy = isLeaf && opts.details ? opts.details.get(node.path.join(SEP)) : null
    if (lazy && lazy.rows?.length) {
      const open = isOpen(node.path)
      if (visible && open) {
        const groupAcc = needsGroupAcc ? accOf(node) : null
        for (const r of lazy.rows) flat.push(makeRow('detail', levels.length, node, null, r, groupAcc))
        const serverRow = node.details[0] || {}
        const row = makeRow('subtotal', node.level, node, null, serverRow)
        fillGroupCells(row, node, node.level)
        flat.push(row)
      } else if (visible) {
        pushSubtotal(node)
      }
      return
    }

    if (isLeaf) {
      const open = isOpen(node.path)
      if (visible && open) {
        const groupAcc = needsGroupAcc ? accOf(node) : null
        for (const r of node.details) flat.push(makeRow('detail', levels.length, node, null, r, groupAcc))
      }
      // свёрнутый лист показывает только свой итог — независимо от subtotal:true
      if (visible && (!open || subtotalLevels.has(node.level))) pushSubtotal(node)
      return
    }

    if (!childrenVisible) {
      // свёрнутая группа: показываем только её итог
      if (visible) pushSubtotal(node)
      return
    }

    for (const child of node.children.values()) walk(child, visible)
    if (subtotalLevels.has(node.level)) pushSubtotal(node)
  }

  // Плоская таблица (нет групповых колонок): все строки — детальные, в порядке набора.
  // Раньше обход шёл по root.children, а при пустом списке групповых полей там ничего нет —
  // и в книгу попадали только шапка и ИТОГО (ADR-95).
  if (!levels.length) {
    const groupAcc = needsGroupAcc ? rootAcc : null
    for (const r of rows) flat.push(makeRow('detail', 0, null, null, r, groupAcc))
  } else {
    for (const child of root.children.values()) walk(child, true)
  }

  if (grandTotal) {
    const row = makeRow('grandtotal', -1, { key: '', path: [], values: [] }, rootAcc, null)
    // «ИТОГО» в первой колонке — и в группированной, и в плоской таблице (как на экране)
    row.values[labelTarget(0)] = grandTotalLabel
    flat.push(row)
  }

  const merges = computeMerges(flat, levels, columns)

  return {
    rows: flat,
    merges,
    total: rootAcc,
    groupFields,
    groupLevels: levels.map((level) => level.columns.map(({ col }) => col.field)),
    buildMs: performance.now() - started,
    sourceRows: rows.length
  }
}

/**
 * Значение выражения в контексте одной строки (плоская таблица без группировки).
 * Агрегат по одной строке равен её значению; null-значение даёт null (как в группе).
 */
export function rowAccumulator(expression, row) {
  const acc = {}
  for (const m of String(expression).matchAll(/[a-zA-Z_][a-zA-Z0-9_]*/g)) {
    const name = m[0]
    if (FUNCS.has(name) || acc[name]) continue
    const raw = row?.[name]
    const v = Number(raw)
    acc[name] =
      raw === null || raw === undefined || raw === '' || !Number.isFinite(v)
        ? { sum: 0, count: 0, min: null, max: null, distinct: 0 }
        : { sum: v, count: 1, min: v, max: v, distinct: 1 }
  }
  return acc
}

export function evaluateRowExpression(expression, row) {
  return evalExpression(expression, row, rowAccumulator(expression, row))
}

export function computeMerges(flat, groupLevels, columns = []) {
  const levels = Array.isArray(groupLevels)
    ? groupLevels
    : Array.from({ length: groupLevels }, (_, i) => ({ columns: [{ index: i }] }))
  const merges = []
  // строка итога уровня L участвует в объединениях уровней выше L (её предки),
  // но не в своём уровне — иначе подпись «Итого …» спрячется под объединением
  const member = (row, level) =>
    row.kind === 'detail' || (row.kind === 'subtotal' && level < row.groupPath.length - 1)

  for (let g = 0; g < levels.length; g++) {
    let start = 0
    while (start < flat.length) {
      if (!member(flat[start], g)) {
        start++
        continue
      }
      const prefix = flat[start].groupPath.slice(0, g + 1).join(SEP)
      let end = start + 1
      while (end < flat.length) {
        const next = flat[end]
        if (!member(next, g)) break
        if (next.groupPath.slice(0, g + 1).join(SEP) !== prefix) break
        end++
      }
      if (end - start > 1) {
        // у пары (groupTogether) объединяются все её колонки одним интервалом (ADR-212)
        for (const { index } of levels[g].columns) {
          merges.push({ row: start, col: index, rowspan: end - start, colspan: 1 })
        }
      }
      start = end
    }
  }
  // groupTotal / groupTotalLevel (ADR-221/224): одна и та же сумма группы на детальных
  // строках — объединяем вертикально на строки выбранной группы; подытоги не входят.
  const levelByField = new Map()
  levels.forEach((level, li) => {
    for (const col of level?.columns || []) {
      const field = col?.col?.field
      if (field && !levelByField.has(field)) levelByField.set(field, li)
    }
  })
  const totalCols = columns
    .map((col, index) => ({ col, index }))
    .filter(({ col }) => col && !col.group && (col.aggregate || col.expression) && (col.groupTotal || col.groupTotalLevel))
  for (const { col, index } of totalCols) {
    const hasExplicit = typeof col.groupTotalLevel === 'string' && col.groupTotalLevel.trim() !== ''
    const targetLevel = hasExplicit ? levelByField.get(col.groupTotalLevel) : levels.length - 1
    if (hasExplicit && targetLevel === undefined) continue
    const prefixLen = targetLevel === undefined || targetLevel < 0 ? 0 : targetLevel + 1
    let start = 0
    while (start < flat.length) {
      if (flat[start].kind !== 'detail') {
        start++
        continue
      }
      const prefix = flat[start].groupPath.slice(0, prefixLen).join(SEP)
      let end = start + 1
      while (
        end < flat.length &&
        flat[end].kind === 'detail' &&
        flat[end].groupPath.slice(0, prefixLen).join(SEP) === prefix
      ) {
        end++
      }
      if (end - start > 1) merges.push({ row: start, col: index, rowspan: end - start, colspan: 1 })
      start = end
    }
  }
  return merges
}

/**
 * Данные для диаграммы по тем же правилам агрегации, что и таблица (Ф3.2):
 * категория = xField, необязательная серия = seriesField, значение = aggregate(yField).
 * Один проход по строкам, без повторных обходов на каждую серию.
 * @returns {{categories: string[], series: Array<{name: string, data: Array<number|null>}>}}
 */
export function aggregateSeries(rows, { xField, seriesField, yField, aggregate = 'sum' }) {
  const norm = (v) => (v === null || v === undefined || v === '' ? '(пусто)' : String(v))
  const categories = []
  const catIndex = new Map()
  const bySeries = new Map() // имя серии → массив ячеек {sum,count,min,max}

  for (const row of rows) {
    const x = norm(row[xField])
    let ci = catIndex.get(x)
    if (ci === undefined) {
      ci = categories.length
      catIndex.set(x, ci)
      categories.push(x)
      for (const arr of bySeries.values()) arr.push(null)
    }

    const name = seriesField ? norm(row[seriesField]) : ''
    let arr = bySeries.get(name)
    if (!arr) {
      arr = new Array(categories.length).fill(null)
      bySeries.set(name, arr)
    }

    const v = Number(row[yField])
    if (!Number.isFinite(v)) continue
    const cell = arr[ci] ?? { sum: 0, count: 0, min: Infinity, max: -Infinity }
    cell.sum += v
    cell.count++
    if (v < cell.min) cell.min = v
    if (v > cell.max) cell.max = v
    arr[ci] = cell
  }

  const pick = (c) => {
    if (c === null) return null
    switch (aggregate) {
      case 'avg':
        return c.sum / c.count
      case 'count':
        return c.count
      case 'min':
        return c.min
      case 'max':
        return c.max
      default:
        return c.sum
    }
  }

  return {
    categories,
    series: [...bySeries.entries()].map(([name, arr]) => ({
      name: name || yField || 'value',
      data: arr.map(pick)
    }))
  }
}

export default buildTableModel
