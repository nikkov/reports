// Ядро табличной модели отчёта (Ф2a): дерево группировок, агрегаты по областям,
// строки подытогов и общий итог, вычисляемые колонки. Один источник истины (ADR-1):
// всё, включая объединения, выводится из массива строк.
import { evaluate } from './expr.js'

const FUNCS = new Set(['sum', 'avg', 'min', 'max', 'count', 'countDistinct', 'groupSum', 'groupAvg', 'groupMin', 'groupMax', 'groupCount', 'groupCountDistinct'])

const SEP = '\u0001'

function isNullKey(v) {
  return v === null || v === undefined || v === ''
}

// Уровни группировки: обычная группа открывает уровень, groupTogether добавляет колонку
// в текущий уровень — значения пары образуют одну группу (ADR-212).
export function groupLevelsOf(columns) {
  const levels = []
  columns.forEach((col, index) => {
    if (!col.group) return
    if (col.groupTogether && levels.length) {
      levels[levels.length - 1].columns.push({ col, index })
    } else {
      levels.push({ columns: [{ col, index }], subtotal: false })
    }
    if (col.subtotal) levels[levels.length - 1].subtotal = true
  })
  return levels
}

const LEVEL_SEP = '\u0002'

function groupRawValue(col, row) {
  // Групповая колонка может быть вычисляемой (ADR-227): ключ группы — значение expression.
  if (typeof col.expression === 'string' && col.expression) return evaluateRowExpression(col.expression, row)
  return row[col.field]
}

function levelValues(level, row, nullLabel) {
  return level.columns.map(({ col }) => {
    const raw = groupRawValue(col, row)
    return isNullKey(raw) ? nullLabel : String(raw)
  })
}

function buildTree(rows, levels, nullLabel) {
  const root = { level: -1, path: [], displayPath: [], children: new Map(), details: [] }
  for (const row of rows) {
    let node = root
    for (let d = 0; d < levels.length; d++) {
      const values = levelValues(levels[d], row, nullLabel)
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
function aggregateFields(columns) {
  const fields = new Set()
  for (const col of columns) {
    if (col.field && col.aggregate) fields.add(col.field)
    if (col.expression) {
      for (const m of col.expression.matchAll(/(?:groupSum|groupAvg|groupMin|groupMax|groupCount|groupCountDistinct|sum|avg|min|max|count|countDistinct)\s*\(\s*([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
        fields.add(m[1])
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

function evalExpression(expression, rowScope, acc, groupAcc, resolveGroup) {
  // Обычные агрегаты берут acc области (в детальной строке — саму строку), groupSum()
  // без уровня — ближайшую группу строки (ADR-223), с уровнем — итог указанной группы (ADR-224).
  const normalAcc = acc || (rowScope ? rowAccumulator(expression, rowScope) : null)
  try {
    return evaluate(expression, {
      field: (name) => (rowScope ? rowScope[name] : undefined),
      agg: (fn, name) => (normalAcc ? aggValue(normalAcc, fn, name) : undefined),
      groupAgg: (fn, name, level) => {
        if (level) {
          const a = resolveGroup ? resolveGroup(level) : null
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
  const fields = aggregateFields(columns)
  const aggCols = columns.filter((c) => c.aggregate && c.field)
  const exprCols = columns.filter((c) => c.expression)
  const groupLevelByField = new Map()
  const groupColumnInfo = new Map()
  levels.forEach((level, li) => {
    level.columns.forEach(({ col, index }, pos) => {
      if (col.field && !groupLevelByField.has(col.field)) groupLevelByField.set(col.field, li)
      groupColumnInfo.set(index, { level: li, pos })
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

  const root = buildTree(rows, levels, nullLabel)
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

  const evalDetailExpr = (col, rowScope, node, groupAcc) => {
    const explicitLevel =
      typeof col.groupTotalLevel === 'string' && col.groupTotalLevel.trim() !== '' ? col.groupTotalLevel : null
    const nearest = groupAcc ?? (node ? accOf(node) : null)
    const resolveGroup = (levelField) => targetAcc(node, levelField)
    if (explicitLevel) {
      const target = targetAcc(node, explicitLevel)
      return target ? evalExpression(col.expression, rowScope, target, target, resolveGroup) : null
    }
    const exprAcc = col.groupTotal ? nearest : null
    return evalExpression(col.expression, rowScope, exprAcc, nearest, resolveGroup)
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
  const groupLevelAgg = (source, colLevel, pos, fn) => {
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
    return aggAccValue(acc, fn)
  }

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
    const resolveGroup = (levelField) => targetAcc(node, levelField)
    columns.forEach((col, i) => {
      const explicitLevel = explicitLevelOf(col)
      if (col.group) {
        // детальная строка несёт своё значение (объединение покажет его на первой строке блока);
        // в строках итогов значения групп заполняет fillGroupCells
        if (rowScope) {
          if (col.expression) values[i] = evaluateRowExpression(col.expression, rowScope)
          else values[i] = col.field ? rowScope[col.field] : null
        } else {
          const info = groupColumnInfo.get(i)
          const aggText = col.aggregateText ?? col.aggregate_text
          if (col.hideInSubtotal) {
            values[i] = ''
          } else if (aggText !== undefined && (kind === 'grandtotal' || (info && node && node.level < info.level))) {
            // Текст в строке итога у групповой колонки-потомка (ADR-228): {value} — значение
            // группы-предка (первое значение уровня подытога), в общем итоге без {value}.
            const tpl = String(aggText)
            const value = node && node.level >= 0 ? node.values?.[0] ?? '' : ''
            values[i] = tpl.includes('{value}') && !value ? '' : tpl.split('{value}').join(value)
          } else if (info && col.aggregate) {
            if (kind === 'grandtotal') {
              values[i] = groupLevelAgg(root, info.level, info.pos, col.aggregate)
            } else if (node && typeof node.level === 'number' && node.level >= 0 && node.level < info.level) {
              values[i] = groupLevelAgg(node, info.level, info.pos, col.aggregate)
            } else {
              values[i] = ''
            }
          } else {
            values[i] = ''
          }
        }
      } else if (!rowScope && (col.aggregateText || col.aggregate_text)) {
        // В строке итога вместо агрегата или выражения — текст из шаблона (ADR-190);
        // {value} — значение группы, в общем итоге его нет
        const tpl = String(col.aggregateText ?? col.aggregate_text)
        // {value} привязан к группе: в общем итоге ключа нет, и ячейка остаётся пустой
        values[i] = tpl.includes('{value}') && (!node || !node.key) ? '' : tpl.split('{value}').join(node?.values?.[0] ?? '')
      } else if (col.expression) {
        const exprNode = kind === 'grandtotal' ? root : node
        if (kind !== 'detail' && col.aggregate) {
          // Подытог/общий итог вычисляемой колонки: агрегируем значения выражения по
          // детальным строкам группы, как это делают колонки со значениями (ADR-225).
          const source = explicitLevel ? targetNodeFor(exprNode, explicitLevel) : exprNode
          values[i] = source ? aggAccValue(exprAccOf(source, col, i), col.aggregate) : null
        } else if (explicitLevel) {
          const target = targetAcc(node, explicitLevel)
          // нет группы выбранного уровня у этой строки — ячейка пустая
          values[i] = target
            ? evalExpression(col.expression, rowScope, target, target, resolveGroup)
            : null
        } else {
          const exprAcc = col.groupTotal && rowScope ? totalAcc : acc
          values[i] = evalExpression(col.expression, rowScope, exprAcc, totalAcc, resolveGroup)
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
