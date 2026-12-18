// Меню свойств объектов шаблона (ADR-209 → ADR-210).
// Объект под курсором определяется по дереву lezer и по месту в шаблоне; каталог свойств
// строится из схемы (`schema.js`), значения — безопасные умолчания. Покрытие сверяется
// тестом: каждое свойство каждой поддерживаемой схемной сущности либо предлагается,
// либо явно перечислено в SKIP с причиной (структура обязательна / поле зависит от данных).

import { jsonLanguage } from '@codemirror/lang-json'
import schema from '../template/schema.js'

const DEFS = schema.$defs
const ROOT_SCHEMA = schema.properties
const isRootChild = (node) =>
  node && node.parent && node.parent.name === 'Object' && node.parent.parent && node.parent.parent.name === 'JsonText'

function propertyName(doc, property) {
  const child = property.firstChild
  if (!child || child.name !== 'PropertyName') return ''
  try {
    return JSON.parse(doc.slice(child.from, child.to))
  } catch {
    return ''
  }
}

export const PROPERTY_TITLES = {
  root: 'Свойства шаблона',
  column: 'Свойства колонки',
  block: 'Свойства блока',
  param: 'Свойства параметра',
  dataset: 'Свойства набора',
  connection: 'Свойства соединения',
  styles: 'Свойства стилей',
  styleObject: 'Свойства оформления',
  font: 'Свойства шрифта',
  colors: 'Свойства цветов',
  layout: 'Свойства раскладки',
  columnStyle: 'Свойства колонки стилей',
  palette: 'Палитра',
  stylesColumns: 'Стили колонок',
  rest: 'Свойства REST-набора',
  restColumn: 'Свойства REST-колонки',
  join: 'Свойства объединения',
  joinSide: 'Сторона объединения',
  joinKey: 'Ключ объединения',
  joinColumn: 'Колонка объединения',
  drill: 'Свойства перехода',
  rule: 'Свойства правила',
  formatObject: 'Свойства формата',
  emptyOption: 'Пустой пункт',
  kpiItem: 'Свойства показателя',
  legendItem: 'Свойства легенды',
  datasetParams: 'Привязки параметров',
  drillParams: 'Параметры перехода',
  mapString: 'Свойства'
}

// Свойства, которые меню не предлагает: обязательная структура или значение, которое
// нельзя осмысленно подставить (зависит от данных/другого объекта).
export const SKIP = {
  root: ['version', 'id', 'title'],
  column: ['field', 'title', 'key', 'expression', 'aggregateFallback', 'groupWith', 'nullText', 'aggregateText', 'aggregate_text', 'children'],
  tableBlock: ['type', 'dataKey', 'columns', 'detailOrder', 'sort', 'aggregate', 'rules', 'drill'],
  textBlock: ['type', 'text'],
  chartBlock: [
    'type',
    'dataKey',
    'chartType',
    'xField',
    'yField',
    'seriesField',
    'dateField',
    'sourceField',
    'targetField',
    'valueField',
    'centerField',
    'goalField',
    'referenceField',
    'lowField',
    'highField',
    'bands',
    'levels',
    'thresholds',
    'zoneColors',
    'reference',
    'bandColor',
    'drill'
  ],
  kpiBlock: ['type', 'dataKey', 'items', 'valueField', 'compareField', 'deltaField', 'sparkField', 'sparkDataKey'],
  legendBlock: ['type', 'items'],
  imageBlock: ['type', 'src', 'alt'],
  param: ['name', 'type', 'source', 'options', 'calc'],
  dataset: ['sql', 'rest', 'join'],
  connection: ['kind', 'auth', 'sslMode'],
  styles: [],
  styleObject: [],
  font: [],
  colors: [],
  layout: [],
  columnStyle: [],
  palette: [],
  stylesColumns: [],
  rest: ['body', 'columns', 'page'],
  restColumn: ['field'],
  join: ['left', 'right', 'on', 'columns'],
  joinSide: ['dataset'],
  joinKey: ['left', 'right'],
  joinColumn: ['field'],
  drill: ['report'],
  rule: ['when', 'apply', 'target'],
  formatObject: ['pattern'],
  emptyOption: [],
  kpiItem: ['valueField', 'compareField', 'deltaField', 'sparkField'],
  legendItem: ['label'],
  datasetParams: [],
  drillParams: [],
  mapString: []
}

