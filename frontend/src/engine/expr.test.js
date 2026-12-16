import { describe, expect, it } from 'vitest'
import { analyzeExpression, evaluate } from './expr.js'

const row = (data) => ({ field: (n) => data[n], agg: () => undefined })
const totals = (data) => ({ field: () => undefined, agg: (_fn, name) => data[name] })

describe('evaluate', () => {
  it('арифметика с приоритетами и скобками', () => {
    expect(evaluate('2 + 3 * 4', row({}))).toBe(14)
    expect(evaluate('(2 + 3) * 4', row({}))).toBe(20)
    expect(evaluate('-5 + 2', row({}))).toBe(-3)
  })

  it('ссылки на поля строки', () => {
    expect(evaluate('profit / amount', row({ profit: 25, amount: 100 }))).toBe(0.25)
  })

  it('агрегаты по области', () => {
    expect(evaluate('sum(profit) / sum(amount)', totals({ profit: 25, amount: 100 }))).toBe(0.25)
  })

  it('деление на ноль и null дают null', () => {
    expect(evaluate('profit / amount', row({ profit: 10, amount: 0 }))).toBeNull()
    expect(evaluate('profit / amount', row({ profit: null, amount: 10 }))).toBeNull()
  })

  it('неизвестное поле в строке даёт null, а не падение', () => {
    expect(evaluate('total * 2', row({}))).toBeNull()
  })

  it('битые выражения бросают ошибку', () => {
    expect(() => evaluate('sum(', row({}))).toThrow()
    expect(() => evaluate('2 +', row({}))).toThrow()
    expect(() => evaluate('2 $ 3', row({}))).toThrow()
    expect(() => evaluate(') 2', row({}))).toThrow(/неожиданный токен/)
  })

  it('унарный минус работает и для поля, и для null', () => {
    expect(evaluate('-amount', row({ amount: 7 }))).toBe(-7)
    expect(evaluate('-amount', row({}))).toBeNull()
  })

  it('analyzeExpression собирает поля и агрегаты без вычисления', () => {
    expect(analyzeExpression('sum(profit) / amount')).toEqual({
      fields: ['profit', 'amount'],
      aggs: [{ fn: 'sum', field: 'profit' }],
      groupAggs: []
    })
    expect(analyzeExpression('amount / groupSum(amount)')).toEqual({
      fields: ['amount'],
      aggs: [],
      groupAggs: [{ fn: 'sum', field: 'amount' }]
    })
  })
})

describe('group-функции выражений (ADR-223)', () => {
  const withGroups = (data) => ({
    field: (n) => undefined,
    agg: () => undefined,
    groupAgg: (fn, name) => (fn === 'sum' || fn === 'avg' || fn === 'count' ? data[name] : undefined)
  })

  it('groupSum/groupAvg/groupCount вызывают groupAgg ближайшей группы', () => {
    expect(evaluate('amount / groupSum(amount)', withGroups({ amount: 40 }))).toBeNull()
    expect(evaluate('groupSum(amount) / 4', withGroups({ amount: 40 }))).toBe(10)
    expect(evaluate('groupAvg(amount)', withGroups({ amount: 40 }))).toBe(40)
  })

  it('без groupAgg group-функция падает обратно на agg', () => {
    expect(evaluate('groupSum(amount)', { field: () => 7, agg: () => 70 })).toBe(70)
  })
})

describe('groupSum с уровнем группы (ADR-224)', () => {
  it('analyzeExpression сохраняет уровень второго аргумента', () => {
    expect(analyzeExpression('amount / groupSum(amount, category)')).toEqual({
      fields: ['amount'],
      aggs: [],
      groupAggs: [{ fn: 'sum', field: 'amount', level: 'category' }]
    })
  })

  it('второй аргумент передаётся в groupAgg только у group-функций', () => {
    const seen = []
    const scope = {
      field: () => 1,
      agg: () => 1,
      groupAgg: (fn, name, level) => {
        seen.push({ fn, name, level })
        return 10
      }
    }
    expect(evaluate('groupSum(amount, category) / groupSum(amount)', scope)).toBe(1)
    expect(seen).toEqual([
      { fn: 'sum', name: 'amount', level: 'category' },
      { fn: 'sum', name: 'amount', level: null }
    ])
    expect(() => evaluate('sum(amount, category)', scope)).toThrow(/не принимает второй аргумент/)
  })
})
