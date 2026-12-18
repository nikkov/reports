import { describe, expect, it } from 'vitest'
import { validateTemplate } from './validate.js'

const base = () => ({
  version: 1,
  id: 'sales-summary',
  title: 'Продажи',
  params: [
    { name: 'from', type: 'date', label: 'с', required: true, default: '2026-01-01' },
    { name: 'to', type: 'date', label: 'по', required: true, default: '2026-03-31' }
  ],
  datasets: { sales: { sql: 'SELECT 1', params: { from: '$from', to: '$to' } } },
  blocks: [
    { type: 'text', text: 'Период {{from}} — {{to}}' },
    {
      type: 'table',
      dataKey: 'sales',
      grandTotal: true,
      columns: [
        { field: 'region', title: 'Регион', group: true, subtotal: true },
        { field: 'product', title: 'Продукт' },
        { field: 'amount', title: 'Сумма', aggregate: 'sum', format: 'number' },
        { title: 'Рентаб.', expression: 'sum(profit) / sum(amount)', format: 'percent' }
      ]
    },
    { type: 'chart', dataKey: 'sales', chartType: 'line', xField: 'region', yField: 'amount', aggregate: 'sum' }
  ]
})

const paths = (res) => res.errors.map((e) => e.path)

describe('validateTemplate', () => {
  it('принимает корректный шаблон', () => {
    const res = validateTemplate(base())
    expect(res.errors).toEqual([])
  })

  it('ловит неизвестный набор данных', () => {
    const t = base()
    t.blocks[1].dataKey = 'nope'
    expect(paths(validateTemplate(t))).toContain('blocks.1.dataKey')
  })

  it('ловит ссылку на необъявленный параметр', () => {
    const t = base()
    t.datasets.sales.params.from = '$period'
    expect(paths(validateTemplate(t))).toContain('datasets.sales.params.from')
  })

  it('ловит групповую колонку после обычной', () => {
    const t = base()
    t.blocks[1].columns = [
      { field: 'product', title: 'Продукт' },
      { field: 'region', title: 'Регион', group: true }
    ]
    expect(paths(validateTemplate(t))).toContain('blocks.1.columns.1')
  })

  it('принимает path у rest-колонки и ловит недопустимый путь (ADR-214)', () => {
    const t = {
      version: 2,
      id: 'rest-path',
      title: 'REST path',
      params: [],
      connections: { api: { kind: 'rest', baseUrl: 'http://127.0.0.1:8099' } },
      datasets: {
        d: {
          connection: 'api',
          rest: {
            path: '/api/values',
            rowsPath: 'values',
            columns: [
              { field: 'tag', type: 'text' },
              { field: 'value', path: 'value.dval', type: 'float' }
            ]
          }
        }
      },
      blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'tag', title: 'T' }, { field: 'value', title: 'V' }] }],
      tags: [],
      accessRoles: []
    }
    expect(validateTemplate(t).errors).toEqual([])
    t.datasets.d.rest.columns[1].path = 'value..dval'
    expect(validateTemplate(t).errors.some((e) => e.path.includes('rest.columns.1.path'))).toBe(true)
  })

  it('принимает пару groupTogether: комбинация колонок — одна группа (ADR-212)', () => {
    const t = base()
    t.blocks[1].columns = [
      { field: 'region', title: 'Регион', group: true, subtotal: true },
      { field: 'product', title: 'Продукт', group: true, groupTogether: true },
      { field: 'amount', title: 'Сумма', aggregate: 'sum' }
    ]
    expect(validateTemplate(t).errors).toEqual([])
  })

  it('ловит groupTogether без group и у первой групповой колонки', () => {
    const withoutGroup = base()
    withoutGroup.blocks[1].columns[1].groupTogether = true
    expect(paths(validateTemplate(withoutGroup))).toContain('blocks.1.columns.1')

    const first = base()
    first.blocks[1].columns[0].groupTogether = true
    expect(paths(validateTemplate(first))).toContain('blocks.1.columns.0')
  })

  it('ловит подытог у негрупповой колонки', () => {
    const t = base()
    t.blocks[1].columns[1].subtotal = true
    expect(paths(validateTemplate(t))).toContain('blocks.1.columns.1')
  })

  it('ловит ошибку схемы: неизвестный format', () => {
    const t = base()
    t.blocks[1].columns[2].format = 'money'
    const res = validateTemplate(t)
    expect(res.errors.length).toBeGreaterThan(0)
  })

  it('ловит колонку одновременно с field и expression', () => {
    const t = base()
    t.blocks[1].columns[3].field = 'profit'
    const res = validateTemplate(t)
    expect(res.errors.length).toBeGreaterThan(0)
  })

  it('предупреждает (но не валит) диаграмму по отсутствующему в таблице полю', () => {
    const t = base()
    t.blocks[2].yField = 'total'
    const res = validateTemplate(t)
    expect(res.errors).toEqual([])
    expect(res.warnings.map((w) => w.path)).toContain('blocks.2.yField')
  })

  it('ловит необъявленный параметр в тексте блока', () => {
    const t = base()
    t.blocks[0].text = 'Период {{period}}'
    expect(paths(validateTemplate(t))).toContain('blocks.0.text')
  })

  it('принимает заголовок-группу children и видит его листья', () => {
    const t = base()
    t.blocks[1].columns = [
      { field: 'region', title: 'Регион', group: true },
      {
        title: 'Финансы',
        children: [
          { field: 'amount', title: 'Сумма', aggregate: 'sum' },
          { field: 'profit', title: 'Прибыль', aggregate: 'sum' }
        ]
      }
    ]
    expect(validateTemplate(t).errors).toEqual([])
  })

  it('ловит данные у колонки-группы', () => {
    const t = base()
    t.blocks[1].columns.push({ title: 'Группа', field: 'amount', children: [{ field: 'profit', title: 'П' }] })
    expect(paths(validateTemplate(t))).toContain('blocks.1.columns.4')
  })

  it('ловит группировку по колонке-заголовку', () => {
    const t = base()
    t.blocks[1].columns = [{ title: 'Группа', group: true, children: [{ field: 'amount', title: 'С' }] }]
    expect(paths(validateTemplate(t))).toContain('blocks.1.columns.0')
  })

  it('принимает справочник из БД и каскад от него', () => {
    const t = base()
    // справочник — это набор данных (ADR-78): SQL живёт в datasets
    t.datasets.region_lookup = { sql: 'SELECT id::text AS value, name AS label FROM reports_examples.regions' }
    t.datasets.category_lookup = { sql: 'SELECT DISTINCT category AS value, category AS label FROM reports_examples.sales WHERE region_id = :region::int' }
    t.params = [
      { name: 'region', type: 'select',        source: { kind: 'lookup', dataset: 'region_lookup' }, required: true },
      { name: 'category', type: 'select', source: { kind: 'lookup', dataset: 'category_lookup', dependsOn: 'region' } }
    ]
    t.datasets.sales.params = { from: '$region', to: '$region' }
    t.blocks[0].text = 'Регион {{region}}'
    expect(validateTemplate(t).errors).toEqual([])
  })

  it('ловит справочник без dataset', () => {
    const t = base()
    t.params = [{ name: 'region', type: 'select', source: { kind: 'lookup' } }]
    expect(paths(validateTemplate(t))).toContain('params.0.source')
  })

  it('ловит справочник со старым source.sql', () => {
    const t = base()
    t.params = [{ name: 'region', type: 'select', source: { kind: 'lookup', sql: 'SELECT 1 AS value' } }]
    expect(paths(validateTemplate(t))).toContain('params.0.source.sql')
  })

  it('ловит ссылку на необъявленный набор справочника', () => {
    const t = base()
    t.params = [{ name: 'region', type: 'select', source: { kind: 'lookup', dataset: 'nope' } }]
    expect(paths(validateTemplate(t))).toContain('params.0.source.dataset')
  })

  it('ловит устаревший queryId в справочнике', () => {
    const t = base()
    t.params = [{ name: 'region', type: 'select', source: { kind: 'lookup', queryId: 'lookup_regions' } }]
    const msgs = validateTemplate(t).errors.map((e) => e.message).join(' ')
    expect(msgs).toContain('queryId')
  })

  it('ловит статический набор без options', () => {
    const t = base()
    t.params = [{ name: 'cat', type: 'select', source: { kind: 'static' } }]
    expect(paths(validateTemplate(t))).toContain('params.0.source')
  })

  it('ловит множественный выбор у даты', () => {
    const t = base()
    t.params = [{ name: 'from', type: 'date', multiple: true, source: { kind: 'date' } }]
    expect(paths(validateTemplate(t))).toContain('params.0.multiple')
  })

  it('ловит зависимость от неизвестного или объявленного ниже параметра', () => {
    const t = base()
    t.datasets.r = { sql: 'SELECT 1 AS value, \'a\' AS label' }
    t.params = [
      { name: 'category', type: 'select', source: { kind: 'lookup', dataset: 'r', dependsOn: 'region' } },
      { name: 'region', type: 'select', source: { kind: 'lookup', dataset: 'r' } }
    ]
    const errs = paths(validateTemplate(t))
    expect(errs).toContain('params.0.source.dependsOn')

    t.params = [
      { name: 'category', type: 'select', source: { kind: 'lookup', dataset: 'r', dependsOn: 'nope' } }
    ]
    expect(paths(validateTemplate(t))).toContain('params.0.source.dependsOn')
  })

  it('ловит зависимость от множественного выбора', () => {
    const t = base()
    t.datasets.r = { sql: 'SELECT 1 AS value, \'a\' AS label' }
    t.params = [
      { name: 'region', type: 'select', multiple: true, source: { kind: 'lookup', dataset: 'r' } },
      { name: 'category', type: 'select', source: { kind: 'lookup', dataset: 'r', dependsOn: 'region' } }
    ]
    expect(paths(validateTemplate(t))).toContain('params.1.source.dependsOn')
  })

  it('ловит синтаксическую ошибку в выражении', () => {
    const t = base()
    t.blocks[1].columns.push({ title: 'Плохо', expression: 'round(sum(profit))' })
    const idx = t.blocks[1].columns.length - 1
    expect(paths(validateTemplate(t))).toContain(`blocks.1.columns.${idx}`)
  })

  it('ловит недопустимый символ в выражении', () => {
    const t = base()
    t.blocks[1].columns.push({ title: 'Условие', expression: 'sum(profit) > 0' })
    const idx = t.blocks[1].columns.length - 1
    const res = validateTemplate(t)
    expect(res.errors.map((e) => e.path)).toContain(`blocks.1.columns.${idx}`)
    expect(res.errors.find((e) => e.path === `blocks.1.columns.${idx}`).message).toContain('>')
  })

  it('предупреждает об опечатке в поле выражения, не валя шаблон', () => {
    const t = base()
    t.blocks[1].columns.push({ title: 'Опечатка', expression: 'sum(profit) / sum(nope)' })
    const idx = t.blocks[1].columns.length - 1
    const res = validateTemplate(t)
    expect(res.errors).toEqual([])
    expect(res.warnings.map((w) => w.path)).toContain(`blocks.1.columns.${idx}`)
  })

  it('ловит лишнее поле в шаблоне', () => {
    const t = base()
    t.blocks[0].unknown = 1
    const res = validateTemplate(t)
    expect(res.errors.some((e) => e.path === 'blocks.0.unknown')).toBe(true)
  })
})

