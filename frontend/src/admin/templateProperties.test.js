import { describe, expect, it } from 'vitest'
import schema from '../template/schema.js'
import validateTemplate from '../template/validate.js'
import { buildInsertion } from './templateMenu.js'
import { SKIP, arrayPropertyOnLine, parsePropertyContext, propertyDefKey, propertyItems } from './templateProperties.js'

// Покрытие меню свойств (ADR-210): каждая схемная сущность либо предлагает все свои
// свойства, либо каждое пропущенное перечислено в SKIP. Каждое предложенное свойство
// вставляется и проверяется валидатором.

const base = (over = {}) => ({
  version: 2,
  id: 'x',
  title: 'X',
  params: [],
  datasets: { d: { sql: 'SELECT 1 AS x, 2 AS y' } },
  connections: {},
  blocks: [{ type: 'text', text: 'Т' }],
  styles: {},
  ...over
})

const at = (tpl, needle, last = false) => {
  const doc = JSON.stringify(tpl, null, 2)
  const index = last ? doc.lastIndexOf(needle) : doc.indexOf(needle)
  if (index < 0) throw new Error(`нет ${needle}`)
  return { doc, ctx: parsePropertyContext(doc, index + 2) }
}

const INLINE = {
  font: schema.$defs.styleObject.properties.font,
  colors: schema.$defs.styleObject.properties.colors,
  emptyOption: schema.$defs.param.properties.emptyOption,
  kpiItem: schema.$defs.kpiBlock.properties.items.items,
  legendItem: schema.$defs.legendBlock.properties.items.items
}
const defOf = (key) => (key === 'root' ? { properties: schema.properties } : INLINE[key] || schema.$defs[key])

