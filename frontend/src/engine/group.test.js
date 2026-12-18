import { describe, expect, it } from 'vitest'
import { aggregateSeries, buildTableModel, computeMerges, evaluateRowExpression } from './group.js'

//             0          1           2          3        4        5
const columns = [
  { field: 'region', title: 'Регион', group: true, subtotal: true },
  { field: 'category', title: 'Категория', group: true },
  { field: 'product', title: 'Продукт' },
  { field: 'amount', title: 'Сумма', aggregate: 'sum' },
  { field: 'profit', title: 'Прибыль', aggregate: 'sum' },
  { title: 'Рентаб.', expression: 'sum(profit) / sum(amount)' }
]

const rows = [
  { region: 'Север', category: 'А', product: 'p1', amount: 100, profit: 10 },
  { region: 'Север', category: 'А', product: 'p2', amount: 100, profit: 30 },
  { region: 'Север', category: 'Б', product: 'p3', amount: 50, profit: 5 },
  { region: 'Юг', category: 'А', product: 'p4', amount: 250, profit: 25 },
  { region: null, category: 'А', product: 'p5', amount: 10, profit: 1 }
]

// Серверная агрегация (ADR-37): в модели одна строка на группу. Детали, подгруженные
// по клику (ADR-65), показываются как детальные строки, а итог группы остаётся серверным.
describe('buildTableModel: детали группы, подгруженные по требованию', () => {
  const aggColumns = [
    { field: 'category', title: 'Категория', group: true },
    { field: 'amount', title: 'Сумма', aggregate: 'sum' },
    { field: 'profit', title: 'Прибыль', aggregate: 'sum' }
  ]
  const aggRows = [
    { category: 'Мебель', amount: 1000, profit: 200 },
    { category: 'Свет', amount: 500, profit: 100 }
  ]
  const details = new Map([
    ['Мебель', { rows: [{ category: 'Мебель', amount: 20, profit: 4 }, { category: 'Мебель', amount: 30, profit: 6 }], total: 2 }]
  ])

  it('в свёрнутом виде деталей нет, есть только итог', () => {
    const m = buildTableModel(aggRows, aggColumns, { grandTotal: true, details, collapsed: new Set(['Мебель']) })
    expect(m.rows.map((r) => r.kind)).toEqual(['subtotal', 'detail', 'grandtotal'])
    expect(m.rows[0].values[1]).toBe(1000) // серверный итог, не 50 из загруженной части
  })

  it('раскрытая группа показывает загруженные строки, итог — серверный', () => {
    const m = buildTableModel(aggRows, aggColumns, { grandTotal: true, details })
    const kinds = m.rows.map((r) => r.kind)
    expect(kinds).toEqual(['detail', 'detail', 'subtotal', 'detail', 'grandtotal'])

    const detailAmounts = m.rows.filter((r) => r.kind === 'detail' && r.groupPath[0] === 'Мебель').map((r) => r.values[1])
    expect(detailAmounts).toEqual([20, 30])

    const subtotal = m.rows.find((r) => r.kind === 'subtotal')
    expect(subtotal.values[0]).toBe('Итого Мебель')
    expect(subtotal.values[1]).toBe(1000) // серверная сумма по ВСЕЙ группе, а не 50
    expect(m.rows.at(-1).values[1]).toBe(1500) // общий итог из серверных строк
  })

  it('без загруженных деталей поведение прежнее', () => {
    const m = buildTableModel(aggRows, aggColumns, { grandTotal: true })
    expect(m.rows.filter((r) => r.kind === 'detail')).toHaveLength(2)
  })
})

// Покрытие всех агрегатов: avg/count/countDistinct и неизвестная функция (даёт null).
describe('buildTableModel: агрегаты', () => {
  const cols = [
    { field: 'region', title: 'Регион', group: true },
    { field: 'amount', title: 'Среднее', aggregate: 'avg' },
    { field: 'amount', title: 'Количество', aggregate: 'count' },
    { field: 'amount', title: 'Разных', aggregate: 'countDistinct' },
    { field: 'amount', title: 'Неизвестный', aggregate: 'median' }
  ]

  it('считает avg, count, countDistinct и null для неизвестной функции', () => {
    const m = buildTableModel(rows, cols, { grandTotal: true })
    const grand = m.rows.at(-1)
    expect(grand.values[1]).toBeCloseTo(102) // (100+100+50+250+10)/5
    expect(grand.values[2]).toBe(5)
    expect(grand.values[3]).toBe(4) // 100, 50, 250, 10
    expect(grand.values[4]).toBe(null)
  })
})

describe('aggregateSeries', () => {
  it('avg/count/min/max по категориям и сумма по умолчанию', () => {
    const series = [
      { x: 'A', y: 10, s: 'a' }, { x: 'A', y: 20, s: 'a' },
      { x: 'B', y: 5, s: 'a' }
    ]
    const avg = aggregateSeries(series, { xField: 'x', seriesField: 's', yField: 'y', aggregate: 'avg' })
    expect(avg.series[0].data).toEqual([15, 5])
    const count = aggregateSeries(series, { xField: 'x', seriesField: 's', yField: 'y', aggregate: 'count' })
    expect(count.series[0].data).toEqual([2, 1])
    const min = aggregateSeries(series, { xField: 'x', seriesField: 's', yField: 'y', aggregate: 'min' })
    expect(min.series[0].data).toEqual([10, 5])
    const max = aggregateSeries(series, { xField: 'x', seriesField: 's', yField: 'y', aggregate: 'max' })
    expect(max.series[0].data).toEqual([20, 5])
    const sum = aggregateSeries(series, { xField: 'x', seriesField: 's', yField: 'y' })
    expect(sum.series[0].data).toEqual([30, 5])
  })
})