describe('стили таблицы (ADR-23)', () => {
  const withStyles = (styles) => {
    const t = base()
    t.styles = styles
    return t
  }

  it('принимает пресет и высоты зон', () => {
    const res = validateTemplate(withStyles({ preset: 'compact', layout: { rowHeight: 22, headerHeight: 24 } }))
    expect(res.errors).toEqual([])
  })

  it('ловит неизвестный ключ стиля', () => {
    const res = validateTemplate(withStyles({ header: { backgroundColor: '#fff' } }))
    expect(res.errors.map((e) => e.path)).toContain('styles.header.backgroundColor')
  })

  it('ловит цвет вне формата', () => {
    const res = validateTemplate(withStyles({ colors: { text: 'red' } }))
    expect(res.errors.length).toBeGreaterThan(0)
  })

  it('ловит шрифт вне allowlist', () => {
    const res = validateTemplate(withStyles({ font: { family: 'Comic Sans MS' } }))
    expect(res.errors.length).toBeGreaterThan(0)
  })

  it('ловит стиль колонки для несуществующего поля', () => {
    const res = validateTemplate(withStyles({ columns: { nope: { width: 100 } } }))
    expect(res.errors.map((e) => e.path)).toContain('styles.columns.nope')
  })

  it('ловит minWidth больше maxWidth', () => {
    const res = validateTemplate(withStyles({ columns: { amount: { minWidth: 200, maxWidth: 100 } } }))
    expect(res.errors.map((e) => e.path)).toContain('styles.columns.amount')
  })

  it('предупреждает о невидимом тексте и малой высоте строки', () => {
    const res = validateTemplate(
      withStyles({
        font: { size: 20 },
        layout: { rowHeight: 16 },
        header: { colors: { text: '#ffffff', background: '#ffffff' } }
      })
    )
    const paths = res.warnings.map((w) => w.path)
    expect(paths).toContain('styles.header.colors')
    expect(paths).toContain('styles.layout.rowHeight')
  })

  it('принимает ширину в процентах и px', () => {
    const res = validateTemplate(withStyles({ columns: { region: { width: '20%' }, amount: { width: 140 } } }))
    expect(res.errors).toEqual([])
  })
})

