// Контекстное меню добавления в редакторе шаблона (ADR-207).
// Здесь вся чистая логика: «в каком разделе стоит курсор» (дерево lezer), «что вставить»
// (готовые JSON-сниппеты), правила имён новых элементов и состояние пунктов меню.
// Компонент админки только показывает меню, спрашивает имя и применяет вставку к документу.

import { jsonLanguage } from '@codemirror/lang-json'

// Разделы, в которых работает меню. Порядок — как в шаблоне и документации.
export const SECTION_KEYS = ['params', 'datasets', 'connections', 'blocks', 'styles', 'tags', 'accessRoles']

export const SECTION_TITLES = {
  root: 'Добавить секцию',
  blocks: 'Добавить блок',
  params: 'Добавить параметр',
  datasets: 'Добавить набор данных',
  connections: 'Добавить соединение',
  styles: 'Добавить стиль',
  tags: 'Добавить тег',
  accessRoles: 'Добавить роль'
}

// Недостающие секции, которые можно вернуть из меню в корне шаблона.
export const ROOT_SECTIONS = ['params', 'datasets', 'connections', 'styles', 'blocks']

// Имя нового элемента: раздел, подпись поля, шаблон имени и заготовка имени.
const NAME_RULES = {
  params: { label: 'Имя параметра', pattern: /^[a-z][a-z0-9_]*$/, hint: 'латиница в нижнем регистре, цифры и _', prefix: 'param' },
  datasets: { label: 'Имя набора', pattern: /^[a-z0-9][a-z0-9_-]*$/, hint: 'латиница в нижнем регистре, цифры, «-» и «_»', prefix: 'dataset' },
  connections: { label: 'Имя соединения', pattern: /^[a-z0-9][a-z0-9_-]*$/, hint: 'латиница в нижнем регистре, цифры, «-» и «_»', prefix: 'connection' },
  tags: { label: 'Тег', pattern: /\S/, hint: 'непустая строка', prefix: 'тег' },
  accessRoles: { label: 'Ключ роли', pattern: /^[a-z][a-z0-9_-]{1,31}$/, hint: '2…32 символа: латиница в нижнем регистре, цифры, «-» и «_»', prefix: 'role' }
}

const isRootChild = (node) =>
  node && node.parent && node.parent.name === 'Object' && node.parent.parent && node.parent.parent.name === 'JsonText'

function propertyName(doc, property) {
  const child = property.firstChild
  if (!child || child.name !== 'PropertyName') return ''
  const raw = doc.slice(child.from, child.to)
  try {
    return JSON.parse(raw)
  } catch {
    return ''
  }
}

function findRootObject(tree) {
  let node = tree.topNode.firstChild
  while (node && node.name !== 'Object') node = node.nextSibling
  return node && node.name === 'Object' ? node : null
}

function detectSection(doc, tree, at) {
  let node = tree.resolveInner(at, -1)
  while (node) {
    if (node.name === 'Property' && isRootChild(node)) {
      const name = propertyName(doc, node)
      const value = node.lastChild
      if (SECTION_KEYS.includes(name) && value && (value.name === 'Array' || value.name === 'Object')) {
        return { section: name, kind: value.name, valueFrom: value.from, valueTo: value.to }
      }
    }
    if ((node.name === 'Array' || node.name === 'Object') && node.parent && node.parent.name === 'Property' && isRootChild(node.parent)) {
      const name = propertyName(doc, node.parent)
      if (SECTION_KEYS.includes(name)) {
        return { section: name, kind: node.name, valueFrom: node.from, valueTo: node.to }
      }
    }
    node = node.parent
  }
  return null
}

/**
 * Где стоит курсор: в каком разделе шаблона и какое значение этого раздела.
 * Правый клик по отступу перед `"blocks": [` даёт в дереве корень — поэтому если точка
 * не попала в раздел, пробуем конец той же строки: там уже стоит значение раздела.
 * @returns {null | {section: string, kind: 'Array'|'Object', valueFrom: number, valueTo: number}}
 */