const STATIC = {
  font: { family: 'Inter', size: 13, weight: 600, style: 'italic', lineHeight: 1.4 },
  colors: { text: '#222222', background: '#ffffff', border: '#cccccc' },
  layout: {
    rowHeight: 28,
    headerHeight: 32,
    subtotalHeight: 28,
    grandtotalHeight: 28,
    cellPadding: '4px 8px',
    borders: 'horizontal',
    zebra: true,
    stripeColor: '#f4f6fa',
    tableLayout: 'auto',
    numericAlign: 'right'
  },
  styleObject: { font: { size: 13 }, colors: { text: '#222222' }, align: 'left', verticalAlign: 'middle', padding: '4px 8px' },
  columnStyle: {
    width: 120,
    minWidth: 60,
    maxWidth: 600,
    align: 'right',
    headerAlign: 'center',
    font: { size: 13 },
    colors: { text: '#222222' },
    padding: '4px 8px',
    format: 'number'
  },
  styles: {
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
  },
  rest: { path: '/api', method: 'GET', query: {}, headers: {}, dependsOn: [], dedupe: true, rowsPath: '' },
  restColumn: { path: 'value.dval', type: 'float', title: 'X', as: 'x' },
  join: { type: 'inner' },
  joinKey: { type: 'text' },
  joinColumn: { as: 'id', title: 'ID', type: 'int' },
  drill: { label: 'Подробнее', params: {} },
  rule: { scope: 'cell', zones: ['detail'], priority: 0 },
  formatObject: {
    style: 'number',
    decimals: 2,
    group: ' ',
    decimal: '.',
    prefix: '',
    suffix: '',
    negative: 'minus',
    utcToLocal: true
  },
  emptyOption: { value: '', label: 'Все' },
  kpiItem: { title: 'Показатель', unit: '%', decimals: 1, goodWhen: 'up', compareLabel: 'план' },
  legendItem: { color: '#333333', shape: 'circle', series: 'Серия' }
}

const COLUMN_PROPERTIES = {
  group: true,
  subtotal: true,
  hideInSubtotal: true,
  hidden: true,
  wrap: true,
  aggregate: 'sum',
  format: 'number',
  type: 'int',
  groupTotal: true,
  groupTotalLevel: '',
  decimals: 1,
  width: 120,
  align: 'right',
  style: {}
}

const BLOCK_COMMON = { span: 12, card: true }
const BLOCK_PROPERTIES = {
  text: { ...BLOCK_COMMON, width: 'full' },
  table: {
    ...BLOCK_COMMON,
    title: 'Таблица',
    height: 360,
    grandTotalLabel: 'ИТОГО',
    subtotalLabel: 'Итого',
    collapsible: true,
    grandTotal: true,
    nullText: '—',
    width: 'full',
    styles: {}
  },
  chart: { ...BLOCK_COMMON, title: 'Диаграмма', height: 280, aggregate: 'sum', unit: '%', width: 'full' },
  kpi: {
    ...BLOCK_COMMON,
    title: 'Показатели',
    height: 170,
    unit: '%',
    decimals: 1,
    goodWhen: 'up',
    compareLabel: 'план',
    width: 'full'
  },
  legend: { ...BLOCK_COMMON, title: 'Легенда', height: 160, width: 'full' },
  image: { ...BLOCK_COMMON, title: 'Рисунок', height: 160, fit: 'contain', align: 'center', link: 'https://example.com', styles: {} }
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
    cacheSeconds: 0,
    headers: {},
    tokenEnv: 'REP_REST_TOKEN'
  }
}