describe('условное форматирование (ADR-25)', () => {
  const withRules = (rules, styles) => {
    const t = base()
    t.blocks[1].rules = rules
    if (styles) t.styles = styles
    return t
  }

  it('принимает правило с палитрой', () => {
    const res = validateTemplate(
      withRules([{ when: { column: 'amount', op: '>', value: 0 }, apply: { colors: { text: 'danger' } } }], {
        palette: { danger: '#b42318' }
      })
    )
    expect(res.errors).toEqual([])
  })

  it('ловит цвет вне палитры', () => {
    const res = validateTemplate(withRules([]) && withRules([], { palette: {} }))
    expect(res.errors).toEqual([])
    const bad = validateTemplate(withRules([], { colors: { text: 'danger' }, palette: {} }))
    expect(bad.errors.map((e) => e.path)).toContain('styles.colors.text')
  })

  it('ловит правило по несуществующей колонке', () => {
    const res = validateTemplate(withRules([{ when: { column: 'nope', op: '>', value: 0 }, apply: {} }]))
    expect(res.errors.map((e) => e.path)).toContain('blocks.1.rules.0.when.column')
  })

  it('ловит not between без пары значений', () => {
    const res = validateTemplate(withRules([{ when: { column: 'amount', op: 'between', value: 5 }, apply: {} }]))
    expect(res.errors.map((e) => e.path)).toContain('blocks.1.rules.0.when.value')
  })

  it('ловит оператор без значения', () => {
    const res = validateTemplate(withRules([{ when: { column: 'amount', op: '>' }, apply: {} }]))
    expect(res.errors.map((e) => e.path)).toContain('blocks.1.rules.0.when.value')
  })

  it('ловит target на несуществующую колонку', () => {
    const res = validateTemplate(
      withRules([{ when: { column: 'amount', op: '>', value: 0 }, target: 'nope', apply: {} }])
    )
    expect(res.errors.map((e) => e.path)).toContain('blocks.1.rules.0.target')
  })

  it('принимает all/any без вложенности', () => {
    const res = validateTemplate(
      withRules([
        { when: { all: [{ column: 'amount', op: '>', value: 0 }, { column: 'region', op: '=', value: 'Восток' }] }, apply: {} }
      ])
    )
    expect(res.errors).toEqual([])
  })
})