export function parseContext(doc, pos) {
  if (!doc || !doc.trim()) return null
  // Меню показываем только на валидном JSON: иначе дерево разбора содержит ошибки,
  // а границы разделов и имена ключей могут быть прочитаны неверно.
  try {
    JSON.parse(doc)
  } catch {
    return null
  }
  let tree
  try {
    tree = jsonLanguage.parser.parse(doc)
  } catch {
    return null
  }
  const root = findRootObject(tree)
  if (!root) return null
  const at = Math.max(0, Math.min(pos, doc.length - 1))
  const direct = detectSection(doc, tree, at)
  if (direct) return direct
  const lineStart = doc.lastIndexOf('\n', Math.max(0, at - 1)) + 1
  let lineEnd = doc.indexOf('\n', at)
  if (lineEnd < 0) lineEnd = doc.length
  if (lineEnd - 1 > lineStart) {
    const onLine = detectSection(doc, tree, lineEnd - 1)
    if (onLine) return onLine
  }
  // Курсор в корне шаблона, но вне разделов: можно вернуть удалённую секцию.
  let top = tree.resolveInner(at, -1)
  while (top && !(top.name === 'Object' && top.parent && top.parent.name === 'JsonText')) top = top.parent
  if (top) return { section: 'root', kind: 'Object', valueFrom: top.from, valueTo: top.to }
  return null
}

function lineIndentAt(doc, index) {
  const start = doc.lastIndexOf('\n', Math.max(0, index - 1)) + 1
  const m = /^[ \t]*/.exec(doc.slice(start))
  return m ? m[0] : ''
}

const serialize = (value) => JSON.stringify(value, null, 2)

/**
 * Текст для вставки в найденную позицию: запятая, переводы строк и отступ уровня массива/объекта.
 * Возвращает { from, to, insert, anchor }: from/to — заменяемый диапазон между последним
 * элементом и закрывающей скобкой (там лежат пробелы и переводы строк), anchor — курсор.
 */
export function buildInsertion(doc, context, key, value) {
  const bracket = context.valueTo - 1 // закрывающая скобка раздела
  // Всё, что стоит между последним элементом и скобкой, — пробелы/переводы строк: их заменяем,
  // иначе запятая встанет после отступа и получится «} ,\n» на отдельной строке.
  let from = bracket
  while (from > context.valueFrom + 1 && /\s/.test(doc[from - 1])) from -= 1
  const indent = lineIndentAt(doc, bracket)
  const itemIndent = indent + '  '
  const inner = doc.slice(context.valueFrom + 1, bracket)
  const nonEmpty = inner.trim().length > 0
  let body
  if (context.kind === 'Array') {
    body = serialize(value)
  } else {
    body = `${JSON.stringify(key)}: ${serialize(value)}`
  }
  const indented = body.split('\n').map((line) => itemIndent + line).join('\n')
  const insert = `${nonEmpty ? ',' : ''}\n${indented}\n${indent}`
  return { from, to: bracket, insert, anchor: from + (nonEmpty ? 1 : 0) + 1 + itemIndent.length }
}

const restConnectionKey = (template) =>
  Object.keys(template.connections || {}).find((key) => (template.connections[key].kind || 'postgres') === 'rest')

const templateHas = (value) => value !== undefined && value !== null

/**
 * Пункты меню для раздела: подпись, признак недоступности и причина.
 * @returns {Array<{id: string, label: string, disabled: string|null}>}
 */
