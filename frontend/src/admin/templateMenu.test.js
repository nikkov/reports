import { describe, expect, it } from 'vitest'
import validateTemplate from '../template/validate.js'
import {
  buildInsertion,
  columnSnippet,
  declaredDatasetColumns,
  menuItems,
  nameField,
  arrayPropertyOnLine,
  parseColumnContext,
  parseContext,
  parsePropertyContext,
  propertyItems,
  rootMenuItems,
  sectionValue,
  snippetFor,
  suggestedName,
  validateName
} from './templateMenu.js'

// Контекстное меню добавления (ADR-207): раздел по позиции курсора, сниппеты и правила имён.
const doc = JSON.stringify(
  {
    version: 2,
    id: 'x',
    title: 'X',
    params: [{ name: 'from', type: 'date', source: { kind: 'date' } }],
    datasets: { sales: { sql: 'SELECT 1 AS x, 2 AS y' } },
    connections: {},
    blocks: [{ type: 'text', text: 'Текст' }],
    styles: {},
    tags: [],
    accessRoles: []
  },
  null,
  2
)

const at = (needle, shift = 2) => doc.indexOf(needle) + shift

// Сквозная проверка: вставить сниппет в документ и прогнать валидатор.
function insertAndValidate(template, section, id, name) {
  const text = JSON.stringify(template, null, 2)
  const ctx = parseContext(text, text.indexOf(`"${section}"`) + 2)
  expect(ctx, `раздел ${section} должен найтись`).toBeTruthy()
  const snippet = snippetFor(section, id, template, name)
  const ins = buildInsertion(text, ctx, snippet.key, snippet.value)
  const next = text.slice(0, ins.from) + ins.insert + text.slice(ins.to)
  return { template: JSON.parse(next), result: validateTemplate(JSON.parse(next)) }
}