const propertyNames = (doc, object) => {
  const names = []
  for (let child = object.firstChild; child; child = child.nextSibling) {
    if (child.name === 'Property') names.push(propertyName(doc, child))
  }
  return names
}

const objectValueNode = (doc, object, name) => {
  for (let child = object.firstChild; child; child = child.nextSibling) {
    if (child.name === 'Property' && propertyName(doc, child) === name) return child.lastChild
  }
  return null
}

const stringNodeValue = (doc, node) => {
  if (!node || node.name !== 'String') return ''
  try {
    return JSON.parse(doc.slice(node.from, node.to))
  } catch {
    return ''
  }
}

const enclosingObject = (node) => {
  let current = node.parent
  while (current && current.name !== 'Object') current = current.parent
  return current
}

const stylesLike = (doc, object) => {
  if (!object) return false
  const names = propertyNames(doc, object)
  if (names.some((n) => ['preset', 'font', 'layout', 'palette'].includes(n))) return true
  const parent = object.parent
  return !!(parent && parent.name === 'Property' && propertyName(doc, parent) === 'styles')
}

function blockDefKey(type) {
  if (type === 'text') return 'textBlock'
  if (type === 'table') return 'tableBlock'
  if (type === 'chart') return 'chartBlock'
  if (type === 'kpi') return 'kpiBlock'
  if (type === 'legend') return 'legendBlock'
  if (type === 'image') return 'imageBlock'
  return null
}

/** defKey объекта по месту в шаблоне: null — свойств не предлагаем. */
export function propertyDefKey(doc, object) {
  if (object.parent && object.parent.name === 'JsonText') return 'root'
  const parent = object.parent
  if (parent && parent.name === 'Array' && parent.parent && parent.parent.name === 'Property') {
    const arrayName = propertyName(doc, parent.parent)
    const owner = parent.parent.parent
    if (arrayName === 'blocks') return blockDefKey(stringNodeValue(doc, objectValueNode(doc, object, 'type')))
    if (arrayName === 'children') return 'column'
    if (arrayName === 'columns') {
      if (owner && owner.name === 'Object') {
        const type = stringNodeValue(doc, objectValueNode(doc, owner, 'type'))
        if (type === 'table') return 'column'
        if (objectValueNode(doc, owner, 'path') || objectValueNode(doc, owner, 'rowsPath')) return 'restColumn'
        if (objectValueNode(doc, owner, 'on') || objectValueNode(doc, owner, 'left')) return 'joinColumn'
        if (stylesLike(doc, owner)) return 'columnStyle'
      }
      return 'column'
    }
    if (arrayName === 'params') return 'param'
    if (arrayName === 'rules') return 'rule'
    if (arrayName === 'on') return 'joinKey'
    if (arrayName === 'items') {
      const type = owner && owner.name === 'Object' ? stringNodeValue(doc, objectValueNode(doc, owner, 'type')) : ''
      if (type === 'kpi') return 'kpiItem'
      if (type === 'legend') return 'legendItem'
    }
    return null
  }
  if (parent && parent.name === 'Property') {
    const name = propertyName(doc, parent)
    const holder = parent.parent
    // Запись maps: datasets.<ключ> / connections.<ключ> / styles.columns.<поле>.
    if (holder && holder.name === 'Object' && holder.parent && holder.parent.name === 'Property') {
      const mapProp = holder.parent
      const mapName = propertyName(doc, mapProp)
      const mapOwner = mapProp.parent
      if (mapName === 'datasets' && isRootChild(mapProp)) return 'dataset'
      if (mapName === 'connections' && isRootChild(mapProp)) return 'connection'
      if (mapName === 'columns' && mapOwner && mapOwner.name === 'Object' && stylesLike(doc, mapOwner)) return 'columnStyle'
      if (mapName === 'params') {
        if (mapOwner && mapOwner.name === 'Object' && objectValueNode(doc, mapOwner, 'sql')) return 'datasetParams'
      }
    }
    if (name === 'styles' && isRootChild(parent)) return 'styles'
    if (name === 'font') return 'font'
    if (name === 'colors') return 'colors'
    if (name === 'layout') return 'layout'
    if (name === 'style') return 'styleObject'
    if (['header', 'body', 'subtotal', 'grandtotal'].includes(name) && holder && holder.name === 'Object' && stylesLike(doc, holder)) {
      return 'styleObject'
    }
    if (name === 'format' && object.name === 'Object') return 'formatObject'
    if (name === 'rest') return 'rest'
    if (name === 'join') return 'join'
    if ((name === 'left' || name === 'right') && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'on')) {
      return 'joinSide'
    }
    if (name === 'drill') return 'drill'
    if (name === 'emptyOption') return 'emptyOption'
    if (name === 'columns' && holder && holder.name === 'Object' && stylesLike(doc, holder)) return 'stylesColumns'
    if (name === 'palette' && holder && holder.name === 'Object' && stylesLike(doc, holder)) return 'palette'
    if (name === 'params' && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'report')) return 'drillParams'
    if (name === 'params' && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'sql')) return 'datasetParams'
    if ((name === 'query' || name === 'headers') && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'path')) {
      return 'mapString'
    }
    if (name === 'headers' && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'kind')) return 'mapString'
  }
  return null
}