describe('автообновление (ADR-39)', () => {
  const withRefresh = (value) => ({ ...base(), refreshSeconds: value })

  it('принимает период в допустимом диапазоне', () => {
    expect(validateTemplate(withRefresh(30)).errors).toEqual([])
    expect(validateTemplate(withRefresh(0)).errors).toEqual([])
  })

  it('отклоняет не целое и выход за границы', () => {
    expect(validateTemplate(withRefresh(1.5)).errors.map((e) => e.path)).toContain('refreshSeconds')
    expect(validateTemplate(withRefresh(4000)).errors.map((e) => e.path)).toContain('refreshSeconds')
    expect(validateTemplate(withRefresh(-5)).errors.map((e) => e.path)).toContain('refreshSeconds')
  })

  it('слишком частый период — предупреждение, а не ошибка', () => {
    const res = validateTemplate(withRefresh(2))
    expect(res.errors).toEqual([])
    expect(res.warnings.map((w) => w.path)).toContain('refreshSeconds')
  })

  it('без поля автообновление выключено', () => {
    const res = validateTemplate(base())
    expect(res.errors).toEqual([])
    expect(res.warnings.map((w) => w.path)).not.toContain('refreshSeconds')
  })
})

describe('drill-through с диаграммы (ADR-43)', () => {
  const withChart = (drill) => {
    const t = base()
    t.blocks = [
      ...t.blocks,
      {
        type: 'chart',
        dataKey: 'sales',
        chartType: 'bar',
        xField: 'region',
        yField: 'amount',
        drill
      }
    ]
    return t
  }

  it('принимает x, series и param.<name>', () => {
    const res = validateTemplate(withChart({ report: 'sales-drill', params: { region: 'x', category: 'series', from: 'param.from' } }))
    expect(res.errors).toEqual([])
  })

  it('литерал допустим', () => {
    expect(validateTemplate(withChart({ report: 'sales-drill', params: { region: 'Восток' } })).errors).toEqual([])
  })

  it('group.<field> в диаграмме — ошибка', () => {
    const res = validateTemplate(withChart({ report: 'sales-drill', params: { region: 'group.region' } }))
    expect(res.errors.map((e) => e.path)).toContain('blocks.3.drill.params.region')
  })

  it('без report — ошибка', () => {
    const res = validateTemplate(withChart({ params: {} }))
    expect(res.errors.map((e) => e.path)).toContain('blocks.3.drill.report')
  })
})