describe('buildTableModel', () => {
  it('строит дерево и подытог на каждый регион', () => {
    const m = buildTableModel(rows, columns, { grandTotal: true })
    expect(m.rows.filter((r) => r.kind === 'subtotal')).toHaveLength(3) // Север, Юг, (пусто)
    expect(m.rows.filter((r) => r.kind === 'detail')).toHaveLength(5)
    expect(m.rows.at(-1).kind).toBe('grandtotal')

    const north = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'Север')
    expect(north.values[3]).toBe(250) // сумма
    expect(north.values[5]).toBeCloseTo(45 / 250, 6) // рентабельность по области
    expect(north.values[0]).toBe('Итого Север')
  })

  it('общий итог равен сумме подытогов и всех деталей', () => {
    const m = buildTableModel(rows, columns, { grandTotal: true })
    const grand = m.rows.at(-1)
    expect(grand.values[3]).toBe(510)
    expect(grand.values[4]).toBe(71)
    expect(grand.values[5]).toBeCloseTo(71 / 510, 6)

    const subSum = m.rows
      .filter((r) => r.kind === 'subtotal' && r.groupPath.length === 1)
      .reduce((a, r) => a + r.values[3], 0)
    expect(subSum).toBe(grand.values[3])
  })

  it('null-ключ попадает в группу «(пусто)»', () => {
    const m = buildTableModel(rows, columns, {})
    expect(m.rows.some((r) => r.groupPath[0] === '(пусто)')).toBe(true)
  })

  it('свёрнутая группа отдаёт только свой итог', () => {
    const m = buildTableModel(rows, columns, { collapsed: new Set(['Север', '(пусто)']) })
    const north = m.rows.filter((r) => r.groupPath[0] === 'Север')
    expect(north).toHaveLength(1)
    expect(north[0].kind).toBe('subtotal')
    expect(m.rows.filter((r) => r.kind === 'detail').length).toBeLessThan(5)
  })

  it('вычисляемая колонка не падает при нулевом знаменателе', () => {
    const cols = [
      { field: 'region', title: 'Регион', group: true },
      { field: 'amount', title: 'Сумма', aggregate: 'sum' },
      { title: 'Доля', expression: 'sum(profit) / sum(amount)' }
    ]
    const m = buildTableModel([{ region: 'X', amount: 0, profit: 5 }], cols, {})
    expect(m.rows[0].values[2]).toBeNull()
  })

  it('агрегаты avg/min/max/count', () => {
    const cols = [
      { field: 'region', title: 'Регион', group: true },
      { field: 'amount', title: 'avg', aggregate: 'avg' },
      { field: 'amount', title: 'min', aggregate: 'min' },
      { field: 'amount', title: 'max', aggregate: 'max' },
      { field: 'amount', title: 'cnt', aggregate: 'count' }
    ]
    const m = buildTableModel(rows, cols, {})
    const grand = m.rows.at(-1)
    expect(grand.values[1]).toBeCloseTo(510 / 5, 6)
    expect(grand.values[2]).toBe(10)
    expect(grand.values[3]).toBe(250)
    expect(grand.values[4]).toBe(5)
  })
})

describe('computeMerges', () => {
  it('строка итога входит в объединение предков, но не своей колонки', () => {
    // детали категории A/x, её строка итога (уровень 1), затем другая группа
    const flat = [
      { kind: 'detail', groupPath: ['A', 'x'] },
      { kind: 'detail', groupPath: ['A', 'x'] },
      { kind: 'subtotal', groupPath: ['A', 'x'] },
      { kind: 'detail', groupPath: ['B', 'y'] }
    ]
    const merges = computeMerges(flat, 2)

    // колонка региона включает строку итога категории — регион не «отрывается»
    expect(merges).toContainEqual({ row: 0, col: 0, rowspan: 3, colspan: 1 })
    // колонка категории — только детали, иначе подпись «Итого …» спрячется
    expect(merges).toContainEqual({ row: 0, col: 1, rowspan: 2, colspan: 1 })
  })

  it('объединение региона не накрывает строку итога самого региона', () => {
    const flat = [
      { kind: 'detail', groupPath: ['A', 'x'] },
      { kind: 'subtotal', groupPath: ['A'] },
      { kind: 'detail', groupPath: ['B', 'y'] }
    ]
    const merges = computeMerges(flat, 2)
    expect(merges).toEqual([{ row: 0, col: 0, rowspan: 1, colspan: 1 }].filter(() => false))
  })
})

describe('evaluateRowExpression (плоская таблица)', () => {
  it('считает агрегат по одной строке как значение этой строки', () => {
    const row = { amount: 1000, profit: 250 }
    expect(evaluateRowExpression('sum(profit) / sum(amount)', row)).toBeCloseTo(0.25)
    expect(evaluateRowExpression('sum(amount) - sum(profit)', row)).toBe(750)
    expect(evaluateRowExpression('count(amount)', row)).toBe(1)
  })

  it('даёт null для пустого поля и при делении на ноль', () => {
    expect(evaluateRowExpression('sum(profit) / sum(amount)', { amount: 0, profit: 10 })).toBeNull()
    expect(evaluateRowExpression('sum(profit) / sum(amount)', { amount: 100, profit: null })).toBeNull()
  })
})

describe('вычисляемые колонки в детальных строках группы', () => {
  it('считает выражение по своей строке, а не оставляет пусто', () => {
    const rows = [
      { region: 'Север', product: 'A', plan_amount: 100, fact_amount: 110 },
      { region: 'Север', product: 'B', plan_amount: 200, fact_amount: 190 }
    ]
    const cols = [
      { field: 'region', title: 'Регион', group: true, subtotal: true },
      { field: 'product', title: 'Продукт' },
      { field: 'plan_amount', title: 'План', aggregate: 'sum' },
      { field: 'fact_amount', title: 'Факт', aggregate: 'sum' },
      { title: 'Отклонение', expression: 'sum(fact_amount) - sum(plan_amount)' },
      { title: 'Исполнение', expression: 'sum(fact_amount) / sum(plan_amount)' }
    ]
    const m = buildTableModel(rows, cols, { grandTotal: true })
    const details = m.rows.filter((r) => r.kind === 'detail')
    expect(details).toHaveLength(2)
    expect(details[0].values[4]).toBe(10)
    expect(details[0].values[5]).toBeCloseTo(1.1)
    const subtotal = m.rows.find((r) => r.kind === 'subtotal')
    expect(subtotal.values[4]).toBe(0)
    expect(subtotal.values[5]).toBeCloseTo(1)
  })
})