describe('templateMenu: определение раздела', () => {
  it('курсор на имени раздела и внутри элемента', () => {
    expect(parseContext(doc, at('"blocks"')).section).toBe('blocks')
    expect(parseContext(doc, at('"text"')).section).toBe('blocks')
    expect(parseContext(doc, at('"params"')).section).toBe('params')
    expect(parseContext(doc, at('"kind"')).section).toBe('params')
    expect(parseContext(doc, at('"datasets"')).section).toBe('datasets')
    expect(parseContext(doc, at('"sql"')).section).toBe('datasets')
    expect(parseContext(doc, at('"styles"')).section).toBe('styles')
    expect(parseContext(doc, at('"tags"')).section).toBe('tags')
    expect(parseContext(doc, at('"accessRoles"')).section).toBe('accessRoles')
  })

  it('курсор в корне шаблона — раздел root', () => {
    expect(parseContext(doc, at('"title"')).section).toBe('root')
  })

  it('правый клик по отступу строки раздела — всё равно раздел', () => {
    const keyPos = doc.indexOf('"blocks"')
    const lineStart = doc.lastIndexOf('\n', keyPos - 1) + 1
    expect(parseContext(doc, lineStart + 1).section).toBe('blocks')
    const rootKeyPos = doc.indexOf('"title"')
    const rootLineStart = doc.lastIndexOf('\n', rootKeyPos - 1) + 1
    expect(parseContext(doc, rootLineStart + 1).section).toBe('root')
  })

  it('вложенный объект внутри блока всё ещё blocks', () => {
    const nested = JSON.stringify(
      { version: 2, id: 'x', title: 'X', blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x' }] }], datasets: { d: { sql: 'SELECT 1 AS x' } } },
      null,
      2
    )
    expect(parseContext(nested, nested.indexOf('"field"') + 2).section).toBe('blocks')
  })

  it('невалидный JSON и пустой документ — без контекста', () => {
    expect(parseContext('{ "version": 2, ', 3)).toBeNull()
    expect(parseContext('', 0)).toBeNull()
  })
})

describe('templateMenu: вставка', () => {
  it('в пустой массив — кавычки и отступ уровня', () => {
    const text = '{\n  "blocks": []\n}'
    const ctx = parseContext(text, text.indexOf('"blocks"') + 2)
    const ins = buildInsertion(text, ctx, null, { type: 'text', text: 'Т' })
    const next = text.slice(0, ins.from) + ins.insert + text.slice(ins.to)
    expect(next).toBe('{\n  "blocks": [\n    {\n      "type": "text",\n      "text": "Т"\n    }\n  ]\n}')
  })

  it('в непустой массив — элемент добавляется через запятую', () => {
    const text = '{\n  "blocks": [\n    { "type": "text", "text": "A" }\n  ]\n}'
    const ctx = parseContext(text, text.indexOf('"blocks"') + 2)
    const ins = buildInsertion(text, ctx, null, { type: 'text', text: 'Б' })
    const next = text.slice(0, ins.from) + ins.insert + text.slice(ins.to)
    expect(JSON.parse(next).blocks).toEqual([
      { type: 'text', text: 'A' },
      { type: 'text', text: 'Б' }
    ])
    expect(next).not.toContain('\n  ,')
  })

  it('в объект — новый ключ с отступом, пустой и непустой', () => {
    const empty = '{\n  "datasets": {}\n}'
    const ctx = parseContext(empty, empty.indexOf('"datasets"') + 2)
    const ins = buildInsertion(empty, ctx, 'dataset1', { sql: 'SELECT 1 AS x' })
    const next = empty.slice(0, ins.from) + ins.insert + empty.slice(ins.to)
    expect(next).toBe(
      '{\n  "datasets": {\n    "dataset1": {\n      "sql": "SELECT 1 AS x"\n    }\n  }\n}'
    )
    const filled = JSON.stringify({ version: 2, id: 'x', title: 'X', datasets: { d: { sql: 'SELECT 1' } } }, null, 2)
    const ctx2 = parseContext(filled, filled.indexOf('"datasets"') + 2)
    const ins2 = buildInsertion(filled, ctx2, 'd2', { sql: 'SELECT 2 AS y' })
    const next2 = filled.slice(0, ins2.from) + ins2.insert + filled.slice(ins2.to)
    expect(JSON.parse(next2).datasets).toEqual({ d: { sql: 'SELECT 1' }, d2: { sql: 'SELECT 2 AS y' } })
  })
})

describe('templateMenu: сниппеты проходят валидатор', () => {
  const base = {
    version: 2,
    id: 'x',
    title: 'X',
    params: [],
    datasets: { d1: { sql: 'SELECT 1 AS x, 2 AS y' }, d2: { sql: 'SELECT 3 AS z' } },
    connections: { api: { kind: 'rest', baseUrl: 'http://127.0.0.1:8099' } },
    blocks: [{ type: 'text', text: 'X' }],
    styles: {},
    tags: [],
    accessRoles: []
  }

  const cases = [
    ['blocks', 'text', null],
    ['blocks', 'table', null],
    ['blocks', 'chart', null],
    ['params', 'date', 'param1'],
    ['params', 'datetime', 'param2'],
    ['params', 'int', 'param3'],
    ['params', 'text', 'param4'],
    ['params', 'lookup', 'param5'],
    ['params', 'static', 'param6'],
    ['datasets', 'sql', 'dataset1'],
    ['datasets', 'rest', 'dataset2'],
    ['datasets', 'join', 'dataset3'],
    ['connections', 'postgres', 'warehouse'],
    ['connections', 'rest', 'crm'],
    ['styles', 'preset-compact', null],
    ['styles', 'font', null],
    ['styles', 'header', null],
    ['tags', 'tag', 'печать'],
    ['accessRoles', 'role', 'finance']
  ]

  it.each(cases)('%s → %s валиден', (section, id, name) => {
    const { result } = insertAndValidate(structuredClone(base), section, id, name)
    expect(result.errors).toEqual([])
  })

  it('REST-набор ссылается на rest-соединение', () => {
    const { template } = insertAndValidate(structuredClone(base), 'datasets', 'rest', 'dataset2')
    expect(template.datasets.dataset2.connection).toBe('api')
  })
})

describe('templateMenu: состояние пунктов', () => {
  const empty = { version: 2, id: 'x', title: 'X', params: [], datasets: {}, connections: {}, blocks: [], styles: {} }

  it('без наборов таблица, диаграмма и справочник недоступны', () => {
    const blocks = menuItems('blocks', empty).filter((i) => i.disabled)
    expect(blocks.map((i) => i.id)).toEqual(['table', 'chart'])
    const lookup = menuItems('params', empty).find((i) => i.id === 'lookup')
    expect(lookup.disabled).toContain('набор')
  })

  it('join доступен с двумя наборами, REST — с rest-соединением', () => {
    const tpl = {
      ...empty,
      datasets: { a: { sql: 'SELECT 1 AS x' }, b: { sql: 'SELECT 2 AS y' } },
      connections: { api: { kind: 'rest', baseUrl: 'http://x' } }
    }
    expect(menuItems('datasets', tpl).find((i) => i.id === 'join').disabled).toBeNull()
    expect(menuItems('datasets', tpl).find((i) => i.id === 'rest').disabled).toBeNull()
  })

  it('заданный preset блокирует пресеты', () => {
    const tpl = { ...empty, styles: { preset: 'print' } }
    expect(menuItems('styles', tpl).filter((i) => i.id.startsWith('preset')).every((i) => i.disabled)).toBe(true)
  })

  it('в корне предлагаются только недостающие секции', () => {
    const partial = { version: 2, id: 'x', title: 'X', params: [], styles: {} }
    const enabled = rootMenuItems(partial).filter((i) => !i.disabled).map((i) => i.id)
    expect(enabled).toEqual(['datasets', 'connections', 'blocks'])
    expect(sectionValue('blocks')).toEqual([{ type: 'text', text: 'Текст' }])
    expect(sectionValue('datasets')).toEqual({})
  })
})

describe('templateMenu: имена', () => {
  it('заготовка имени свободна от занятых', () => {
    expect(suggestedName('params', { params: [{ name: 'param1' }] })).toBe('param2')
    expect(suggestedName('datasets', { datasets: { dataset1: {} } })).toBe('dataset2')
    expect(suggestedName('connections', {})).toBe('connection1')
  })

  it('правила имён и дубликаты', () => {
    const tpl = { params: [{ name: 'from' }], datasets: { sales: {} }, connections: {}, tags: ['x'], accessRoles: ['finance'] }
    expect(validateName('params', 'From', tpl)).toContain('латиница')
    expect(validateName('params', 'from', tpl)).toContain('занято')
    expect(validateName('datasets', 'sales', tpl)).toContain('занято')
    expect(validateName('connections', 'default', tpl)).toContain('зарезервировано')
    expect(validateName('accessRoles', 'finance', tpl)).toContain('занято')
    expect(validateName('tags', 'x', tpl)).toContain('занято')
    expect(validateName('params', 'ok_name', tpl)).toBeNull()
    expect(nameField('params').prefix).toBe('param')
  })
})

describe('templateMenu: колонки таблицы (ADR-208)', () => {
  const tableDoc = (extra = {}) =>
    JSON.stringify(
      {
        version: 2,
        id: 'x',
        title: 'X',
        params: [],
        datasets: { d: { sql: 'SELECT 1 AS x, 2 AS y' } },
        blocks: [
          {
            type: 'table',
            dataKey: 'd',
            columns: [
              { field: 'x', title: 'X' },
              { title: 'Группа', children: [{ field: 'g', title: 'G' }] }
            ]
          },
          { type: 'text', text: 'Текст' }
        ],
        ...extra
      },
      null,
      2
    )

  it('контекст находится в columns и в children', () => {
    const doc = tableDoc()
    const columns = parseColumnContext(doc, doc.indexOf('"columns"') + 2)
    expect(columns.dataKey).toBe('d')
    expect(columns.usedFields.sort()).toEqual(['g', 'x'])
    const children = parseColumnContext(doc, doc.indexOf('"children"') + 2)
    expect(children.valueFrom).toBeGreaterThan(columns.valueFrom)
    expect(children.usedFields.sort()).toEqual(['g', 'x'])
  })

  it('правый клик по отступу строки columns — всё равно колонки', () => {
    const doc = tableDoc()
    const keyPos = doc.indexOf('"columns"')
    const lineStart = doc.lastIndexOf('\n', keyPos - 1) + 1
    expect(parseColumnContext(doc, lineStart + 1).dataKey).toBe('d')
  })

  it('вне колонок таблицы контекста нет', () => {
    const doc = tableDoc()
    expect(parseColumnContext(doc, doc.indexOf('"text": "Текст"') + 2)).toBeNull()
    expect(parseColumnContext(doc, doc.indexOf('"title": "X"') + 2)).toBeNull()
    expect(parseColumnContext('{ "columns": [', 3)).toBeNull()
  })

  it('колонки REST и join берутся из шаблона', () => {
    expect(declaredDatasetColumns({ rest: { columns: [{ field: 'a', type: 'int' }] } })).toEqual([
      { field: 'a', type: 'int' }
    ])
    expect(declaredDatasetColumns({ join: { columns: [{ field: 'b', type: 'datetime' }] } })).toEqual([
      { field: 'b', type: 'text' }
    ])
    expect(declaredDatasetColumns({ sql: 'SELECT 1' })).toEqual([])
  })

  it('сниппет колонки: подпись по умолчанию и допустимый тип', () => {
    expect(columnSnippet('amount', 'int')).toEqual({ field: 'amount', title: 'amount', type: 'int' })
    expect(columnSnippet('ts', 'datetime')).toEqual({ field: 'ts', title: 'ts', type: 'text' })
    expect(columnSnippet('x', 'unknown')).toEqual({ field: 'x', title: 'x' })
  })

  it('вставка колонки проходит валидатор', () => {
    const doc = tableDoc()
    const ctx = parseColumnContext(doc, doc.indexOf('"columns"') + 2)
    const ins = buildInsertion(doc, ctx, null, columnSnippet('y', 'int'))
    const next = JSON.parse(doc.slice(0, ins.from) + ins.insert + doc.slice(ins.to))
    const res = validateTemplate(next)
    expect(res.errors).toEqual([])
    expect(next.blocks[0].columns.map((c) => c.field || '')).toEqual(['x', '', 'y'])
  })
})

describe('templateMenu: свойства объектов (ADR-209)', () => {
  const base = (over = {}) => ({
    version: 2,
    id: 'x',
    title: 'X',
    params: [],
    datasets: { d: { sql: 'SELECT 1 AS x, 2 AS y' } },
    connections: {},
    blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X' }] }],
    styles: {},
    ...over
  })
  const ctxAt = (tpl, needle) => {
    const doc = JSON.stringify(tpl, null, 2)
    const pos = doc.indexOf(needle) + 2
    return { doc, ctx: parsePropertyContext(doc, pos) }
  }

  it('вид объекта определяется по месту в шаблоне', () => {
    expect(ctxAt(base(), '"field"').ctx.propertyKind).toBe('column')
    expect(ctxAt(base(), '"dataKey"').ctx.propertyKind).toBe('block')
    expect(ctxAt(base(), '"sql"').ctx.propertyKind).toBe('dataset')
    expect(ctxAt(base({ params: [{ name: 'p', type: 'date', source: { kind: 'date' } }] }), '"name": "p"').ctx.propertyKind).toBe('param')
    expect(ctxAt(base({ connections: { pg: { kind: 'postgres', host: '${PGHOST}', database: 'x', user: 'u', passwordEnv: 'P' } } }), '"kind": "postgres"').ctx.propertyKind).toBe('connection')
    expect(ctxAt(base({ styles: { preset: 'print' } }), '"preset"').ctx.propertyKind).toBe('styles')
  })

  it('на строке имени массива свойства не предлагаются', () => {
    const tpl = base()
    const doc = JSON.stringify(tpl, null, 2)
    const pos = doc.indexOf('"columns"') + 2
    expect(parsePropertyContext(doc, pos)).toBeNull()
    expect(arrayPropertyOnLine(doc, pos)).toBe(true)
    expect(arrayPropertyOnLine(doc, doc.indexOf('"dataKey"') + 2)).toBe(false)
  })

  it('в колонке предлагаются только незаданные свойства', () => {
    const { ctx } = ctxAt(base(), '"field"')
    const items = propertyItems(ctx, base())
    const names = items.map((i) => i.name)
    expect(names).toContain('group')
    expect(names).toContain('aggregate')
    expect(names).toContain('width')
    expect(names).not.toContain('field')
    expect(names).not.toContain('title')
    // subtotal только у групповой колонки
    expect(names).not.toContain('subtotal')
    const grouped = base({ blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X', group: true }] }] })
    const groupedCtx = ctxAt(grouped, '"field"').ctx
    expect(propertyItems(groupedCtx, grouped).map((i) => i.name)).toContain('subtotal')
    // у колонки-группы с children свойств не предлагаем
    const parent = base({ blocks: [{ type: 'table', dataKey: 'd', columns: [{ title: 'G', group: true, children: [{ field: 'x', title: 'X' }] }] }] })
    expect(propertyItems(ctxAt(parent, '"group"').ctx, parent)).toEqual([])
  })

  it('зависимые свойства диаграмм и параметров', () => {
    const pie = base({ blocks: [{ type: 'chart', chartType: 'pie', dataKey: 'd', xField: 'x', yField: 'y' }] })
    const pieNames = propertyItems(ctxAt(pie, '"chartType"').ctx, pie).map((i) => i.name)
    expect(pieNames).toContain('donut')
    expect(pieNames).not.toContain('showValues')

    const lookup = base({ params: [{ name: 'p', type: 'select', source: { kind: 'lookup', dataset: 'd' } }] })
    const lookupNames = propertyItems(ctxAt(lookup, '"name": "p"').ctx, lookup).map((i) => i.name)
    expect(lookupNames).toEqual(expect.arrayContaining(['multiple', 'emptyOption', 'required']))

    const date = base({ params: [{ name: 'p', type: 'date', source: { kind: 'date' } }] })
    const dateNames = propertyItems(ctxAt(date, '"name": "p"').ctx, date).map((i) => i.name)
    expect(dateNames).not.toContain('multiple')
    expect(dateNames).not.toContain('emptyOption')
  })

  it('в наборе соединение предлагается только при объявленных источниках', () => {
    expect(propertyItems(ctxAt(base(), '"sql"').ctx, base()).map((i) => i.name)).toEqual(['params', 'styles'])
    const withConn = base({ connections: { pg: { kind: 'postgres', host: '${PGHOST}', database: 'x', user: 'u', passwordEnv: 'P' } } })
    expect(propertyItems(ctxAt(withConn, '"sql"').ctx, withConn).map((i) => i.name)).toContain('connection')
  })

  it('каждое предлагаемое свойство даёт валидный шаблон', () => {
    const cases = [
      ['column', base(), '"field"'],
      ['block table', base(), '"dataKey"'],
      ['block text', base({ blocks: [{ type: 'text', text: 'T' }] }), '"text"'],
      ['block chart bar', base({ blocks: [{ type: 'chart', chartType: 'bar', dataKey: 'd', xField: 'x', yField: 'y' }] }), '"chartType"'],
      ['block chart pie', base({ blocks: [{ type: 'chart', chartType: 'pie', dataKey: 'd', xField: 'x', yField: 'y' }] }), '"chartType"'],
      ['block chart gauge', base({ blocks: [{ type: 'chart', chartType: 'gauge', dataKey: 'd', yField: 'y' }] }), '"chartType"'],
      ['block kpi', base({ blocks: [{ type: 'kpi', dataKey: 'd', items: [{ title: 'A', valueField: 'x' }] }] }), '"items"'],
      ['block legend', base({ blocks: [{ type: 'legend', items: [{ label: 'A', color: '#000000' }] }] }), '"items"'],
      ['block image', base({ blocks: [{ type: 'image', src: '/api/assets/abcdef0123456789', alt: 'x' }] }), '"src"'],
      ['param date', base({ params: [{ name: 'p', type: 'date', source: { kind: 'date' } }] }), '"name": "p"'],
      ['param lookup', base({ params: [{ name: 'p', type: 'select', source: { kind: 'lookup', dataset: 'd' } }] }), '"name": "p"'],
      ['dataset', base(), '"sql"'],
      ['connection pg', base({ connections: { pg: { kind: 'postgres', host: '${PGHOST}', database: 'x', user: 'u', passwordEnv: 'P' } } }), '"kind": "postgres"'],
      ['connection rest', base({ connections: { api: { kind: 'rest', baseUrl: 'http://x' } } }), '"kind": "rest"'],
      ['styles', base({ styles: {} }), '"styles"']
    ]
    for (const [label, tpl, needle] of cases) {
      const { doc, ctx } = ctxAt(tpl, needle)
      expect(ctx, label).toBeTruthy()
      for (const item of propertyItems(ctx, tpl)) {
        const ins = buildInsertion(doc, ctx, item.name, item.value)
        const next = doc.slice(0, ins.from) + ins.insert + doc.slice(ins.to)
        const res = validateTemplate(JSON.parse(next))
        expect(res.errors, `${label}: ${item.name}`).toEqual([])
      }
    }
  })
})