describe('табличный блок: заголовок и агрегация на сервере (ADR-37, ADR-55)', () => {
  const withTable = (patchBlock) => {
    const tpl = base()
    tpl.blocks[1] = { ...tpl.blocks[1], ...patchBlock }
    return tpl
  }

  it('title блока допустим (идёт в имя листа Excel)', () => {
    expect(validateTemplate(withTable({ title: 'Итоги по категориям' })).errors).toEqual([])
  })

  it('aggregate с groupBy и measures допустим', () => {
    const res = validateTemplate(
      withTable({
        aggregate: {
          groupBy: ['region'],
          measures: [{ field: 'amount', agg: 'sum' }, { field: 'profit', agg: 'avg' }]
        }
      })
    )
    expect(res.errors).toEqual([])
  })

  it('неизвестный агрегат — ошибка с путём поля', () => {
    const res = validateTemplate(
      withTable({ aggregate: { groupBy: ['region'], measures: [{ field: 'amount', agg: 'median' }] } })
    )
    expect(paths(res)).toContain('blocks.1.aggregate.measures.0.agg')
  })

  it('aggregate без measures — ошибка', () => {
    const res = validateTemplate(withTable({ aggregate: { groupBy: ['region'] } }))
    expect(paths(res)).toContain('blocks.1.aggregate.measures')
  })
})

