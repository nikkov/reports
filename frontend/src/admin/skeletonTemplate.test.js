import { describe, expect, it } from 'vitest'
import validateTemplate from '../template/validate.js'
import { skeletonTemplate } from './skeletonTemplate.js'

// Скелет нового отчёта (ADR-206): все секции шаблона на месте, данные — пустые,
// один текстовый блок с названием. Запросов и реальных параметров нет.
const tpl = () => skeletonTemplate('new-report', 'Новый отчёт')

const KEYS = [
  'version',
  'id',
  'title',
  'description',
  'pageWidth',
  'params',
  'datasets',
  'connections',
  'blocks',
  'styles',
  'public',
  'accessRoles',
  'autoLoad',
  'folder',
  'tags',
  'refreshSeconds',
  'live'
]

describe('skeletonTemplate: состав', () => {
  it('все секции шаблона на месте, лишних ключей нет', () => {
    expect(Object.keys(tpl())).toEqual(KEYS)
  })

  it('id и title берутся из диалога создания', () => {
    const body = skeletonTemplate('sales-report', 'Продажи')
    expect(body.id).toBe('sales-report')
    expect(body.title).toBe('Продажи')
  })

  it('данные пустые: параметры, наборы, соединения, стили', () => {
    const body = tpl()
    expect(body.params).toEqual([])
    expect(body.datasets).toEqual({})
    expect(body.connections).toEqual({})
    expect(body.styles).toEqual({})
    expect(JSON.stringify(body)).not.toContain('sql')
  })

  it('значения по умолчанию — штатные', () => {
    const body = tpl()
    expect(body.pageWidth).toBe('full')
    expect(body.autoLoad).toBe(true)
    expect(body.refreshSeconds).toBe(0)
    expect(body.live).toBe(false)
    expect(body.public).toBe(false)
    expect(body.accessRoles).toEqual([])
    expect(body.description).toBe('')
    expect(body.folder).toBe('')
    expect(body.tags).toEqual([])
  })

  it('один текстовый блок с названием отчёта', () => {
    const body = tpl()
    expect(body.blocks).toEqual([{ type: 'text', text: 'Новый отчёт' }])
  })

  it('скелет проходит валидатор без ошибок и предупреждений', () => {
    const res = validateTemplate(tpl())
    expect(res.errors).toEqual([])
    expect(res.warnings).toEqual([])
  })

  it('два вызова не делят общие объекты', () => {
    const first = skeletonTemplate('a', 'A')
    const second = skeletonTemplate('b', 'B')
    first.blocks[0].text = 'изменено'
    expect(second.blocks[0].text).toBe('B')
  })
})