export function menuItems(section, template) {
  const datasets = Object.keys(template.datasets || {})
  const styles = template.styles || {}
  const noDataset = datasets.length ? null : 'сначала добавьте набор данных'
  switch (section) {
    case 'blocks':
      return [
        { id: 'text', label: 'Текстовый блок', disabled: null },
        { id: 'table', label: 'Таблица', disabled: noDataset },
        { id: 'chart', label: 'Диаграмма', disabled: noDataset }
      ]
    case 'params':
      return [
        { id: 'date', label: 'Параметр: дата', disabled: null },
        { id: 'datetime', label: 'Параметр: дата и время', disabled: null },
        { id: 'int', label: 'Параметр: число', disabled: null },
        { id: 'text', label: 'Параметр: текст', disabled: null },
        { id: 'lookup', label: 'Параметр: справочник', disabled: noDataset },
        { id: 'static', label: 'Параметр: статический список', disabled: null }
      ]
    case 'datasets':
      return [
        { id: 'sql', label: 'Набор: SQL', disabled: null },
        {
          id: 'rest',
          label: 'Набор: REST',
          disabled: restConnectionKey(template) ? null : 'нужно соединение kind=rest'
        },
        { id: 'join', label: 'Набор: объединение (join)', disabled: datasets.length >= 2 ? null : 'нужно минимум два набора' }
      ]
    case 'connections':
      return [
        { id: 'postgres', label: 'Соединение: PostgreSQL', disabled: null },
        { id: 'rest', label: 'Соединение: REST', disabled: null }
      ]
    case 'styles':
      return [
        { id: 'preset-compact', label: 'Пресет compact', disabled: templateHas(styles.preset) ? 'preset уже задан' : null },
        { id: 'preset-print', label: 'Пресет print', disabled: templateHas(styles.preset) ? 'preset уже задан' : null },
        { id: 'preset-dark', label: 'Пресет dark', disabled: templateHas(styles.preset) ? 'preset уже задан' : null },
        { id: 'font', label: 'Шрифт (13 px)', disabled: templateHas(styles.font) ? 'font уже задан' : null },
        { id: 'header', label: 'Зона header (полужирный)', disabled: templateHas(styles.header) ? 'header уже задан' : null }
      ]
    case 'tags':
      return [{ id: 'tag', label: 'Тег', disabled: null }]
    case 'accessRoles':
      return [{ id: 'role', label: 'Ключ роли', disabled: null }]
    default:
      return []
  }
}

/**
 * Пункты меню в корне: только недостающие секции.
 */
export function rootMenuItems(template) {
  return ROOT_SECTIONS.map((key) => ({
    id: key,
    label: `Секция «${key}»`,
    disabled: templateHas(template[key]) ? 'секция уже объявлена' : null
  }))
}

/**
 * Значение нового элемента раздела.
 * @returns {{key?: string, value: any}}
 */
export function snippetFor(section, id, template, name) {
  const datasets = Object.keys(template.datasets || {})
  const restConn = restConnectionKey(template)
  const byId = {
    'blocks:text': () => ({ value: { type: 'text', text: 'Текст' } }),
    'blocks:table': () => ({ value: { type: 'table', dataKey: datasets[0], columns: [{ field: 'x', title: 'X' }] } }),
    'blocks:chart': () => ({
      value: { type: 'chart', chartType: 'line', dataKey: datasets[0], xField: 'x', yField: 'y' }
    }),
    'params:date': () => ({ value: { name, type: 'date', label: name, source: { kind: 'date' } } }),
    'params:datetime': () => ({ value: { name, type: 'datetime', label: name, source: { kind: 'datetime' } } }),
    'params:int': () => ({ value: { name, type: 'int', label: name } }),
    'params:text': () => ({ value: { name, type: 'text', label: name } }),
    'params:lookup': () => ({
      value: { name, type: 'select', label: name, source: { kind: 'lookup', dataset: datasets[0] } }
    }),
    'params:static': () => ({
      value: { name, type: 'select', label: name, source: { kind: 'static', options: [{ value: 'all', label: 'Все' }] } }
    }),
    'datasets:sql': () => ({ key: name, value: { sql: 'SELECT 1 AS x' } }),
    'datasets:rest': () => ({
      key: name,
      value: {
        connection: restConn,
        rest: { path: '/api', method: 'GET', columns: [{ field: 'x', type: 'text' }] }
      }
    }),
    'datasets:join': () => ({
      key: name,
      value: {
        join: {
          left: { dataset: datasets[0] },
          right: { dataset: datasets[1] },
          on: [{ left: 'id', right: 'id' }],
          columns: [{ field: 'id' }]
        }
      }
    }),
    'connections:postgres': () => ({
      key: name,
      value: {
        kind: 'postgres',
        host: '${PGHOST}',
        port: '${PGPORT}',
        database: '${PGDATABASE}',
        user: '${REP_RO_DB_USER}',
        passwordEnv: 'REP_RO_DB_PASSWORD',
        schema: 'public'
      }
    }),
    'connections:rest': () => ({ key: name, value: { kind: 'rest', baseUrl: 'http://127.0.0.1:8099' } }),
    'styles:preset-compact': () => ({ key: 'preset', value: 'compact' }),
    'styles:preset-print': () => ({ key: 'preset', value: 'print' }),
    'styles:preset-dark': () => ({ key: 'preset', value: 'dark' }),
    'styles:font': () => ({ key: 'font', value: { size: 13 } }),
    'styles:header': () => ({ key: 'header', value: { font: { weight: 600 } } }),
    'tags:tag': () => ({ value: name }),
    'accessRoles:role': () => ({ value: name })
  }
  const build = byId[`${section}:${id}`]
  if (!build) return null
  return build()
}