describe('публичный отчёт (ADR-103)', () => {
  const base = () => ({
    version: 2,
    id: 'pub',
    title: 'Публичный',
    datasets: { a: { sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 'a', columns: [{ field: 'x', title: 'X' }] }]
  })

  it('public: true без ролей — без ошибок и предупреждений', () => {
    const tpl = base()
    tpl.public = true
    const res = validateTemplate(tpl)
    expect(res.errors).toEqual([])
    expect(res.warnings.filter((w) => w.path === 'accessRoles')).toEqual([])
  })

  it('public: true вместе с accessRoles — предупреждение: роли игнорируются', () => {
    const tpl = base()
    tpl.public = true
    tpl.accessRoles = ['finance']
    const res = validateTemplate(tpl)
    expect(res.errors).toEqual([])
    expect(res.warnings.map((w) => w.path)).toContain('accessRoles')
    expect(res.warnings.find((w) => w.path === 'accessRoles').message).toContain('публичный')
  })

  it('accessRoles без public — обычные роли, без предупреждения', () => {
    const tpl = base()
    tpl.accessRoles = ['finance']
    const res = validateTemplate(tpl)
    expect(res.warnings.filter((w) => w.path === 'accessRoles')).toEqual([])
  })
})

describe('ADR-203: длина подписей итогов в символах', () => {
  const withLabels = (sub, grand) => {
    const tpl = base()
    tpl.blocks[1].subtotalLabel = sub
    tpl.blocks[1].grandTotalLabel = grand
    return validateTemplate(tpl)
  }

  it('кириллическая подпись 73 символа — не превышение', () => {
    const r = withLabels(
      'Итого по категории: {value} — подпись в две строки для проверки вертикали',
      'Всего за период — тоже в две строки для проверки'
    )
    expect(r.errors).toEqual([])
    // предупреждения о самой подписи нет (предупреждение про версию 1 → 2 не в счёт)
    expect(r.warnings.filter((w) => /subtotal|grandTotal/.test(w.path))).toEqual([])
  })

  it('больше 200 символов — ошибка, 197 — можно', () => {
    const long = 'я'.repeat(201)
    expect(withLabels(long, 'Итог').errors.some((e) => e.path.endsWith('.subtotalLabel'))).toBe(true)
    expect(withLabels('я'.repeat(190) + '{value}', 'Итог').errors).toEqual([])
  })

  it('длинная подпись (110 символов) — предупреждение без ошибки', () => {
    const r = withLabels('я'.repeat(110) + '{value}', 'Итог')
    expect(r.errors).toEqual([])
    expect(r.warnings.some((w) => w.path.endsWith('.subtotalLabel'))).toBe(true)
  })

  it('aggregateText до 200 символов', () => {
    const tpl = base()
    tpl.blocks[1].columns[2] = { field: 'amount', title: 'Сумма', aggregate: 'sum', aggregateText: 'я'.repeat(150) }
    expect(validateTemplate(tpl).errors.filter((e) => e.message.includes('aggregateText'))).toEqual([])
  })
})

describe('groupTotal (ADR-221)', () => {
  it('допускается у aggregate/expression и требует одного из них', () => {
    const ok = base()
    ok.blocks[1].columns[2].groupTotal = true
    expect(validateTemplate(ok).errors.filter((e) => e.message.includes('groupTotal'))).toEqual([])
    const bad = base()
    bad.blocks[1].columns[1].groupTotal = true
    expect(validateTemplate(bad).errors.some((e) => e.message.includes('groupTotal требует'))).toBe(true)
    const group = base()
    group.blocks[1].columns[0].groupTotal = true
    expect(validateTemplate(group).errors.some((e) => e.message.includes('groupTotal не для групповой'))).toBe(true)
  })
})