/** Есть ли на строке имя массива-раздела: там работает меню раздела, а не свойств. */
export function arrayPropertyOnLine(doc, pos) {
  const at = Math.max(0, Math.min(pos, doc.length - 1))
  const lineStart = doc.lastIndexOf('\n', Math.max(0, at - 1)) + 1
  let lineEnd = doc.indexOf('\n', at)
  if (lineEnd < 0) lineEnd = doc.length
  const line = doc.slice(lineStart, lineEnd).trimStart()
  // Строки контейнеров: там работает меню раздела (добавить набор/соединение/секцию…),
  // а не свойства объекта. Словари (styles.columns, dataset.params) остаются свойствами.
  const match = line.match(/^"([A-Za-z]+)":\s*([\[{])/)
  if (!match) return false
  const [, name, brace] = match
  if (name === 'datasets' || name === 'connections') return true
  return brace === '[' && ['columns', 'children', 'blocks', 'params', 'rules', 'items', 'on', 'tags', 'accessRoles'].includes(name)
}

function detectPropertyAt(doc, tree, at) {
  let node = tree.resolveInner(at, -1)
  while (node) {
    if (node.name === 'Property') {
      const value = node.lastChild
      const name = propertyName(doc, node)
      if (value && value.name === 'Array' && ['columns', 'children', 'blocks', 'params', 'rules', 'items', 'on'].includes(name)) return null
      if (value && value.name === 'Object') {
        if (name === 'styles' && isRootChild(node)) return makeContext(doc, value, 'styles')
        if (name === 'font') return makeContext(doc, value, 'font')
        if (name === 'colors') return makeContext(doc, value, 'colors')
        if (name === 'layout') return makeContext(doc, value, 'layout')
        if (name === 'style') return makeContext(doc, value, 'styleObject')
        if (['header', 'body', 'subtotal', 'grandtotal'].includes(name) && node.parent && node.parent.name === 'Object' && stylesLike(doc, node.parent)) {
          return makeContext(doc, value, 'styleObject')
        }
        if (name === 'rest') return makeContext(doc, value, 'rest')
        if (name === 'join') return makeContext(doc, value, 'join')
        if (name === 'drill') return makeContext(doc, value, 'drill')
        if (name === 'emptyOption') return makeContext(doc, value, 'emptyOption')
        if (name === 'format') return makeContext(doc, value, 'formatObject')
        if (name === 'palette') return makeContext(doc, value, 'palette')
        const holder = node.parent
        if (name === 'params' && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'sql')) {
          return makeContext(doc, value, 'datasetParams')
        }
        if (name === 'params' && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'report')) {
          return makeContext(doc, value, 'drillParams')
        }
        if ((name === 'query' || name === 'headers') && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'path')) {
          return makeContext(doc, value, 'mapString')
        }
        if (name === 'headers' && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'kind')) {
          return makeContext(doc, value, 'mapString')
        }
        if ((name === 'left' || name === 'right') && holder && holder.name === 'Object' && objectValueNode(doc, holder, 'on')) {
          return makeContext(doc, value, 'joinSide')
        }
        if (name === 'columns' && holder && holder.name === 'Object' && stylesLike(doc, holder)) {
          return makeContext(doc, value, 'stylesColumns')
        }
        if (holder && holder.name === 'Object' && holder.parent && holder.parent.name === 'Property') {
          const mapName = propertyName(doc, holder.parent)
          if ((mapName === 'datasets' || mapName === 'connections') && isRootChild(holder.parent)) {
            return makeContext(doc, value, mapName === 'datasets' ? 'dataset' : 'connection')
          }
          if (mapName === 'columns' && holder.parent.parent && holder.parent.parent.name === 'Object' && stylesLike(doc, holder.parent.parent)) {
            return makeContext(doc, value, 'columnStyle')
          }
        }
      }
    }
    if (node.name === 'Array') return null
    if (node.name === 'Object') {
      const defKey = propertyDefKey(doc, node)
      return defKey ? makeContext(doc, node, defKey) : null
    }
    node = node.parent
  }
  return null
}