/** Значение секции, которую возвращают из меню в корне. */
export function sectionValue(key) {
  if (key === 'params') return []
  if (key === 'blocks') return [{ type: 'text', text: 'Текст' }]
  return {}
}

const namesOf = (template, section) => {
  if (section === 'params') return (template.params || []).map((p) => p.name).filter(Boolean)
  if (section === 'datasets') return Object.keys(template.datasets || {})
  if (section === 'connections') return Object.keys(template.connections || {})
  if (section === 'tags') return template.tags || []
  if (section === 'accessRoles') return template.accessRoles || []
  return []
}

/** Заготовка имени: param1, dataset1… — свободная от уже занятых. */
export function suggestedName(section, template) {
  const rule = NAME_RULES[section]
  if (!rule) return ''
  const used = new Set(namesOf(template, section))
  for (let i = 1; i < 1000; i++) {
    const name = `${rule.prefix}${i}`
    if (!used.has(name)) return name
  }
  return rule.prefix
}

export function nameField(section) {
  return NAME_RULES[section] || null
}

/**
 * Проверка имени нового элемента раздела.
 * @returns {string|null} текст ошибки или null, если имя годится
 */
export function validateName(section, name, template) {
  const rule = NAME_RULES[section]
  if (!rule) return null
  const value = String(name || '')
  if (!value) return `${rule.label}: пустое значение`
  if (!rule.pattern.test(value)) return `${rule.label}: ${rule.hint}`
  if (namesOf(template, section).includes(value)) return `«${value}» уже занято`
  if (section === 'connections' && value === 'default') return '«default» — зарезервировано за сервером из окружения'
  return null
}

// === Колонки таблицы (ADR-208) ===
// Правый клик внутри columns/children таблицы: пункты — колонки её набора данных.
// SQL-набор отдаёт колонки через серверную проверку (как «Проверить SQL»), REST и join —
// из собственных объявленных columns шаблона.

const COLUMN_TYPES = new Set(['int', 'float', 'text', 'date', 'bool'])

function objectValueNode(doc, object, name) {
  for (let child = object.firstChild; child; child = child.nextSibling) {
    if (child.name !== 'Property') continue
    if (propertyName(doc, child) === name) return child.lastChild
  }
  return null
}

function stringNodeValue(doc, node) {
  if (!node || node.name !== 'String') return ''
  try {
    return JSON.parse(doc.slice(node.from, node.to))
  } catch {
    return ''
  }
}

function enclosingObject(node) {
  let current = node.parent
  while (current && current.name !== 'Object') current = current.parent
  return current
}

function walkNode(node, visit) {
  visit(node)
  for (let child = node.firstChild; child; child = child.nextSibling) walkNode(child, visit)
}

function detectColumnArray(doc, tree, at) {
  let node = tree.resolveInner(at, -1)
  while (node) {
    if (node.name === 'Property') {
      const name = propertyName(doc, node)
      if ((name === 'columns' || name === 'children') && node.lastChild && node.lastChild.name === 'Array') {
        return node.lastChild
      }
    }
    if (node.name === 'Array' && node.parent && node.parent.name === 'Property') {
      const name = propertyName(doc, node.parent)
      if (name === 'columns' || name === 'children') return node
    }
    node = node.parent
  }
  return null
}