describe('groupTotalLevel и уровень в groupSum (ADR-224)', () => {
  const tpl3 = () => {
    const t = base()
    t.blocks[1].columns = [
      { field: 'region', title: 'Регион', group: true, subtotal: true },
      { field: 'category', title: 'Категория', group: true },
      { field: 'amount', title: 'Сумма', aggregate: 'sum' },
      { field: 'amount', title: 'Итого по категории', aggregate: 'sum', groupTotalLevel: 'category' },
      { title: 'Доля', expression: 'amount / groupSum(amount, category)' }
    ]
    return t
  }
  it('принимает существующую групповую колонку', () => {
    expect(validateTemplate(tpl3()).errors).toEqual([])
  })
  it('ловит неизвестный уровень у колонки и в выражении', () => {
    const a = tpl3()
    a.blocks[1].columns[3].groupTotalLevel = 'nope'
    expect(validateTemplate(a).errors.some((e) => e.message.includes('groupTotalLevel'))).toBe(true)
    const b = tpl3()
    b.blocks[1].columns[4].expression = 'amount / groupSum(amount, nope)'
    expect(validateTemplate(b).errors.some((e) => e.message.includes('уровень «nope»'))).toBe(true)
  })
  it('ловит groupTotalLevel без aggregate/expression и с groupTotal: false', () => {
    const a = tpl3()
    a.blocks[1].columns[2] = { field: 'amount', title: 'Сумма', groupTotalLevel: 'category' }
    expect(validateTemplate(a).errors.some((e) => e.message.includes('groupTotalLevel требует'))).toBe(true)
    const b = tpl3()
    b.blocks[1].columns[3].groupTotal = false
    expect(validateTemplate(b).errors.some((e) => e.message.includes('несовместим'))).toBe(true)
  })
  it('второй аргумент запрещён у обычного sum', () => {
    const t = tpl3()
    t.blocks[1].columns[4].expression = 'amount / sum(amount, category)'
    expect(validateTemplate(t).errors.some((e) => e.message.includes('не принимает второй аргумент'))).toBe(true)
  })
})

describe('aggregate у expression (ADR-225)', () => {
  it('разрешает aggregate вместе с expression', () => {
    const t = base()
    t.blocks[1].columns.push({ title: 'Доля', expression: 'amount / sum(amount)', aggregate: 'sum' })
    expect(validateTemplate(t).errors.filter((e) => e.message.includes('агрегат'))).toEqual([])
  })
  it('по-прежнему требует field или expression', () => {
    const t = base()
    t.blocks[1].columns.push({ title: 'Пустая', aggregate: 'sum' })
    expect(validateTemplate(t).errors.some((e) => e.message.includes('агрегат требует'))).toBe(true)
  })
})

describe('hideInSubtotal и aggregateText у группы (ADR-228)', () => {
  it('hideInSubtotal только у групповой колонки, aggregateText можно у группы без subtotal', () => {
    const t = base()
    t.blocks[1].columns[1].hideInSubtotal = true
    expect(validateTemplate(t).errors.some((e) => e.message.includes('hideInSubtotal'))).toBe(true)
    const g = base()
    g.blocks[1].columns[1] = { field: 'product', title: 'Компонент', group: true, aggregateText: 'Итого компоненты {value}' }
    expect(validateTemplate(g).errors.filter((e) => e.message.includes('aggregateText'))).toEqual([])
    const s = base()
    s.blocks[1].columns[0].aggregateText = 'Итого {value}'
    expect(validateTemplate(s).errors.some((e) => e.message.includes('aggregateText не для колонки с subtotal'))).toBe(true)
  })
})

describe('key колонки (ADR-230)', () => {
  it('key уникален и не совпадает с полем другой колонки; известен в expression', () => {
    const t = base()
    t.blocks[1].columns.push(
      { title: 'Масса комп', key: 'comp_mass', expression: 'amount * 2' },
      { title: 'Доля', expression: 'comp_mass / sum(amount)' }
    )
    expect(validateTemplate(t).errors.filter((e) => e.message.includes('key') || e.message.includes('«comp_mass»'))).toEqual([])
    expect(validateTemplate(t).warnings.some((w) => w.message.includes('comp_mass'))).toBe(false)
    const dup = base()
    dup.blocks[1].columns.push(
      { title: 'A', key: 'x' },
      { title: 'B', key: 'x' }
    )
    expect(validateTemplate(dup).errors.some((e) => e.message.includes('уже занят'))).toBe(true)
  })
})