describe('buildTableModel: плоская таблица без группировки (ADR-95)', () => {
  const flatColumns = [
    { field: 'product', title: 'Продукт' },
    { field: 'amount', title: 'Сумма', aggregate: 'sum' },
    { field: 'profit', title: 'Прибыль', aggregate: 'sum' },
    { title: 'Маржа', expression: 'sum(profit) / sum(amount)' }
  ]
  const flatRows = [
    { product: 'p1', amount: 100, profit: 10 },
    { product: 'p2', amount: 300, profit: 30 }
  ]

  it('каждая строка набора становится детальной, порядок сохраняется', () => {
    const model = buildTableModel(flatRows, flatColumns, {})
    const details = model.rows.filter((r) => r.kind === 'detail')
    expect(details).toHaveLength(2)
    expect(details.map((r) => r.values[0])).toEqual(['p1', 'p2'])
    // вычисляемая колонка считается по строке, а не по всей таблице
    expect(details[1].values[3]).toBeCloseTo(30 / 300)
  })

  it('ИТОГО считает суммы и стоит в первой колонке', () => {
    const model = buildTableModel(flatRows, flatColumns, {})
    const total = model.rows.at(-1)
    expect(total.kind).toBe('grandtotal')
    expect(total.values[0]).toBe('ИТОГО')
    expect(total.values[1]).toBe(400)
    expect(total.values[2]).toBe(40)
  })

  it('без grandTotal остаются только детали', () => {
    const model = buildTableModel(flatRows, flatColumns, { grandTotal: false })
    expect(model.rows).toHaveLength(2)
    expect(model.rows.every((r) => r.kind === 'detail')).toBe(true)
  })

  it('пустой набор даёт только ИТОГО (или ничего без grandTotal)', () => {
    expect(buildTableModel([], flatColumns, {}).rows).toHaveLength(1)
    expect(buildTableModel([], flatColumns, { grandTotal: false }).rows).toHaveLength(0)
  })
})

describe('buildTableModel: пара колонок — одна группа (groupTogether, ADR-212)', () => {
  const columns = [
    { field: 'region', title: 'Регион', group: true, subtotal: true },
    { field: 'category', title: 'Категория', group: true, groupTogether: true },
    { field: 'amount', title: 'Сумма', aggregate: 'sum' }
  ]
  const rows = [
    { region: 'Восток', category: 'Одежда', amount: 10 },
    { region: 'Восток', category: 'Одежда', amount: 12 },
    { region: 'Восток', category: 'Обувь', amount: 15 },
    { region: 'Юг', category: 'Обувь', amount: 30 }
  ]

  it('уровень один: подытог на пару, значения пары в своих колонках', () => {
    const m = buildTableModel(rows, columns, { grandTotal: true })
    expect(m.groupLevels).toEqual([['region', 'category']])
    expect(m.groupFields).toEqual(['region', 'category'])
    expect(m.rows.map((r) => r.kind)).toEqual([
      'detail', 'detail', 'subtotal', 'detail', 'subtotal', 'detail', 'subtotal', 'grandtotal'
    ])
    const first = m.rows[2]
    expect(first.values[0]).toBe('Итого Восток')
    expect(first.values[1]).toBe('Одежда')
    expect(first.values[2]).toBe(22)
    expect(m.rows[4].values[1]).toBe('Обувь')
    expect(m.rows.at(-1).values[0]).toBe('ИТОГО')
    expect(m.rows.at(-1).values[2]).toBe(67)
  })

  it('обе колонки объединяются на строки пары, регион не тянется на соседнюю категорию', () => {
    const m = buildTableModel(rows, columns, { grandTotal: true })
    const merge = (col, row) => m.merges.find((x) => x.col === col && x.row === row)
    expect(merge(0, 0)).toMatchObject({ rowspan: 2 })
    expect(merge(1, 0)).toMatchObject({ rowspan: 2 })
    // подытог пары не входит в объединение её колонок — подпись видна
    expect(m.merges.some((x) => x.col === 0 && x.row === 0 && x.rowspan > 2)).toBe(false)
    // у второй пары Востока нет объединения региона с первой парой
    expect(m.merges.some((x) => x.col === 0 && x.row === 3)).toBe(false)
  })

  it('свёрнутая пара показывает свой подытог', () => {
    const m = buildTableModel(rows, columns, {
      grandTotal: true,
      collapsed: new Set(['Восток\u0002Одежда'])
    })
    expect(m.rows.map((r) => r.kind)).toEqual(['subtotal', 'detail', 'subtotal', 'detail', 'subtotal', 'grandtotal'])
    expect(m.rows[0].values[0]).toBe('Итого Восток')
    expect(m.rows[0].values[1]).toBe('Одежда')
  })
})