function makeContext(doc, valueNode, defKey) {
  let parsed
  try {
    parsed = JSON.parse(doc.slice(valueNode.from, valueNode.to))
  } catch {
    return null
  }
  return {
    defKey,
    valueFrom: valueNode.from,
    valueTo: valueNode.to,
    existing: propertyNames(doc, valueNode),
    object: parsed
  }
}

export function parsePropertyContext(doc, pos) {
  if (!doc || !doc.trim()) return null
  try {
    JSON.parse(doc)
  } catch {
    return null
  }
  if (arrayPropertyOnLine(doc, pos)) return null
  let tree
  try {
    tree = jsonLanguage.parser.parse(doc)
  } catch {
    return null
  }
  const at = Math.max(0, Math.min(pos, doc.length - 1))
  const direct = detectPropertyAt(doc, tree, at)
  const lineStart = doc.lastIndexOf('\n', Math.max(0, at - 1)) + 1
  let lineEnd = doc.indexOf('\n', at)
  if (lineEnd < 0) lineEnd = doc.length
  const onLine = lineEnd - 1 > lineStart ? detectPropertyAt(doc, tree, lineEnd - 1) : null
  // Строка с отступом перед «font»: { даёт корень/внешний styles, конец строки — сам объект.
  if (onLine && (!direct || (direct.defKey === 'root' && onLine.defKey !== 'root') || onLine.defKey !== direct.defKey)) {
    if (onLine.defKey !== 'root' || !direct) return onLine
  }
  if (direct) return direct
  // Курсор в корне шаблона: свойства самого шаблона (секции и необязательные поля).
  let top = tree.resolveInner(at, -1)
  while (top && !(top.name === 'Object' && top.parent && top.parent.name === 'JsonText')) top = top.parent
  return top ? makeContext(doc, top, 'root') : null
}

const preview = (value) => {
  const text = JSON.stringify(value)
  return text && text.length > 28 ? `${text.slice(0, 25)}…` : text
}

const item = (name, value) => ({
  id: `prop:${name}`,
  name,
  value,
  label: `${name}: ${preview(value)}`,
  disabled: null
})