/**
 * Контекст «курсор в колонках таблицы»: куда вставить колонку и какие поля уже заняты.
 * Как и для разделов, правый клик по отступу перед `"columns": [` даёт корень — тогда
 * пробуем конец той же строки.
 * @returns {null | {kind: 'Array', valueFrom: number, valueTo: number, dataKey: string, usedFields: string[]}}
 */
export function parseColumnContext(doc, pos) {
  if (!doc || !doc.trim()) return null
  try {
    JSON.parse(doc)
  } catch {
    return null
  }
  let tree
  try {
    tree = jsonLanguage.parser.parse(doc)
  } catch {
    return null
  }
  const at = Math.max(0, Math.min(pos, doc.length - 1))
  let columnsArray = detectColumnArray(doc, tree, at)
  if (!columnsArray) {
    const lineStart = doc.lastIndexOf('\n', Math.max(0, at - 1)) + 1
    let lineEnd = doc.indexOf('\n', at)
    if (lineEnd < 0) lineEnd = doc.length
    if (lineEnd - 1 > lineStart) columnsArray = detectColumnArray(doc, tree, lineEnd - 1)
  }
  if (!columnsArray) return null
  // Ближайший объемлющий объект с type: "table" — блок, чей это массив колонок.
  let block = enclosingObject(columnsArray)
  let type = ''
  while (block) {
    type = stringNodeValue(doc, objectValueNode(doc, block, 'type'))
    if (type === 'table') break
    block = enclosingObject(block)
  }
  if (!block || type !== 'table') return null
  const dataKey = stringNodeValue(doc, objectValueNode(doc, block, 'dataKey'))
  const topColumns = objectValueNode(doc, block, 'columns')
  const used = new Set()
  if (topColumns && topColumns.name === 'Array') {
    walkNode(topColumns, (n) => {
      if (n.name !== 'Property' || propertyName(doc, n) !== 'field') return
      const field = stringNodeValue(doc, n.lastChild)
      if (field) used.add(field)
    })
  }
  return {
    kind: 'Array',
    valueFrom: columnsArray.from,
    valueTo: columnsArray.to,
    dataKey,
    usedFields: [...used]
  }
}

const mappedColumnType = (type) => {
  if (COLUMN_TYPES.has(type)) return type
  if (type === 'datetime') return 'text'
  return undefined
}

/** Колонки REST- и join-набора: объявлены в шаблоне, сервер их не выполняет. */
export function declaredDatasetColumns(dataset) {
  const source = dataset && (dataset.rest || dataset.join)
  if (!source || !Array.isArray(source.columns)) return []
  return source.columns
    .filter((col) => col && typeof col.field === 'string' && col.field)
    .map((col) => ({ field: col.field, type: mappedColumnType(col.type) }))
}

/** Новая колонка таблицы: поле, подпись по умолчанию и тип, если он есть в схеме. */
export function columnSnippet(field, type) {
  const mapped = mappedColumnType(type)
  return { field, title: field, ...(mapped ? { type: mapped } : {}) }
}

// === Свойства объектов (ADR-209) ===
// Правый клик внутри объекта JSON (колонка, блок, параметр, набор, соединение, styles)
// предлагает свойства этого объекта, которых ещё нет. Значения — безопасные умолчания,
// проверенные схемой; свойства с обязательными подструктурами (rules, aggregate, drill)
// не предлагаются, пока их не с чем заполнить.

export const PROPERTY_TITLES = {
  column: 'Свойства колонки',
  block: 'Свойства блока',
  param: 'Свойства параметра',
  dataset: 'Свойства набора',
  connection: 'Свойства соединения',
  styles: 'Свойства стилей'
}

const COLUMN_PROPERTIES = {
  group: true,
  subtotal: true,
  hidden: true,
  wrap: true,
  aggregate: 'sum',
  format: 'number',
  type: 'int',
  decimals: 1,
  width: 120,
  align: 'right',
  style: {}
}