// groupTotal (ADR-221): итог ближайшей группы на детальных строках, с объединением ячеек.
describe('buildTableModel: groupTotal в колонке', () => {
  const gtColumns = [
    { field: 'region', title: 'Регион', group: true, subtotal: true },
    { field: 'category', title: 'Категория', group: true },
    { field: 'amount', title: 'Сумма', aggregate: 'sum' },
    { field: 'amount', title: 'Итого по категории', aggregate: 'sum', groupTotal: true },
    { title: 'Доля в категории', expression: 'amount / sum(amount)', groupTotal: true }
  ]
  const gtRows = [
    { region: 'Север', category: 'А', amount: 100 },
    { region: 'Север', category: 'А', amount: 50 },
    { region: 'Север', category: 'Б', amount: 25 },
    { region: 'Юг', category: 'А', amount: 200 },
    { region: 'Юг', category: 'А', amount: 100 }
  ]

  it('на детальных строках показывает итог ближайшей группы и объединяет их', () => {
    const m = buildTableModel(gtRows, gtColumns, { grandTotal: true })
    const details = m.rows.filter((r) => r.kind === 'detail')
    expect(details.map((r) => r.values[3])).toEqual([150, 150, 25, 300, 300])
    expect(details[0].values[4]).toBeCloseTo(100 / 150)
    expect(details[1].values[4]).toBeCloseTo(50 / 150)
    expect(details[3].values[4]).toBeCloseTo(200 / 300)
    // подытог региона использует свой итог, а не итог категории
    const subtotalNorth = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'Север')
    expect(subtotalNorth.values[2]).toBe(175)
    expect(subtotalNorth.values[3]).toBe(175)
    // объединение по группе «Север/А» и «Юг/А», подытоги в объединение не входят
    const merges = m.merges.filter((x) => x.col === 3)
    expect(merges).toEqual([
      { row: 0, col: 3, rowspan: 2, colspan: 1 },
      { row: 4, col: 3, rowspan: 2, colspan: 1 }
    ])
  })

  it('без subtotal у группы колонка работает, строки подытога нет', () => {
    const cols = [
      { field: 'category', title: 'Категория', group: true },
      { field: 'amount', title: 'Сумма', aggregate: 'sum' },
      { field: 'amount', title: 'Итого', aggregate: 'sum', groupTotal: true }
    ]
    const m = buildTableModel(
      [{ category: 'А', amount: 10 }, { category: 'А', amount: 20 }, { category: 'Б', amount: 5 }],
      cols,
      { grandTotal: false }
    )
    expect(m.rows.map((r) => r.kind)).toEqual(['detail', 'detail', 'detail'])
    expect(m.rows.map((r) => r.values[2])).toEqual([30, 30, 5])
    expect(m.merges).toContainEqual({ row: 0, col: 2, rowspan: 2, colspan: 1 })
  })

  it('в плоской таблице groupTotal показывает общий итог', () => {
    const flatCols = [
      { field: 'amount', title: 'Сумма' },
      { field: 'amount', title: 'Итого', aggregate: 'sum', groupTotal: true }
    ]
    const m = buildTableModel([{ amount: 10 }, { amount: 20 }], flatCols, { grandTotal: false })
    expect(m.rows.map((r) => r.values[1])).toEqual([30, 30])
    expect(m.merges).toContainEqual({ row: 0, col: 1, rowspan: 2, colspan: 1 })
  })
})

// groupSum и родственные (ADR-223): итог ближайшей группы в выражении без groupTotal.
describe('buildTableModel: group-функции в выражениях', () => {
  const cols = [
    { field: 'region', title: 'Регион', group: true, subtotal: true },
    { field: 'category', title: 'Категория', group: true },
    { field: 'product', title: 'Товар' },
    { field: 'amount', title: 'Сумма' },
    { title: 'Доля в категории', expression: 'amount / groupSum(amount)' },
    { title: 'Сумма категории', expression: 'groupSum(amount)' },
    { title: 'Товаров в категории', expression: 'groupCount(amount)' }
  ]
  const rows = [
    { region: 'Север', category: 'А', product: 'p1', amount: 100 },
    { region: 'Север', category: 'А', product: 'p2', amount: 50 },
    { region: 'Север', category: 'Б', product: 'p3', amount: 25 },
    { region: 'Юг', category: 'А', product: 'p4', amount: 200 },
    { region: 'Юг', category: 'А', product: 'p5', amount: 100 }
  ]

  it('считает выражения по ближайшей группе и не меняет обычные суммы строки', () => {
    const m = buildTableModel(rows, cols, { grandTotal: true })
    const details = m.rows.filter((r) => r.kind === 'detail')
    expect(details.map((r) => r.groupPath.join('/'))).toEqual([
      'Север/А', 'Север/А', 'Север/Б', 'Юг/А', 'Юг/А'
    ])
    expect(details[0].values[4]).toBeCloseTo(100 / 150)
    expect(details[1].values[4]).toBeCloseTo(50 / 150)
    expect(details[3].values[4]).toBeCloseTo(200 / 300)
    expect(details.map((r) => r.values[5])).toEqual([150, 150, 25, 300, 300])
    expect(details.map((r) => r.values[6])).toEqual([2, 2, 1, 2, 2])

    const north = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'Север')
    expect(north.values[5]).toBe(175) // groupSum на строке подытога — итог региона
    expect(north.values[6]).toBe(3)

    const grand = m.rows.at(-1)
    expect(grand.values[5]).toBe(475)
    expect(grand.values[6]).toBe(5)
  })

  it('в плоской таблице groupSum берёт общий итог', () => {
    const flatCols = [
      { field: 'amount', title: 'Сумма' },
      { title: 'Доля', expression: 'amount / groupSum(amount)' }
    ]
    const m = buildTableModel([{ amount: 10 }, { amount: 30 }], flatCols, { grandTotal: false })
    expect(m.rows.map((r) => r.values[1])).toEqual([0.25, 0.75])
  })
})