function leafColumns(template) {
  const out = []
  const walk = (columns) => {
    for (const col of columns || []) {
      if (Array.isArray(col && col.children)) walk(col.children)
      else if (col && col.field) out.push(col)
    }
  }
  for (const block of template.blocks || []) {
    if (block && Array.isArray(block.columns)) walk(block.columns)
  }
  return out
}

function hasPreviousGroupColumn(template, field) {
  const cols = leafColumns(template)
  const at = cols.findIndex((c) => c.field === field)
  return at > 0 && cols.slice(0, at).some((c) => c.group)
}

function tableColumnFields(template) {
  const fields = []
  for (const block of template.blocks || []) {
    if (block && block.type === 'table') {
      const walk = (columns) => {
        for (const col of columns || []) {
          if (col && col.field) fields.push(col.field)
          if (col && col.children) walk(col.children)
        }
      }
      walk(block.columns)
    }
  }
  return [...new Set(fields)]
}

function mapItems(context, template) {
  const existing = new Set(context.existing)
  if (context.defKey === 'stylesColumns') {
    return tableColumnFields(template)
      .filter((field) => !existing.has(field))
      .map((field) => ({
        id: `map:${field}`,
        label: `Колонка ${field}: {}`,
        mapEntry: true,
        key: field,
        value: {},
        disabled: null
      }))
  }
  if (context.defKey === 'datasetParams') {
    return (template.params || [])
      .filter((p) => p && p.name && !existing.has(p.name))
      .map((p) => ({
        id: `map:${p.name}`,
        label: `Параметр ${p.name}: "$${p.name}"`,
        mapEntry: true,
        key: p.name,
        value: `$${p.name}`,
        disabled: null
      }))
  }
  if (context.defKey === 'palette') {
    return [{ id: 'map:new', label: 'Цвет: добавить…', mapEntry: true, key: '', value: '#333333', prompt: 'Ключ цвета', disabled: null }]
  }
  if (context.defKey === 'drillParams') {
    return [{ id: 'map:new', label: 'Привязка: добавить…', mapEntry: true, key: '', value: 'значение', prompt: 'Ключ привязки', disabled: null }]
  }
  if (context.defKey === 'mapString') {
    return [{ id: 'map:new', label: 'Свойство: добавить…', mapEntry: true, key: '', value: '', prompt: 'Ключ свойства', disabled: null }]
  }
  return []
}

function blockItems(context, template) {
  const type = context.object && context.object.type
  const catalog = { ...(BLOCK_PROPERTIES[type] || BLOCK_COMMON) }
  if (type === 'text' && !Object.keys(template.datasets || {}).length) delete catalog.dataKey
  if (type === 'text' && Object.keys(template.datasets || {}).length) catalog.dataKey = Object.keys(template.datasets)[0]
  if (type === 'chart') {
    const chartType = context.object.chartType
    if (chartType !== 'bar' && chartType !== 'heatmap') delete catalog.showValues
    else catalog.showValues = true
    if (chartType === 'bar') catalog.orientation = 'horizontal'
    if (chartType === 'line' || chartType === 'area') {
      catalog.area = true
      catalog.smooth = true
    }
    if (chartType === 'pie') {
      catalog.donut = true
      catalog.target = 100
    }
    if (chartType === 'gauge') {
      catalog.semi = true
      catalog.showLimits = true
      catalog.min = 0
      catalog.max = 100
    }
  }
  if (type === 'legend' && Object.keys(template.datasets || {}).length) {
    catalog.forDataKey = Object.keys(template.datasets)[0]
  }
  return catalog
}

function connectionItems(context) {
  const kind = (context.object && context.object.kind) || 'postgres'
  return { ...(CONNECTION_PROPERTIES[kind] || CONNECTION_PROPERTIES.postgres) }
}