const BLOCK_COMMON = { span: 12, card: true }
const BLOCK_PROPERTIES = {
  text: { ...BLOCK_COMMON },
  table: {
    ...BLOCK_COMMON,
    title: 'Таблица',
    height: 360,
    collapsible: true,
    grandTotal: true,
    styles: {}
  },
  chart: {
    ...BLOCK_COMMON,
    title: 'Диаграмма',
    height: 280,
    aggregate: 'sum',
    showValues: true
  },
  kpi: {
    ...BLOCK_COMMON,
    title: 'Показатели',
    height: 170,
    unit: '%',
    decimals: 1,
    goodWhen: 'up',
    compareLabel: 'план'
  },
  legend: { ...BLOCK_COMMON, title: 'Легенда', height: 160 },
  image: { ...BLOCK_COMMON, title: 'Рисунок', alt: 'рисунок', height: 120 }
}

const CONNECTION_PROPERTIES = {
  postgres: {
    host: '${PGHOST}',
    port: '${PGPORT}',
    database: '${PGDATABASE}',
    user: '${REP_RO_DB_USER}',
    passwordEnv: 'REP_RO_DB_PASSWORD',
    schema: 'public',
    sslmode: 'prefer',
    connectTimeout: 5,
    statementTimeoutMs: 5000
  },
  rest: {
    baseUrl: 'http://127.0.0.1:8099',
    timeoutMs: 5000,
    cacheSeconds: 0
  }
}

const STYLES_PROPERTIES = {
  preset: 'compact',
  font: { size: 13 },
  colors: { text: '#222222' },
  layout: { rowHeight: 28 },
  header: { font: { weight: 600 } },
  body: {},
  subtotal: { font: { weight: 600 } },
  grandtotal: { font: { weight: 700 } },
  columns: {},
  palette: {}
}

const propertyNames = (doc, object) => {
  const names = []
  for (let child = object.firstChild; child; child = child.nextSibling) {
    if (child.name === 'Property') names.push(propertyName(doc, child))
  }
  return names
}

function arrayPropertyOf(object) {
  const arr = object.parent
  if (!arr || arr.name !== 'Array' || !arr.parent || arr.parent.name !== 'Property') return ''
  return arr.parent
}

function datasetOrConnectionKind(doc, object) {
  const prop = object.parent
  if (!prop || prop.name !== 'Property' || !prop.parent || prop.parent.name !== 'Object') return null
  const holder = prop.parent
  const holderProp = holder.parent
  if (!holderProp || holderProp.name !== 'Property') return null
  if (!isRootChild(holderProp)) return null
  const holderName = propertyName(doc, holderProp)
  if (holderName === 'datasets') return 'dataset'
  if (holderName === 'connections') return 'connection'
  return null
}

/** Есть ли на строке курсора имя массива-раздела: там работает меню раздела, а не свойств. */
export function arrayPropertyOnLine(doc, pos) {
  const at = Math.max(0, Math.min(pos, doc.length - 1))
  const lineStart = doc.lastIndexOf('\n', Math.max(0, at - 1)) + 1
  let lineEnd = doc.indexOf('\n', at)
  if (lineEnd < 0) lineEnd = doc.length
  const line = doc.slice(lineStart, lineEnd).trimStart()
  return /^"(columns|children|blocks|params|rules)":/.test(line)
}

function makePropertyContext(doc, valueNode, propertyKind) {
  let parsed
  try {
    parsed = JSON.parse(doc.slice(valueNode.from, valueNode.to))
  } catch {
    return null
  }
  return {
    propertyKind,
    valueFrom: valueNode.from,
    valueTo: valueNode.to,
    existing: propertyNames(doc, valueNode),
    object: parsed
  }
}

/**
 * Объект под курсором, для которого есть каталог свойств.
 * @returns {null | {propertyKind: string, valueFrom: number, valueTo: number, existing: string[], object: object}}
 */