describe('aggregateFallback (ADR-231)', () => {
  it('требует expression и aggregate и проверяет синтаксис', () => {
    const t = base()
    t.blocks[1].columns.push({ title: 'A', expression: 'amount * 2', aggregate: 'sum', aggregateFallback: 'amount' })
    expect(validateTemplate(t).errors.filter((e) => e.message.includes('aggregateFallback'))).toEqual([])
    const bad = base()
    bad.blocks[1].columns.push({ title: 'A', expression: 'amount * 2', aggregate: 'sum', aggregateFallback: 'amount +' })
    expect(validateTemplate(bad).errors.some((e) => e.path.endsWith('.aggregateFallback'))).toBe(true)
    const noAgg = base()
    noAgg.blocks[1].columns.push({ title: 'A', expression: 'amount * 2', aggregateFallback: '1' })
    expect(validateTemplate(noAgg).errors.some((e) => e.message.includes('aggregateFallback требует'))).toBe(true)
    const noExpr = base()
    noExpr.blocks[1].columns.push({ title: 'A', field: 'amount', aggregate: 'sum', aggregateFallback: '1' })
    expect(validateTemplate(noExpr).errors.some((e) => e.message.includes('aggregateFallback требует'))).toBe(true)
  })
})


describe('groupWith (ADR-232)', () => {
  it('принимает ссылку на групповую колонку выше и ловит ошибки', () => {
    const t = base()
    t.blocks[1].columns.splice(1, 0, { field: 'operation', title: 'Операция', group: true })
    t.blocks[1].columns.splice(2, 0, { field: 'amount2', title: 'Сумма 2', group: true, groupWith: 'operation' })
    expect(validateTemplate(t).errors.filter((e) => e.message.includes('groupWith'))).toEqual([])
    const notGroup = base()
    notGroup.blocks[1].columns.splice(1, 0, { field: 'amount2', title: 'Сумма 2', group: true, groupWith: 'product' })
    expect(validateTemplate(notGroup).errors.some((e) => e.message.includes('groupWith'))).toBe(true)
    const noGroup = base()
    noGroup.blocks[1].columns.push({ field: 'amount2', title: 'Сумма 2', groupWith: 'region' })
    expect(validateTemplate(noGroup).errors.some((e) => e.message.includes('groupWith'))).toBe(true)
    const conflict = base()
    conflict.blocks[1].columns.splice(1, 0, { field: 'amount2', title: 'Сумма 2', group: true, groupWith: 'region', groupTogether: true })
    expect(validateTemplate(conflict).errors.some((e) => e.message.includes('groupWith'))).toBe(true)
  })
})


describe('nullText колонки (ADR-234)', () => {
  it('принимает строку и число, ловит остальные типы', () => {
    const ok = base()
    ok.blocks[1].columns[2].nullText = 'нет данных'
    expect(validateTemplate(ok).errors.filter((e) => e.message.includes('nullText'))).toEqual([])
    const okNum = base()
    okNum.blocks[1].columns[2].nullText = 0
    expect(validateTemplate(okNum).errors.filter((e) => e.message.includes('nullText'))).toEqual([])
    const bad = base()
    bad.blocks[1].columns[2].nullText = { value: 0 }
    expect(validateTemplate(bad).errors.some((e) => e.path.endsWith('.nullText'))).toBe(true)
  })
})


describe('calc параметра (ADR-236)', () => {
  it('проверяет синтаксис и тип date/datetime', () => {
    const ok = base()
    ok.params[0].calc = 'value + 3h'
    expect(validateTemplate(ok).errors.filter((e) => e.path.endsWith('.calc'))).toEqual([])
    const bad = base()
    bad.params[0].calc = 'value + 3q'
    expect(validateTemplate(bad).errors.some((e) => e.path.endsWith('.calc'))).toBe(true)
    const wrongType = base()
    wrongType.params[0] = { name: 'at', type: 'int', calc: 'value + 3h', label: 'x' }
    expect(validateTemplate(wrongType).errors.some((e) => e.message.includes('calc допустим'))).toBe(true)
  })
})