function rootItems() {
  return {
    description: '',
    pageWidth: 'full',
    params: [],
    datasets: {},
    connections: {},
    blocks: [{ type: 'text', text: 'Текст' }],
    styles: {},
    public: false,
    accessRoles: [],
    autoLoad: true,
    folder: '',
    tags: [],
    refreshSeconds: 0,
    live: false
  }
}

function groupColumnFields(template) {
  const out = []
  for (const block of template.blocks || []) {
    if (!block || block.type !== 'table') continue
    const walk = (columns) => {
      for (const col of columns || []) {
        if (col && col.group && col.field) out.push(col.field)
        if (col && col.children) walk(col.children)
      }
    }
    walk(block.columns)
  }
  return [...new Set(out)]
}

/** Пункты меню свойств: каталог по виду объекта минус уже заданные свойства. */
export function propertyItems(context, template = {}) {
  if (['palette', 'stylesColumns', 'datasetParams', 'drillParams', 'mapString'].includes(context.defKey)) {
    return mapItems(context, template)
  }
  let catalog = {}
  if (context.defKey === 'root') catalog = rootItems()
  else if (context.defKey === 'column') {
    catalog = Array.isArray(context.object && context.object.children) ? {} : { ...COLUMN_PROPERTIES }
    if (context.object && context.object.group !== true) {
      delete catalog.subtotal
      delete catalog.hideInSubtotal
    }
    if (context.object && context.object.group === true && hasPreviousGroupColumn(template, context.object.field)) {
      catalog.groupTogether = true
    }
    // groupTotal (ADR-221) и groupTotalLevel (ADR-224) — только у колонки с aggregate/expression
    if (!context.object?.aggregate && !context.object?.expression) {
      delete catalog.groupTotal
      delete catalog.groupTotalLevel
    }
    if (context.object?.group) {
      delete catalog.groupTotal
      delete catalog.groupTotalLevel
    }
    if (catalog.groupTotalLevel !== undefined) {
      const groupFields = groupColumnFields(template)
      if (groupFields.length) catalog.groupTotalLevel = groupFields[0]
      else delete catalog.groupTotalLevel
    }
  } else if (['textBlock', 'tableBlock', 'chartBlock', 'kpiBlock', 'legendBlock', 'imageBlock'].includes(context.defKey)) {
    catalog = blockItems({ ...context, object: { ...context.object, type: context.defKey.replace('Block', '') } }, template)
  } else if (context.defKey === 'param') {
    const sourceKind = context.object && context.object.source && context.object.source.kind
    catalog = { label: (context.object && context.object.name) || 'Параметр', required: true, default: '' }
    if (context.object?.type === 'date' || context.object?.type === 'datetime') catalog.localToUtc = true
    if (sourceKind === 'lookup' || sourceKind === 'static') catalog.multiple = true
    if (sourceKind === 'lookup' && !(context.object && context.object.multiple)) catalog.emptyOption = { value: '', label: 'Все' }
  } else if (context.defKey === 'dataset') {
    catalog = { params: {}, styles: {} }
    const connectionKey = Object.keys(template.connections || {})[0]
    if (connectionKey) catalog.connection = connectionKey
  } else if (context.defKey === 'connection') catalog = connectionItems(context)
  else catalog = { ...(STATIC[context.defKey] || {}) }
  // utcToLocal имеет смысл только у формата даты/времени (ADR-218)
  if (context.defKey === 'formatObject' && context.object?.style !== 'date' && !context.object?.pattern) {
    delete catalog.utcToLocal
  }
  const existing = new Set(context.existing)
  return Object.entries(catalog)
    .filter(([name]) => !existing.has(name))
    .map(([name, value]) => item(name, value))
}

/** Проверка ключа новой записи в map-объекте (палитра, привязки, query/headers). */
export function mapKeyProblem(name, existing = []) {
  const value = String(name || '')
  if (!value) return 'Ключ: пустое значение'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return 'Ключ: латиница, цифры и «_», начинается с буквы или «_»'
  if (existing.includes(value)) return `«${value}» уже занято`
  return null
}