// ADR-224: итог выбранной (вышестоящей) группы по имени групповой колонки.
describe('buildTableModel: итог группы выбранного уровня', () => {
  const cols = [
    { field: 'region', title: 'Регион', group: true },
    { field: 'category', title: 'Категория', group: true },
    { field: 'product', title: 'Товар', group: true },
    { field: 'amount', title: 'Сумма', aggregate: 'sum' },
    { field: 'amount', title: 'Итого по категории', aggregate: 'sum', groupTotalLevel: 'category' },
    { title: 'Доля в категории', expression: 'amount / groupSum(amount, category)' },
    { field: 'amount', title: 'Итого по региону', aggregate: 'sum', groupTotalLevel: 'region' }
  ]
  const rows = [
    { region: 'Север', category: 'Мебель', product: 'Стол', amount: 100 },
    { region: 'Север', category: 'Мебель', product: 'Стул', amount: 50 },
    { region: 'Север', category: 'Свет', product: 'Лампа', amount: 30 },
    { region: 'Юг', category: 'Мебель', product: 'Шкаф', amount: 200 },
    { region: 'Юг', category: 'Мебель', product: 'Полка', amount: 100 }
  ]

  it('на детальных строках считает по выбранному предку и объединяет по нему', () => {
    const m = buildTableModel(rows, cols, { grandTotal: false })
    expect(m.rows.map((r) => r.kind)).toEqual(['detail', 'detail', 'detail', 'detail', 'detail'])
    expect(m.rows.map((r) => r.values[4])).toEqual([150, 150, 30, 300, 300])
    expect(m.rows.map((r) => r.values[6])).toEqual([180, 180, 180, 300, 300])
    expect(m.rows[0].values[5]).toBeCloseTo(100 / 150)
    expect(m.rows[1].values[5]).toBeCloseTo(50 / 150)
    expect(m.rows[2].values[5]).toBeCloseTo(1)
    // объединение по категории: Север/Мебель — 2 строки, Юг/Мебель — 2 строки
    expect(m.merges.filter((x) => x.col === 4)).toEqual([
      { row: 0, col: 4, rowspan: 2, colspan: 1 },
      { row: 3, col: 4, rowspan: 2, colspan: 1 }
    ])
    // объединение по региону: Север — 3 строки, Юг — 2
    expect(m.merges.filter((x) => x.col === 6)).toEqual([
      { row: 0, col: 6, rowspan: 3, colspan: 1 },
      { row: 3, col: 6, rowspan: 2, colspan: 1 }
    ])
  })

  it('на подытогах берёт предка/себя, выше целевого уровня и в общем итоге — пусто', () => {
    const c = [
      { field: 'region', title: 'Регион', group: true, subtotal: true },
      { field: 'category', title: 'Категория', group: true, subtotal: true },
      { field: 'product', title: 'Товар', group: true, subtotal: true },
      { field: 'amount', title: 'Сумма', aggregate: 'sum' },
      { field: 'amount', title: 'Итого по категории', aggregate: 'sum', groupTotalLevel: 'category' },
      { title: 'Итог категории', expression: 'groupSum(amount, category)' }
    ]
    const m = buildTableModel(rows, c, { grandTotal: true })
    const findSub = (level, first) =>
      m.rows.find((r) => r.kind === 'subtotal' && r.level === level && r.groupPath[0] === first)

    // подытог товара (уровень 3) — итог категории-предка
    const productSub = m.rows.find(
      (r) => r.kind === 'subtotal' && r.level === 2 && r.groupPath[0] === 'Север' && r.groupPath[1] === 'Мебель'
    )
    expect(productSub.values[4]).toBe(150)
    expect(productSub.values[5]).toBe(150)

    // подытог категории (уровень 2) — своя группа
    expect(findSub(1, 'Север').values[4]).toBe(150)
    expect(findSub(1, 'Север').values[5]).toBe(150)

    // подытог региона (уровень 1) — категории нет, пусто
    const regionSub = findSub(0, 'Север')
    expect(regionSub.values[4]).toBeNull()
    expect(regionSub.values[5]).toBeNull()

    // общий итог — для явного уровня пусто
    const grand = m.rows.at(-1)
    expect(grand.kind).toBe('grandtotal')
    expect(grand.values[4]).toBeNull()
    expect(grand.values[5]).toBeNull()
  })
})

// ADR-225: aggregate у колонки с expression — подытоги и общий итог по значениям выражения.
describe('buildTableModel: aggregate у вычисляемой колонки', () => {
  const cols = [
    { field: 'region', title: 'Регион', group: true, subtotal: true },
    { field: 'category', title: 'Категория', group: true, subtotal: true },
    { field: 'product', title: 'Товар' },
    { field: 'amount', title: 'Сумма', aggregate: 'sum' },
    { title: 'Доля в категории', expression: 'amount / groupSum(amount, category)', aggregate: 'sum' },
    { title: 'Половина', expression: 'amount * 0.5', aggregate: 'sum' }
  ]
  const rows = [
    { region: 'Север', category: 'Мебель', product: 'Стол', amount: 100 },
    { region: 'Север', category: 'Мебель', product: 'Стул', amount: 50 },
    { region: 'Север', category: 'Свет', product: 'Лампа', amount: 30 },
    { region: 'Юг', category: 'Мебель', product: 'Шкаф', amount: 200 },
    { region: 'Юг', category: 'Мебель', product: 'Полка', amount: 100 }
  ]

  it('в детальных строках — выражение, в подытогах и ИТОГО — агрегат значений выражения', () => {
    const m = buildTableModel(rows, cols, { grandTotal: true })
    const details = m.rows.filter((r) => r.kind === 'detail')
    expect(details[0].values[4]).toBeCloseTo(100 / 150)
    expect(details.map((r) => r.values[5])).toEqual([50, 25, 15, 100, 50])

    const catSub = (first, second) =>
      m.rows.find((r) => r.kind === 'subtotal' && r.level === 1 && r.groupPath[0] === first && r.groupPath[1] === second)
    expect(catSub('Север', 'Мебель').values[4]).toBeCloseTo(1)
    expect(catSub('Север', 'Свет').values[4]).toBeCloseTo(1)
    expect(catSub('Север', 'Мебель').values[5]).toBe(75)
    // регион: сумма долей двух категорий = 2 (200 %)
    const region = m.rows.find((r) => r.kind === 'subtotal' && r.level === 0 && r.groupPath[0] === 'Север')
    expect(region.values[4]).toBeCloseTo(2)
    expect(region.values[5]).toBe(90)
    // общий итог: сумма долей всех детальных строк = 3 (по 1 на категорию)
    const grand = m.rows.at(-1)
    expect(grand.values[4]).toBeCloseTo(3)
    expect(grand.values[5]).toBe(240)
  })
})