export function parsePropertyContext(doc, pos) {
  if (!doc || !doc.trim()) return null
  try {
    JSON.parse(doc)
  } catch {
    return null
  }
  let tree
  try {
    tree = jsonLanguage.parser.parse(doc)
  } catch {
    return null
  }
  const at = Math.max(0, Math.min(pos, doc.length - 1))
  let node = tree.resolveInner(at, -1)
  while (node) {
    if (node.name === 'Property') {
      const value = node.lastChild
      const name = propertyName(doc, node)
      // Курсор на имени массива-раздела — это меню раздела, не свойства объекта.
      if (value && value.name === 'Array' && ['columns', 'children', 'blocks', 'params', 'rules'].includes(name)) return null
      if (value && value.name === 'Object') {
        // Правый клик по имени styles или по имени записи datasets/connections.
        if (name === 'styles' && isRootChild(node)) return makePropertyContext(doc, value, 'styles')
        const holder = node.parent
        if (holder && holder.name === 'Object' && holder.parent && holder.parent.name === 'Property') {
          const holderName = propertyName(doc, holder.parent)
          if ((holderName === 'datasets' || holderName === 'connections') && isRootChild(holder.parent)) {
            return makePropertyContext(doc, value, holderName === 'datasets' ? 'dataset' : 'connection')
          }
        }
      }
    }
    if (node.name === 'Array') return null
    if (node.name === 'Object') {
      let propertyKind = null
      const arrayProp = arrayPropertyOf(node)
      if (arrayProp) {
        const name = propertyName(doc, arrayProp)
        if (name === 'columns' || name === 'children') propertyKind = 'column'
        else if (name === 'blocks') propertyKind = 'block'
        else if (name === 'params') propertyKind = 'param'
      } else {
        propertyKind = datasetOrConnectionKind(doc, node)
        if (!propertyKind) {
          const prop = node.parent
          if (prop && prop.name === 'Property' && propertyName(doc, prop) === 'styles' && isRootChild(prop)) {
            propertyKind = 'styles'
          }
        }
      }
      return propertyKind ? makePropertyContext(doc, node, propertyKind) : null
    }
    node = node.parent
  }
  return null
}

const preview = (value) => {
  const text = JSON.stringify(value)
  return text && text.length > 28 ? `${text.slice(0, 25)}…` : text
}

/** Какие свойства предложить для объекта: каталог по виду, минус уже заданные. */
export function propertyItems(context, template = {}) {
  let catalog = {}
  if (context.propertyKind === 'column') {
    // У колонки-группы (children) свои допустимые ключи узкие — проще не предлагать свойства.
    catalog = Array.isArray(context.object && context.object.children) ? {} : { ...COLUMN_PROPERTIES }
    // Подытог имеет смысл только у групповой колонки — иначе подскажем сначала group.
    if (context.object && context.object.group !== true) delete catalog.subtotal
  } else if (context.propertyKind === 'block') {
    const type = context.object && context.object.type
    catalog = { ...(BLOCK_PROPERTIES[type] || BLOCK_COMMON) }
    if (type === 'chart') {
      const chartType = context.object.chartType
      if (chartType !== 'bar' && chartType !== 'heatmap') delete catalog.showValues
      if (chartType === 'bar') catalog.orientation = 'horizontal'
      if (chartType === 'pie') catalog.donut = true
      if (chartType === 'gauge') {
        catalog.semi = true
        catalog.min = 0
        catalog.max = 100
      }
    }
  } else if (context.propertyKind === 'param') {
    const sourceKind = context.object && context.object.source && context.object.source.kind
    catalog = { label: context.object && context.object.name ? context.object.name : 'Параметр', required: true, default: '' }
    if (sourceKind === 'lookup' || sourceKind === 'static') catalog.multiple = true
    if (sourceKind === 'lookup' && !context.object.multiple) catalog.emptyOption = { value: '', label: 'Все' }
  } else if (context.propertyKind === 'dataset') {
    catalog = { params: {}, styles: {} }
    const connectionKey = Object.keys(template.connections || {})[0]
    if (connectionKey) catalog.connection = connectionKey
  } else if (context.propertyKind === 'connection') {
    const kind = (context.object && context.object.kind) || 'postgres'
    catalog = { ...(CONNECTION_PROPERTIES[kind] || CONNECTION_PROPERTIES.postgres) }
    if (kind === 'rest') delete catalog.kind
  } else if (context.propertyKind === 'styles') {
    catalog = { ...STYLES_PROPERTIES }
  }
  const existing = new Set(context.existing)
  return Object.entries(catalog)
    .filter(([name]) => !existing.has(name))
    .map(([name, value]) => ({
      id: `prop:${name}`,
      name,
      value,
      label: `${name}: ${preview(value)}`,
      disabled: null
    }))
}