const TABLE = { type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X' }] }
const CHART = (chartType) => ({ type: 'chart', chartType, dataKey: 'd', xField: 'x', yField: 'y' })

// Варианты шаблона для каждого вида объекта: {defKey, template, needle, last?}.
const VARIANTS = [
  { key: 'column', tpl: base({ blocks: [TABLE] }), needle: '"field"' },
  { key: 'column', tpl: base({ blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X', group: true }] }] }), needle: '"field"' },
  { key: 'column', tpl: base({ blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X', group: true }, { field: 'y', title: 'Y', group: true }] }] }), needle: '"y"' },
  { key: 'column', tpl: base({ blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X', aggregate: 'sum' }] }] }), needle: '"aggregate"' },
  { key: 'column', tpl: base({ blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X', group: true }, { field: 'y', title: 'Y', aggregate: 'sum' }] }] }), needle: '"aggregate"' },
  { key: 'tableBlock', tpl: base({ blocks: [TABLE] }), needle: '"dataKey"' },
  { key: 'textBlock', tpl: base(), needle: '"text"' },
  { key: 'chartBlock', tpl: base({ blocks: [CHART('bar')] }), needle: '"chartType"' },
  { key: 'chartBlock', tpl: base({ blocks: [CHART('line')] }), needle: '"chartType"' },
  { key: 'chartBlock', tpl: base({ blocks: [CHART('pie')] }), needle: '"chartType"' },
  { key: 'chartBlock', tpl: base({ blocks: [{ type: 'chart', chartType: 'gauge', dataKey: 'd', yField: 'y' }] }), needle: '"chartType"' },
  { key: 'kpiBlock', tpl: base({ blocks: [{ type: 'kpi', dataKey: 'd', items: [{ title: 'A', valueField: 'x' }] }] }), needle: '"dataKey"' },
  { key: 'legendBlock', tpl: base({ blocks: [{ type: 'legend', title: 'L', items: [{ label: 'A', color: '#000000' }] }] }), needle: '"title": "L"' },
  { key: 'imageBlock', tpl: base({ blocks: [{ type: 'image', src: '/api/assets/abcdef0123456789', alt: 'x' }] }), needle: '"src"' },
  { key: 'param', tpl: base({ params: [{ name: 'p', type: 'date', source: { kind: 'date' } }] }), needle: '"name": "p"' },
  { key: 'param', tpl: base({ params: [{ name: 'p', type: 'select', source: { kind: 'lookup', dataset: 'd' } }] }), needle: '"name": "p"' },
  { key: 'dataset', tpl: base(), needle: '"sql"' },
  {
    key: 'dataset',
    tpl: base({ connections: { pg: { kind: 'postgres', host: '${PGHOST}', database: 'x', user: 'u', passwordEnv: 'P' } } }),
    needle: '"sql"'
  },
  {
    key: 'connection',
    tpl: base({ connections: { pg: { kind: 'postgres', host: '${PGHOST}', database: 'x', user: 'u', passwordEnv: 'P' } } }),
    needle: '"kind": "postgres"'
  },
  { key: 'connection', tpl: base({ connections: { api: { kind: 'rest', baseUrl: 'http://x' } } }), needle: '"kind": "rest"' },
  { key: 'styles', tpl: base({ styles: {} }), needle: '"styles"' },
  { key: 'styleObject', tpl: base({ styles: { header: {} } }), needle: '"header"' },
  { key: 'font', tpl: base({ styles: { font: {} } }), needle: '"font"' },
  { key: 'colors', tpl: base({ styles: { colors: {} } }), needle: '"colors"' },
  { key: 'layout', tpl: base({ styles: { layout: {} } }), needle: '"layout"' },
  { key: 'columnStyle', tpl: base({ styles: { columns: { amount: {} } } }), needle: '"amount"' },
  { key: 'stylesColumns', tpl: base({ styles: { columns: {} }, blocks: [TABLE] }), needle: '"columns": {}' },
  { key: 'palette', tpl: base({ styles: { palette: {} } }), needle: '"palette"' },
  {
    key: 'rest',
    tpl: base({ datasets: { d: { rest: { path: '/api', columns: [{ field: 'x' }] }, connection: 'api' } }, connections: { api: { kind: 'rest', baseUrl: 'http://x' } } }),
    needle: '"rest"'
  },
  {
    key: 'restColumn',
    tpl: base({ datasets: { d: { rest: { path: '/api', columns: [{ field: 'x' }] }, connection: 'api' } }, connections: { api: { kind: 'rest', baseUrl: 'http://x' } } }),
    needle: '"field"'
  },
  {
    key: 'join',
    tpl: base({ datasets: { a: { sql: 'SELECT 1 AS id' }, b: { sql: 'SELECT 1 AS id' }, j: { join: { left: { dataset: 'a' }, right: { dataset: 'b' }, on: [{ left: 'id', right: 'id' }], columns: [{ field: 'id' }] } } } }),
    needle: '"join"'
  },
  {
    key: 'joinSide',
    tpl: base({ datasets: { a: { sql: 'SELECT 1 AS id' }, b: { sql: 'SELECT 1 AS id' }, j: { join: { left: { dataset: 'a' }, right: { dataset: 'b' }, on: [{ left: 'id', right: 'id' }], columns: [{ field: 'id' }] } } } }),
    needle: '"left"'
  },
  {
    key: 'joinKey',
    tpl: base({ datasets: { a: { sql: 'SELECT 1 AS id' }, b: { sql: 'SELECT 1 AS id' }, j: { join: { left: { dataset: 'a' }, right: { dataset: 'b' }, on: [{ left: 'id', right: 'id' }], columns: [{ field: 'id' }] } } } }),
    needle: '"left"',
    last: true
  },
  {
    key: 'joinColumn',
    tpl: base({ datasets: { a: { sql: 'SELECT 1 AS id' }, b: { sql: 'SELECT 1 AS id' }, j: { join: { left: { dataset: 'a' }, right: { dataset: 'b' }, on: [{ left: 'id', right: 'id' }], columns: [{ field: 'id' }] } } } }),
    needle: '"field"'
  },
  { key: 'drill', tpl: base({ blocks: [{ ...TABLE, drill: { report: 'r' } }] }), needle: '"drill"' },
  { key: 'rule', tpl: base({ blocks: [{ ...TABLE, rules: [{ when: {}, apply: {} }] }] }), needle: '"when"' },
  { key: 'formatObject', tpl: base({ blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X', format: { style: 'number' } }] }] }), needle: '"format"' },
  { key: 'formatObject', tpl: base({ blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X', format: { style: 'date' } }] }] }), needle: '"format"' },
  { key: 'emptyOption', tpl: base({ params: [{ name: 'p', type: 'select', emptyOption: { value: '', label: 'Все' }, source: { kind: 'lookup', dataset: 'd' } }] }), needle: '"emptyOption"' },
  { key: 'kpiItem', tpl: base({ blocks: [{ type: 'kpi', dataKey: 'd', items: [{ title: 'A', valueField: 'x' }] }] }), needle: '"valueField"' },
  { key: 'legendItem', tpl: base({ blocks: [{ type: 'legend', items: [{ label: 'A' }] }] }), needle: '"label"' },
  { key: 'datasetParams', tpl: base({ params: [{ name: 'p', type: 'date', source: { kind: 'date' } }], datasets: { d: { sql: 'SELECT 1 AS x', params: {} } } }), needle: '"params": {}' },
  { key: 'drillParams', tpl: base({ blocks: [{ ...TABLE, drill: { report: 'r', params: {} } }] }), needle: '"params": {}' },
  {
    key: 'mapString',
    tpl: base({ datasets: { d: { rest: { path: '/api', columns: [{ field: 'x' }], query: {} }, connection: 'api' } }, connections: { api: { kind: 'rest', baseUrl: 'http://x' } } }),
    needle: '"query"'
  },
  { key: 'root', tpl: base(), needle: '"title": "X"' }
]

const byKey = (key) => VARIANTS.filter((v) => v.key === key)

function insertionFor(doc, ctx, item) {
  if (item.mapEntry) return buildInsertion(doc, ctx, item.key || 'ключ', item.value)
  return buildInsertion(doc, ctx, item.name, item.value)
}

describe('templateProperties: определение объекта', () => {
  it('вид объекта по месту в шаблоне', () => {
    const checks = [
      ['column', '"field"'],
      ['tableBlock', '"dataKey"'],
      ['textBlock', '"text"'],
      ['param', '"name": "p"'],
      ['dataset', '"sql"'],
      ['connection', '"kind": "postgres"'],
      ['styles', '"styles"'],
      ['font', '"font"'],
      ['colors', '"colors"'],
      ['layout', '"layout"'],
      ['columnStyle', '"amount"'],
      ['stylesColumns', '"columns"'],
      ['palette', '"palette"'],
      ['rest', '"rest"'],
      ['join', '"join"'],
      ['drill', '"drill"'],
      ['formatObject', '"format"'],
      ['emptyOption', '"emptyOption"'],
      ['kpiItem', '"valueField"'],
      ['legendItem', '"label"'],
      ['root', '"title": "X"']
    ]
    for (const [key, needle] of checks) {
      const variant = byKey(key).find((v) => {
        try {
          const { ctx } = at(v.tpl, v.needle, v.last)
          return ctx && ctx.defKey === key
        } catch {
          return false
        }
      })
      expect(variant, `вариант для ${key}`).toBeTruthy()
      const { ctx } = at(variant.tpl, variant.needle, variant.last)
      expect(ctx, key).toBeTruthy()
    }
    const tpl = base({
      params: [{ name: 'p', type: 'date', source: { kind: 'date' } }],
      connections: { pg: { kind: 'postgres', host: '${PGHOST}', database: 'x', user: 'u', passwordEnv: 'P' } }
    })
    expect(at(tpl, '"name": "p"').ctx.defKey).toBe('param')
    expect(at(tpl, '"kind": "postgres"').ctx.defKey).toBe('connection')
    expect(at(tpl, '"sql"').ctx.defKey).toBe('dataset')
  })

  it('groupTogether предлагается только следующей групповой колонке', () => {
    const tpl = base({ blocks: [{ type: 'table', dataKey: 'd', columns: [
      { field: 'x', title: 'X', group: true },
      { field: 'y', title: 'Y', group: true }
    ] }] })
    const doc = JSON.stringify(tpl, null, 2)
    const ctx = parsePropertyContext(doc, doc.indexOf('"y"') + 2)
    expect(propertyItems(ctx, tpl).map((i) => i.name)).toContain('groupTogether')
    const first = parsePropertyContext(doc, doc.indexOf('"x"') + 2)
    expect(propertyItems(first, tpl).map((i) => i.name)).not.toContain('groupTogether')
  })

  it('на строке имени массива свойства не предлагаются', () => {
    const tpl = base({ blocks: [TABLE] })
    const doc = JSON.stringify(tpl, null, 2)
    const pos = doc.indexOf('"columns"') + 2
    expect(parsePropertyContext(doc, pos)).toBeNull()
    expect(arrayPropertyOnLine(doc, pos)).toBe(true)
    expect(arrayPropertyOnLine(doc, doc.indexOf('"dataKey"') + 2)).toBe(false)
  })
})

describe('templateProperties: покрытие схемы', () => {
  it('каждое свойство сущности либо предложено, либо в SKIP, либо уже задано', () => {
    const MAP_KEYS = ['stylesColumns', 'palette', 'datasetParams', 'drillParams', 'mapString']
    const keys = new Set(VARIANTS.map((v) => v.key).filter((k) => !MAP_KEYS.includes(k)))
    for (const key of keys) {
      expect(defOf(key), `схема для ${key}`).toBeTruthy()
      const seen = new Set(SKIP[key])
      const expected = new Set(Object.keys(defOf(key).properties))
      for (const variant of byKey(key)) {
        const { ctx } = at(variant.tpl, variant.needle, variant.last)
        expect(ctx, `${key}: контекст не найден`).toBeTruthy()
        ctx.existing.forEach((name) => seen.add(name))
        propertyItems(ctx, variant.tpl).forEach((item) => {
          if (!item.mapEntry) expect(Object.keys(defOf(key).properties)).toContain(item.name)
        })
      }
      const offered = new Set()
      for (const variant of byKey(key)) {
        const { ctx } = at(variant.tpl, variant.needle, variant.last)
        propertyItems(ctx, variant.tpl).forEach((item) => offered.add(item.name || item.key))
      }
      // всё, что не в SKIP и не задано, должно быть предложено хотя бы в одном варианте
      const union = new Set([...seen, ...offered])
      for (const name of expected) {
        if (SKIP[key].includes(name)) continue
        expect(union.has(name), `${key}.${name} не предлагается и не пропущен явно`).toBe(true)
      }
    }
  })

  it('каждое предложенное свойство даёт валидный шаблон', () => {
    for (const variant of VARIANTS) {
      const { doc, ctx } = at(variant.tpl, variant.needle, variant.last)
      expect(ctx, `${variant.key}: контекст`).toBeTruthy()
      const items = propertyItems(ctx, variant.tpl)
      for (const item of items) {
        const ins = insertionFor(doc, ctx, item)
        const next = doc.slice(0, ins.from) + ins.insert + doc.slice(ins.to)
        const res = validateTemplate(JSON.parse(next))
        expect(res.errors, `${variant.key}: ${item.name || item.key} → ${res.errors.map((e) => `${e.path} ${e.message}`).join('; ')}`).toEqual([])
      }
    }
  })

  it('мапы предлагают записи: стили колонок, палитра, привязки параметров', () => {
    const columns = at(base({ styles: { columns: {} }, blocks: [TABLE] }), '"columns": {}')
    expect(propertyItems(columns.ctx, base({ styles: { columns: {} }, blocks: [TABLE] })).map((i) => i.key)).toEqual(['x'])
    const palette = at(base({ styles: { palette: {} } }), '"palette"')
    expect(propertyItems(palette.ctx, base({ styles: { palette: {} } }))[0].prompt).toBe('Ключ цвета')
    const params = at(base({ params: [{ name: 'p', type: 'date', source: { kind: 'date' } }], datasets: { d: { sql: 'SELECT 1 AS x', params: {} } } }), '"params": {}')
    expect(propertyItems(params.ctx, base({ params: [{ name: 'p', type: 'date', source: { kind: 'date' } }], datasets: { d: { sql: 'SELECT 1 AS x', params: {} } } }))[0]).toMatchObject({ key: 'p', value: '$p' })
  })
})