// ADR-227: вычисляемая групповая колонка и итог по групповой колонке на строке предка.
describe('buildTableModel: групповая колонка-expression и aggregate у группы', () => {
  it('expression в групповой колонке считается и участвует в группировке', () => {
    const cols = [
      { field: 'cat', title: 'Категория', group: true, subtotal: true },
      { field: 'amount', title: 'Сумма', aggregate: 'sum' },
      { title: 'Двойная', expression: 'amount * 2', group: true, aggregate: 'sum' }
    ]
    const rows = [
      { cat: 'А', amount: 10 },
      { cat: 'А', amount: 20 },
      { cat: 'Б', amount: 5 }
    ]
    const m = buildTableModel(rows, cols, { grandTotal: false })
    const details = m.rows.filter((r) => r.kind === 'detail')
    expect(details.map((r) => r.values[2])).toEqual([20, 40, 10])
    expect(details.map((r) => r.groupPath)).toEqual([['А', '20'], ['А', '40'], ['Б', '10']])
    // подытог категории А: сумма значений групповой колонки (20 + 40), не по строкам-деталям повторно
    const subA = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'А')
    expect(subA.values[1]).toBe(30)
    expect(subA.values[2]).toBe(60)
  })

  it('aggregate у групповой колонки-поля суммирует значения групп, а не дубли строк', () => {
    const cols = [
      { field: 'cat', title: 'Категория', group: true, subtotal: true },
      { field: 'comp', title: 'Компонент', group: true },
      { field: 'val', title: 'Масса', group: true, aggregate: 'sum' }
    ]
    const rows = [
      { cat: 'А', comp: 'X', val: 10 },
      { cat: 'А', comp: 'X', val: 10 },
      { cat: 'А', comp: 'Y', val: 5 },
      { cat: 'Б', comp: 'Z', val: 7 }
    ]
    const m = buildTableModel(rows, cols, { grandTotal: true })
    const subA = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'А')
    expect(subA.values[2]).toBe(15) // группы X(10) и Y(5), значение 10 не удвоено
    const grand = m.rows.at(-1)
    expect(grand.values[2]).toBe(22)
  })
})

// ADR-228: колонки продукта скрыты в подытоге, подпись — в колонке компонента.
describe('buildTableModel: hideInSubtotal и aggregateText у групповой колонки', () => {
  const cols = [
    { field: 'prod', title: 'Продукт', group: true, subtotal: true, hideInSubtotal: true },
    { field: 'comp', title: 'Компонент', group: true, aggregateText: 'Итого компоненты {value}' },
    { field: 'amount', title: 'Масса', aggregate: 'sum' }
  ]
  const rows = [
    { prod: 'Бензин 1', comp: 'А', amount: 10 },
    { prod: 'Бензин 1', comp: 'Б', amount: 5 },
    { prod: 'Бензин 2', comp: 'А', amount: 7 }
  ]

  it('первые колонки продукта в подытоге пустые, текст — в колонке компонента', () => {
    const m = buildTableModel(rows, cols, { grandTotal: false })
    const sub1 = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'Бензин 1')
    expect(sub1.values[0]).toBe('')
    expect(sub1.values[1]).toBe('Итого компоненты Бензин 1')
    expect(sub1.values[2]).toBe(15)
    const sub2 = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'Бензин 2')
    expect(sub2.values[0]).toBe('')
    expect(sub2.values[1]).toBe('Итого компоненты Бензин 2')
    expect(sub2.values[2]).toBe(7)
  })

  it('на детальных строках значения групповых колонок на месте', () => {
    const m = buildTableModel(rows, cols, { grandTotal: false })
    const details = m.rows.filter((r) => r.kind === 'detail')
    expect(details.map((r) => r.values[0])).toEqual(['Бензин 1', 'Бензин 1', 'Бензин 2'])
    expect(details.map((r) => r.values[1])).toEqual(['А', 'Б', 'А'])
  })
})

// ADR-229: группа-expression с groupSum по вышестоящей группе; поле групповой колонки
// в агрегате считается по значениям групп (без дублей строк).
describe('buildTableModel: group-expression с groupSum и итог по ключам групп', () => {
  it('процент компонента в массе продукта считается в групповой колонке и суммируется в подытог', () => {
    const cols = [
      { field: 'prod', title: 'Продукт', group: true, subtotal: true },
      { field: 'comp', title: 'Компонент', group: true },
      { field: 'val', title: 'Масса', group: true, aggregate: 'sum' },
      { title: 'Доля', expression: 'val / groupSum(val, prod)', group: true, aggregate: 'sum' }
    ]
    const rows = [
      { prod: 'P', comp: 'A', val: 10 },
      { prod: 'P', comp: 'A', val: 10 },
      { prod: 'P', comp: 'B', val: 15 },
      { prod: 'Q', comp: 'A', val: 20 }
    ]
    const m = buildTableModel(rows, cols, { grandTotal: false })
    const detailsP = m.rows.filter((r) => r.kind === 'detail' && r.values[0] === 'P')
    expect(detailsP.map((r) => r.values[3])).toEqual([0.4, 0.4, 0.6])
    const subP = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'P')
    expect(subP.values[2]).toBe(25)
    expect(subP.values[3]).toBeCloseTo(1)
    const subQ = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'Q')
    expect(subQ.values[3]).toBeCloseTo(1)
  })
})

// ADR-229: expression-колонка группы может стоять перед групповой колонкой-полем,
// которую агрегирует (порядок колонок задаёт уровни, расчёт не должен ломаться).
describe('buildTableModel: групповая expression-колонка перед групповой колонкой-полем', () => {
  it('считает долю и подытог независимо от того, что колонка массы стоит ниже', () => {
    const cols = [
      { field: 'prod', title: 'Продукт', group: true, subtotal: true },
      { field: 'comp', title: 'Компонент', group: true },
      { title: 'Доля', expression: 'val / groupSum(val, prod)', group: true, aggregate: 'sum' },
      { field: 'val', title: 'Масса', group: true, aggregate: 'sum' }
    ]
    const rows = [
      { prod: 'P', comp: 'A', val: 10 },
      { prod: 'P', comp: 'A', val: 10 },
      { prod: 'P', comp: 'B', val: 15 },
      { prod: 'Q', comp: 'A', val: 20 }
    ]
    const m = buildTableModel(rows, cols, { grandTotal: false })
    expect(m.groupLevels).toEqual([['prod'], ['comp'], [undefined], ['val']])
    const detailsP = m.rows.filter((r) => r.kind === 'detail' && r.values[0] === 'P')
    expect(detailsP.map((r) => r.values[2])).toEqual([0.4, 0.4, 0.6])
    const subP = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'P')
    expect(subP.values[2]).toBeCloseTo(1)
    expect(subP.values[3]).toBe(25)
  })
})

// ADR-230: ссылки по key на расчётные колонки и итоги по расчётным колонкам.
describe('buildTableModel: key расчётной колонки в expression и groupSum', () => {
  it('доля считается от групповой расчётной колонки и её итога', () => {
    const cols = [
      { field: 'prod', title: 'Продукт', group: true, subtotal: true },
      { field: 'comp', title: 'Компонент', group: true },
      { field: 'val', title: 'Масса', group: true, aggregate: 'sum' },
      { title: 'Масса комп', key: 'comp_mass', expression: 'val / groupSum(val, prod)', group: true, aggregate: 'sum' },
      { title: 'Доля комп', expression: 'comp_mass / groupSum(comp_mass, prod)', group: true, aggregate: 'sum' }
    ]
    const rows = [
      { prod: 'P', comp: 'A', val: 10 },
      { prod: 'P', comp: 'A', val: 10 },
      { prod: 'P', comp: 'B', val: 15 },
      { prod: 'Q', comp: 'A', val: 20 }
    ]
    const m = buildTableModel(rows, cols, { grandTotal: false })
    const detailsP = m.rows.filter((r) => r.kind === 'detail' && r.values[0] === 'P')
    expect(detailsP.map((r) => r.values[4])).toEqual([0.4, 0.4, 0.6])
    const subP = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'P')
    expect(subP.values[4]).toBeCloseTo(1)
    const subQ = m.rows.find((r) => r.kind === 'subtotal' && r.groupPath[0] === 'Q')
    expect(subQ.values[4]).toBeCloseTo(1)
  })
})

describe('buildTableModel: итог по компоненту одной цифрой на компонент', () => {
  it('Масса комп и Доля комп суммируют строки компонента', () => {
    const cols = [
      { field: 'prod', title: 'Продукт', group: true, subtotal: true },
      { field: 'comp_name', title: 'Компонент', group: true },
      {
        title: 'Масса комп, т',
        key: 'comp_mass',
        group: true,
        aggregate: 'sum',
        expression: 'prod_value * groupSum(comp_value, comp_name) / groupSum(comp_value, prod)'
      },
      { title: 'Доля комп, %', group: true, aggregate: 'sum', expression: 'comp_mass / groupSum(comp_mass, prod)' },
      { field: 'comp_value', title: 'Масса по линиям, т', group: true, aggregate: 'sum' }
    ]
    const rows = [
      { prod: 'P1', group_id: 'P1', prod_value: 100, comp_name: 'A', comp_value: 10 },
      { prod: 'P1', group_id: 'P1', prod_value: 100, comp_name: 'A', comp_value: 30 },
      { prod: 'P1', group_id: 'P1', prod_value: 100, comp_name: 'B', comp_value: 60 }
    ]
    const m = buildTableModel(rows, cols, { grandTotal: false })
    const detA = m.rows.filter((r) => r.kind === 'detail' && r.values[1] === 'A')
    expect(detA.length).toBeGreaterThan(1)
    for (const r of detA) {
      expect(r.values[2]).toBeCloseTo(40)
      expect(r.values[3]).toBeCloseTo(0.4)
    }
    const sub = m.rows.find((r) => r.kind === 'subtotal')
    expect(sub.values[2]).toBeCloseTo(100)
    expect(sub.values[3]).toBeCloseTo(1)
  })
})


describe('buildTableModel: aggregateFallback при отсутствии значений (ADR-231)', () => {
  const cols = [
    { field: 'prod', title: 'Продукт', group: true, subtotal: true },
    { field: 'prod_value', title: 'Масса продукта, т', group: true, groupTogether: true },
    { field: 'comp_name', title: 'Компонент', group: true },
    {
      title: 'Масса комп, т',
      key: 'comp_mass',
      group: true,
      aggregate: 'sum',
      aggregateFallback: 'prod_value',
      expression: 'prod_value * groupSum(comp_value, comp_name) / groupSum(comp_value, prod)'
    },
    { title: 'Доля комп, %', group: true, aggregate: 'sum', aggregateFallback: '1', expression: 'comp_mass / groupSum(comp_mass, prod)' },
    { field: 'comp_value', title: 'Масса по линиям, т', group: true, aggregate: 'sum' }
  ]
  const rows = [
    { prod: 'P1', prod_value: 100, comp_name: 'A', comp_value: 10 },
    { prod: 'P1', prod_value: 100, comp_name: 'A', comp_value: 30 },
    { prod: 'P1', prod_value: 100, comp_name: 'B', comp_value: null },
    { prod: 'P2', prod_value: 200, comp_name: 'C', comp_value: null },
    { prod: 'P2', prod_value: 200, comp_name: 'D', comp_value: null }
  ]
  it('строки без массы по линиям пустые, в итогах — масса продукта и 100%', () => {
    const m = buildTableModel(rows, cols, { grandTotal: false })
    const b = m.rows.find((r) => r.kind === 'detail' && r.values[2] === 'B')
    expect(b.values[3]).toBeNull()
    expect(b.values[4]).toBeNull()
    const p1 = m.rows.find((r) => r.kind === 'subtotal' && String(r.values[0]).startsWith('Итого P1'))
    expect(p1.values[3]).toBeCloseTo(100)
    expect(p1.values[4]).toBeCloseTo(1)
    for (const r of m.rows.filter((x) => x.kind === 'detail' && (x.values[0] === 'P2'))) {
      expect(r.values[3]).toBeNull()
      expect(r.values[4]).toBeNull()
    }
    const p2 = m.rows.find((r) => r.kind === 'subtotal' && String(r.values[0]).startsWith('Итого P2'))
    expect(p2.values[3]).toBeCloseTo(200)
    expect(p2.values[4]).toBeCloseTo(1)
  })
  it('grand total тоже получает fallback', () => {
    const m = buildTableModel(rows, cols, { grandTotal: true })
    const g = m.rows.find((r) => r.kind === 'grandtotal')
    expect(g.values[4]).toBeCloseTo(1)
  })
})


describe('buildTableModel: groupWith — колонка в уровне другой группы (ADR-232)', () => {
  const cols = [
    { field: 'prod', title: 'Продукт', group: true, subtotal: true },
    { field: 'prod_value', title: 'Масса продукта, т', group: true, groupTogether: true },
    { field: 'operation', title: 'Операция', group: true },
    { field: 'comp_name', title: 'Наименование компонента', group: true },
    {
      title: 'Масса комп, т',
      key: 'comp_mass',
      group: true,
      groupWith: 'operation',
      aggregate: 'sum',
      aggregateFallback: 'prod_value',
      expression: 'prod_value * comp_value / groupSum(comp_value, prod)'
    },
    {
      title: 'Доля комп, %',
      group: true,
      groupWith: 'operation',
      aggregate: 'sum',
      aggregateFallback: '1',
      expression: 'comp_mass / groupSum(comp_mass, prod)'
    },
    { field: 'comp_value', title: 'Масса по линиям, т', group: true, groupWith: 'operation', aggregate: 'sum' }
  ]
  const rows = [
    { prod: 'P', prod_value: 100, operation: 10, comp_name: 'А', comp_value: 60 },
    { prod: 'P', prod_value: 100, operation: 10, comp_name: 'Б', comp_value: 60 },
    { prod: 'P', prod_value: 100, operation: 11, comp_name: 'В', comp_value: 40 },
    { prod: 'P', prod_value: 100, operation: 11, comp_name: 'В', comp_value: 40 }
  ]
  it('mass-колонки объединяются на операцию, компонент — по наименованию', () => {
    const m = buildTableModel(rows, cols, { grandTotal: false })
    expect(m.groupLevels.map((l) => l.map((x) => x || null))).toEqual([
      ['prod', 'prod_value'],
      ['operation', null, null, 'comp_value'],
      ['comp_name']
    ])
    const op10 = m.rows.find((r) => r.kind === 'detail' && r.values[2] === 10)
    // два разных наименования одной операции — одна цифра на операцию (доля 60 от 100)
    expect(op10.values[4]).toBeCloseTo(60)
    expect(op10.values[5]).toBeCloseTo(0.6)
    expect(op10.values[6]).toBeCloseTo(60)
    const merges = m.merges
    // колонка «Наименование компонента» (3) объединяется только внутри одного имени,
    // а mass-колонки (4,5,6) — на все строки операции
    expect(merges.some((x) => x.col === 4 && x.row === 0 && x.rowspan === 2)).toBe(true)
    expect(merges.some((x) => x.col === 3 && x.row === 0 && x.rowspan > 1)).toBe(false)
    expect(merges.some((x) => x.col === 3 && x.row === 2 && x.rowspan === 2)).toBe(true)
    const sub = m.rows.find((r) => r.kind === 'subtotal')
    expect(sub.values[4]).toBeCloseTo(100)
    expect(sub.values[5]).toBeCloseTo(1)
    expect(sub.values[6]).toBeCloseTo(100)
  })
})

describe('buildTableModel: aggregateText с min/max поля (ADR-235)', () => {
  it('подставляет min beg_time и max end_time; пустой end_time — максимум', () => {
    const fmt = { style: 'date', pattern: 'DD.MM.YYYY HH:mm' }
    const cols = [
      { field: 'prod', title: 'Продукт', group: true, hideInSubtotal: true },
      { field: 'group_id', title: 'ID', group: true, subtotal: true, hideInSubtotal: true },
      {
        field: 'comp',
        title: 'Компонент',
        group: true,
        aggregateText: 'Итого ({min:beg_time} - {max:end_time})'
      },
      { field: 'beg_time', title: 'Время начала', type: 'date', format: fmt },
      { field: 'end_time', title: 'Время окончания', type: 'date', format: fmt }
    ]
    const rows = [
      { prod: 'П1', group_id: 1, comp: 'А', beg_time: '2026-12-16T10:49:00', end_time: '2026-12-16T11:30:00' },
      { prod: 'П1', group_id: 1, comp: 'Б', beg_time: '2026-12-16T09:15:00', end_time: '2026-12-16T12:30:00' },
      { prod: 'П2', group_id: 2, comp: 'В', beg_time: '2026-12-16T10:49:00', end_time: '2026-12-16T11:00:00' },
      { prod: 'П2', group_id: 2, comp: 'Г', beg_time: '2026-12-16T10:00:00', end_time: null }
    ]
    const m = buildTableModel(rows, cols, { grandTotal: false })
    const sub1 = m.rows.find((r) => r.kind === 'subtotal' && r.level === 1 && String(r.groupPath[0]).startsWith('П1'))
    expect(sub1.values[2]).toBe('Итого (16.12.2026 09:15 - 16.12.2026 12:30)')
    const sub2 = m.rows.find((r) => r.kind === 'subtotal' && r.level === 1 && String(r.groupPath[0]).startsWith('П2'))
    expect(sub2.values[2]).toBe('Итого (16.12.2026 10:00 - )')
  })
})
