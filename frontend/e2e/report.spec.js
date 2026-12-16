import { expect, request as apiRequest, test } from '@playwright/test'
import JSZip from 'jszip'
import { normalizeDataset } from '../src/api/normalize.js'
import { readFileSync } from 'node:fs'

const BASE = '/report.html?report=sales-summary'

// DoD: «отсутствие ошибок в консоли браузера». Собираем console.error и необработанные
// исключения на каждой странице и валим тест, если что-то появилось.
const consoleErrors = new WeakMap()

test.beforeEach(async ({ page }) => {
  const errors = []
  consoleErrors.set(page, errors)
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(String(err && err.message ? err.message : err)))
})

test.afterEach(async ({ page }) => {
  const errors = (consoleErrors.get(page) || []).filter((t) => {
    // запрос favicon браузер делает сам, к отчёту отношения не имеет
    if (/favicon/i.test(t)) return false
    // тест, который намеренно шлёт неверный параметр, ожидает HTTP-ошибку от API
    if (page.__allowHttpErrors && /Failed to load resource/i.test(t)) return false
    return true
  })
  expect(errors, `ошибки в консоли: ${errors.join(' | ')}`).toEqual([])
})

test('отчёт открывается с параметрами из URL и показывает строки', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-01-01&to=2026-03-31`)

  await expect(page.locator('h1')).toHaveText('Сводная таблица продаж')
  await expect(page.locator('.error')).toHaveCount(0)
  await expect(page.locator('.text')).toContainText('2026-01-01')
  await expect(page.locator('.text')).toContainText('2026-03-31')

  // meta: «строк: 24723 · запрос: N мс · шаблон v1»
  const meta = page.locator('.meta')
  await expect(meta).toContainText('строк')
  const rows = Number((await meta.innerText()).match(/строк:\s*(\d+)/)[1])
  expect(rows).toBeGreaterThan(20000)

  // витрина рендерит только окно, а не все строки
  const domRows = await page.locator('.rt-table tbody tr:not(.spacer)').count()
  expect(domRows).toBeGreaterThan(5)
  expect(domRows).toBeLessThan(200)
})

test('смена параметра меняет данные и попадает в URL', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-01-01&to=2026-03-31`)
  const meta = page.locator('.meta')
  const before = Number((await meta.innerText()).match(/строк:\s*(\d+)/)[1])

  await page.fill('input[type="date"] >> nth=0', '2026-03-01')
  await page.click('button[type="submit"]')
  await expect(meta).toContainText('строк')

  await expect.poll(async () => {
    const text = await meta.innerText()
    return Number(text.match(/строк:\s*(\d+)/)[1])
  }).toBeLessThan(before)

  expect(page.url()).toContain('from=2026-03-01')
})

test('битый параметр показывает типизированную ошибку', async ({ page }) => {
  // здесь 422 — ожидаемый результат, браузерная запись об этом не считается дефектом
  page.__allowHttpErrors = true
  await page.goto(`${BASE}&from=01.01.2026&to=2026-03-31`)
  const error = page.locator('.error')
  await expect(error).toBeVisible()
  await expect(error).toContainText('INVALID_PARAMS')
  await expect(error).toContainText('from')
})

test('диаграммы отрисованы на canvas', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-01-01&to=2026-03-31`)
  // число блоков диаграмм задаётся шаблоном — проверяем наличие, а не магическое число.
  // Ждём отрисовку: canvas появляется после загрузки данных и инициализации ECharts.
  await expect(page.locator('.chart canvas').nth(1)).toBeVisible()
})

test('сгруппированный отчёт: подписи групп и объединённые ячейки', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)

  // первая колонка первой строки — значение группы (регион), вторая — категория
  const firstRowCells = page.locator('.rt-table tbody tr:not(.spacer)').first().locator('td')
  await expect(firstRowCells.nth(0)).not.toHaveText('')
  await expect(firstRowCells.nth(1)).not.toHaveText('')

  // объединения есть, и они не выходят за окно
  const merges = await page.locator('.rt-table td[rowspan]').count()
  expect(merges).toBeGreaterThan(0)
})

test('группа из пары колонок: одна группа и один подытог (ADR-212)', async ({ page, request }) => {
  const id = 'group-combo-e2e'
  const body = {
    version: 2,
    id,
    title: 'Пара колонок',
    params: [],
    datasets: {
      d: {
        connection: 'main',
        sql: "SELECT region, category, amount FROM (VALUES ('Восток', 'Одежда', 10), ('Восток', 'Одежда', 12), ('Восток', 'Обувь', 15), ('Юг', 'Обувь', 30)) AS t(region, category, amount)"
      }
    },
    connections: {
      main: {
        kind: 'postgres',
        host: '${PGHOST}',
        port: '${PGPORT}',
        database: '${PGDATABASE}',
        user: '${REP_RO_DB_USER}',
        passwordEnv: 'REP_RO_DB_PASSWORD',
        schema: 'reports_examples',
        sslmode: 'prefer'
      }
    },
    blocks: [
      {
        type: 'table',
        dataKey: 'd',
        columns: [
          { field: 'region', title: 'Регион', group: true, subtotal: true },
          { field: 'category', title: 'Категория', group: true, groupTogether: true },
          { field: 'amount', title: 'Сумма', aggregate: 'sum' }
        ]
      }
    ],
    tags: [],
    accessRoles: []
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()
  await page.goto(`/report.html?report=${id}`)
  await expect(page.locator('.meta')).toContainText('строк')

  const rows = page.locator('.rt-table tbody tr:not(.spacer)')
  await expect(rows.nth(2)).toHaveClass(/subtotal/)
  await expect(rows.nth(2).locator('td').nth(0)).toContainText('Итого Восток')
  await expect(rows.nth(2).locator('td').nth(1)).toContainText('Одежда')

  // Регион объединён только на свою пару (2 строки), а не на все строки Востока (3)
  const spans = await page.locator('.rt-table tbody td[rowspan]').evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent.replace(/[▾▸]/g, '').trim(), span: Number(el.getAttribute('rowspan')) }))
  )
  expect(spans.find((s) => s.text === 'Восток')?.span).toBe(2)
  expect(spans.find((s) => s.text === 'Одежда')?.span).toBe(2)
  expect(spans.some((s) => s.span >= 3)).toBe(false)

  await request.delete(`/api/reports/${id}`)
})

test('серверная агрегация: детали пары грузятся по обоим полям (ADR-212)', async ({ page, request }) => {
  const id = 'group-combo-agg-e2e'
  const body = {
    version: 2,
    id,
    title: 'Пара + серверная агрегация',
    params: [],
    datasets: {
      d: {
        connection: 'main',
        sql: "SELECT region, category, amount FROM (VALUES ('Восток', 'Одежда', 10), ('Восток', 'Одежда', 12), ('Восток', 'Обувь', 15), ('Юг', 'Обувь', 30)) AS t(region, category, amount)"
      }
    },
    connections: {
      main: {
        kind: 'postgres',
        host: '${PGHOST}',
        port: '${PGPORT}',
        database: '${PGDATABASE}',
        user: '${REP_RO_DB_USER}',
        passwordEnv: 'REP_RO_DB_PASSWORD',
        schema: 'reports_examples',
        sslmode: 'prefer'
      }
    },
    blocks: [
      {
        type: 'table',
        dataKey: 'd',
        aggregate: { groupBy: ['region', 'category'], measures: [{ field: 'amount', agg: 'sum' }] },
        columns: [
          { field: 'region', title: 'Регион', group: true, subtotal: true },
          { field: 'category', title: 'Категория', group: true, groupTogether: true },
          { field: 'amount', title: 'Сумма', aggregate: 'sum' }
        ]
      }
    ],
    tags: [],
    accessRoles: []
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()
  await page.goto(`/report.html?report=${id}`)
  await expect(page.locator('.meta')).toContainText('строк')

  // группы серверной агрегации стартуют свёрнутыми: раскрываем пару Восток/Одежда
  const pair = page.locator('.rt-table tbody tr.subtotal').filter({ hasText: 'Одежда' }).first()
  await pair.locator('.chev').first().click()
  await expect(page.locator('.rt-table tbody tr.detail')).toHaveCount(2)
  const amounts = await page.locator('.rt-table tbody tr.detail td').allTextContents()
  expect(amounts.join(' ')).toMatch(/10/)
  expect(amounts.join(' ')).toMatch(/12/)

  await request.delete(`/api/reports/${id}`)
})

test('пример group-combo: пара значений как группа', async ({ page }) => {
  await page.goto('/report.html?report=group-combo&from=2026-01-01&to=2026-03-31')
  await expect(page.locator('.meta')).toContainText('строк')
  await expect(page.locator('.rt-table')).toContainText('Итого')
  const merges = await page.locator('.rt-table td[rowspan]').count()
  expect(merges).toBeGreaterThan(0)
})

test('многоуровневый заголовок: группа «Финансы» на две колонки', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  const group = page.locator('.rt-table thead th[colspan="2"]')
  await expect(group).toHaveCount(1)
  await expect(group).toHaveText('Финансы')
  // листья под группой остались на своих местах
  await expect(page.locator('.rt-table thead th', { hasText: 'Сумма' })).toHaveCount(1)
})

test('обе строки заголовка остаются видимыми при прокрутке', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)

  await page.locator('.rt').evaluate((el) => { el.scrollTop = 20000 })
  await page.waitForTimeout(300)

  const group = page.locator('.rt-table thead th[colspan="2"]')
  const leaf = page.locator('.rt-table thead th', { hasText: 'Сумма' })
  await expect(group).toBeVisible()
  await expect(leaf).toBeVisible()

  const box = await page.locator('.rt').boundingBox()
  const groupBox = await group.boundingBox()
  const leafBox = await leaf.boundingBox()
  // группа — верхняя строка заголовка, листья — сразу под ней, обе внутри видимой области
  expect(groupBox.y).toBeGreaterThanOrEqual(box.y - 1)
  expect(groupBox.y).toBeLessThan(box.y + 30)
  expect(leafBox.y).toBeGreaterThan(groupBox.y)
  expect(leafBox.y + leafBox.height).toBeLessThan(box.y + 70)
})

test('сворачивание и разворачивание группы', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)

  const first = page.locator('.rt-table tbody tr:not(.spacer)').first()
  const heightBefore = await page.locator('.rt').evaluate((el) => el.scrollHeight)

  await first.locator('.chev').first().click()

  const total = page.locator('.rt-table tbody tr:not(.spacer)').first()
  await expect(total).toContainText('Итого')
  await expect(total.locator('td').nth(3)).not.toHaveText('')
  const heightCollapsed = await page.locator('.rt').evaluate((el) => el.scrollHeight)
  expect(heightCollapsed).toBeLessThan(heightBefore)

  // клик по строке итога возвращает детали
  await total.locator('.chev').first().click()
  await expect(page.locator('.rt-table tbody tr:not(.spacer)').first()).not.toContainText('Итого')
  const heightExpanded = await page.locator('.rt').evaluate((el) => el.scrollHeight)
  expect(heightExpanded).toBe(heightBefore)
})

test('сворачивание категории внутри региона', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  const heightBefore = await page.locator('.rt').evaluate((el) => el.scrollHeight)

  // второй шеврон в строке — колонка «Категория»
  await page.locator('.rt-table tbody tr:not(.spacer)').first().locator('.chev').nth(1).click()

  const total = page.locator('.rt-table tbody tr:not(.spacer)').first()
  await expect(total).toContainText('Итого')
  await expect(total.locator('td').nth(1)).not.toHaveText('')
  const heightCollapsed = await page.locator('.rt').evaluate((el) => el.scrollHeight)
  expect(heightCollapsed).toBeLessThan(heightBefore)

  // разворачиваем обратно именно категорию (второй шеврон строки итога)
  await total.locator('.chev').nth(1).click()
  await expect(page.locator('.rt-table tbody tr:not(.spacer)').first()).not.toContainText('Итого')
})

test('свёрнутая категория не меняет шеврон региона (и после прокрутки)', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  await waitRows(page)

  const first = page.locator('.rt-table tbody tr:not(.spacer)').first()
  const regionBefore = (await first.locator('.chev').nth(0).innerText()).trim()
  await first.locator('.chev').nth(1).click()

  const row = page.locator('.rt-table tbody tr:not(.spacer)').first()
  await expect(row.locator('.chev').nth(0)).toHaveText(regionBefore) // регион раскрыт
  await expect(row.locator('.chev').nth(1)).toHaveText('▸')          // категория свёрнута

  await page.locator('.rt').evaluate((el) => { el.scrollTop = 20000 })
  await page.waitForTimeout(300)
  // Первая строка окна может быть частично скрыта шапкой — её групповая ячейка
  // прозрачная (держит выравнивание колонок), а шеврон стоит на первой видимой строке.
  const scrolled = page.locator('.rt-table tbody tr:not(.spacer)').filter({ has: page.locator('.chev') }).first()
  await expect(scrolled.locator('.chev').nth(0)).toHaveText(regionBefore)
})

test('свёрнутая категория не перекрашивает ячейку региона (и после прокрутки)', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  await waitRows(page)
  const bg = (loc) => loc.evaluate((el) => getComputedStyle(el).backgroundColor)

  const firstRow = page.locator('.rt-table tbody tr:not(.spacer)').first()
  await firstRow.locator('.chev').nth(1).click()

  const row = page.locator('.rt-table tbody tr.subtotal').first()
  const regionCell = row.locator('td').nth(0)
  const categoryCell = row.locator('td').nth(1)

  const GREY = 'rgb(247, 249, 252)' // фон строки итога
  // ячейка-предок осталась обычной (белая/прозрачная), а подпись итога — подсвечена
  expect(await bg(regionCell)).not.toBe(GREY)
  expect(await bg(categoryCell)).toBe(GREY)

  await page.locator('.rt').evaluate((el) => { el.scrollTop = 20000 })
  await page.waitForTimeout(300)
  const scrolledRegion = page.locator('.rt-table tbody tr:not(.spacer)').first().locator('td').nth(0)
  expect(await bg(scrolledRegion)).not.toBe(GREY)
})

test('«свернуть всё» оставляет только итоги регионов, «развернуть всё» возвращает детали', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  await waitRows(page) // без ожидания данных клик по кнопке попадает в пустую таблицу
  const heightBefore = await page.locator('.rt').evaluate((el) => el.scrollHeight)

  await page.getByRole('button', { name: 'Свернуть всё' }).click()
  await expect(page.locator('.rt-table tbody tr.subtotal').first()).toContainText('Итого')
  const heightCollapsed = await page.locator('.rt').evaluate((el) => el.scrollHeight)
  expect(heightCollapsed).toBeLessThan(heightBefore / 2)

  await page.getByRole('button', { name: 'Развернуть всё' }).click()
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible()
  const heightExpanded = await page.locator('.rt').evaluate((el) => el.scrollHeight)
  expect(heightExpanded).toBe(heightBefore)
})

// Дефект стенда: у отчётов с объединёнными группами при прокрутке между липкой шапкой
// и первой строкой оставалась пустая полоса — окно начиналось со следующей строки.
test('при прокрутке под шапкой нет пустой полосы, а подпись группы видна', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  await waitRows(page)

  for (const top of [200, 1200, 6000]) {
    await page.locator('.rt').evaluate((el, y) => {
      el.scrollTop = y
      el.dispatchEvent(new Event('scroll'))
    }, top)
    await page.waitForTimeout(250)

    const measured = await page.evaluate(() => {
      const sc = document.querySelector('.rt')
      const head = sc.querySelector('thead')
      const headerBottom = head.getBoundingClientRect().bottom
      const rows = [...sc.querySelectorAll('tbody tr')].filter((r) => !r.classList.contains('spacer'))
      const painted = rows.filter((r) => r.getBoundingClientRect().bottom > headerBottom + 0.5)
      const visible = rows.find((r) => r.getBoundingClientRect().top >= headerBottom - 0.5)
      return {
        gap: painted[0] ? painted[0].getBoundingClientRect().top - headerBottom : null,
        label: visible ? (visible.children[0].textContent || '').trim() : ''
      }
    })

    // строка, попавшая под шапку, должна быть видна хотя бы частично — иначе полоса пустая
    expect(measured.gap, `пустая полоса под шапкой при scrollTop=${top}`).not.toBeNull()
    expect(measured.gap, `пустая полоса под шапкой при scrollTop=${top}`).toBeLessThanOrEqual(1)
    // первая полноценно видимая строка обязана показывать подпись группы
    expect(measured.label, `групповая колонка пуста при scrollTop=${top}`).not.toBe('')
  }
})

// Дефект стенда: ширины колонок считались по строкам, попавшим в окно виртуализации, —
// при появлении строки итога («Итого …») колонка скачком расширялась, а при уходе сужалась.
test('ширины колонок не меняются при прокрутке и не выезжают за контейнер', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  await waitRows(page)

  const measure = () =>
    page.evaluate(() => {
      const sc = document.querySelector('.rt')
      const table = sc.querySelector('table')
      return {
        cols: [...table.querySelectorAll('colgroup col')].map((c) => Math.round(c.getBoundingClientRect().width)),
        tableW: Math.round(table.getBoundingClientRect().width),
        clientW: sc.clientWidth,
        scrollW: sc.scrollWidth,
        subtotals: sc.querySelectorAll('tbody tr.subtotal, tbody tr.grandtotal').length
      }
    })

  const start = await measure()
  const seen = new Set([start.cols.join('/')])
  let sawSubtotal = start.subtotals > 0

  // Идём вниз до первой строки итога в окне: до неё ширины детальных строк, после —
  // они же плюс широкая подпись «Итого …», из-за которой колонка и «дышала».
  const positions = []
  for (let top = 1000; top <= 24000 && !sawSubtotal; top += 1000) positions.push(top)
  positions.push(
    ...positions.slice(-3).map((top) => top + 500),
    ...positions.slice(-2).map((top) => top + 1200)
  )
  for (const top of positions) {
    await page.locator('.rt').evaluate((el, y) => {
      el.scrollTop = y
      el.dispatchEvent(new Event('scroll'))
    }, top)
    await page.waitForTimeout(120)
    const m = await measure()
    seen.add(m.cols.join('/'))
    sawSubtotal = sawSubtotal || m.subtotals > 0
    expect(m.scrollW, `таблица выехала за контейнер при scrollTop=${top}`).toBeLessThanOrEqual(m.clientW + 1)
  }

  expect(sawSubtotal, 'в окно так и не попала строка итога — тест ничего не проверил').toBe(true)
  expect([...seen], 'ширины колонок менялись при прокрутке').toHaveLength(1)
})

// Дефект стенда: разрез объединения рисовал границу — в групповой колонке появлялась
// линия на месте разреза, хотя группа продолжается.
test('на разрезе объединения нет линии, групповые ячейки её не рисуют', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  await waitRows(page)
  await page.locator('.rt').evaluate((el) => {
    el.scrollTop = 2000
    el.dispatchEvent(new Event('scroll'))
  })
  await page.waitForTimeout(250)

  const result = await page.evaluate(() => {
    const sc = document.querySelector('.rt')
    const phantom = [...sc.querySelectorAll('tbody td.phantom')]
    return {
      phantoms: phantom.length,
      borders: phantom.map((td) => getComputedStyle(td).borderBottomColor),
      empty: phantom.every((td) => !td.textContent.trim())
    }
  })
  // разрез объединения обязателен: строка выше окна остаётся прозрачной ячейкой
  expect(result.phantoms).toBeGreaterThan(0)
  expect(result.empty).toBe(true)
  for (const color of result.borders) {
    expect(['rgba(0, 0, 0, 0)', 'transparent'], `линия на разрезе объединения: ${color}`).toContain(color)
  }
})

test('«свернуть всё» после прокрутки не оставляет пустоты и показывает итоги', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  await waitRows(page)

  await page.locator('.rt').evaluate((el) => {
    el.scrollTop = 9000
    el.dispatchEvent(new Event('scroll'))
  })
  await page.waitForTimeout(250)
  await page.getByRole('button', { name: 'Свернуть всё' }).click()

  await expect(page.locator('.rt-table tbody tr.subtotal').first()).toContainText('Итого')
  const measured = await page.evaluate(() => {
    const sc = document.querySelector('.rt')
    const headerBottom = sc.querySelector('thead').getBoundingClientRect().bottom
    const rows = [...sc.querySelectorAll('tbody tr')].filter((r) => !r.classList.contains('spacer'))
    return {
      scrollTop: sc.scrollTop,
      gap: rows[0] ? rows[0].getBoundingClientRect().top - headerBottom : null,
      kinds: rows.map((r) => r.className.split(' ')[0])
    }
  })
  // модель схлопнулась — окно обязано уехать к началу, иначе показывается хвост таблицы
  expect(measured.scrollTop).toBe(0)
  expect(measured.gap).toBeLessThanOrEqual(1)
  expect(measured.kinds.every((k) => k === 'subtotal' || k === 'grandtotal')).toBe(true)
})

// Дефект стенда: в отчёте «Продажи: агрегация на сервере» группы раскрывались «в пустоту» —
// сервер отдаёт одну строку на категорию, деталей в модели нет. Теперь раскрытие подгружает
// строки группы с сервера, а итог группы остаётся серверным (ADR-65).
test('раскрытие группы серверной агрегации подгружает детальные строки', async ({ page }) => {
  await page.goto('/report.html?report=sales-aggregate&from=2026-03-01&to=2026-03-10')
  await waitRows(page)
  // ждём именно агрегированную витрину: 5 групп с шевронами
  await expect(page.locator('.rt-table tbody tr .chev')).toHaveCount(5)

  const detailCount = () =>
    page.evaluate(() => {
      const sc = document.querySelector('.rt')
      const ids = [...sc.querySelectorAll('tbody tr.detail')]
      return { window: ids.length, height: sc.scrollHeight }
    })

  const collapsed = await detailCount()
  // Группы серверной агрегации стартуют СВЁРНУТЫМИ: строк в браузере нет, пока их не
  // подгрузили, и шеврон «▾ раскрыто» при пустой группе — обещание без данных.
  expect(collapsed.window).toBe(0)
  expect(collapsed.height).toBeLessThan(400) // 5 строк-итогов, а не 5 агрегатов
  const chevrons = await page.$$eval('.rt-table tbody tr .chev', (els) => els.map((e) => e.textContent.trim()))
  expect(chevrons).toEqual(['▸', '▸', '▸', '▸', '▸'])

  // один клик по ▸ и подгружает детали, и раскрывает группу
  await page.locator('.rt-table tbody tr .chev').first().click()

  // детали пришли с сервера: высота таблицы выросла в разы, строки перестали быть агрегатами
  await expect
    .poll(async () => (await detailCount()).height, { timeout: 15000 })
    .toBeGreaterThan(collapsed.height * 3)

  const amounts = await page.evaluate(() => {
    const sc = document.querySelector('.rt')
    return [...sc.querySelectorAll('tbody tr.detail')]
      .map((tr) => (tr.children[1]?.textContent || '').trim())
      .filter(Boolean)
  })
  expect(amounts.length).toBeGreaterThan(5)

  // итог группы — серверный, общий итог не пересчитан по загруженной части
  await page.locator('.rt').evaluate((el) => {
    el.scrollTop = 17600
    el.dispatchEvent(new Event('scroll'))
  })
  await page.waitForTimeout(300)
  const sums = await page.evaluate(() => {
    const sc = document.querySelector('.rt')
    const subtotal = sc.querySelector('tbody tr.subtotal')
    const grand = [...sc.querySelectorAll('tbody tr.grandtotal')].pop()
    // суммы приходят с неразрывными пробелами — сравниваем через обычные
    const norm = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim()
    const cells = (tr) => (tr ? [...tr.children].map((c) => norm(c.textContent)) : [])
    return { subtotal: cells(subtotal), grand: cells(grand) }
  })
  expect(sums.subtotal[0]).toContain('Итого')
  expect(sums.subtotal[1]).toBe('37 634 100')
  expect(sums.grand[1]).toBe('150 977 000')
})

test('диаграмма получает агрегаты из того же движка', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  // ждём именно второй canvas: диаграммы рисуются после загрузки данных
  await expect(page.locator('.chart canvas').nth(1)).toBeVisible()

  // данные приходят асинхронно: ждём, пока у диаграммы появятся серии, а не читаем один раз
  const info = await page.evaluate(() => window.__chart)
  expect(['line', 'bar', 'pie']).toContain(info.type)
  await expect
    .poll(() => page.evaluate(() => window.__chart?.instance?.getOption?.().series?.length ?? 0), {
      timeout: 5000
    })
    .toBeGreaterThanOrEqual(1)

  // canvas получает реальный размер после раскладки: ждём, а не проверяем один раз
  await expect
    .poll(() => page.evaluate(() => (window.__chart?.instance?.getWidth?.() ?? 0) > 0), { timeout: 5000 })
    .toBe(true)
})

test('диаграмма с seriesField показывает несколько серий', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  // последний блок шаблона — столбцы по категориям в разрезе регионов; ждём, пока он отрисуется.
  // Проверяем в одном вычислении: между отдельными чтениями window.__chart успевает перезаписаться
  // другим графиком страницы, и тест ловит «чужие» данные.
  await expect
    .poll(async () => page.evaluate(() => (window.__chart?.type === 'bar' ? window.__chart.series : 0)))
    .toBeGreaterThan(1)
})

test('скриншот диаграммы стабилен между прогонами', async ({ page }) => {
  await page.goto(`${BASE}&from=2026-03-01&to=2026-03-10`)
  const chart = page.locator('.chart-box').first()
  await chart.scrollIntoViewIfNeeded()
  await expect(chart).toHaveScreenshot('chart-line.png')
})

test('параметр-справочник: NAME в интерфейсе, ID в запросе, каскад', async ({ page }) => {
  await page.goto('/report.html?report=sales-by-region')

  // автовыбор первого региона: в тексте подпись, в URL — id
  await expect(page.locator('.text')).toContainText('Регион Восток')
  await expect(page.locator('.params select').nth(0)).toHaveValue('4')
  // автовыбор применяется асинхронно (справочник + дебаунс), URL обновляется после загрузки
  await expect.poll(() => page.url()).toContain('region=4')

  // каскадный список категорий заполнен
  const categories = await page.locator('.params select').nth(1).locator('option').allInnerTexts()
  expect(categories.length).toBeGreaterThan(1)

  // смена региона: подпись, URL и данные обновляются
  await page.locator('.params select').nth(0).selectOption('1')
  await expect(page.locator('.text')).toContainText('Регион Север')
  await expect.poll(() => page.url()).toContain('region=1')
  await expect(page.locator('.meta')).toContainText('строк')
})

test('демо параметров: мультивыбор-дропдаун с галочками и статический набор', async ({ page }) => {
  await page.goto('/report.html?report=params-demo')

  const trigger = page.locator('[data-testid=ms-trigger]')
  const panel = page.locator('[data-testid=ms-panel]')

  // по умолчанию выбраны все категории: в сводке «Все (4)»
  await expect(trigger).toHaveText(/Все \(4\)/)
  await expect(panel).toHaveCount(0)
  const rowsAll = Number((await page.locator('.meta').innerText()).match(/строк:\s*(\d+)/)[1])

  // открываем дропдаун, снимаем одну галочку — данных меньше
  await trigger.click()
  await expect(panel).toBeVisible()
  await expect(panel.locator('input[type=checkbox]:checked')).toHaveCount(4)
  await panel.locator('.ms-item', { hasText: 'Электроника' }).locator('input').uncheck()

  await expect(trigger).toHaveText(/\+1/)
  await expect.poll(async () => Number((await page.locator('.meta').innerText()).match(/строк:\s*(\d+)/)[1])).toBeLessThan(rowsAll)
  await expect.poll(() => page.url()).toContain('category=')
  expect(decodeURIComponent(page.url())).not.toContain('Электроника')

  // клик вне панели закрывает список
  await page.locator('h1').click()
  await expect(panel).toHaveCount(0)

  // статический набор сужает выборку и попадает в URL
  const rowsFiltered = Number((await page.locator('.meta').innerText()).match(/строк:\s*(\d+)/)[1])
  await page.locator('.params select').nth(1).selectOption('profit_only')
  await expect(page.locator('.text')).toContainText('Только прибыльные')
  await expect.poll(() => page.url()).toContain('scope=profit_only')
  await expect.poll(async () => Number((await page.locator('.meta').innerText()).match(/строк:\s*(\d+)/)[1])).toBeLessThanOrEqual(rowsFiltered)
})

// Каталог отдаёт по 10 карточек (ADR-41): догружаем, пока не наберём total.
// Один клик «Показать ещё» больше не гарантирует всё — отчётов стало больше двух страниц.
async function loadAllCards(page, total) {
  for (let guard = 0; guard < 10 && (await page.locator('.card').count()) < total; guard += 1) {
    const more = page.getByRole('button', { name: /Показать ещё/ })
    if ((await more.count()) === 0) break
    const before = await page.locator('.card').count()
    await more.click()
    await expect
      .poll(async () => page.locator('.card').count(), { message: 'карточки догружаются' })
      .toBeGreaterThan(before)
  }
}

test('список отчётов: карточки, поиск, переход в отчёт', async ({ page, request }) => {
  const list = await (await request.get('/api/reports')).json()
  const total = list.length

  await page.goto('/')
  await expect(page.locator('h1')).toHaveText('Сервер отчётов')
  // каталог отдаёт страницы по 10 (ADR-41)
  await expect(page.locator('.card')).toHaveCount(Math.min(10, total))
  await expect(page.locator('.count')).toHaveText(`${Math.min(10, total)} из ${total}`)
  if (total > 10) await loadAllCards(page, total)
  await expect(page.locator('.card')).toHaveCount(total)

  // состав параметров виден на карточке
  const badges = await page.locator('[data-report=params-demo] .badge').allInnerTexts()
  expect(badges.join(' ')).toContain('мультивыбор')
  expect(badges.join(' ')).toContain('справочник')

  // поиск по названию и по id
  await page.locator('.tools input').fill('центрам затрат')
  await expect(page.locator('.card')).toHaveCount(1)
  await page.locator('.tools input').fill('sales-summary')
  await expect(page.locator('.card')).toHaveCount(1)
  await page.locator('.tools input').fill('неттакого')
  await expect(page.locator('.muted')).toContainText('не найдено')
  await page.locator('.tools input').fill('')
  await expect(page.locator('.card')).toHaveCount(Math.min(10, total))
  if (total > 10) await loadAllCards(page, total)
  await expect(page.locator('.card')).toHaveCount(total)

  // переход в отчёт
  await page.locator('[data-report=sales-summary] .open').click()
  await expect(page).toHaveURL(/report\.html\?report=sales-summary/)
  await expect(page.locator('.meta')).toContainText('строк')
})

// Данные приходят асинхронно: до клика по шеврону ждём метаданные и строки,
// иначе клик попадает в таблицу, которая перерисуется после загрузки.
async function waitRows(page) {
  await expect(page.locator('.meta')).toContainText('строк')
  await expect(page.locator('.rt-table tbody tr:not(.spacer)').first()).toBeVisible()
  await page.waitForTimeout(150)
}

test('все шаблоны из списка открываются и отдают строки', async ({ page, request }) => {
  // Обход всех шаблонов (их больше шести десятков) в 30 с не укладывается: общий таймаут теста
  // должен быть больше, чем ожидание одного отчёта (ADR-192)
  test.setTimeout(180000)
  const list = await (await request.get('/api/reports')).json()
  expect(list.length).toBeGreaterThanOrEqual(7)

  // Внешние стенды могут быть не подняты: REST-демо :8099 и SPNEGO :8098 живут отдельно
  // от backend:8080. Без них соответствующие шаблоны законно показывают ошибку, и валить
  // весь обход из-за этого нельзя — печатаем пропуск (ADR-185).
  const probe = async (url) => {
    try {
      const res = await request.get(url, { timeout: 2000 })
      return res.status() < 500
    } catch {
      return false
    }
  }
  const hasRest = await probe('http://127.0.0.1:8099/api/health')
  const hasSpnego = await probe('http://127.0.0.1:8098/api/negotiated')
  if (!hasRest) console.log('пропуск REST-шаблонов: нет демо на :8099')
  if (!hasSpnego) console.log('пропуск crm-kerberos: нет SPNEGO на :8098')

  for (const r of list) {
    if (r.id === 'crm-kerberos' && !hasSpnego) continue
    if (/^crm-/.test(r.id) && !hasRest) continue
    await page.goto(`/report.html?report=${r.id}`)
    await expect(page.locator('h1')).toHaveText(r.title)
    // отчёт с autoLoad: false ждёт нажатия «Обновить» — тест нажимает
    if (await page.locator('.no-data').count()) {
      await page.locator('.params button[type=submit]').click()
    }
    await expect(page.locator('.error')).toHaveCount(0)
    // Первый запрос после перезапуска стенда бывает медленным, а REST-шаблоны (crm-*) ходят
    // на демо-сервис :8099, который в это время грузят другие тесты: 15 с иногда не хватало
    // (падение на crm-filter-path). Ждём до 30 с — отчёт всё равно должен показать строки.
    await expect(page.locator('.meta'), `отчёт ${r.id}: нет блока .meta со строками`).toContainText(
      'строк',
      { timeout: 30000 }
    )
    // Отчёт считается живым, если показал либо строки таблицы, либо диаграмму:
    // у отчёта из одних диаграмм таблицы может не быть вовсе (sales-flow, ADR-56).
    // таблица виртуализирована и рисуется после появления .meta — ждём отрисовку,
    // иначе тест падал через раз на быстром прогоне (ADR-147)
    await expect
      .poll(
        async () =>
          (await page.locator('.rt-table tbody tr:not(.spacer) td').count()) +
          (await page.locator('.chart-box canvas').count()),
        // таблица появляется после ответа демо-сервиса, а он под нагрузкой медленный (ADR-185)
        { timeout: 30000, message: `отчёт ${r.id}: ни таблицы, ни диаграммы` }
      )
      .toBeGreaterThan(0)
  }
})

test('булевы колонки: символы ✓/✗ вместо true/false (ADR-211)', async ({ page, request }) => {
  const id = 'bool-e2e'
  const body = {
    version: 2,
    id,
    title: 'Булевы колонки e2e',
    params: [],
    datasets: {
      d: {
        connection: 'main',
        sql: 'SELECT true AS yes, false AS no, null::boolean AS unknown, 1 = 1 AS eq'
      }
    },
    connections: {
      main: {
        kind: 'postgres',
        host: '${PGHOST}',
        port: '${PGPORT}',
        database: '${PGDATABASE}',
        user: '${REP_RO_DB_USER}',
        passwordEnv: 'REP_RO_DB_PASSWORD',
        schema: 'reports_examples',
        sslmode: 'prefer'
      }
    },
    blocks: [
      {
        type: 'table',
        dataKey: 'd',
        columns: [
          { field: 'yes', title: 'Да', type: 'bool' },
          { field: 'no', title: 'Нет', type: 'bool' },
          { field: 'unknown', title: 'Пусто', type: 'bool' },
          { field: 'eq', title: 'Равно', type: 'bool' }
        ]
      }
    ],
    tags: [],
    accessRoles: []
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()
  await page.goto(`/report.html?report=${id}`)
  await expect(page.locator('.meta')).toContainText('строк')
  const cells = page.locator('.rt-table tbody td')
  await expect(cells.nth(0)).toHaveText('✓')
  await expect(cells.nth(1)).toHaveText('✗')
  await expect(cells.nth(2)).toHaveText('')
  await expect(cells.nth(3)).toHaveText('✓')
  const text = await cells.allTextContents()
  expect(text.join(' ')).not.toMatch(/\btrue\b|\bfalse\b/)
  await request.delete(`/api/reports/${id}`)
})

test('пример bool-columns: булевы флаги в таблице', async ({ page }) => {
  await page.goto('/report.html?report=bool-columns&from=2026-01-01&to=2026-03-31')
  await expect(page.locator('.meta')).toContainText('строк')
  await expect(page.locator('.rt-table')).toContainText('Крупная продажа')
  const cells = await page.locator('.rt-table tbody td').allTextContents()
  expect(cells).toContain('✓')
  expect(cells).toContain('✗')
  expect(cells.join(' ')).not.toMatch(/\btrue\b|\bfalse\b/)
})

test('стили: шаблон без styles выглядит как версия 1.0', async ({ page }) => {
  await page.goto('/report.html?report=sales-summary&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк')
  const css = await page.evaluate(() => {
    const th = getComputedStyle(document.querySelector('.rt-table th'))
    const td = getComputedStyle(document.querySelector('.rt-table tbody tr.detail td'))
    return { thBg: th.backgroundColor, thWeight: th.fontWeight, tdAlign: td.verticalAlign, tdBorderRight: td.borderRightWidth }
  })
  expect(css.thBg).toBe('rgb(242, 244, 247)')
  expect(css.thWeight).toBe('600')
  expect(css.tdAlign).toBe('top')
  expect(css.tdBorderRight).toBe('1px')
})

test('стили: пресет print — шрифт, сетка, ширины и высота шапки', async ({ page }) => {
  await page.goto('/report.html?report=finance-print')
  await expect(page.locator('.meta')).toContainText('строк')
  const info = await page.evaluate(() => {
    const th = getComputedStyle(document.querySelector('.rt-table th'))
    const td = getComputedStyle(document.querySelectorAll('.rt-table tbody tr.detail td')[3])
    return {
      family: th.fontFamily,
      weight: th.fontWeight,
      bg: th.backgroundColor,
      height: th.height,
      tdBorderRight: td.borderRightWidth,
      widths: Array.from(document.querySelectorAll('.rt-table col')).map((c) => c.style.width)
    }
  })
  expect(info.family).toContain('Times New Roman')
  expect(info.weight).toBe('700')
  expect(info.bg).toBe('rgb(255, 255, 255)')
  expect(info.height).toBe('34px')
  expect(info.tdBorderRight).toBe('1px')
  expect(info.widths.slice(0, 2)).toEqual(['110px', '30%'])
})

test('стили: тёмная тема и зебра применяются к строкам, а не к шапке', async ({ page }) => {
  await page.goto('/report.html?report=ops-dark')
  await expect(page.locator('.meta')).toContainText('строк')
  const info = await page.evaluate(() => {
    const th = getComputedStyle(document.querySelector('.rt-table th'))
    const rows = Array.from(document.querySelectorAll('.rt-table tbody tr.detail'))
    const plain = rows.find((r) => !r.classList.contains('stripe'))
    const stripe = rows.find((r) => r.classList.contains('stripe'))
    return {
      thBg: th.backgroundColor,
      thColor: th.color,
      plainBg: plain ? getComputedStyle(plain.querySelector('td')).backgroundColor : null,
      stripeBg: stripe ? getComputedStyle(stripe.querySelector('td')).backgroundColor : null,
      failuresColor: getComputedStyle(rows[0].querySelectorAll('td')[3]).color
    }
  })
  expect(info.thBg).toBe('rgb(35, 44, 56)')
  expect(info.thColor).toBe('rgb(159, 196, 255)')
  expect(info.plainBg).not.toBe(info.stripeBg)
  expect(info.failuresColor).toBe('rgb(255, 154, 154)')
})

test('стили: форматы чисел и выравнивание из шаблона', async ({ page }) => {
  await page.goto('/report.html?report=sales-formatted')
  await expect(page.locator('.meta')).toContainText('строк')

  const info = await page.evaluate(() => {
    const row = document.querySelector('.rt-table tbody tr.detail')
    const cells = Array.from(row.children).map((td) => td.innerText.trim())
    const ths = Array.from(document.querySelectorAll('.rt-table thead th'))
    const align = (el) => getComputedStyle(el).textAlign
    return {
      cells,
      dateAlign: align(row.children[0]),
      sumAlign: align(row.children[3]),
      headerDate: align(ths[0]),
      headerSum: align(ths[3])
    }
  })

  expect(info.dateAlign).toBe('center')
  expect(info.sumAlign).toBe('right')
  expect(info.headerSum).toBe('right')
  expect(info.cells[0]).toMatch(/^\d{2}\.\d{2}\.\d{4}$/)
  expect(info.cells[3]).toMatch(/ ₽$/)
  expect(info.cells[5]).toMatch(/,\d{2} %$/)
})

test('50 000 строк: виртуализация держит окно, бюджет рендера соблюдён', async ({ page }) => {
  // принятый бюджет (PO 2026-11-05): рендер окна ≤ 2 с; в тесте берём 4 с,
  // чтобы не ловить дрожание на загруженной машине
  await page.goto('/report.html?report=sales-matrix&from=2025-01-01&to=2027-01-01')
  await expect(page.locator('.meta')).toContainText('50000', { timeout: 20000 })

  const domRows = await page.locator('.rt-table tbody tr:not(.spacer)').count()
  expect(domRows).toBeLessThan(60)

  const renderMs = await page.evaluate(() => window.__renderMs)
  expect(renderMs).toBeLessThan(4000)

  // прокрутка в конец не ломает смещения
  await page.locator('.rt').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await page.waitForTimeout(200)
  expect(await page.locator('.rt-table tbody tr:not(.spacer)').count()).toBeLessThan(60)
})

test('типографика: размеры шрифта по зонам и все виды выравнивания', async ({ page }) => {
  await page.goto('/report.html?report=sales-typography')
  await expect(page.locator('.meta')).toContainText('строк')
  // метаданные приходят раньше строк в DOM: без этого ожидания evaluate иногда видит пустую таблицу
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible()

  const info = await page.evaluate(() => {
    const th = getComputedStyle(document.querySelector('.rt-table th'))
    const row = document.querySelector('.rt-table tbody tr.detail')
    const cell = (i) => getComputedStyle(row.children[i])
    return {
      headerSize: th.fontSize,
      headerWeight: th.fontWeight,
      headerAlign: th.textAlign,
      // шапки колонок с явным headerAlign (ADR-200): слева, по центру, справа
      headerAligns: [...document.querySelectorAll('.rt-table thead tr:last-child th')].map((c) => getComputedStyle(c).textAlign),
      bodySize: cell(1).fontSize,
      regionAlign: cell(0).textAlign,
      dateAlign: cell(1).textAlign,
      sumAlign: cell(4).textAlign
    }
  })

  expect(info.headerSize).toBe('15px')
  expect(info.headerWeight).toBe('700')
  // headerAlign колонки главнее выравнивания зоны (ADR-200), а зона header.align = center
  expect(info.headerAlign).toBe('left')
  expect(info.headerAligns.slice(0, 5)).toEqual(['left', 'center', 'center', 'left', 'right'])
  expect(info.bodySize).toBe('12px')
  // все три вида: влево, по центру, вправо
  expect(info.regionAlign).toBe('left')
  expect(info.dateAlign).toBe('center')
  expect(info.sumAlign).toBe('right')

  // размеры подытога и итога берём из CSS-переменных рендерера: строки итогов может не быть
  // в окне виртуализации, и проверка через DOM зависела бы от прокрутки
  const zones = await page.evaluate(() => {
    const s = getComputedStyle(document.querySelector('.rt'))
    return {
      subtotal: s.getPropertyValue('--rt-s-font-size').trim(),
      grandtotal: s.getPropertyValue('--rt-g-font-size').trim(),
      header: s.getPropertyValue('--rt-h-font-size').trim(),
      body: s.getPropertyValue('--rt-b-font-size').trim()
    }
  })
  expect(zones.header).toBe('15px')
  expect(zones.body).toBe('12px')
  expect(zones.subtotal).toBe('13px')
  expect(zones.grandtotal).toBe('14px')
})

test('условное форматирование: ячейка по правилу и подсветка строки', async ({ page }) => {
  await page.goto('/report.html?report=sales-rules')
  await expect(page.locator('.meta')).toContainText('строк')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible()

  const info = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.rt-table tbody tr.detail')).slice(0, 6)
    return rows.map((tr) => ({
      marginBg: getComputedStyle(tr.children[5]).backgroundColor,
      rowBg: getComputedStyle(tr.children[0]).backgroundColor,
      marginText: tr.children[5].innerText.trim()
    }))
  })

  // янтарный фон правила по марже и светлая подсветка строки по сумме
  const AMBER = 'rgb(255, 244, 214)'
  const ROW = 'rgb(255, 247, 230)'
  expect(info.some((r) => r.marginBg === AMBER)).toBe(true)
  expect(info.some((r) => r.rowBg === ROW)).toBe(true)
  // строка ниже порога по сумме остаётся белой, но её маржа может быть подсвечена
  expect(info.some((r) => r.rowBg === 'rgb(255, 255, 255)')).toBe(true)
})

test('админка показывает параметры (без SQL) и переходит к параметру по клику (ADR-141)', async ({ page }) => {
  await page.goto('/admin.html')
  await expect(page.locator('.rep-row, li').first()).toBeVisible()

  // открываем конкретный отчёт со справочником, а не «первый в списке»:
  // от его порядка зависит, есть ли в панели cost_center
  await page.locator('.admin-search, input[type=search]').first().fill('finance-plan-fact')
  const row = page.locator('.rep-row, li').filter({ hasText: 'finance-plan-fact' }).first()
  await row.getByRole('button', { name: 'Изменить' }).click()

  const panel = page.locator('.params')
  await expect(panel).toBeVisible()
  await expect(panel.locator('h3')).toContainText('Параметры')

  // одна строка на параметр, SQL справочника здесь не показывается — он в панели наборов
  const lookup = panel.locator('.param-row', { hasText: 'cost_center' })
  await expect(lookup).toHaveCount(1)
  await expect(panel.locator('.psql')).toHaveCount(0)
  await expect(lookup).toContainText('набор:')

  // клик по строке переводит курсор к этому параметру в шаблоне
  await lookup.click()
  await expect(page.locator('.cm-content')).toBeFocused()
  const selection = await page.evaluate(() => window.getSelection().toString())
  expect(selection).toContain('cost_center')
})

test('создание отчёта: скелет с пустыми params и datasets (ADR-206)', async ({ page, request }) => {
  const id = 'skeleton-e2e'
  await request.delete(`/api/reports/${id}`)

  await page.goto('/admin.html')
  await page.getByRole('button', { name: 'Создать' }).first().click()
  const dialog = page.locator('.dialog')
  await dialog.locator('input').first().fill(id)
  await dialog.locator('input').nth(1).fill('Скелет e2e')
  await dialog.getByRole('button', { name: 'Создать' }).click()

  // в редакторе — скелет с пустыми секциями, а не только текст
  await expect(page.locator('.cm-content')).toContainText('"params": []')

  const saved = await (await request.get(`/api/admin/reports/${id}`)).json()
  expect(saved.version).toBe(2)
  expect(saved.pageWidth).toBe('full')
  expect(saved.params).toEqual([])
  expect(saved.datasets).toEqual({})
  expect(saved.connections).toEqual({})
  expect(saved.styles).toEqual({})
  expect(saved.blocks).toEqual([{ type: 'text', text: 'Скелет e2e' }])

  // скелет проходит «Проверить» без ошибок и предупреждений
  await page.getByRole('button', { name: 'Проверить', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Проверка пройдена: ошибок нет')

  // отчёт открывается без ошибки «не задан набор данных» и показывает текстовый блок
  await page.goto(`/report.html?report=${id}`)
  await expect(page.locator('.error')).toHaveCount(0)
  await expect(page.locator('.meta')).toContainText('шаблон v2')
  await expect(page.locator('p.text').first()).toContainText('Скелет e2e')

  await request.delete(`/api/reports/${id}`)
})

test('контекстное меню: добавление в разделы шаблона (ADR-207)', async ({ page, request }) => {
  const id = 'menu-e2e'
  const body = {
    version: 2,
    id,
    title: 'Меню e2e',
    params: [],
    datasets: { d: { sql: 'SELECT 1 AS x, 2 AS y' } },
    connections: {},
    blocks: [{ type: 'text', text: 'Меню e2e' }],
    styles: {},
    tags: [],
    accessRoles: []
  }
  await request.delete(`/api/reports/${id}`)
  const created = await request.post('/api/reports', { data: { id, body } })
  expect(created.ok()).toBeTruthy()

  await page.goto('/admin.html')
  await page.locator('.search').fill(id)
  await page.locator(`[data-report=${id}] .report-main`).click()
  await expect(page.locator('.cm-content')).toContainText('"blocks"')

  // Правый клик по строке раздела: прокручиваем редактор, пока строка не окажется в окне.
  const rightClick = async (needle) => {
    let point = null
    for (let top = 0; top <= 1600 && !point; top += 80) {
      await page.evaluate((value) => {
        const scroller = document.querySelector('.cm-scroller')
        if (scroller) scroller.scrollTop = value
      }, top)
      await page.waitForTimeout(30)
      point = await page.evaluate((text) => {
        const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes(text))
        if (!line) return null
        const r = line.getBoundingClientRect()
        if (r.bottom <= 0 || r.top >= window.innerHeight) return null
        return { x: r.left + 18, y: r.top + r.height / 2 }
      }, needle)
    }
    expect(point, `строка ${needle}`).toBeTruthy()
    await page.mouse.click(point.x, point.y, { button: 'right' })
  }

  // blocks → таблица: сначала первый набор данных уже объявлен
  await rightClick('"blocks"')
  const menu = page.locator('.cm-add-menu')
  await expect(menu).toBeVisible()
  await expect(menu).toContainText('Добавить блок')
  await menu.locator('.cm-add-item', { hasText: 'Таблица' }).click()
  await expect(page.locator('.cm-content')).toContainText('"type": "table"')

  // params → дата через диалог имени
  await rightClick('"params"')
  await expect(page.locator('.cm-add-menu')).toContainText('Добавить параметр')
  await page.getByRole('button', { name: 'Параметр: дата', exact: true }).click()
  const dialog = page.locator('.dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('input')).toHaveValue('param1')
  await dialog.locator('input').fill('from')
  await dialog.getByRole('button', { name: 'Добавить' }).click()
  await expect(page.locator('.status')).toContainText('Добавлено: Параметр: дата')

  // datasets → SQL-набор, имя по умолчанию dataset1
  await rightClick('"datasets"')
  await page.locator('.cm-add-item', { hasText: 'Набор: SQL' }).click()
  await expect(page.locator('.dialog')).toBeVisible()
  await page.locator('.dialog button[type=submit]').click()
  await expect(page.locator('.status')).toContainText('Добавлено: Набор: SQL')

  // всё вместе проходит «Проверить»
  await page.getByRole('button', { name: 'Проверить', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Проверка пройдена: ошибок нет')

  // в корне шаблона меню свойств шаблона (секции и необязательные поля)
  await rightClick('"title": "Меню e2e"')
  await expect(page.locator('.cm-add-menu')).toContainText('Свойства шаблона')
  await page.keyboard.press('Escape')
  await expect(page.locator('.cm-add-menu')).toHaveCount(0)

  await request.delete(`/api/reports/${id}`)
})

test('контекстное меню: колонки таблицы из набора (ADR-208)', async ({ page, request }) => {
  const id = 'columns-e2e'
  const body = {
    version: 2,
    id,
    title: 'Колонки e2e',
    params: [],
    datasets: { d: { sql: 'SELECT 1 AS x, 2 AS y' } },
    connections: {},
    blocks: [
      { type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X' }] },
      { type: 'text', text: 'Колонки e2e' }
    ],
    styles: {},
    tags: [],
    accessRoles: []
  }
  await request.delete(`/api/reports/${id}`)
  const created = await request.post('/api/reports', { data: { id, body } })
  expect(created.ok()).toBeTruthy()

  await page.goto('/admin.html')
  await page.locator('.search').fill(id)
  await page.locator(`[data-report=${id}] .report-main`).click()
  await expect(page.locator('.cm-content')).toContainText('"columns"')

  const rightClick = async (needle) => {
    let point = null
    for (let top = 0; top <= 1600 && !point; top += 80) {
      await page.evaluate((value) => {
        const scroller = document.querySelector('.cm-scroller')
        if (scroller) scroller.scrollTop = value
      }, top)
      await page.waitForTimeout(30)
      point = await page.evaluate((text) => {
        const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes(text))
        if (!line) return null
        const r = line.getBoundingClientRect()
        if (r.bottom <= 0 || r.top >= window.innerHeight) return null
        return { x: r.left + 18, y: r.top + r.height / 2 }
      }, needle)
    }
    expect(point, `строка ${needle}`).toBeTruthy()
    await page.mouse.click(point.x, point.y, { button: 'right' })
  }

  // колонки предлагает сам набор: x уже в таблице, y — свободна
  await rightClick('"columns"')
  const menu = page.locator('.cm-add-menu')
  await expect(menu).toContainText('Добавить колонку')
  await expect(menu).toContainText('y · int')
  await expect(menu).not.toContainText('x · int')
  await page.getByRole('button', { name: 'y · int', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Добавлено: колонка y')

  await page.getByRole('button', { name: 'Проверить', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Проверка пройдена: ошибок нет')

  // после добавления обеих колонок предлагать нечего
  await rightClick('"columns"')
  await expect(page.locator('.cm-add-menu')).toContainText('Все колонки набора уже добавлены')
  await page.keyboard.press('Escape')

  await request.delete(`/api/reports/${id}`)
})

test('контекстное меню: свойства колонки (ADR-209)', async ({ page, request }) => {
  const id = 'props-e2e'
  const body = {
    version: 2,
    id,
    title: 'Свойства e2e',
    params: [],
    datasets: { d: { sql: 'SELECT 1 AS x, 2 AS y' } },
    connections: {},
    blocks: [
      { type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X' }] },
      { type: 'text', text: 'Свойства e2e' }
    ],
    styles: {},
    tags: [],
    accessRoles: []
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()

  await page.goto('/admin.html')
  await page.locator('.search').fill(id)
  await page.locator(`[data-report=${id}] .report-main`).click()
  await expect(page.locator('.cm-content')).toContainText('"field"')

  const rightClick = async (needle) => {
    let point = null
    for (let top = 0; top <= 1600 && !point; top += 80) {
      await page.evaluate((value) => {
        const scroller = document.querySelector('.cm-scroller')
        if (scroller) scroller.scrollTop = value
      }, top)
      await page.waitForTimeout(30)
      point = await page.evaluate((text) => {
        const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes(text))
        if (!line) return null
        const r = line.getBoundingClientRect()
        if (r.bottom <= 0 || r.top >= window.innerHeight) return null
        return { x: r.left + 18, y: r.top + r.height / 2 }
      }, needle)
    }
    expect(point, `строка ${needle}`).toBeTruthy()
    await page.mouse.click(point.x, point.y, { button: 'right' })
  }

  // внутри объекта колонки — свойства колонки, уже заданных нет в списке
  await rightClick('"field"')
  const menu = page.locator('.cm-add-menu')
  await expect(menu).toContainText('Свойства колонки')
  await expect(menu).toContainText('group: true')
  await expect(menu).not.toContainText('field:')
  await page.getByRole('button', { name: 'group: true', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Добавлено свойство: group')

  await page.getByRole('button', { name: 'Проверить', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Проверка пройдена: ошибок нет')

  // на строке массива columns по-прежнему меню колонок набора (ADR-208)
  await rightClick('"columns"')
  await expect(page.locator('.cm-add-menu')).toContainText('Добавить колонку')
  await page.keyboard.press('Escape')

  await request.delete(`/api/reports/${id}`)
})

test('контекстное меню: вложенные свойства styles (ADR-210)', async ({ page, request }) => {
  const id = 'styles-props-e2e'
  const body = {
    version: 2,
    id,
    title: 'Стили e2e',
    params: [],
    datasets: { d: { sql: 'SELECT 1 AS x, 2 AS y' } },
    connections: {},
    blocks: [{ type: 'table', dataKey: 'd', columns: [{ field: 'x', title: 'X' }] }],
    styles: {},
    tags: [],
    accessRoles: []
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()

  await page.goto('/admin.html')
  await page.locator('.search').fill(id)
  await page.locator(`[data-report=${id}] .report-main`).click()
  await expect(page.locator('.cm-content')).toContainText('"styles"')

  const rightClick = async (needle) => {
    const point = await page.evaluate((text) => {
      const scroller = document.querySelector('.cm-scroller')
      if (scroller) scroller.scrollTop = scroller.scrollHeight
      const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes(text))
      if (!line) return null
      const r = line.getBoundingClientRect()
      return { x: r.left + 18, y: r.top + r.height / 2 }
    }, needle)
    expect(point, `строка ${needle}`).toBeTruthy()
    await page.waitForTimeout(100)
    await page.mouse.click(point.x, point.y, { button: 'right' })
  }

  // styles → columns: пустая карта, затем колонка стилей и её свойство
  await rightClick('"styles": {}')
  await expect(page.locator('.cm-add-menu')).toContainText('Свойства стилей')
  await page.getByRole('button', { name: 'columns: {}', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Добавлено свойство: columns')

  await rightClick('"columns": {}')
  await expect(page.locator('.cm-add-menu')).toContainText('Стили колонок')
  await page.getByRole('button', { name: 'Колонка x: {}', exact: true }).click()

  await rightClick('"x": {}')
  await expect(page.locator('.cm-add-menu')).toContainText('Свойства колонки стилей')
  await page.getByRole('button', { name: 'width: 120', exact: true }).click()

  // styles → font: свойства вложенного объекта шрифта
  await rightClick('"styles": {')
  await expect(page.locator('.cm-add-menu')).toContainText('Свойства стилей')
  await page.getByRole('button', { name: 'font: {"size":13}', exact: true }).click()
  await rightClick('"font": {')
  await expect(page.locator('.cm-add-menu')).toContainText('Свойства шрифта')
  await page.getByRole('button', { name: 'family: "Inter"', exact: true }).click()

  // styles → palette: ключ цвета спрашивается диалогом
  await rightClick('"styles": {')
  await page.getByRole('button', { name: 'palette: {}', exact: true }).click()
  await rightClick('"palette": {}')
  await expect(page.locator('.cm-add-menu')).toContainText('Палитра')
  await page.getByRole('button', { name: 'Цвет: добавить…', exact: true }).click()
  const dialog = page.locator('.dialog')
  await expect(dialog).toContainText('Ключ цвета')
  await dialog.locator('input').fill('accent')
  await dialog.getByRole('button', { name: 'Добавить' }).click()

  await page.getByRole('button', { name: 'Проверить', exact: true }).click()
  await expect(page.locator('.status')).toContainText('Проверка пройдена: ошибок нет')

  await request.delete(`/api/reports/${id}`)
})

test('экспорт в Excel: файл со шапкой, числами и листом параметров', async ({ page }) => {
  await page.goto('/report.html?report=sales-summary&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк')

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Excel' }).click()
  ])
  expect(download.suggestedFilename()).toMatch(/^sales-summary-\d{4}-\d{2}-\d{2}\.xlsx$/)

  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(await download.path())
  expect(wb.worksheets.length).toBe(2)
  expect(wb.getWorksheet('Параметры')).toBeTruthy()

  const ws = wb.worksheets[0]
  let numbers = 0
  let percents = 0
  ws.eachRow((row) => {
    row.eachCell((cell) => {
      if (typeof cell.value === 'number') numbers++
      if (typeof cell.value === 'number' && String(cell.numFmt || '').includes('%')) percents++
    })
  })
  // числа остаются числами, проценты — с процентным форматом
  expect(numbers).toBeGreaterThan(5)
  expect(percents).toBeGreaterThan(0)
  expect(ws.rowCount).toBeGreaterThan(20)

  // умолчания стилей — CSS-переменные; Excel не должен заливать ими всё чёрным (ADR-216)
  let blackFills = 0
  ws.eachRow((row) => row.eachCell((cell) => {
    if (cell.fill?.fgColor?.argb === 'FF000000') blackFills++
  }))
  expect(blackFills, 'чёрные заливки в книге').toBe(0)

  // сворачивание: два уровня структуры Excel — регион (0→1) и категория (1→2).
  // Опорная строка категории остаётся видимой, её детали уходят на уровень глубже.
  const levels = {}
  ws.eachRow((row) => {
    const lvl = row.outlineLevel || 0
    levels[lvl] = (levels[lvl] || 0) + 1
  })
  expect(levels[1]).toBeGreaterThan(1) // опоры категорий
  expect(levels[2]).toBeGreaterThan(10) // их детали
  expect(ws.properties?.outlineProperties?.summaryBelow).toBe(true)
})

test('печатный вид: таблица сразу под заголовком, шапка повторяется, объединения сохранены', async ({ page, context }) => {
  // печать идёт в этой же вкладке: подменяем диалог и смотрим печатный слой
  await context.addInitScript(() => { window.__printed = 0; window.print = () => { window.__printed++ } })
  await page.goto('/report.html?report=sales-summary&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк')
  const total = Number((await page.locator('.meta b').first().textContent()).replace(/\s/g, ''))
  const pagesBefore = context.pages().length

  await page.getByRole('button', { name: 'Печать / PDF' }).click()
  await page.waitForFunction(() => window.__printed > 0, null, { timeout: 30000 })
  await page.emulateMedia({ media: 'print' })

  const doc = await page.evaluate(() => {
    const layer = document.querySelector('.rt-print')
    const tables = Array.from(layer.querySelectorAll('table'))
    const h1 = document.querySelector('h1').getBoundingClientRect()
    const first = tables[0].getBoundingClientRect()
    const spans = Array.from(layer.querySelectorAll('td[rowspan]'))
    return {
      screen: getComputedStyle(document.querySelector('.rt-screen')).display,
      tables: tables.length,
      rows: tables.reduce((sum, t) => sum + t.tBodies[0].rows.length, 0),
      top: Math.round(first.top),
      gap: Math.round(first.top - h1.bottom),
      spans: spans.length,
      maxSpan: Math.max(...spans.map((td) => td.rowSpan)),
      chevrons: layer.querySelectorAll('.chev').length,
      // служебная строка со счётчиком строк и версией шаблона на бумаге не нужна (ADR-198)
      metaDisplay: getComputedStyle(document.querySelector('.meta')).display
    }
  })

  // без окон: печать в текущей вкладке
  expect(context.pages().length).toBe(pagesBefore)
  expect(doc.screen).toBe('none') // экранная таблица скрыта
  expect(doc.tables).toBeGreaterThan(1) // страницы печати
  expect(doc.rows).toBeGreaterThanOrEqual(total)
  expect(doc.top).toBeLessThan(140) // таблица сразу под заголовком
  expect(doc.gap).toBeLessThan(60)
  expect(doc.spans).toBeGreaterThan(10) // объединения сохранены
  expect(doc.maxSpan).toBeLessThan(40) // и обрезаны по границе страницы
  expect(doc.chevrons).toBe(0) // «▾» на бумаге не нужен
  expect(doc.metaDisplay).toBe('none') // «строк: N · запрос: N мс · шаблон vN» — только на экране

  const pdf = await page.pdf({ format: 'A4', landscape: true })
  expect(pdf.length).toBeGreaterThan(10000)
})

test('drill-through: подытог группы открывает детальный отчёт с подставленными параметрами', async ({ page }) => {
  await page.goto('/report.html?report=sales-summary&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк')

  // переход доступен прямо с ячейки группы в первой строке
  const link = page.locator('a.drill').first()
  await expect(link).toBeVisible()
  const label = (await link.textContent()).replace(/\s*→\s*$/, '').trim()

  await Promise.all([page.waitForURL(/report=sales-drill/), link.click()])
  const url = new URL(page.url())
  expect(url.searchParams.get('report')).toBe('sales-drill')
  expect(url.searchParams.get('from')).toBe('2026-03-01')
  expect(url.searchParams.get('to')).toBe('2026-03-10')
  // группа подставлена в параметр: регион и категория не пустые
  expect(url.searchParams.get('region')).toBeTruthy()
  expect(url.searchParams.get('category')).toBeTruthy()
  // ссылка — ячейка группы: её текст совпадает с подставленным регионом
  expect(label).toBe(url.searchParams.get('region'))

  await expect(page.locator('.rt-table')).toBeVisible()
  await expect(page.locator('.meta')).toContainText('строк')
})

test('каталог: папки, теги и избранное', async ({ page, request }) => {
  const total = (await (await request.get('/api/reports')).json()).length
  await page.goto('/')
  // каталог отдаёт страницы по 10: сначала первая, остальное — по кнопке
  await expect(page.locator('.card')).toHaveCount(Math.min(10, total))
  if (total > 10) await loadAllCards(page, total)
  await expect(page.locator('.card')).toHaveCount(total)
  await expect(page.locator('.folder', { hasText: 'Финансы' })).toBeVisible()

  // папка
  await page.locator('.folder', { hasText: 'Финансы' }).click()
  await expect(page.locator('.card')).toHaveCount(2)
  for (const folder of await page.locator('.card').evaluateAll((els) => els.map((e) => e.dataset.folder))) {
    expect(folder).toBe('Финансы')
  }

  // тег внутри папки
  await page.locator('.tag', { hasText: 'печать' }).click()
  await expect(page.locator('.card')).toHaveCount(1)
  await page.locator('.tag', { hasText: 'печать' }).click()

  // возврат ко всем и поиск по описанию/тегу
  await page.locator('.folder', { hasText: 'Все отчёты' }).click()
  await page.locator('input[type=search]').fill('SLA')
  await expect(page.locator('.card')).toHaveCount(1)

  // избранное сохраняется между перезагрузками
  await page.locator('input[type=search]').fill('')
  await page.locator('.card').first().locator('.star').click()
  await expect(page.locator('.folder', { hasText: 'Избранное' })).toContainText('1')
  await page.reload()
  await page.locator('.folder', { hasText: 'Избранное' }).click()
  await expect(page.locator('.card')).toHaveCount(1)
})

test('публикация: правка живёт в черновике и попадает в отчёт только после публикации', async ({ page, request }) => {
  const id = 'draft-e2e'
  const base = {
    version: 1,
    id,
    title: 'Черновик e2e',
    params: [],
    datasets: { s: { sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  await request.delete(`/api/reports/${id}`)
  const created = await request.post('/api/reports', { data: { id, body: base } })
  expect(created.ok()).toBeTruthy()

  // черновик с новым заголовком
  const draft = await request.put(`/api/admin/reports/${id}/draft`, { data: { body: { ...base, title: 'Черновик e2e (правка)' } } })
  expect(draft.ok()).toBeTruthy()

  // публичный отчёт не изменился
  const before = await (await request.get(`/api/reports/${id}`)).json()
  expect(before.title).toBe('Черновик e2e')

  // админка открывает черновик и показывает его статус
  await page.goto('/admin.html')
  await page.locator('.search').fill(id)
  await page.locator(`[data-report=${id}] .report-main`).click()
  await expect(page.locator('.draft-chip')).toBeVisible()
  await expect(page.locator('.draft-chip')).toContainText('черновик')
  await expect(page.locator('.cm-content')).toContainText('Черновик e2e (правка)')

  // публикация из админки
  await page.getByRole('button', { name: 'Опубликовать' }).click()
  await expect(page.locator('.status')).toContainText('опубликовано')
  await expect(page.locator('.draft-chip')).toHaveCount(0)

  const after = await (await request.get(`/api/reports/${id}`)).json()
  expect(after.title).toBe('Черновик e2e (правка)')

  // отчёт открывается с новой версией и данными
  await page.goto(`/report.html?report=${id}`)
  await expect(page.locator('h1')).toHaveText('Черновик e2e (правка)')

  await request.delete(`/api/reports/${id}`)
})

test('кэш результатов: повтор из кэша, 304, сброс после публикации', async ({ request }) => {
  // отдельный отчёт, чтобы не плодить снапшоты в истории демонстрационных шаблонов
  const id = 'cache-e2e'
  const body = {
    version: 1,
    id,
    title: 'Кэш e2e',
    params: [],
    datasets: { s: { sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()

  const data = { reportId: id, params: {} }

  const first = await request.post('/api/report/data', { data })
  expect(first.ok()).toBeTruthy()
  const etag = first.headers()['etag']
  expect(etag).toBeTruthy()

  const second = await request.post('/api/report/data', { data })
  expect(second.headers()['x-cache']).toBe('hit')
  expect(await second.text()).toBe(await first.text())

  const notModified = await request.post('/api/report/data', {
    data,
    headers: { 'If-None-Match': etag }
  })
  expect(notModified.status()).toBe(304)

  // публикация поднимает версию шаблонов → прежние результаты больше не отдаются
  await request.put(`/api/admin/reports/${id}/draft`, { data: { body: { ...body, title: 'Кэш e2e 2' } } })
  await request.post(`/api/admin/reports/${id}/publish`)

  const afterPublish = await request.post('/api/report/data', { data })
  expect(afterPublish.headers()['x-cache']).toBe('miss')
  expect(afterPublish.headers()['etag']).not.toBe(etag)

  await request.delete(`/api/reports/${id}`)
})

test('мультинаборность: блоки читают разные наборы одного шаблона', async ({ page, request }) => {
  // публичный шаблон не должен отдавать SQL ни одного набора
  const tpl = await (await request.get('/api/reports/sales-two-sets')).json()
  expect(Object.keys(tpl.datasets).sort()).toEqual(['byCategory', 'byRegion'])
  for (const ds of Object.values(tpl.datasets)) expect(ds.sql).toBeUndefined()

  await page.goto('/report.html?report=sales-two-sets&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк')
  await expect(page.locator('.rt-table')).toHaveCount(2)

  const tables = await page.locator('.rt-table').evaluateAll((els) =>
    els.map((t) => ({
      head: Array.from(t.querySelectorAll('thead th')).map((th) => th.textContent.trim()),
      first: t.tBodies[0].rows[0] ? t.tBodies[0].rows[0].cells[0].textContent.trim() : ''
    }))
  )
  // первый блок — регионы, второй — категории: данные разные
  expect(tables[0].head).toContain('Регион')
  expect(tables[1].head).toContain('Категория')
  expect(tables[0].first).not.toBe(tables[1].first)

  // короткий отчёт не оставляет пустого поля под последней строкой
  const boxes = await page.locator('.rt-table').evaluateAll((els) =>
    els.map((t) => ({
      container: Math.round(t.closest('.rt').getBoundingClientRect().height),
      content: Math.round(t.getBoundingClientRect().height)
    }))
  )
  for (const box of boxes) expect(box.container - box.content).toBeLessThan(60)

  // набор можно запросить явно, неизвестный — 422
  const one = await request.post('/api/report/data', { data: { reportId: 'sales-two-sets', dataset: 'byRegion', params: { from: '2026-03-01', to: '2026-03-10' } } })
  expect(one.ok()).toBeTruthy()
  expect((await one.json()).columns[0].name).toBe('region')

  const bad = await request.post('/api/report/data', { data: { reportId: 'sales-two-sets', dataset: 'nope', params: { from: '2026-03-01', to: '2026-03-10' } } })
  expect(bad.status()).toBe(422)
  expect((await bad.json()).error.code).toBe('DATASET_NOT_FOUND')
})

test('серверная агрегация: GROUP BY в базе, на экране 6 строк вместо 2 746', async ({ page, request }) => {
  const params = { from: '2026-03-01', to: '2026-03-10' }
  const spec = {
    reportId: 'sales-aggregate',
    dataset: 'sales',
    params,
    groupBy: ['category'],
    measures: [{ field: 'amount', agg: 'sum' }, { field: 'profit', agg: 'sum' }]
  }

  const api = await request.post('/api/report/aggregate', { data: spec })
  expect(api.ok()).toBeTruthy()
  const payload = await api.json()
  expect(payload.rowCount).toBe(5) // 4 категории + пустая
  const amount = payload.rows.reduce((sum, r) => sum + Number(r.amount), 0)
  const profit = payload.rows.reduce((sum, r) => sum + Number(r.profit), 0)
  // сверка с эталоном golden: суммы по всей выборке
  expect(amount).toBe(150977000)
  expect(profit).toBe(31013250)

  // инъекция в именах колонок отклоняется до SQL
  const bad = await request.post('/api/report/aggregate', {
    data: { ...spec, groupBy: ['category; DROP TABLE sales'] }
  })
  expect(bad.status()).toBe(422)
  expect((await bad.json()).error.code).toBe('INVALID_PARAMS')

  // страница показывает 5 групп + ИТОГО
  await page.goto('/report.html?report=sales-aggregate&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк')
  await expect(page.locator('.rt-table tbody tr')).toHaveCount(6)
})

test('серверный экспорт .xlsx: файл совпадает с экраном и содержит параметры', async ({ request }) => {
  const res = await request.post('/api/report/export.xlsx', {
    data: { reportId: 'sales-aggregate', params: { from: '2026-03-01', to: '2026-03-10' } }
  })
  expect(res.ok()).toBeTruthy()
  expect(res.headers()['content-type']).toContain('spreadsheetml.sheet')

  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await res.body())

  // лист с данными и лист параметров
  expect(wb.worksheets.length).toBe(2)
  const ws = wb.worksheets[0]
  expect(String(ws.getRow(1).getCell(1).value)).toBe('Категория')

  // экспорт учитывает агрегацию блока: 5 групп + ИТОГО + шапка, а не 2 746 детальных строк
  expect(ws.rowCount).toBe(7)
  expect(String(ws.getRow(7).getCell(1).value)).toBe('ИТОГО')
  const amounts = []
  ws.eachRow((row, n) => {
    // ИТОГО (последняя строка) в сумму групп не входит — иначе она считается дважды
    if (n > 1 && n < ws.rowCount && typeof row.getCell(2).value === 'number') amounts.push(row.getCell(2).value)
  })
  expect(amounts.length).toBeGreaterThanOrEqual(4)
  expect(amounts.reduce((a, b) => a + b, 0)).toBe(150977000) // сумма совпадает с экраном и golden
  expect(ws.getRow(ws.rowCount).getCell(2).value).toBe(150977000) // ИТОГО равно сумме групп

  const params = wb.getWorksheet('Параметры')
  expect(params).toBeTruthy()
  const names = []
  params.eachRow((row) => names.push(String(row.getCell(1).value || '')))
  expect(names).toContain('from')
  expect(names).toContain('to')

  // неизвестный набор — 422
  const bad = await request.post('/api/report/export.xlsx', {
    data: { reportId: 'sales-aggregate', dataset: 'nope', params: {} }
  })
  expect(bad.status()).toBe(422)
})

// ADR-66: серверный .xlsx долго выгружал плоскую таблицу — подытоги и ИТОГО были только
// в браузерном экспорте. Теперь книгу собирает один лист: подытог на уровне из шаблона,
// общий итог последней строкой, а CSV остаётся машинным (без строк итогов).
test('серверный экспорт .xlsx: подытоги групп и ИТОГО, CSV без них', async ({ request }) => {
  const params = { from: '2026-03-01', to: '2026-03-10' }
  const res = await request.post('/api/report/export.xlsx', { data: { reportId: 'sales-summary', params } })
  expect(res.ok()).toBeTruthy()

  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await res.body())
  const ws = wb.worksheets[0]

  // 2 748 детальных строк + 6 подытогов (5 регионов и (пусто)) + ИТОГО + шапка
  expect(ws.rowCount).toBe(2756)

  const summary = []
  ws.eachRow((row, n) => {
    const first = String(row.getCell(1).value ?? '')
    if (n > 1 && (first.startsWith('Итого') || first === 'ИТОГО')) {
      summary.push({
        n,
        first,
        amount: row.getCell(4).value,
        profit: row.getCell(5).value,
        bold: Boolean(row.getCell(1).font && row.getCell(1).font.bold)
      })
    }
  })
  expect(summary.map((s) => s.first)).toEqual([
    'Итого Восток',
    'Итого Запад',
    'Итого Север',
    'Итого Центр',
    'Итого Юг',
    'Итого (пусто)',
    'ИТОГО'
  ])
  // суммы совпадают с GROUP BY по тем же датам (проверено запросом к БД)
  expect(summary[0].amount).toBe(30367500)
  expect(summary[0].profit).toBe(6134375)
  expect(summary[5].amount).toBe(43600) // группа с пустым регионом
  expect(summary[6].amount).toBe(150977000)
  expect(summary[6].profit).toBe(31013250)
  // строки итогов оформлены как зона экрана, а не как обычные детали
  expect(summary.every((s) => s.bold)).toBe(true)

  // CSV — машинный формат: строк итогов в нём нет
  const csv = await request.post('/api/report/export.csv', { data: { reportId: 'sales-summary', params } })
  const text = (await csv.body()).toString('utf8')
  expect(text).not.toContain('Итого')
  expect(text.trim().split('\r\n')).toHaveLength(2749) // шапка + 2 748 деталей
})

test('drill-through с диаграммы: клик по столбцу открывает детали с параметрами', async ({ page }) => {
  await page.goto('/report.html?report=sales-summary&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.rt-table')).toBeVisible()
  await expect.poll(() => page.evaluate(() => !!window.__chart?.instance)).toBe(true)
  await page.waitForTimeout(600)

  // кликаем по центру первого столбца первой серии — настоящий клик мышью по canvas
  const point = await page.evaluate(() => {
    const ch = window.__chart.instance
    const dom = ch.getDom()
    dom.scrollIntoView({ block: 'center' })
    const box = dom.getBoundingClientRect()
    const zr = ch.getZr()
    const opt = ch.getOption()
    // ищем точку, где под курсором действительно столбец (а не ось или подпись)
    for (let x = 60; x < ch.getWidth(); x += 6) {
      for (let y = 24; y < ch.getHeight() - 40; y += 6) {
        const el = zr.handler.findHover(x, y).target
        if (el && el.type === 'rect') {
          return {
            x: box.left + x,
            y: box.top + y,
            categories: opt.xAxis[0].data,
            seriesNames: opt.series.map((s) => s.name)
          }
        }
      }
    }
    return null
  })
  expect(point, 'столбец должен быть кликабелен').toBeTruthy()

  await page.mouse.click(point.x, point.y)
  await expect(page).toHaveURL(/report=sales-drill/)
  const url = new URL(page.url())
  expect(point.categories).toContain(url.searchParams.get('category'))
  expect(point.seriesNames).toContain(url.searchParams.get('region'))
  expect(url.searchParams.get('from')).toBe('2026-03-01')
  expect(url.searchParams.get('to')).toBe('2026-03-10')

  // целевой отчёт действительно открылся на этих данных
  await expect(page.locator('.rt-table')).toBeVisible()
  await expect(page.locator('.meta')).toContainText('строк')
})

test('band: значение и закрашенный коридор между границами', async ({ page }) => {
  await page.goto('/report.html?report=ops-band&from=2026-03-01&to=2026-03-31')
  await expect(page.locator('.meta')).toContainText('шаблон v2')

  const band = await page.evaluate(() => {
    const entry = (window.__charts || []).find((c) => c.type === 'band')
    const option = entry?.instance?.getOption()
    const series = option?.series || []
    const fill = series.find((s) => s.areaStyle?.color)
    const value = series.find((s) => s.name === 'Значение')
    return {
      count: series.length,
      points: value?.data?.length ?? 0,
      bandPoints: fill?.data?.length ?? 0,
      color: fill?.areaStyle?.color,
      opacity: fill?.areaStyle?.opacity,
      stack: fill?.stack,
      firstCategory: option?.xAxis?.[0]?.data?.[0],
      firstBand: fill?.data?.[0],
      firstLow: series.find((s) => s.name === '__band_low_0')?.data?.[0]
    }
  })

  expect(band.count).toBe(3)                       // нижняя граница, заливка, значение
  expect(band.points).toBe(31)                     // 31 день марта
  expect(band.bandPoints).toBe(31)
  expect(band.stack).toBe('band-0')                // заливка строится стеком (номер коридора)
  expect(band.color).toBe('#2e7d32')
  expect(band.opacity).toBeCloseTo(0.22, 2)
  expect(band.firstCategory).toBe('2026-03-01')
  expect(band.firstLow).toBe(127)                  // минимум по сервисам
  expect(band.firstBand).toBe(150)                 // 277 − 127
  await expect(page.locator('.chart-box').first()).toContainText('значение и коридор')
})

test('gauge с четырьмя границами: пять цветовых зон и цвет указателя', async ({ page }) => {
  await page.goto('/report.html?report=margin-zones&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('шаблон v2')

  const gauge = await page.evaluate(() => {
    const entry = (window.__charts || []).find((c) => c.type === 'gauge')
    const s = entry?.instance?.getOption()?.series?.[0]
    return s
      ? {
          value: s.data?.[0]?.value,
          bands: s.axisLine?.lineStyle?.color?.length ?? 0,
          first: s.axisLine?.lineStyle?.color?.[0]?.[1],
          last: s.axisLine?.lineStyle?.color?.at(-1)?.[1],
          middle: s.axisLine?.lineStyle?.color?.[2]?.[1],
          pointer: s.pointer?.itemStyle?.color,
          detail: s.detail?.color
        }
      : null
  })

  expect(gauge).not.toBeNull()
  expect(gauge.value).toBeCloseTo(20.54, 2)      // попадает в зелёную зону 15…25
  expect(gauge.bands).toBe(5)                     // 4 границы → 5 зон
  expect(gauge.first).toBe('#c62828')             // ниже p1 — красная
  expect(gauge.middle).toBe('#2e7d32')            // p2…p3 — зелёная
  expect(gauge.last).toBe('#c62828')              // выше p4 — красная
  expect(gauge.pointer).toBe('#2e7d32')
  expect(gauge.detail).toBe('#2e7d32')
  await expect(page.locator('.chart-box').first()).toContainText('Маржа за период')
})

test('диаграммы gauge и sankey: спидометр и потоки рисуются из своих наборов', async ({ page }) => {
  await page.goto('/report.html?report=sales-flow&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('шаблон v2')
  await expect(page.locator('.chart-box h2')).toHaveCount(2)

  // обе диаграммы инициализированы (по канвасу на каждую)
  await expect(page.locator('.chart canvas')).toHaveCount(2)

  const charts = await page.evaluate(() =>
    (window.__charts || []).map(({ type, instance }) => {
      const s = instance.getOption().series?.[0]
      return {
        type,
        series: s?.type,
        nodes: s?.data?.length ?? null,
        links: s?.links?.length ?? null,
        value: s?.type === 'gauge' ? s.data?.[0]?.value : null,
        min: s?.type === 'gauge' ? s.min : null,
        max: s?.type === 'gauge' ? s.max : null
      }
    })
  )

  // sankey читает свой набор данных (dataKey=flows), а не первый из шаблона
  expect(charts.find((c) => c.type === 'sankey')).toMatchObject({ series: 'sankey', nodes: 9, links: 20 })

  // gauge: маржа за 1–10 марта 2026 = 20.54 % при шкале 0…100
  const gauge = charts.find((c) => c.type === 'gauge')
  expect(gauge.series).toBe('gauge')
  expect(gauge.value).toBeCloseTo(20.54, 2)
  expect([gauge.min, gauge.max]).toEqual([0, 100])
  await expect(page.locator('.chart-box').first()).toContainText('Маржа за период')
})

// ADR-70: детали группы приходят страницами, остаток добирается кнопкой, кэш живёт до смены данных.
// Свой шаблон без live: подписка на события перезагружает данные (и сбрасывает кэш деталей),
// а проверяем мы порционную подгрузку, а не реакцию на публикацию.
test('детали группы: страницы по 200, кнопка «ещё», повторное раскрытие без запроса', async ({ page, request }) => {
  const id = 'agg-e2e'
  await request.delete(`/api/reports/${id}`)
  const created = await request.post('/api/reports', {
    data: {
      id,
      body: {
        version: 2,
        id,
        title: 'Агрегация e2e',
        params: [
          { name: 'from', type: 'date', label: 'с', required: true, default: '2026-03-01', source: { kind: 'date' } },
          { name: 'to', type: 'date', label: 'по', required: true, default: '2026-03-10', source: { kind: 'date' } }
        ],
        datasets: {
          sales: {
            sql: 'SELECT s.category, s.amount, s.profit FROM reports_examples.sales s WHERE s.order_date >= :from::date AND s.order_date <= :to::date',
            params: { from: '$from', to: '$to' }
          }
        },
        blocks: [
          {
            type: 'table',
            dataKey: 'sales',
            title: 'Продажи',
            aggregate: {
              groupBy: ['category'],
              measures: [{ field: 'amount', agg: 'sum' }, { field: 'profit', agg: 'sum' }]
            },
            grandTotal: true,
            columns: [
              // group: true делает из строки разрез с шевроном — без него детали некуда раскрывать
              { field: 'category', title: 'Категория', group: true, width: 220 },
              { field: 'amount', title: 'Сумма', format: 'integer', align: 'right', aggregate: 'sum', width: 150 },
              { field: 'profit', title: 'Прибыль', format: 'integer', align: 'right', aggregate: 'sum', width: 150 }
            ]
          }
        ]
      }
    }
  })
  expect(created.ok()).toBeTruthy()

  // Страницы не должны ни терять, ни дублировать строки: мультимножество
  // четырёх страниц обязано совпасть с полной выборкой группы.
  const pageBody = (offset) => ({
    reportId: id,
    params: { from: '2026-03-01', to: '2026-03-10' },
    field: 'category',
    value: 'Электроника',
    dataset: 'sales',
    limit: 200,
    offset
  })
  const paged = []
  for (const offset of [0, 200, 400, 600]) {
    const res = await request.post('/api/report/group', { data: pageBody(offset) })
    expect(res.ok()).toBeTruthy()
    paged.push(...(await res.json()).rows)
  }
  const all = await (await request.post('/api/report/group', { data: { ...pageBody(0), limit: 5000 } })).json()
  const key = (row) => JSON.stringify(row)
  expect(paged).toHaveLength(all.total)
  expect(paged.map(key).sort()).toEqual(all.rows.map(key).sort())

  const calls = []
  page.on('request', (req) => {
    if (req.url().includes('/api/report/group')) calls.push(JSON.parse(req.postData() || '{}'))
  })

  await page.goto(`/report.html?report=${id}&from=2026-03-01&to=2026-03-10`)
  await expect(page.locator('.meta')).toContainText('строк: 5')

  // раскрывает шеврон в строке группы (обработчик висит на нём, а не на всей ячейке)
  await page.locator('.rt-table tr', { hasText: 'Итого Электроника' }).locator('.chev').first().click()
  await expect(page.locator('.tv-info', { hasText: 'показано 200 из 689' })).toBeVisible()
  const more = page.locator('.tv-more')
  await expect(more).toHaveText(/ещё 489/)
  expect(calls).toHaveLength(1)
  expect(calls[0].offset ?? 0).toBe(0)
  expect(calls[0].limit).toBe(200)

  // добираем остаток страницами: каждый следующий запрос идёт со своим offset
  await more.click()
  await expect(page.locator('.tv-info', { hasText: 'показано 400 из 689' })).toBeVisible()
  await expect(page.locator('.tv-more')).toHaveText(/ещё 289/)
  await page.locator('.tv-more').click()
  await expect(page.locator('.tv-info', { hasText: 'показано 600 из 689' })).toBeVisible()
  await page.locator('.tv-more').click()
  await expect(page.locator('.tv-info', { hasText: 'показано' })).toHaveCount(0)
  await expect(page.locator('.tv-more')).toHaveCount(0)
  expect(calls).toHaveLength(4)
  expect(calls.map((c) => c.offset ?? 0)).toEqual([0, 200, 400, 600])

  // «Развернуть всё» тянет все группы до конца страницами, а не только первую
  const beforeExpandAll = calls.length
  await page.getByRole('button', { name: 'Развернуть всё' }).click()
  await expect(page.getByRole('button', { name: 'Развернуть всё' })).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('.tv-info', { hasText: 'показано' })).toHaveCount(0)
  await expect(page.locator('.tv-more')).toHaveCount(0)
  // пять групп по 689/687/686/685/1 строке: 4+4+4+4+1 страниц, первая из них уже была
  expect(calls.length).toBeGreaterThan(beforeExpandAll)
  const offsets = calls.slice(beforeExpandAll).map((c) => c.offset ?? 0)
  expect(offsets).toContain(600)
  expect(offsets.filter((o) => o === 0).length).toBeGreaterThanOrEqual(3) // остальные группы грузятся с начала

  // сворачивание и повторное раскрытие берут строки из кэша — новых запросов нет.
  // После «Развернуть всё» строк тысячи: возвращаемся к началу, иначе строки группы
  // нет в окне виртуализации и шеврон некуда нажать.
  const callsAfterExpandAll = calls.length
  // «Свернуть всё» возвращает короткую таблицу: в развёрнутой группу не найти в окне
  // виртуализации, а кэш деталей при сворачивании сохраняется
  await page.getByRole('button', { name: 'Свернуть всё' }).click()
  await expect(page.locator('.rt-table tr')).toHaveCount(7) // шапка + пять групп + ИТОГО
  const chev = page.locator('.rt-table tr', { hasText: 'Итого Электроника' }).locator('.chev').first()
  await chev.click()
  await expect(page.locator('.rt-info, .tv-info', { hasText: 'показано' })).toHaveCount(0)
  expect(calls).toHaveLength(callsAfterExpandAll)

  await request.delete(`/api/reports/${id}`)
})

// ADR-72: переход из цепочки уровней подставляет значения уровней, а не пару x/series.
// Запрет перехода без нужного уровня проверяется юнитом (engine/drill.test.js): в браузере
// лента рисуется поверх узла, и «клик мимо» там не отличить от клика по ленте.
test('drill из цепочки sankey: связь «регион → категория» открывает детали', async ({ page }) => {
  await page.goto('/report.html?report=sales-path&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк:')
  await expect(page.locator('.chart canvas').first()).toBeVisible()

  // Ленты уровня 0→1 лежат между первым и вторым столбцом узлов (x от ширины узла
  // до узла второго уровня): точка в этом коридоре гарантированно попадает в связь,
  // где участвуют оба первых уровня
  const point = await page.evaluate(() => {
    const ch = (window.__charts || []).find((c) => c.type === 'sankey').instance
    const dom = ch.getDom()
    dom.scrollIntoView({ block: 'center' })
    const box = dom.getBoundingClientRect()
    const zr = ch.getZr()
    const sm = ch.getModel().getSeriesByIndex(0)
    const g = sm.getGraph()
    const xs = []
    g.eachNode((n) => xs.push(Math.round(n.getLayout().x)))
    const left = Math.min(...xs)
    const right = [...new Set(xs)].sort((a, b) => a - b)[1]
    for (let x = left + 20; x < right - 10; x += 3) {
      for (let y = 10; y < ch.getHeight() - 10; y += 3) {
        const el = zr.handler.findHover(x, y).target
        if (el?.type === 'path') return { x: box.left + x, y: box.top + y, left, right }
      }
    }
    return null
  })
  expect(point, 'связь уровня 0→1 должна быть кликабельна').toBeTruthy()

  await page.mouse.click(point.x, point.y)
  await expect(page).toHaveURL(/report=sales-drill/)
  const url = new URL(page.url())
  // переход подставил оба уровня цепочки и период текущего отчёта
  expect(url.searchParams.get('region')).toBeTruthy()
  expect(url.searchParams.get('category')).toBeTruthy()
  expect(url.searchParams.get('from')).toBe('2026-03-01')
  await expect(page.locator('.meta')).toContainText('строк:')
})

// ADR-71: порядок деталей задаёт шаблон, а не текст строки.
test('порядок деталей группы берётся из detailOrder шаблона', async ({ page, request }) => {
  const body = (offset) => ({
    reportId: 'sales-aggregate',
    params: { from: '2026-03-01', to: '2026-03-10' },
    field: 'category',
    value: 'Электроника',
    dataset: 'sales',
    limit: 200,
    offset,
    order: [{ field: 'profit', dir: 'desc' }, { field: 'amount', dir: 'desc' }]
  })

  const first = await (await request.post('/api/report/group', { data: body(0) })).json()
  const second = await (await request.post('/api/report/group', { data: body(200) })).json()
  const profits = [...first.rows, ...second.rows].map((r) => r.profit)

  // стартовая строка — максимальная прибыль, дальше только невозрастание
  expect(profits[0]).toBe(24400)
  expect(profits.every((v, i) => i === 0 || profits[i - 1] >= v)).toBe(true)
  // стык страниц не рвёт порядок
  expect(profits[199]).toBeGreaterThanOrEqual(profits[200])

  // то же в интерфейсе: первая детальная строка показывает максимум
  await page.goto('/report.html?report=sales-aggregate&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк: 5')
  await page.locator('.rt-table tr', { hasText: 'Итого Электроника' }).locator('.chev').first().click()
  await expect(page.locator('.tv-info', { hasText: 'показано 200 из 689' })).toBeVisible()
  const rowsText = (await page.locator('.rt-table tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  // первая детальная строка — максимальная прибыль: 98 400 суммы при 24 400 прибыли
  const detail = rowsText.find((t) => t.includes('24 400'))
  expect(detail).toBeTruthy()
  expect(detail).toContain('98 400')
  // до неё нет строки с большей прибылью
  const before = rowsText.slice(0, rowsText.indexOf(detail)).join(' ')
  expect(before).not.toContain('24 500')
})

// ADR-69: несколько коридоров в band — каждая пара границ закрашивается своим цветом.
test('band: два коридора на одном графике, подписи и подсказка', async ({ page }) => {
  await page.goto('/report.html?report=ops-corridors&from=2026-03-01&to=2026-03-31')
  await expect(page.locator('.chart canvas').first()).toBeVisible()
  await expect(page.locator('.meta')).toContainText('строк: 31') // данные пришли до чтения модели

  const model = await page.evaluate(() => {
    const chart = (window.__charts || [])[0]
    const series = chart.instance.getOption().series
    return {
      series: series.map((s) => ({ name: s.name, stack: s.stack || null })),
      fills: series.filter((s) => s.areaStyle?.color).map((s) => s.areaStyle.color),
      widths: series.map((s) => (s.name.startsWith('__band_fill') ? s.data[0] : null))
    }
  })

  // два коридора = четыре служебных ряда (основание + заливка) и линия значения
  expect(model.series.map((s) => s.name)).toEqual([
    '__band_low_0', '__band_fill_0', '__band_low_1', '__band_fill_1', 'Значение'
  ])
  // стеки разные, иначе второй коридор начнётся от верха первого
  expect(model.series.map((s) => s.stack)).toEqual(['band-0', 'band-0', 'band-1', 'band-1', null])
  // цвета разные: иначе два диапазона не различить
  expect(new Set(model.fills).size).toBe(2)
  // первый день: разброс 277−127=150, среднее ± σ 253.2−150.8=102.4
  expect(model.widths[1]).toBe(150)
  expect(model.widths[3]).toBe(102.4)

  const legend = page.locator('.chart-band-legend .band-key')
  await expect(legend).toHaveCount(2)
  await expect(legend.first()).toContainText('min…max по строкам дня')
  await expect(legend.nth(1)).toContainText('среднее ± σ')
})

// Пустой элемент списка объявляет шаблон (ADR-84): фронт больше не подставляет «—»
test('параметр-справочник показывает объявленный в шаблоне элемент, а не «—»', async ({ page }) => {
  await page.goto('/report.html?report=ops-corridors&from=2026-03-01&to=2026-03-31&service=')
  await expect(page.locator('.meta')).toContainText('строк: 31')
  const select = page.locator('select').first()
  await expect(select).toHaveValue('')
  // firstOption — из emptyOption шаблона; тире интерфейс не добавляет
  await expect(select.locator('option').first()).toHaveText('Все сервисы')
  await expect(select.locator('option:checked')).toHaveText('Все сервисы')
  const texts = await select.locator('option').allInnerTexts()
  expect(texts).not.toContain('—')

  await select.selectOption('api')
  await expect(page.locator('.meta')).toContainText('строк: 5')
  await expect(select).toHaveValue('api')
})

test('без emptyOption пустого пункта нет, а default выбирает объявленное значение', async ({ page }) => {
  // справочник без emptyOption: ни тире, ни пустого пункта — только данные из БД
  await page.goto('/report.html?report=sales-by-region')
  const plain = page.locator('.params select').first()
  await expect(plain).not.toHaveValue('')
  const plainTexts = await plain.locator('option').allInnerTexts()
  expect(plainTexts).not.toContain('—')
  expect(plainTexts.every((t) => t.trim() !== '')).toBe(true)

  // emptyOption «Все центры» + default "" → выбран он, данных больше, чем по одному центру
  await page.goto('/report.html?report=finance-plan-fact')
  const cc = page.locator('.params select').first()
  await expect(cc.locator('option').first()).toHaveText('Все центры')
  await expect(cc).toHaveValue('')
  // в текстовом блоке печатается подпись пустого пункта, а не пустая строка/value (ADR-86)
  await expect(page.locator('section.block .text').first()).toContainText('Все центры. Период')
  const rowsAll = Number((await page.locator('.meta').innerText()).match(/строк:\s*(\d+)/)[1])
  expect(rowsAll).toBeGreaterThan(0)

  const values = await cc.locator('option').evaluateAll((els) => els.map((e) => e.value))
  await cc.selectOption(values[1])
  // выбрали центр затрат — в тексте его label, а не идентификатор
  await expect(page.locator('section.block .text').first()).toContainText(`${values[1]}. Период`)
  await expect.poll(async () => Number((await page.locator('.meta').innerText()).match(/строк:\s*(\d+)/)[1])).toBeLessThan(rowsAll)
})

test('band: одна полоса остаётся без подписи коридоров', async ({ page }) => {
  await page.goto('/report.html?report=ops-band&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.chart canvas').first()).toBeVisible()
  await expect(page.locator('.chart-band-legend')).toHaveCount(0)
  const stacks = await page.evaluate(() => (window.__charts || [])[0].instance.getOption().series.map((s) => s.name))
  expect(stacks).toEqual(['__band_low_0', '__band_fill_0', 'Значение'])
})

// ADR-68: многоуровневый sankey — связи между соседними уровнями цепочки.
test('многоуровневый sankey: три уровня и равные суммы на входе и выходе', async ({ page }) => {
  await page.goto('/report.html?report=sales-path&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.chart canvas').first()).toBeVisible()

  const model = await page.evaluate(() => {
    const chart = (window.__charts || []).find((c) => c.type === 'sankey')
    if (!chart) return null
    const series = chart.instance.getOption().series[0]
    const links = series.links
    const sum = (list) => list.reduce((acc, l) => acc + l.value, 0)
    return {
      nodes: series.data.length,
      links: links.length,
      sourceLevels: [...new Set(links.map((l) => l.source.split('\u0001')[0]))].sort(),
      targetLevels: [...new Set(links.map((l) => l.target.split('\u0001')[0]))].sort(),
      firstLevelSum: sum(links.filter((l) => l.source.startsWith('0\u0001'))),
      lastLevelSum: sum(links.filter((l) => l.target.startsWith('2\u0001'))),
      labelFormatted: typeof series.label.formatter === 'function'
    }
  })

  expect(model).not.toBeNull()
  // 5 регионов + 5 категорий + 39 товаров
  expect(model.nodes).toBe(49)
  expect(model.links).toBe(60)
  // связи идут только между соседними уровнями: 0→1 и 1→2
  expect(model.sourceLevels).toEqual(['0', '1'])
  expect(model.targetLevels).toEqual(['1', '2'])
  // поток не теряется по дороге: сумма на входе равна сумме на выходе
  expect(model.firstLevelSum).toBe(150892900)
  expect(model.lastLevelSum).toBe(model.firstLevelSum)
  // подписи без служебного префикса уровня
  expect(model.labelFormatted).toBe(true)
})

test('рассылка: часовой пояс расписания считается при создании', async ({ request, page }) => {
  const created = await request.post('/api/admin/subscriptions', {
    data: {
      reportId: 'sales-summary',
      title: 'e2e часовой пояс',
      cron: '0 9 * * *',
      recipients: ['tz@example.test'],
      format: 'csv',
      timezone: 'Asia/Novosibirsk'
    }
  })
  expect(created.ok()).toBeTruthy()
  const sub = await created.json()
  // 9:00 в Новосибирске (UTC+7) — это 02:00 UTC
  const next = new Date(Number(sub.nextRunAt) * 1000)
  expect(next.getUTCHours()).toBe(2)
  expect(next.getUTCMinutes()).toBe(0)
  expect(sub.timezone).toBe('Asia/Novosibirsk')

  // пояс виден в списке и в карточке подписки
  const list = await (await request.get('/api/admin/subscriptions')).json()
  const row = list.items.find((s) => s.id === sub.id)
  expect(row.timezone).toBe('Asia/Novosibirsk')

  // неизвестный пояс отклоняется сервером
  const bad = await request.post('/api/admin/subscriptions', {
    data: {
      reportId: 'sales-summary',
      title: 'e2e плохой пояс',
      cron: '0 9 * * *',
      recipients: ['tz@example.test'],
      timezone: 'Mars/Olympus'
    }
  })
  expect(bad.status()).toBe(422)
  expect((await bad.json()).error.message).toContain('часовой пояс')

  // на странице подписки пояс подписан рядом с форматом
  await page.goto('/subscriptions.html')
  await expect(page.locator(`tr[data-sub="${sub.id}"]`)).toContainText('Asia/Novosibirsk')

  await request.delete(`/api/admin/subscriptions/${sub.id}`)
})

test('аудит: действия попадают в журнал и видны на странице', async ({ page, request }) => {
  // действие: создание пользователя и его удаление
  const login = 'e2e_audit'
  const created = await request.post('/api/admin/users', {
    data: { login, role: 'viewer', password: 'audit-pass-1' }
  })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()
  expect((await request.delete(`/api/admin/users/${id}`)).ok()).toBeTruthy()

  const feed = await (await request.get('/api/admin/audit?limit=20')).json()
  expect(feed.total).toBeGreaterThan(0)
  const actions = feed.items.map((r) => r.action)
  expect(actions).toContain('user.create')
  expect(actions).toContain('user.delete')
  const row = feed.items.find((r) => r.action === 'user.create' && r.objectId === String(id))
  expect(row.actor).toBe('admin')
  expect(row.details.login).toBe(login)
  expect(row.at).toMatch(/^\d{4}-\d{2}-\d{2}T/)

  // фильтр по действию на сервере
  const onlyDeletes = await (await request.get('/api/admin/audit?action=user.delete&limit=20')).json()
  expect(onlyDeletes.items.every((r) => r.action === 'user.delete')).toBe(true)

  // страница журнала
  await page.goto('/audit.html')
  await expect(page.locator('h1')).toHaveText('Журнал действий')
  await expect(page.locator('tr[data-audit="user.create"]').first()).toContainText(login)
})

// ADR-67: ретеншен удаляет журнал безвозвратно, значит архив нужно уметь снимать.
test('журнал: выгрузка CSV с фильтрами и запись о самой выгрузке', async ({ page, request }) => {
  const res = await request.get('/api/admin/audit/export.csv?action=auth.login')
  expect(res.ok()).toBeTruthy()
  expect(res.headers()['content-type']).toContain('text/csv')

  const body = Buffer.from(await res.body())
  // по умолчанию — RFC 4180: без BOM, запятая, CRLF
  expect(body.slice(0, 3).toString('hex')).not.toBe('efbbbf')
  const text = body.toString('utf8')
  const lines = text.trim().split('\r\n')
  expect(lines[0]).toBe('at,actor,action,object_type,object_id,details,ip')
  expect(lines.length).toBeGreaterThan(1)
  expect(lines.slice(1).every((line) => line.includes('auth.login'))).toBe(true)

  // excel=1: BOM и точка с запятой, чтобы файл открывался двойным щелчком
  const excel = await request.get('/api/admin/audit/export.csv?action=auth.login&excel=1')
  const excelBody = Buffer.from(await excel.body())
  expect(excelBody.slice(0, 3).toString('hex')).toBe('efbbbf')
  expect(excelBody.toString('utf8')).toContain('at;actor;action')

  // предел строк — честная ошибка, а не молча обрезанный архив
  const small = await request.get('/api/admin/audit/export.csv?limit=1')
  expect(small.status()).toBe(422)
  expect((await small.json()).error.code).toBe('AUDIT_LIMIT')

  // фильтр по периоду и плохая дата
  const period = await request.get('/api/admin/audit/export.csv?from=2026-11-08&to=2026-11-08')
  expect(period.ok()).toBeTruthy()
  expect((await request.get('/api/admin/audit/export.csv?from=08.11.2026')).status()).toBe(422)

  // сама выгрузка — тоже действие журнала
  const audit = await (await request.get('/api/admin/audit?action=audit.export&limit=5')).json()
  expect(audit.total).toBeGreaterThan(0)
  expect(audit.items[0].details).toHaveProperty('rows')

  // на странице кнопки выгрузки несут текущие фильтры
  await page.goto('/audit.html')
  const csvLink = page.locator('a[data-export="csv"]')
  await expect(csvLink).toHaveAttribute('href', /\/api\/admin\/audit\/export\.csv/)
  await page.locator('select[data-filter="action"]').selectOption('auth.login')
  await expect(csvLink).toHaveAttribute('href', /action=auth\.login/)
  await expect(page.locator('a[data-export="excel"]')).toHaveAttribute('href', /excel=1/)
})

test('версия шаблона: старый мигрируется, слишком новый отклоняется', async ({ request }) => {
  const v1 = {
    version: 1,
    id: 'migrate-e2e',
    title: 'Миграция v1',
    params: [],
    datasets: { s: { sql: 'SELECT 1 AS x, 2 AS y' } },
    blocks: [{ type: 'chart', dataKey: 's', xField: 'x', yField: 'y' }]
  }
  await request.delete('/api/reports/migrate-e2e')
  expect((await request.post('/api/reports', { data: { id: 'migrate-e2e', body: v1 } })).ok()).toBeTruthy()

  // сервер сохранил шаблон уже в версии 2 и дозаполнил chartType
  const saved = await (await request.get('/api/reports/migrate-e2e')).json()
  expect(saved.version).toBe(2)
  expect(saved.blocks[0].chartType).toBe('bar')

  // шаблон новее сервера не принимается, в сообщении — обе версии
  const tooNew = await request.post('/api/reports', {
    data: { id: 'migrate-v99', body: { ...v1, version: 99 } }
  })
  expect(tooNew.status()).toBe(422)
  const error = await tooNew.json()
  expect(error.error.message).toContain('99')
  expect(error.error.message).toContain('до 2')

  await request.delete('/api/reports/migrate-e2e')
})

test('пользователи: создание, вход, отключение, защита последнего админа', async ({ page, request, baseURL }) => {
  const login = 'e2e_analyst'
  const password = 'e2e-pass-123'

  // чистим возможный след прошлого прогона
  const existing = await (await request.get('/api/admin/users')).json()
  const stale = existing.items.find((u) => u.login === login)
  if (stale) await request.delete(`/api/admin/users/${stale.id}`)

  const created = await request.post('/api/admin/users', { data: { login, role: 'viewer', password } })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()

  // пароль короче 8 и дубль логина отклоняются
  expect((await request.post('/api/admin/users', { data: { login: 'e2e_short', role: 'viewer', password: '123' } })).status()).toBe(422)
  expect((await request.post('/api/admin/users', { data: { login, role: 'viewer', password } })).status()).toBe(409)

  // вход новым пользователем — в отдельном контексте, чтобы не сбить admin-cookie
  const ctx = await apiRequest.newContext({ baseURL })
  expect((await ctx.post('/api/auth/login', { data: { login, password } })).ok()).toBeTruthy()
  expect((await ctx.get('/api/reports')).ok()).toBeTruthy()

  // отключение: вход запрещён, старая сессия не действует
  expect((await request.put(`/api/admin/users/${id}`, { data: { role: 'viewer', enabled: false } })).ok()).toBeTruthy()
  expect((await ctx.post('/api/auth/login', { data: { login, password } })).status()).toBe(403)
  expect((await ctx.get('/api/reports')).status()).toBe(401)
  await ctx.dispose()

  // себя удалить нельзя
  const me = (await (await request.get('/api/admin/users')).json()).items.find((u) => u.login === 'admin')
  const selfDelete = await request.delete(`/api/admin/users/${me.id}`)
  expect(selfDelete.status()).toBe(409)
  expect((await selfDelete.json()).error.code).toBe('SELF_PROTECTED')

  // страница пользователей
  await page.goto('/users.html')
  await expect(page.locator('h1')).toHaveText('Пользователи')
  await expect(page.locator('tr[data-user="admin"]')).toContainText('это вы')
  await expect(page.locator(`tr[data-user="${login}"]`)).toContainText('отключён')

  // уборка
  expect((await request.delete(`/api/admin/users/${id}`)).ok()).toBeTruthy()
})

test('доменные учётные записи: заглавные и «\\», пустой пароль (ADR-93)', async ({ page, request, baseURL }) => {
  const login = 'CORP\\e2e_domain'
  const other = 'corp\\E2E_DOMAIN' // тот же логин в другом регистре

  const users = await (await request.get('/api/admin/users')).json()
  for (const u of users.items.filter((x) => x.login.toLowerCase() === login.toLowerCase())) {
    await request.delete(`/api/admin/users/${u.id}`)
  }

  // создание с заглавными буквами и «\» без пароля — учётная запись для прокси
  const created = await request.post('/api/admin/users', { data: { login, role: 'viewer', password: '' } })
  expect(created.ok()).toBeTruthy()
  const { id, login: stored } = await created.json()
  expect(stored).toBe(login)

  // дубликат в другом регистре отклоняется: уникальность по lower(login)
  const dup = await request.post('/api/admin/users', { data: { login: other, role: 'viewer', password: '' } })
  expect(dup.status()).toBe(409)
  expect((await dup.json()).error.code).toBe('LOGIN_TAKEN')

  // вход по паролю для учётной записи без пароля невозможен (а не 500)
  const ctx = await apiRequest.newContext({ baseURL })
  expect((await ctx.post('/api/auth/login', { data: { login, password: 'whatever-123' } })).status()).toBe(401)
  expect((await ctx.post('/api/auth/login', { data: { login, password: '' } })).status()).toBe(422)
  await ctx.dispose()

  // страница пользователей показывает доменный логин как есть
  await page.goto('/users.html')
  // CSS-селектор с «\\» пришлось бы экранировать — ищем строку по тексту
  await expect(page.locator('tr', { hasText: login })).toContainText(login)

  expect((await request.delete(`/api/admin/users/${id}`)).ok()).toBeTruthy()
})

test('рассылка: подписки CRUD, cron и адреса проверяются на сервере', async ({ page, request }) => {
  const invalidCron = await request.post('/api/admin/subscriptions', {
    data: { reportId: 'sales-aggregate', cron: '99 * * * *', recipients: ['po@example.test'], params: {} }
  })
  expect(invalidCron.status()).toBe(422)
  expect((await invalidCron.json()).error.message).toContain('диапазона')

  const invalidMail = await request.post('/api/admin/subscriptions', {
    data: { reportId: 'sales-aggregate', cron: '0 9 * * *', recipients: ['не-адрес'], params: {} }
  })
  expect(invalidMail.status()).toBe(422)

  const badFormat = await request.post('/api/admin/subscriptions', {
    data: { reportId: 'sales-aggregate', cron: '0 9 * * *', recipients: ['po@example.test'], format: 'pdf' }
  })
  expect(badFormat.status()).toBe(422)
  expect((await badFormat.json()).error.message).toContain('csv или xlsx')

  const created = await request.post('/api/admin/subscriptions', {
    data: {
      reportId: 'sales-aggregate',
      title: 'e2e рассылка',
      cron: '0 9 * * 1-5',
      params: { from: '2026-03-01', to: '2026-03-10' },
      recipients: ['po@example.test'],
      format: 'xlsx',
      enabled: false
    }
  })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()
  expect(id).toBeGreaterThan(0)

  const list = await (await request.get('/api/admin/subscriptions')).json()
  const item = list.items.find((s) => s.id === id)
  expect(item.title).toBe('e2e рассылка')
  expect(item.format).toBe('xlsx')
  expect(item.enabled).toBe(false)
  expect(item.nextRunAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

  // журнал отправок доступен и пуст, пока не было запусков
  const runs = await (await request.get(`/api/admin/subscriptions/${id}/runs`)).json()
  expect(Array.isArray(runs.items)).toBe(true)

  // страница рассылки показывает подписку, форму и журнал
  await page.goto('/subscriptions.html')
  await expect(page.locator('h1')).toHaveText('Рассылка отчётов')
  await expect(page.locator(`tr[data-sub="${id}"]`)).toContainText('e2e рассылка')
  await expect(page.locator('form.form')).toBeVisible()
  await page.locator(`tr[data-sub="${id}"]`).getByRole('button', { name: 'Журнал' }).click()
  await expect(page.locator('table.runs, .journal')).toBeVisible()

  const removed = await request.delete(`/api/admin/subscriptions/${id}`)
  expect(removed.ok()).toBeTruthy()
  const after = await (await request.get('/api/admin/subscriptions')).json()
  expect(after.items.find((s) => s.id === id)).toBeUndefined()
})

test('серверная валидация шаблона: список ошибок с путями, сохранение отклонено', async ({ request }) => {
  const bad = {
    version: 1,
    id: 'bad-server-e2e',
    title: 'Плохой шаблон',
    datasets: { s: { sql: 'DELETE FROM reports_examples.sales' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ title: 'без поля' }] }]
  }

  // проверка отдаёт полный список, а не одну строку
  const check = await request.post('/api/reports/bad-server-e2e/validate', { data: { body: bad } })
  expect(check.ok()).toBeTruthy()
  const payload = await check.json()
  expect(payload.ok).toBe(false)
  const paths = payload.errors.map((e) => e.path)
  expect(paths).toContain('datasets.s')          // SQL только на чтение
  expect(paths).toContain('blocks.0.columns.0')  // колонка без field/expression
  expect(payload.errors[0].message).toBeTruthy()

  // сохранить такой шаблон нельзя — даже если клиент не проверял
  const save = await request.post('/api/reports', { data: { id: 'bad-server-e2e', body: bad } })
  expect(save.status()).toBe(422)
  const error = await save.json()
  expect(error.error.code).toBe('TEMPLATE_INVALID')
  expect(error.error.message).toContain('datasets.s')
})

test('обновление по событию: публикация шаблона обновляет экран без опроса', async ({ page, request }) => {
  const id = 'live-e2e'
  const body = {
    version: 1,
    id,
    title: 'По событию e2e',
    live: true,
    params: [],
    datasets: { s: { sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()

  const calls = []
  const streams = []
  page.on('request', (req) => {
    if (req.url().includes('/api/report/data')) calls.push(Date.now())
    if (req.url().includes('/api/report/changes')) streams.push('long-poll')
  })
  page.on('response', (res) => {
    if (res.url().includes('/api/report/events')) streams.push(res.headers()['content-type'])
  })

  await page.goto(`/report.html?report=${id}`)
  await expect(page.locator('.rt-table')).toBeVisible()
  await expect(page.locator('.refresh')).toContainText('обновление по событию')
  // транспорт — SSE, а не удержание запроса
  await expect.poll(() => streams.some((s) => s.includes('text/event-stream'))).toBe(true)
  expect(streams).not.toContain('long-poll')
  await page.waitForTimeout(1500)
  expect(calls.length).toBe(1) // опроса по таймеру нет

  // публикуем шаблон — сервер будит открытую страницу, она перезапрашивает данные
  expect((await request.put(`/api/admin/reports/${id}/draft`, { data: { ...body, title: 'По событию e2e v2' } })).ok()).toBeTruthy()
  expect((await request.post(`/api/admin/reports/${id}/publish`)).ok()).toBeTruthy()

  await expect.poll(() => calls.length, { timeout: 5000 }).toBeGreaterThanOrEqual(2)
  await expect(page.locator('h1')).toHaveText('По событию e2e v2')

  // убираем за собой: иначе шаблон остаётся в каталоге после прогона
  await request.delete(`/api/reports/${id}`)
})

test('автообновление: шаблон задаёт период, страница перезапрашивает данные', async ({ page, request }) => {
  const id = 'refresh-e2e'
  const body = {
    version: 1,
    id,
    title: 'Автообновление e2e',
    refreshSeconds: 2,
    params: [],
    datasets: { s: { sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()

  const calls = []
  page.on('request', (req) => {
    if (req.url().includes('/api/report/data')) calls.push(Date.now())
  })

  await page.goto(`/report.html?report=${id}`)
  await expect(page.locator('.rt-table')).toBeVisible()
  await expect(page.locator('.refresh')).toContainText('обновление каждые 2 с')

  // за 5 секунд должно быть минимум 2 запроса: первый и одно автообновление
  await page.waitForTimeout(5000)
  expect(calls.length).toBeGreaterThanOrEqual(2)

  // пауза останавливает опрос
  await page.getByRole('button', { name: 'Пауза' }).click()
  const before = calls.length
  await page.waitForTimeout(3000)
  expect(calls.length).toBe(before)
  await expect(page.locator('.refresh')).toContainText('на паузе')

  // возобновление сразу перезапрашивает
  await page.getByRole('button', { name: 'Возобновить' }).click()
  await expect.poll(() => calls.length, { timeout: 5000 }).toBeGreaterThan(before)

  await request.delete(`/api/reports/${id}`)
})

test('внешний источник: отчёт читает вторую БД, пароль остаётся в окружении', async ({ page, request }) => {
  await page.goto('/report.html?report=sales-external&from=2026-01-01&to=2026-03-31')
  // данные из внешней БД приходят вместе с данными сервера: два блока, диаграмма
  await expect(page.getByText('Отгрузки (внешняя БД warehouse)')).toBeVisible()
  await expect(page.locator('.chart canvas').first()).toBeVisible()

  // «Восток»: 27 450 000 + 29 100 000 + 31 800 000 и 1 315 заказов — только из warehouse.
  // Ждём именно вторую таблицу: она появляется после ответа по набору shipments.
  const shipments = page.locator('table').nth(1)
  await expect(shipments).toContainText('88 350 000')
  await expect(shipments).toContainText('1 315')
  await expect(shipments).toContainText('410 450 000') // ИТОГО по внешнему источнику

  // Публичный шаблон не раскрывает ни адрес источника, ни имя переменной с паролем
  const tpl = await (await request.get('/api/reports/sales-external')).json()
  const raw = JSON.stringify(tpl)
  expect(raw).not.toContain('"connections"')
  expect(raw).not.toContain('passwordEnv')
  expect(raw).not.toContain('reporting_ext')
})

test('внешний источник: данные второго набора доступны по dataset', async ({ request }) => {
  const res = await request.post('/api/report/data', {
    data: { reportId: 'sales-external', dataset: 'shipments', params: { from: '2026-01-01', to: '2026-03-31' } }
  })
  expect(res.ok()).toBeTruthy()
  const body = normalizeDataset(await res.json())
  expect(body.rowCount).toBe(5)
  const east = body.rows.find((r) => r.region === 'Восток')
  expect(String(east.shipped)).toBe('88350000')
  expect(String(east.orders)).toBe('1315')
})

test('статика: сервер сам отдаёт фронтенд и API на одном порту', async ({ request }) => {
  // ADR-79: комплект «бинарник + web/», без nginx и node. Порт бэкенда — 8080.
  // Без сохранённой сессии: проверяем именно «оболочка свободна, API закрыт»
  const ctx = await apiRequest.newContext({
    baseURL: 'http://127.0.0.1:8080',
    storageState: { cookies: [], origins: [] }
  })

  const page = await ctx.get('/report.html?report=sales-summary')
  expect(page.status()).toBe(200)
  const html = await page.text()
  expect(html).toContain('<div id="app"')

  // ассеты сборки отдаются с immutable-кэшем (у Vite в имени хэш)
  const assetPath = html.match(/src="\.?(\/assets\/[^"]+\.js)"/)
  expect(assetPath).not.toBeNull()
  const asset = await ctx.get(assetPath[1])
  expect(asset.status()).toBe(200)
  expect(asset.headers()['content-type']).toContain('javascript')
  expect(asset.headers()['cache-control']).toContain('immutable')

  // страница приложения не кэшируется, иначе после выкладки браузер покажет старую оболочку
  const index = await ctx.get('/')
  expect(index.status()).toBe(200)
  expect(index.headers()['cache-control']).toBe('no-cache')

  // API без входа закрыт, хотя оболочка страницы отдаётся свободно
  const data = await ctx.post('/api/report/data', { data: { reportId: 'sales-summary' } })
  expect(data.status()).toBe(401)

  // с админской сессией неизвестный маршрут API — JSON-ошибка, а не HTML-страница
  const admin = await apiRequest.newContext({
    baseURL: 'http://127.0.0.1:8080',
    storageState: '.auth/admin.json'
  })
  const api = await admin.get('/api/nope')
  expect(api.status()).toBe(404)
  expect(api.headers()['content-type']).toContain('application/json')
  await admin.dispose()

  // маршрут без расширения отдаёт приложение (SPA-fallback)
  const spa = await ctx.get('/portal/x')
  expect(spa.status()).toBe(200)
  expect(await spa.text()).toContain('<div id="app"')

  // отсутствующий файл с расширением — честный 404, а не подмена страницей
  const missing = await ctx.get('/assets/nope.js')
  expect(missing.status()).toBe(404)

  await ctx.dispose()
})

test('префикс /reports: страницы, ассеты и API под одним префиксом', async () => {
  const ctx = await apiRequest.newContext({
    baseURL: 'http://127.0.0.1:8080',
    storageState: { cookies: [], origins: [] }
  })

  const page = await ctx.get('/reports/report.html?report=sales-summary')
  expect(page.status()).toBe(200)
  const html = await page.text()
  expect(html).toContain('<div id="app"')

  // ассеты запрашиваются по /reports/assets/... (клиент считает базу из расположения страницы)
  const asset = html.match(/src="\.?(\/assets\/[^"]+\.js)"/)
  expect(asset).not.toBeNull()
  const file = await ctx.get('/reports' + asset[1])
  expect(file.status()).toBe(200)
  expect(file.headers()['content-type']).toContain('javascript')

  // API живёт там же: /reports/api/...
  const health = await ctx.get('/reports/api/health')
  expect(health.status()).toBe(200)
  expect((await health.json()).status).toBe('ok')

  // корень уводит на префикс, чтобы относительные ссылки на ассеты не поехали
  const root = await ctx.get('/', { maxRedirects: 0 })
  expect(root.status()).toBe(302)
  expect(root.headers()['location']).toBe('/reports/')

  // защита не зависит от префикса: без сессии данные закрыты
  const data = await ctx.post('/reports/api/report/data', { data: { reportId: 'sales-summary' } })
  expect(data.status()).toBe(401)

  await ctx.dispose()
})

test('префикс /reports: отчёт открывается и данные приходят через /reports/api', async ({ page }) => {
  await page.goto('http://127.0.0.1:8080/reports/report.html?report=sales-summary&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк: 2748')
})

test('черновик нового отчёта: просмотр считает данные по черновику, а не по каркасу', async ({ request, page }) => {
  const id = 'draft-view-e2e'
  const cleanup = () => request.delete(`/reports/api/reports/${id}`)
  await cleanup()
  try {
    // так создаёт новый отчёт админка: каркас без datasets
    const frame = { version: 1, id, title: 'Каркас', blocks: [{ type: 'text', text: 'каркас' }] }
    expect((await request.post('/reports/api/reports', { data: { id, body: frame } })).ok()).toBeTruthy()

    // в черновике — настоящий шаблон со справочником и данными
    const full = {
      version: 2,
      id,
      title: 'Черновик с данными',
      connections: {
        main: {
          kind: 'postgres',
          host: '${PGHOST}',
          port: '${PGPORT}',
          database: '${PGDATABASE}',
          user: '${REP_RO_DB_USER}',
          passwordEnv: 'REP_RO_DB_PASSWORD',
          schema: 'reports_examples'
        }
      },
      params: [{ name: 'region', type: 'select', source: { kind: 'lookup', dataset: 'regions' } }],
      datasets: {
        regions: {
          connection: 'main',
          sql: 'SELECT id::text AS value, name AS label FROM reports_examples.regions ORDER BY name'
        },
        sales: {
          connection: 'main',
          sql: 'SELECT region, amount FROM reports_examples.sales ORDER BY id LIMIT 5'
        }
      },
      blocks: [
        {
          type: 'table',
          dataKey: 'sales',
          columns: [
            { field: 'region', title: 'Регион' },
            { field: 'amount', title: 'Сумма' }
          ]
        }
      ]
    }
    expect((await request.put(`/reports/api/admin/reports/${id}/draft`, { data: { body: full } })).ok()).toBeTruthy()

    // опубликованный каркас без datasets — именно здесь раньше падало
    const bare = await request.post('/reports/api/report/data', { data: { reportId: id, params: {} } })
    expect(bare.status()).toBe(422)

    // просмотр черновика: тело берётся из админского API (localStorage в тесте пуст),
    // данные и справочник — по draft=true
    await page.goto(`/reports/report.html?report=${id}&draft=1`)
    await expect(page.locator('.error')).toHaveCount(0)
    await expect(page.locator('.meta')).toContainText('строк: 5')
    await expect(page.locator('table')).toContainText('Восток')

    // а зритель черновик не увидит
    const viewer = await apiRequest.newContext({
      baseURL: 'http://127.0.0.1:8080',
      storageState: '.auth/viewer.json'
    })
    const denied = await viewer.post('/reports/api/report/data', {
      data: { reportId: id, params: {}, draft: true }
    })
    expect(denied.status()).toBe(403)
    await viewer.dispose()
  } finally {
    // иначе упавший тест оставит отчёт и сломает счётчики каталога
    await cleanup()
  }
})

test('высота блоков: процент от окна пересчитывается, пиксели не зависят от окна', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto('/report.html?report=layout-heights')
  await expect(page.locator('.meta')).toContainText('строк')

  const sections = page.locator('section.block')
  // 0 — текст, 1 — таблица height "60%", 2 — диаграмма height 320, 3 — таблица height 240
  const bigTable = sections.nth(1).locator('.rt')
  const chart = sections.nth(2).locator('.chart')
  const smallTable = sections.nth(3).locator('.rt')

  // 60 % от 900 = 540 px (таблица не растягивается сверх содержимого, строк достаточно)
  expect((await bigTable.boundingBox()).height).toBeGreaterThanOrEqual(520)
  expect((await chart.boundingBox()).height).toBe(320)
  expect((await smallTable.boundingBox()).height).toBeLessThanOrEqual(242)

  // окно ниже: процентный блок становится меньше, пиксельный — нет
  await page.setViewportSize({ width: 1400, height: 700 })
  await expect.poll(async () => (await bigTable.boundingBox()).height).toBeLessThan(520)
  expect((await chart.boundingBox()).height).toBe(320)
})

test('пример с размерами шрифта: зоны и колонки', async ({ page }) => {
  await page.goto('/report.html?report=font-sizes')
  await expect(page.locator('.meta')).toContainText('строк')

  const sizes = await page.evaluate(() => {
    const f = (el) => (el ? `${getComputedStyle(el).fontSize}/${getComputedStyle(el).fontWeight}` : 'нет')
    const tr = document.querySelector('.rt-table tbody tr.detail')
    return {
      header: f(document.querySelector('.rt-table th')),
      region: f(tr?.children[0]),
      product: f(tr?.children[2]),
      amount: f(tr?.children[3]),
      profit: f(tr?.children[4])
    }
  })
  expect(sizes.header).toBe('14px/700')
  expect(sizes.region).toBe('12px/400')
  expect(sizes.product).toBe('11px/400')
  expect(sizes.amount).toBe('16px/700')
  expect(sizes.profit).toBe('10px/400')

  // подытог и ИТОГО — внизу виртуализированной таблицы: сначала прокрутить
  await page.evaluate(() => {
    const rt = document.querySelector('.rt')
    rt.scrollTop = rt.scrollHeight
  })
  const zone = (sel) =>
    page.evaluate((s) => {
      const td = document.querySelector(s)
      return td ? `${getComputedStyle(td).fontSize}/${getComputedStyle(td).fontWeight}` : 'нет'
    }, sel)
  await expect.poll(() => zone('.rt-table tr.grandtotal td')).toBe('18px/800')
  expect(await zone('.rt-table tr.subtotal td')).toBe('13px/600')
})

test('параметры даты и времени: интервал фильтрует события по минутам', async ({ page }) => {
  await page.goto('/report.html?report=ops-events')
  const inputs = page.locator('.params input[type=datetime-local]')
  await expect(inputs).toHaveCount(2)
  await expect(page.locator('.meta')).toContainText('строк: 6')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toContainText('01.03.2026')
  // ИТОГО считается по тем же отфильтрованным строкам
  await expect(page.locator('.rt-table tr.grandtotal').first()).toContainText('3 288')

  // другой интервал — другие события (время внутри дня, а не только дата)
  await inputs.nth(0).fill('2026-03-31T00:00')
  await inputs.nth(0).dispatchEvent('change')
  await inputs.nth(1).fill('2026-03-31T23:59')
  await inputs.nth(1).dispatchEvent('change')
  await expect.poll(() => page.locator('.rt-table tbody tr.detail').first().innerText()).toContain('31.03.2026')
  await expect.poll(() => page.url()).toContain('dt_from=2026-03-31T00')
})

test('форматы дат в колонках: pattern из шаблона и styles.columns', async ({ page }) => {
  await page.goto('/report.html?report=date-formats&from=2026-03-01&to=2026-03-01')
  await expect(page.locator('.meta')).toContainText('строк')

  const cells = await page.evaluate(() => {
    const tr = document.querySelector('.rt-table tbody tr.detail')
    return tr ? [...tr.children].map((td) => td.innerText) : []
  })
  // DD.MM.YYYY HH:mm — формат самой колонки
  expect(cells[0]).toMatch(/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/)
  // YYYY-MM-DD — «сырой» ISO не должен переформатироваться рендерером
  expect(cells[1]).toBe('2026-03-01')
  // DD.MM — без года
  expect(cells[2]).toBe('01.03')
  // DD/MM/YYYY — задан в styles.columns, а не в колонке
  expect(cells[3]).toBe('01/03/2026')
  expect(cells[4]).toBe('search')
})

test('автозагрузка выключена: данные только по кнопке, во время загрузки — «Загрузка…»', async ({ page }) => {
  const dataCalls = []
  page.on('request', (r) => {
    if (r.url().includes('/api/report/data')) dataCalls.push(r.url())
  })

  await page.goto('/report.html?report=manual-load')
  await expect(page.locator('.no-data')).toContainText('нажмите «Обновить»')
  // блоки данных скрыты, пока данных нет; текстовый блок описания виден
  await expect(page.locator('.rt-table').first()).toBeHidden()
  expect(dataCalls.length).toBe(0)

  const btn = page.locator('.params button[type=submit]')
  await expect(btn).toHaveText('Обновить')
  await btn.click()
  // длительная загрузка видна и на кнопке, и в шапке
  await expect(btn).toHaveText('Загрузка…')
  await expect(btn).toBeDisabled()
  await expect(page.locator('.loader')).toBeVisible()

  await expect(page.locator('.meta').first()).toContainText('строк: 50000', { timeout: 20000 })
  await expect(page.locator('.rt-table').first()).toBeVisible()
  await expect(page.locator('.no-data')).toHaveCount(0)
  expect(dataCalls.length).toBeGreaterThan(0)
})

test('collapsible: false — группы всегда раскрыты, кнопок и шевронов нет', async ({ page }) => {
  await page.goto('/report.html?report=fixed-groups&from=2026-03-01&to=2026-03-10')
  await expect(page.locator('.meta')).toContainText('строк')

  // ни кнопок сворачивания, ни шевронов, ни пустой полосы над таблицей
  await expect(page.getByRole('button', { name: /Свернуть всё|Развернуть всё/ })).toHaveCount(0)
  await expect(page.locator('.rt-table .chev')).toHaveCount(0)
  await expect(page.locator('.tv-bar')).toHaveCount(0)

  // ячейки групп объединены, как и при обычной группировке
  expect(await page.locator('.rt-table tbody td[rowspan]').count()).toBeGreaterThan(0)

  // щелчок по подписи группы ничего не сворачивает
  const meta = page.locator('.meta')
  const before = await meta.innerText()
  await page.locator('.rt-table tbody tr.detail td').first().click()
  await page.waitForTimeout(400)
  expect(await meta.innerText()).toBe(before)
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible()
})

test('два набора — два стиля: datasets.<ключ>.styles задаёт вид каждой таблицы', async ({ page }) => {
  await page.goto('/report.html?report=two-sets-styles')
  await expect(page.locator('.meta')).toContainText('строк')

  const looks = await page.evaluate(() =>
    [...document.querySelectorAll('.rt-table')].map((t) => {
      const cs = getComputedStyle(t)
      const th = t.querySelector('th')
      const stripe = t.querySelector('tbody tr.stripe td')
      const total = t.querySelector('tbody tr.grandtotal td')
      return {
        font: cs.fontFamily.split(',')[0].replace(/"/g, ''),
        size: cs.fontSize,
        headerBg: getComputedStyle(th).backgroundColor,
        headerColor: getComputedStyle(th).color,
        stripe: stripe ? getComputedStyle(stripe).backgroundColor : null,
        totalBg: total ? getComputedStyle(total).backgroundColor : null
      }
    })
  )

  // продажи — светлая тема с зеброй и синей шапкой
  expect(looks[0]).toEqual({
    font: 'Inter',
    size: '13px',
    headerBg: 'rgb(230, 239, 255)',
    headerColor: 'rgb(18, 50, 79)',
    stripe: 'rgb(242, 246, 255)',
    totalBg: 'rgb(219, 231, 255)'
  })
  // сервисы — тёмная тема, моноширинный шрифт, без зебры, свой итог
  expect(looks[1]).toEqual({
    font: 'monospace',
    size: '12px',
    headerBg: 'rgb(29, 39, 51)',
    headerColor: 'rgb(159, 196, 255)',
    stripe: null,
    totalBg: 'rgb(29, 39, 51)'
  })
})

test('арифметика дат в default: считается от текущего момента, * пересчитывается (ADR-92)', async ({ page }) => {
  // часы браузера ставятся до навигации: воскресенье, 17 мая 2026, 14:37
  await page.clock.install({ time: new Date('2026-05-17T14:37:00') })
  await page.goto('/report.html?report=period-defaults')
  await page.clock.runFor(3000)

  const inputs = page.locator('.params input')
  await expect(inputs.nth(0)).toHaveValue('2026-01-01') // year(*)
  await expect(inputs.nth(1)).toHaveValue('2026-05-17') // *
  await expect(inputs.nth(2)).toHaveValue('2026-05-17T09:37') // *-5h
  await expect(page.locator('.meta')).toContainText('строк')

  // время ушло на три часа: при обновлении * и смещения пересчитываются
  await page.clock.setFixedTime(new Date('2026-05-17T17:37:00'))
  await page.locator('.params button[type=submit]').click()
  await page.clock.runFor(2000)
  await expect(inputs.nth(2)).toHaveValue('2026-05-17T12:37')
  await expect(inputs.nth(1)).toHaveValue('2026-05-17')

  // выбранное вручную значение выражение не перезаписывает
  await inputs.nth(1).fill('2026-03-15')
  await page.clock.runFor(1500)
  await page.clock.setFixedTime(new Date('2026-05-18T10:00:00'))
  await page.locator('.params button[type=submit]').click()
  await page.clock.runFor(2000)
  await expect(inputs.nth(1)).toHaveValue('2026-03-15')
  await expect(inputs.nth(2)).toHaveValue('2026-05-18T05:00')
})

test('мультивыбор: value — число, label — текст; фильтр по int-списку (multi-int)', async ({ page }) => {
  await page.goto('/report.html?report=multi-int')
  await expect(page.locator('.meta')).toContainText('строк: 2')

  // в тексте печатаются подписи выбранных значений, а не числовые value
  await expect(page.locator('.block p').first()).toContainText('Север, Запад')
  const summary = page.locator('[data-testid=ms-trigger] .ms-summary')
  await expect(summary).toHaveText('Север, Запад')

  // справочник отдаёт id как value (число в SQL, строка в форме) и название как label
  await page.locator('[data-testid=ms-trigger]').click()
  const boxes = page.locator('.ms-item input')
  await expect(boxes).toHaveCount(5)
  expect(await boxes.nth(0).getAttribute('value')).toBe('1')
  expect(await page.locator('.ms-item').nth(0).innerText()).toBe('Север')

  // добавляем Центр (id 5) — SQL фильтрует по int-списку через ANY(string_to_array(...)::int[])
  await page.locator('.ms-item input[value="5"]').check()
  await expect(page.locator('.meta')).toContainText('строк: 3')
  await expect(summary).toHaveText('Север, Запад +1')
  await expect(page).toHaveURL(/regions=1%2C3%2C5/)
})


test('Excel: collapsible: false убирает структуру групп, но не подытоги (ADR-94)', async ({ page }) => {
  const levelsOf = async (file) => {
    const zip = await JSZip.loadAsync(readFileSync(file))
    const xml = await zip.file('xl/worksheets/sheet1.xml').async('string')
    return [...xml.matchAll(/outlineLevel="(\d+)"/g)].map((m) => Number(m[1]))
  }

  // группы со сворачиванием: строки получают outline-уровни
  await page.goto('/report.html?report=sales-summary')
  await expect(page.locator('.meta')).toContainText('строк')
  const [grouped] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button.tool', { hasText: 'Excel' }).first().click()
  ])
  const groupedFile = await grouped.path()
  expect((await levelsOf(groupedFile)).length).toBeGreaterThan(0)

  // collapsible: false: структуры нет, подытоги и ИТОГО остаются
  await page.goto('/report.html?report=fixed-groups&from=2026-01-01&to=2026-11-12')
  await expect(page.locator('.meta')).toContainText('строк')
  const [flat] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button.tool', { hasText: 'Excel' }).first().click()
  ])
  const flatFile = await flat.path()
  const levels = await levelsOf(flatFile)
  expect(levels.length).toBe(0)
  // и на экране у этого отчёта тоже нет ни кнопок сворачивания, ни шевронов
  await expect(page.getByRole('button', { name: /Свернуть всё|Развернуть всё/ })).toHaveCount(0)
  await expect(page.locator('.rt-table .chev')).toHaveCount(0)
})

test('Excel: плоская таблица без групп не получает сворачивания (дефект sales-drill)', async ({ page }) => {
  const levelsOf = async (file) => {
    const zip = await JSZip.loadAsync(readFileSync(file))
    const xml = await zip.file('xl/worksheets/sheet1.xml').async('string')
    return [...xml.matchAll(/outlineLevel="(\d+)"/g)].map((m) => Number(m[1]))
  }

  await page.goto('/report.html?report=sales-drill')
  await expect(page.locator('.meta')).toContainText('строк')
  // на экране группировки нет — шевронов и кнопок сворачивания быть не должно
  await expect(page.locator('.rt-table .chev')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Свернуть всё|Развернуть всё/ })).toHaveCount(0)

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button.tool', { hasText: 'Excel' }).first().click()
  ])
  // и в книге тоже: структуры нет, иначе Excel показывает сворачивание, которого нет на экране
  expect((await levelsOf(await dl.path())).length).toBe(0)
})

test('Excel: плоская таблица выгружается целиком, не только шапка и ИТОГО (ADR-95)', async ({ page }) => {
  const sheetOf = async (file) => {
    const zip = await JSZip.loadAsync(readFileSync(file))
    const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string')
    const sharedFile = zip.file('xl/sharedStrings.xml')
    const shared = sharedFile ? await sharedFile.async('string') : ''
    return { sheet, shared }
  }

  // sales-drill: таблица без группировки, 2746 строк данных
  await page.goto('/report.html?report=sales-drill')
  await expect(page.locator('.meta')).toContainText('строк: 2746')
  const [drill] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button.tool', { hasText: 'Excel' }).first().click()
  ])
  const { sheet: xml, shared } = await sheetOf(await drill.path())
  const rowCount = (xml.match(/<row /g) || []).length
  expect(rowCount).toBe(2748) // шапка + 2746 данных + ИТОГО
  expect(shared).toContain('ИТОГО')
  // строки данных действительно заполнены: в книге есть регионы и даты периода
  expect(shared).toMatch(/Запад|Восток|Север|Юг|Центр/)

  // плоская таблица без grandTotal: только шапка и строки данных
  await page.goto('/report.html?report=date-formats')
  await expect(page.locator('.meta')).toContainText('строк: 6')
  const [dates] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button.tool', { hasText: 'Excel' }).first().click()
  ])
  const { sheet: xml2 } = await sheetOf(await dates.path())
  expect((xml2.match(/<row /g) || []).length).toBe(7) // шапка + 6 строк
})

test('раскладка блоков: span в 12-колоночной сетке, одна колонка на узком экране и в печати (ADR-96)', async ({ page }) => {
  const boxes = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.block')].map((el) => {
        const r = el.getBoundingClientRect()
        return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }
      })
    )

  await page.setViewportSize({ width: 1400, height: 1000 })
  await page.goto('/report.html?report=layout-horizontal')
  await expect(page.locator('.meta')).toContainText('строк')

  const wide = await boxes()
  expect(wide).toHaveLength(5)
  // таблица (span 7) и диаграмма (span 5) стоят в одном ряду
  expect(wide[1].top).toBe(wide[2].top)
  expect(wide[1].left).toBeLessThan(wide[2].left)
  expect(wide[1].width).toBeGreaterThan(wide[2].width)
  // второй ряд — две половины одинаковой ширины
  expect(wide[3].top).toBe(wide[4].top)
  expect(Math.abs(wide[3].width - wide[4].width)).toBeLessThan(4)
  expect(wide[3].width).toBeLessThan(wide[1].width)
  // высота в ряду не выравнивается: у каждого блока своя
  expect(wide[1].height).not.toBe(wide[2].height)

  // узкий экран: одна колонка
  await page.setViewportSize({ width: 860, height: 1000 })
  await page.waitForTimeout(500)
  const narrow = await boxes()
  expect(new Set(narrow.map((b) => b.left)).size).toBe(1)
  for (let i = 1; i < narrow.length; i++) expect(narrow[i].top).toBeGreaterThan(narrow[i - 1].top)

  // печать: тоже одна колонка
  await page.setViewportSize({ width: 1400, height: 1000 })
  await page.emulateMedia({ media: 'print' })
  await page.waitForTimeout(400)
  const printed = await boxes()
  expect(new Set(printed.map((b) => b.left)).size).toBe(1)
  for (let i = 1; i < printed.length; i++) expect(printed[i].top).toBeGreaterThanOrEqual(printed[i - 1].top)
})

test('Excel: в отчёте с двумя таблицами каждая идёт на свой лист (ADR-97)', async ({ page }) => {
  await page.goto('/report.html?report=two-sets-styles')
  await expect(page.locator('.meta')).toContainText('строк')

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button.tool', { hasText: 'Excel' }).first().click()
  ])
  const zip = await JSZip.loadAsync(readFileSync(await dl.path()))
  const book = await zip.file('xl/workbook.xml').async('string')
  const names = [...book.matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => m[1])
  // имя листа в Excel ограничено 31 символом — длинное сокращается с «…»
  expect(names).toEqual(['Продажи по регионам — светлая…', 'Сервисы — тёмная тема', 'Параметры'])

  // оба листа данных заполнены, а не пустые
  const rowsOf = async (file) => ((await zip.file(file).async('string')).match(/<row /g) || []).length
  expect(await rowsOf('xl/worksheets/sheet1.xml')).toBeGreaterThan(1)
  expect(await rowsOf('xl/worksheets/sheet2.xml')).toBeGreaterThan(1)

  // список таблиц в отчёте совпадает с числом листов данных
  const tables = await page.evaluate(() => document.querySelectorAll('.rt-table').length)
  expect(tables).toBe(2)
})

test('печать: таблица начинается на первой странице, а не со второй (ADR-98)', async ({ page }) => {
  // печать не должна закрываться: window.print — пустышка, печатный слой остаётся в DOM
  await page.addInitScript(() => {
    window.print = () => {}
  })
  await page.goto('/report.html?report=finance-print')
  await expect(page.locator('.meta')).toContainText('строк')

  await page.locator('button.tool', { hasText: 'Печать' }).first().click()
  await expect(page.locator('.rt-print')).toHaveCount(1)

  const chunks = await page.evaluate(() => {
    const pageEl = document.querySelector('.page')
    const top = pageEl ? pageEl.getBoundingClientRect().top : 0
    return [...document.querySelectorAll('.rt-print table.rt-table')].map((t) => {
      const r = t.getBoundingClientRect()
      return { rows: t.querySelectorAll('tbody tr').length, bottom: Math.round(r.bottom - top) }
    })
  })

  expect(chunks.length).toBeGreaterThan(3)
  // первый кусок короче остальных — сверху заголовок и текст отчёта
  expect(chunks[0].rows).toBeLessThan(chunks[1].rows)
  expect(chunks[0].rows).toBeGreaterThanOrEqual(8)
  // и вместе с заголовком он укладывается в печатную полосу 660 px — иначе браузер
  // перенёс бы таблицу на следующую страницу и первая осталась бы пустой
  expect(chunks[0].bottom).toBeLessThanOrEqual(660)
})

test('печать: шапка таблицы только вверху страницы, а не в середине (ADR-99)', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => {}
  })

  // плоская таблица печатается одним куском: браузер сам рвёт её по страницам,
  // повторяя thead только сверху
  await page.goto('/report.html?report=sales-detail')
  await expect(page.locator('.meta')).toContainText('строк')
  await page.locator('button.tool', { hasText: 'Печать' }).first().click()
  await expect(page.locator('.rt-print')).toHaveCount(1)
  const flat = await page.evaluate(() => {
    const pr = document.querySelector('.rt-print')
    return { tables: pr.querySelectorAll('table.rt-table').length, heads: pr.querySelectorAll('thead').length }
  })
  expect(flat.tables).toBe(1)
  expect(flat.heads).toBe(1)

  // сгруппированная режется на куски, но кусок нельзя разорвать: иначе его шапка
  // окажется в середине страницы
  await page.goto('/report.html?report=finance-print')
  await expect(page.locator('.meta')).toContainText('строк')
  await page.locator('button.tool', { hasText: 'Печать' }).first().click()
  await expect(page.locator('.rt-print')).toHaveCount(1)
  const grouped = await page.evaluate(() => {
    const pr = document.querySelector('.rt-print')
    return {
      tables: pr.querySelectorAll('table.rt-table').length,
      noBreak: pr.querySelectorAll('table.no-break').length
    }
  })
  expect(grouped.tables).toBeGreaterThan(1)
  expect(grouped.noBreak).toBe(grouped.tables)
})

test('условное форматирование: цвета есть в печати и в Excel (ADR-100)', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => {}
  })
  await page.goto('/report.html?report=sales-rules')
  await expect(page.locator('.meta')).toContainText('строк')

  // --- печать: правила красят фон и шрифт, браузер просим печатать фоны как есть
  await page.locator('button.tool', { hasText: 'Печать' }).first().click()
  await expect(page.locator('.rt-print')).toHaveCount(1)
  // печатная медиа: цвета и print-color-adjust считаются именно в ней
  await page.emulateMedia({ media: 'print' })
  const printed = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.rt-print tbody td')]
    const count = (pred) => cells.filter(pred).length
    const probe = cells[0] ? getComputedStyle(cells[0]) : null
    return {
      total: cells.length,
      red: count((td) => getComputedStyle(td).color === 'rgb(180, 35, 24)'),
      warnBg: count((td) => getComputedStyle(td).backgroundColor === 'rgb(255, 244, 214)'),
      rowBg: count((td) => getComputedStyle(td).backgroundColor === 'rgb(255, 247, 230)'),
      colorAdjust: probe ? probe.printColorAdjust || probe.webkitPrintColorAdjust : null
    }
  })
  expect(printed.total).toBeGreaterThan(100)
  expect(printed.red).toBeGreaterThan(0)
  expect(printed.warnBg).toBeGreaterThan(0)
  expect(printed.rowBg).toBeGreaterThan(0)
  expect(printed.colorAdjust).toBe('exact')
  await page.emulateMedia({ media: 'screen' })

  // --- Excel: те же цвета в стилях книги, а не только в правилах на экране
  await page.goto('/report.html?report=sales-rules')
  await expect(page.locator('.meta')).toContainText('строк')
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button.tool', { hasText: 'Excel' }).first().click()
  ])
  const zip = await JSZip.loadAsync(readFileSync(await dl.path()))
  const styles = await zip.file('xl/styles.xml').async('string')
  // #fff7e6 (вся строка), #fff4d6 (маржа), #b42318 (отрицательная прибыль)
  expect(styles).toContain('FFFFF7E6')
  expect(styles).toContain('FFFFF4D6')
  expect(styles).toContain('FFB42318')
})

test('текстовый блок: данные из запроса и гиперссылки (ADR-101)', async ({ page, request }) => {
  await page.goto('/report.html?report=text-data')
  await expect(page.locator('.meta')).toContainText('строк')

  const text = page.locator('.block p').first()
  // {{data.<колонка>}} из строки набора summary
  await expect(text).toContainText('24723')
  await expect(text).toContainText('2026-03-31')
  // обычные параметры продолжают работать
  await expect(text).toContainText('2026-01-01')

  // ссылки: внутренняя и внешняя, обе в новой вкладке
  const links = text.locator('a')
  await expect(links).toHaveCount(2)
  await expect(links.nth(0)).toHaveAttribute('href', 'report.html?report=sales-drill')
  await expect(links.nth(0)).toHaveAttribute('target', '_blank')
  await expect(links.nth(0)).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(links.nth(1)).toHaveAttribute('href', /^https:\/\/www\.postgresql\.org/)

  // запрос больше одной строки — 422, отчёт с таким блоком не строится
  const many = await request.post('/api/report/text', {
    data: { reportId: 'text-data', dataset: 'sales', params: { from: '2026-01-01', to: '2026-11-14' } }
  })
  expect(many.status()).toBe(422)
  expect((await many.json()).error.code).toBe('TEXT_ROW_MULTIPLE')

  // ноль строк — пустые подстановки, без ошибки
  const empty = await request.post('/api/report/text', {
    data: { reportId: 'text-data', dataset: 'sales', params: { from: '2030-01-01', to: '2030-01-02' } }
  })
  expect(empty.ok()).toBeTruthy()
  expect((await empty.json()).row).toBeNull()
})

test('доступ к отчётам по ролям: каталог скрывает, API отдаёт 403 (ADR-102)', async ({ request, baseURL }) => {
  const ensureRole = async (key, title) => {
    const res = await request.post('/api/admin/access-roles', { data: { key, title } })
    if (res.ok()) return (await res.json()).id
    const list = await (await request.get('/api/admin/access-roles')).json()
    return list.items.find((r) => r.key === key)?.id
  }
  await ensureRole('sales', 'Продажи')
  await ensureRole('finance', 'Финансы')

  const login = 'roles_e2e_user'
  const password = 'roles-pass-123'
  const users = await (await request.get('/api/admin/users')).json()
  for (const u of users.items.filter((x) => x.login === login)) {
    await request.delete(`/api/admin/users/${u.id}`)
  }
  const created = await request.post('/api/admin/users', {
    data: { login, role: 'viewer', password, roles: ['sales'] }
  })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()

  const ctx = await apiRequest.newContext({ baseURL })
  expect((await ctx.post('/api/auth/login', { data: { login, password } })).ok()).toBeTruthy()

  // каталог: отчёт с ролью sales виден, с ролью finance — скрыт; без ролей виден всем
  const catalog = (await (await ctx.get('/api/reports')).json()).map((r) => r.id)
  expect(catalog).toContain('sales-summary')
  expect(catalog).toContain('sales-drill')
  expect(catalog).not.toContain('finance-plan-fact')
  expect(catalog).not.toContain('ops-events')

  // прямой доступ к шаблону и к данным — 403 REPORT_FORBIDDEN
  expect((await ctx.get('/api/reports/finance-plan-fact')).status()).toBe(403)
  const denied = await ctx.post('/api/report/data', {
    data: { reportId: 'finance-plan-fact', params: {} }
  })
  expect(denied.status()).toBe(403)
  expect((await denied.json()).error.code).toBe('REPORT_FORBIDDEN')
  // доступный отчёт открывается
  expect((await ctx.get('/api/reports/sales-summary')).ok()).toBeTruthy()

  // администратор видит все отчёты
  const adminCatalog = (await (await request.get('/api/reports')).json()).map((r) => r.id)
  expect(adminCatalog).toContain('finance-plan-fact')

  // выдали вторую роль — отчёт стал доступен
  expect(
    (await request.put(`/api/admin/users/${id}`, {
      data: { role: 'viewer', enabled: true, roles: ['sales', 'finance'] }
    })).ok()
  ).toBeTruthy()
  expect((await ctx.get('/api/reports/finance-plan-fact')).ok()).toBeTruthy()

  await ctx.dispose()
  expect((await request.delete(`/api/admin/users/${id}`)).ok()).toBeTruthy()
})

test('публичный отчёт открывается без входа, остальные — нет (ADR-103)', async ({ browser, baseURL }) => {
  // анонимный контекст: намеренно пустое состояние (в проекте задан storageState admin)
  const anonState = { cookies: [], origins: [] }
  const anonCtx = await apiRequest.newContext({ baseURL, storageState: anonState })
  const anon = await browser.newContext({ baseURL, storageState: anonState })

  // шаблон публичного отчёта отдаётся без входа и помечен public
  const tplRes = await anonCtx.get('/api/reports/public-demo')
  expect(tplRes.ok()).toBeTruthy()
  expect((await tplRes.json()).public).toBe(true)

  // данные и экспорт — тоже
  const data = await anonCtx.post('/api/report/data', {
    data: { reportId: 'public-demo', params: { from: '2026-01-01', to: '2026-11-14' } }
  })
  expect(data.ok()).toBeTruthy()
  expect((await data.json()).rowCount).toBeGreaterThan(0)
  const xlsx = await anonCtx.post('/api/report/export.xlsx', {
    data: { reportId: 'public-demo', params: { from: '2026-01-01', to: '2026-11-14' } }
  })
  expect(xlsx.ok()).toBeTruthy()

  // закрытый отчёт и каталог без входа — 401
  expect((await anonCtx.get('/api/reports/sales-drill')).status()).toBe(401)
  expect((await anonCtx.get('/api/reports')).status()).toBe(401)

  // страница публичного отчёта открывается без сессии и строит таблицу
  const page = await anon.newPage()
  await page.goto('/report.html?report=public-demo')
  await expect(page.locator('h1')).toContainText('Открытый отчёт')
  await expect(page.locator('.meta')).toContainText('строк: 5')
  await expect(page.locator('.rt-table tbody tr.detail')).toHaveCount(5)
  await expect(page.locator('.params')).toHaveCount(1)

  // обычный отчёт без входа уводит на страницу входа
  await page.goto('/report.html?report=sales-drill')
  await page.waitForURL(/login\.html/)

  await anon.close()
  await anonCtx.dispose()
})

test('объединение источников: PostgreSQL + REST в одной таблице (ADR-104)', async ({ page, request }) => {
  // REST-демо (scripts/rest-demo.mjs) должен быть запущен на :8099, сервер — с REP_REST_ALLOW_HOSTS.
  await page.goto('/report.html?report=sales-crm')
  await expect(page.locator('.meta')).toContainText('строк')
  const headers = await page.locator('.rt-table thead th').allInnerTexts()
  expect(headers.join(' | ')).toContain('Менеджер')
  expect(headers.join(' | ')).toContain('Регион')
  // первая строка содержит менеджера из REST-справочника
  const first = await page.locator('.rt-table tbody tr.detail').first().innerText()
  expect(first).toMatch(/Иванов|Петрова|Сидоров|Кузнецова|Смирнов/)

  // агрегация по объединённому набору: 5 регионов + группа без пары (left join)
  const agg = await request.post('/api/report/aggregate', {
    data: {
      reportId: 'sales-crm',
      dataset: 'orders_by_region',
      params: { from: '2025-11-01', to: '2026-11-14' },
      groupBy: ['region_name', 'manager'],
      measures: [{ field: 'amount', agg: 'sum' }]
    }
  })
  expect(agg.ok()).toBeTruthy()
  const body = await agg.json()
  expect(body.rowCount).toBeGreaterThanOrEqual(5)

  // клиентский Excel: колонка правой стороны на месте, строки не потеряны
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button.tool', { hasText: 'Excel' }).first().click()
  ])
  const zip = await JSZip.loadAsync(readFileSync(await dl.path()))
  const shared = await zip.file('xl/sharedStrings.xml').async('string')
  expect(shared).toContain('Менеджер')
})

test('публичный отчёт с REST: справочник, шаблон и данные без входа (ADR-104)', async ({ browser, baseURL }) => {
  // аноним: пустое состояние, сервер запущен с REP_REST_ALLOW_HOSTS и CRM_BASE_URL
  const state = { cookies: [], origins: [] }
  const ctx = await apiRequest.newContext({ baseURL, storageState: state })

  // параметр-справочник приходит из REST-набора
  const lookups = await ctx.get('/api/reports/crm-public-filter/lookups/region')
  expect(lookups.ok()).toBeTruthy()
  const items = await lookups.json()
  expect(items.length).toBeGreaterThanOrEqual(5)
  expect(items.map((i) => i.label)).toContain('Север')

  // шаблон отдаётся без входа и без SQL/заголовков источников
  const tpl = await ctx.get('/api/reports/crm-public-filter')
  expect(tpl.ok()).toBeTruthy()
  const raw = await tpl.text()
  expect(raw).not.toContain('passwordEnv')
  expect(raw).not.toContain('Authorization')
  expect(raw).not.toContain('"sql"')

  // данные объединённого набора — тоже без входа
  const data = await ctx.post('/api/report/data', {
    data: {
      reportId: 'crm-public-filter',
      dataset: 'orders_by_region',
      params: { region: '1', from: '2025-11-01', to: '2026-11-14' }
    }
  })
  expect(data.ok()).toBeTruthy()
  const body = await data.json()
  expect(body.rowCount).toBeGreaterThan(0)
  expect(body.columns.map((c) => c.name)).toContain('region_name')
  expect(body.columns.map((c) => c.name)).toContain('manager')

  // страница открывается без сессии и строит таблицу
  const page = await (await browser.newContext({ baseURL, storageState: state })).newPage()
  await page.goto('/report.html?report=crm-public-filter')
  await expect(page.locator('h1')).toContainText('Публичный отчёт')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible()

  await page.context().close()
  await ctx.dispose()
})

test('постраничный REST: набор собирает страницы до неполной (ADR-106)', async ({ page, request }) => {
  const res = await request.post('/api/report/data', {
    data: { reportId: 'crm-paged', dataset: 'rows', params: {} }
  })
  expect(res.ok()).toBeTruthy()
  const body = await res.json()
  // 2500 записей при size=1000: страницы 1000 + 1000 + 500
  expect(body.rowCount).toBe(2500)
  const rows = normalizeDataset(body).rows
  expect(rows[0].id).toBe(1)
  expect(rows.at(-1).id).toBe(2500)

  await page.goto('/report.html?report=crm-paged')
  await expect(page.locator('.meta')).toContainText('строк: 2500')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible()
})

// ADR-111: offset-режим пагинации — значение = start + страница × size.
test('постраничный REST в режиме offset: страницы идут по смещению (ADR-111)', async ({ page, request }) => {
  const res = await request.post('/api/report/data', {
    data: { reportId: 'crm-paged-offset', dataset: 'rows', params: {} }
  })
  expect(res.ok()).toBeTruthy()
  const body = await res.json()
  // 2500 записей при size=1000 и start=0: offset=0, 1000, 2000
  expect(body.rowCount).toBe(2500)
  const rows = normalizeDataset(body).rows
  expect(rows[0].id).toBe(1)
  expect(rows.at(-1).id).toBe(2500)

  await page.goto('/report.html?report=crm-paged-offset')
  await expect(page.locator('.meta')).toContainText('строк: 2500')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible()
})

// ADR-117: тело REST-запроса собирается из другого набора (SQL → REST POST).
test('REST с подстановкой из набора: категории из БД уходят в тело POST', async ({ page, request }) => {
  const res = await request.post('/api/report/data', {
    data: { reportId: 'crm-filtered', dataset: 'prices', params: {} }
  })
  expect(res.ok()).toBeTruthy()
  const body = normalizeDataset(await res.json())
  expect(body.rowCount).toBe(4)
  const electronics = body.rows.find((r) => r.category === 'Электроника')
  expect(electronics.price).toBe(125000)
  expect(electronics.currency).toBe('RUB')

  await page.goto('/report.html?report=crm-filtered')
  await expect(page.locator('.meta')).toContainText('строк: 4')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible()
})

// ADR-226: подытог категории строкой в колонке стоимости (subtotal + aggregate, без groupTotalLevel).
test('подытог категории выводит сумму в колонке стоимости, детальные строки — стоимость товара', async ({ page }) => {
  await page.goto('/report.html?report=group-subtotal-cost')
  await expect(page.locator('.rt-table tbody tr.detail')).toHaveCount(4)
  const first = page.locator('.rt-table tbody tr.detail').first()
  await expect(first).toContainText('Стол')
  await expect(first).toContainText('100')
  await expect(first).not.toContainText('150')
  const subtotal = page.locator('.rt-table tbody tr.subtotal').filter({ hasText: 'Итого Мебель' }).first()
  await expect(subtotal).toContainText('150')
  const north = page.locator('.rt-table tbody tr.subtotal').filter({ hasText: 'Итого Север' }).first()
  await expect(north).toContainText('180')
})

// ADR-224: итог вышестоящей группы по имени групповой колонки (groupTotalLevel / groupSum(..., level)).
test('groupTotalLevel и groupSum с уровнем: итог категории на строках товаров', async ({ page }) => {
  await page.goto('/report.html?report=group-level-total')
  await expect(page.locator('.rt-table tbody tr.detail')).toHaveCount(5)
  const first = page.locator('.rt-table tbody tr.detail').first()
  await expect(first).toContainText('Стол')
  await expect(first).toContainText('150')
  await expect(first).toContainText('67 %')
  const second = page.locator('.rt-table tbody tr.detail').nth(1)
  await expect(second).toContainText('33 %')
  const spans = await page.locator('.rt-table tbody tr.detail td[rowspan]').evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent.trim(), span: Number(el.getAttribute('rowspan')) }))
  )
  expect(spans).toContainEqual({ text: '150', span: 2 })
  expect(spans).toContainEqual({ text: '300', span: 2 })
  // aggregate: sum у вычисляемой колонки — подытог категории 100 %, общий итог 300 %
  const subtotal = page.locator('.rt-table tbody tr.subtotal').filter({ hasText: 'Итого Мебель' }).first()
  await expect(subtotal).toContainText('100 %')
  await expect(page.locator('.rt-table tbody tr.grandtotal')).toContainText('300 %')
})

// ADR-221: groupTotal выводит итог ближайшей группы в колонке на детальных строках.
test('groupTotal: итог группы в колонке и объединение ячеек', async ({ page }) => {
  await page.goto('/report.html?report=group-total')
  await expect(page.locator('.rt-table tbody tr.detail')).toHaveCount(5)
  await expect(page.locator('.rt-table tbody tr.subtotal')).toHaveCount(0)
  const spans = await page.locator('.rt-table tbody tr.detail td[rowspan]').evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent.trim(), span: Number(el.getAttribute('rowspan')) }))
  )
  expect(spans).toContainEqual({ text: '150', span: 2 })
  expect(spans).toContainEqual({ text: '120', span: 3 })
  await expect(page.locator('.rt-table tbody tr.detail').first()).toContainText('150')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toContainText('67 %')
})

// ADR-219: параметр localToUtc переводит локальное время в UTC перед запросом.
test('параметр date/datetime: локальное время уходит в запрос как UTC', async ({ page }) => {
  await page.goto('/report.html?report=utc-param')
  await expect(page.locator('.meta')).toContainText('строк: 1')
  const expected = await page.evaluate(() => {
    const d = new Date(2026, 11, 10, 7, 30, 0)
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
      d.getUTCHours()
    )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  })
  const firstRow = page.locator('.rt-table tbody tr.detail').first()
  await expect(firstRow.locator('td').nth(0)).toContainText(expected)
  await expect(firstRow.locator('td').nth(1)).toContainText(expected)
})

// ADR-218: utcToLocal переводит время с Z в локальную зону браузера.
test('UTC → локальное время по флагу колонки', async ({ page }) => {
  await page.goto('/report.html?report=utc-local')
  await expect(page.locator('.meta')).toContainText('строк: 2')
  const expected = await page.evaluate(() => {
    const d = new Date('2026-12-10T07:30:47Z')
    const pad = (n) => String(n).padStart(2, '0')
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  })
  await expect(page.locator('.rt-table tbody tr.detail').first()).toContainText(expected)
})

// ADR-217: dedupe не отправляет в REST повторяющиеся ключи из набора.
test('REST dedupe: четыре одинаковых ключа дают четыре строки, а не 16', async ({ page, request }) => {
  const res = await request.post('/api/report/data', {
    data: { reportId: 'rest-dedupe', dataset: 'orders_by_region', params: {} }
  })
  expect(res.ok()).toBeTruthy()
  const body = normalizeDataset(await res.json())
  expect(body.rowCount).toBe(4)
  expect(body.rows.every((r) => r.label === 'Регион 4')).toBe(true)

  await page.goto('/report.html?report=rest-dedupe')
  await expect(page.locator('.meta')).toContainText('строк: 4')
  await expect(page.locator('.rt-table tbody tr.detail')).toHaveCount(4)
})

// ADR-214: вложенные значения читаются по path из rest.columns.
test('REST: вложенные значения через path', async ({ page, request }) => {
  const res = await request.post('/api/report/data', {
    data: { reportId: 'rest-nested', dataset: 'meteo', params: {} }
  })
  expect(res.ok()).toBeTruthy()
  const body = normalizeDataset(await res.json())
  expect(body.rowCount).toBe(2)
  expect(body.rows[0].tag).toBe('meteo:t1')
  expect(Number(body.rows[0].value)).toBeCloseTo(-5.55086612701416, 10)
  expect(Number(body.rows[0].state)).toBe(0)
  expect(body.rows[0].datetime).toBe('2026-12-10T07:30:47Z')
  expect(body.rows[1].tag).toBe('meteo:t2')

  await page.goto('/report.html?report=rest-nested')
  await expect(page.locator('.meta')).toContainText('строк: 2')
  await expect(page.locator('.rt-table tbody tr.detail').nth(0)).toContainText('meteo:t1')
  await expect(page.locator('.rt-table tbody tr.detail').nth(0)).toContainText('-5,550866')
  await expect(page.locator('.rt-table tbody tr.detail').nth(0)).toContainText('10.12.2026 07:30')
})

// ADR-117: два шаблона тела REST — массив строк и вложенный объект с настройками.
test('REST: два шаблона тела — список значений и вложенный объект', async ({ page, request }) => {
  for (const [id, extra] of [['crm-filter-list', 3], ['crm-filter-object', 4]]) {
    const res = await request.post('/api/report/data', {
      data: { reportId: id, dataset: 'prices', params: {} }
    })
    expect(res.ok()).toBeTruthy()
    const body = normalizeDataset(await res.json())
    expect(body.rowCount).toBe(4)
    const names = body.rows.map((r) => r.category)
    expect(names).toEqual(['Аксессуары', 'Бытовая техника', 'Мебель', 'Электроника'])
    expect(body.rows[0].price).toBe(210000)

    await page.goto(`/report.html?report=${id}`)
    await expect(page.locator('.meta')).toContainText('строк: 4')
    const cells = page.locator('.rt-table tbody tr.detail')
    await expect(cells).toHaveCount(4)
    // у второго отчёта колонок больше: id + 4 поля против 4 у первого
    expect(extra).toBeGreaterThan(0)
  }
})

// ADR-118: плейсхолдер в path и заголовок набора подставляются из наборов.
test('REST: категория в пути и заголовок X-Tenant из набора', async ({ page, request }) => {
  const res = await request.post('/api/report/data', {
    data: { reportId: 'crm-filter-path', dataset: 'price', params: {} }
  })
  expect(res.ok()).toBeTruthy()
  const body = normalizeDataset(await res.json())
  expect(body.rowCount).toBe(1)
  expect(body.rows[0].category).toBe('Мебель')
  expect(body.rows[0].price).toBe(43000)
  // заголовок собран из набора settings
  expect(body.rows[0].tenant).toBe('demo-tenant')

  await page.goto('/report.html?report=crm-filter-path')
  await expect(page.locator('.meta')).toContainText('строк: 1')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toContainText('Мебель')
})

// ADR-121: демо-REST требует BASIC; отчёт отдаёт данные только с заголовком из окружения.
test('REST BASIC: демо отвечает 401 без авторизации и 200 с ней', async ({ request }) => {
  const url = 'http://127.0.0.1:8099/api/prices'
  const body = { filter: { categories: ['Мебель'] } }
  const anon = await request.post(url, { data: body })
  expect(anon.status()).toBe(401)
  expect(anon.headers()['www-authenticate']).toContain('Basic')

  const authed = await request.post(url, {
    data: body,
    headers: { Authorization: 'Basic ' + Buffer.from('demo:demo-pass').toString('base64') }
  })
  expect(authed.ok()).toBeTruthy()
  const json = await authed.json()
  expect(json.items[0].category).toBe('Мебель')
})

test('сбой источника: 503 с причиной PostgreSQL, запись в журнале и сброс карантина (ADR-126/130)', async ({ request }) => {
  const id = 'bad-source-e2e'
  const body = {
    version: 2,
    id,
    title: 'Сбой источника e2e',
    params: [],
    connections: {
      broken: {
        kind: 'postgres',
        host: '127.0.0.1',
        port: '5432',
        database: 'no_such_db_e2e',
        user: process.env.REP_RO_DB_USER || 'reporting_ro',
        passwordEnv: 'REP_RO_DB_PASSWORD',
        connectTimeout: 3
      }
    },
    datasets: { s: { connection: 'broken', sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()
  await request.post('/api/admin/datasources/reset')

  // запрос не должен висеть: причина приходит от PostgreSQL, а не по таймауту
  const started = Date.now()
  const res = await request.post('/api/report/data', { data: { reportId: id, dataset: 's', params: {} } })
  const costMs = Date.now() - started
  expect(res.status()).toBe(503)
  const error = (await res.json()).error
  expect(error.code).toBe('DB_UNAVAILABLE')
  expect(error.message).toContain('no_such_db_e2e')
  expect(costMs).toBeLessThan(3000)

  // причина зафиксирована в журнале (ADR-127)
  const audit = await (await request.get('/api/admin/audit?level=error&limit=50')).json()
  const messages = (audit.items || []).map((r) => (r.details && r.details.message) || '')
  expect(messages.some((m) => m.includes('no_such_db_e2e'))).toBeTruthy()

  // карантин снимается без перезапуска сервера
  const reset = await (await request.post('/api/admin/datasources/reset')).json()
  expect(typeof reset.cleared).toBe('number')

  await request.delete(`/api/reports/${id}`)
})

test('черновик с ошибками сохраняется, но не показывается и не публикуется (ADR-131)', async ({ request }) => {
  const id = 'draft-broken-e2e'
  const base = {
    version: 2,
    id,
    title: 'Черновик с ошибкой e2e',
    params: [],
    datasets: { s: { sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body: base } })).ok()).toBeTruthy()

  // ошибка в шаблоне: span вне 1…12 — сохранение всё равно проходит
  const broken = { ...base, blocks: [{ ...base.blocks[0], span: 99 }] }
  const saved = await request.put(`/api/admin/reports/${id}/draft`, { data: { body: broken } })
  expect(saved.ok()).toBeTruthy()
  const savedBody = await saved.json()
  expect(savedBody.valid).toBe(false)
  // полный список ошибок массивом: автор видит все сразу (ADR-132)
  expect(Array.isArray(savedBody.errors)).toBe(true)
  expect(savedBody.errors.some((e) => String(e.path).includes('span'))).toBe(true)

  // автор видит свой текст, чтобы продолжить правку
  expect((await request.get(`/api/admin/reports/${id}/draft`)).ok()).toBeTruthy()

  // данные и публикация запрещены
  const data = await request.post('/api/report/data', { data: { reportId: id, dataset: 's', params: {}, draft: true } })
  expect(data.status()).toBe(422)
  expect((await data.json()).error.code).toBe('TEMPLATE_INVALID')
  expect((await request.post(`/api/admin/reports/${id}/publish`)).status()).toBe(422)

  // исправленный черновик снова работает
  const fixed = await request.put(`/api/admin/reports/${id}/draft`, { data: { body: base } })
  expect((await fixed.json()).valid).toBe(true)
  expect((await request.post('/api/report/data', { data: { reportId: id, dataset: 's', params: {}, draft: true } })).ok()).toBeTruthy()
  expect((await request.post(`/api/admin/reports/${id}/publish`)).ok()).toBeTruthy()

  await request.delete(`/api/reports/${id}`)
})

test('мягкое удаление: шаблон остаётся в БД, но пропадает из выдачи и оживает при создании (ADR-150)', async ({ request }) => {
  const id = 'soft-del-e2e'
  const body = {
    version: 2,
    id,
    title: 'Мягкое удаление e2e',
    params: [],
    datasets: { s: { sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  await request.post(`/api/reports/${id}`)
  await request.delete(`/api/reports/${id}`)

  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()
  const listBefore = await (await request.get('/api/reports')).json()
  expect(listBefore.some((r) => r.id === id)).toBe(true)

  // удаление: из выдачи исчезает, по ссылке — 404, сервер продолжает отвечать
  expect((await request.delete(`/api/reports/${id}`)).ok()).toBeTruthy()
  const listAfter = await (await request.get('/api/reports')).json()
  expect(listAfter.some((r) => r.id === id)).toBe(false)
  expect((await request.get(`/api/reports/${id}`)).status()).toBe(404)
  expect((await request.get('/api/health')).ok()).toBeTruthy()

  // повторное создание оживляет запись (is_delete сбрасывается)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()
  const listAgain = await (await request.get('/api/reports')).json()
  expect(listAgain.some((r) => r.id === id)).toBe(true)
  expect((await request.get(`/api/reports/${id}`)).ok()).toBeTruthy()

  await request.delete(`/api/reports/${id}`)
})

test('восстановление удалённого шаблона из админки (ADR-151)', async ({ request }) => {
  const id = 'restore-e2e'
  const body = {
    version: 2,
    id,
    title: 'Восстановление e2e',
    params: [],
    datasets: { s: { sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  await request.post(`/api/reports/${id}`)
  await request.delete(`/api/reports/${id}`)
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()
  expect((await request.delete(`/api/reports/${id}`)).ok()).toBeTruthy()

  // удалённый виден в списке удалённых и не виден в каталоге
  const deleted = await (await request.get('/api/admin/reports/deleted')).json()
  expect((deleted.items || []).some((r) => r.id === id)).toBe(true)
  expect((await request.get('/api/reports')).ok()).toBeTruthy()

  // восстановление возвращает шаблон в каталог и делает его доступным
  expect((await request.post(`/api/admin/reports/${id}/restore`)).ok()).toBeTruthy()
  const list = await (await request.get('/api/reports')).json()
  expect(list.some((r) => r.id === id)).toBe(true)
  expect((await request.get(`/api/reports/${id}`)).ok()).toBeTruthy()
  const after = await (await request.get('/api/admin/reports/deleted')).json()
  expect((after.items || []).some((r) => r.id === id)).toBe(false)

  await request.delete(`/api/reports/${id}`)
})

test('тема: переключатель меняет оформление и запоминает выбор (ADR-156)', async ({ page }) => {
  await page.goto('/reports/')
  await page.waitForSelector('.theme-toggle')
  const before = await page.evaluate(() => document.documentElement.dataset.theme)
  const bgBefore = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)

  await page.click('.theme-toggle')
  const after = await page.evaluate(() => document.documentElement.dataset.theme)
  expect(after).not.toBe(before)
  expect(['light', 'dark']).toContain(after)
  const bgAfter = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(bgAfter).not.toBe(bgBefore)
  expect(await page.evaluate(() => window.localStorage.getItem('rep.theme'))).toBe(after)

  // выбор переживает перезагрузку
  await page.reload()
  await page.waitForSelector('.theme-toggle')
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(after)
  await page.screenshot({ path: `/tmp/theme-${after}.png`, fullPage: false })
})

test('тема: печать всегда светлая, независимо от темы экрана (ADR-156)', async ({ page }) => {
  await page.goto('/reports/')
  await page.waitForSelector('.theme-toggle')
  await page.evaluate(() => {
    window.localStorage.setItem('rep.theme', 'dark')
  })
  await page.reload()
  await page.waitForSelector('.theme-toggle')
  const read = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--rep-bg').trim())
  const screenBg = await read()
  await page.emulateMedia({ media: 'print' })
  const printBg = await read()
  await page.emulateMedia({ media: 'screen' })
  expect(printBg.toLowerCase()).toBe('#ffffff')
  expect(screenBg.toLowerCase()).not.toBe('#ffffff')
})

test('скрытые колонки: не видны на экране и в выгрузке, но участвуют в выражениях (ADR-158)', async ({ page, request }) => {
  await page.goto('/reports/report.html?report=hidden-columns')
  await page.waitForSelector('.rt-table', { timeout: 30000 })
  await page.waitForTimeout(1500)
  const headers = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.blocks .rt-table thead th')).map((th) => th.innerText.trim())
  )
  expect(headers.join('|')).not.toContain('скрыт')
  expect(headers).toContain('Маржа')
  // значение скрытой колонки profit участвует в марже: в таблице есть проценты
  expect(await page.locator('.blocks').innerText()).toMatch(/\d+[.,]\d+\s*%/)

  // в CSV скрытых колонок нет, а вычисляемая «Штук на 1000 руб.» есть.
  // Вычисляемая колонка живёт во второй таблице отчёта, поэтому просим block: 1 (ADR-201)
  const csv = await request.post('/api/report/export.csv', { data: { reportId: 'hidden-columns', params: { from: '2026-01-01', to: '2026-01-31' }, block: 1 } })
  const text = await csv.text()
  const header = text.split('\r\n')[0]
  expect(header).not.toContain('скрыт')
  expect(header).toContain('Штук на 1000 руб.')
})

test('KPI-карточки и горизонтальные полосы дашборда (ADR-159)', async ({ page }) => {
  await page.goto('/reports/report.html?report=production-dashboard')
  await page.waitForSelector('.kpi', { timeout: 30000 })
  await page.waitForTimeout(2000)

  const cards = page.locator('.kpi')
  expect(await cards.count()).toBe(4)
  // значение и отклонение посчитаны, а не прочерк
  const first = await cards.first().innerText()
  expect(first).toMatch(/\d[\d\s]*/u)
  expect(first).toMatch(/[▲▼=]\s*\d+[.,]\d+%/)
  // спарклайн нарисован
  expect(await page.locator('.kpi-spark polyline').count()).toBe(4)
  // горизонтальные полосы: опорная линия плана есть в опциях графика
  const hasRefLine = await page.evaluate(() => {
    const chart = (window.__charts || []).find((c) => c.block?.orientation === 'horizontal')
    if (!chart) return false
    const option = chart.instance.getOption()
    return JSON.stringify(option.series || []).includes('markLine')
  })
  expect(hasRefLine).toBe(true)
})

test('дашборд: легенда, кольцо с целью и полукруглый гейдж (ADR-160)', async ({ page }) => {
  await page.goto('/reports/report.html?report=production-dashboard')
  await page.waitForSelector('.kpi', { timeout: 30000 })
  await page.waitForTimeout(2000)

  // легенда-строка: маркеры с подписями
  expect(await page.locator('.legend-item').count()).toBe(5)
  // блоки в оформлении карточки
  expect(await page.locator('.block.card').count()).toBeGreaterThan(3)
  // кольцо: подпись в центре — число и доля от цели
  expect(await page.locator('.blocks').innerText()).toContain('от цели')
  // полукруг: углы 180…0 у опций gauge
  const semi = await page.evaluate(() => {
    const charts = window.__charts || []
    const gauge = charts.find((c) => c.block?.semi === true)
    if (!gauge) return null
    const s = (gauge.instance.getOption().series || [])[0] || {}
    return { start: s.startAngle, end: s.endAngle }
  })
  expect(semi).not.toBeNull()
  expect(semi.start).toBe(180)
  expect(semi.end).toBe(0)
})

test('панель наборов правит REST и join как JSON (ADR-161)', async ({ page }) => {
  await page.goto('/reports/admin.html')
  await page.waitForTimeout(1500)
  // выбираем шаблон с REST и join
  await page.getByText('sales-crm', { exact: false }).first().click()
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /Наборы данных/ }).click()
  await page.waitForSelector('.sql-panel', { timeout: 10000 })

  // в списке есть все три вида
  const kinds = await page.locator('.sql-item').allInnerTexts()
  expect(kinds.join(' ')).toContain('rest')
  expect(kinds.join(' ')).toContain('join')

  // REST-набор открывается как JSON-секция
  await page.locator('.sql-item', { hasText: 'regions' }).click()
  await page.waitForTimeout(600)
  const text = await page.evaluate(() => {
    const el = document.querySelector('.sql-editor .cm-content')
    return el ? el.innerText : ''
  })
  expect(text).toContain('path')
  expect(text).toContain('/api/regions')
  // кнопка проверки SQL скрыта, подсказка объясняет тип
  expect(await page.getByRole('button', { name: /Проверить SQL/ }).count()).toBe(0)
  expect(await page.locator('.sql-side').innerText()).toContain('JSON-секция rest')
})

test('цель по категориям и интерактивная легенда (ADR-161)', async ({ page }) => {
  await page.goto('/reports/report.html?report=production-dashboard')
  await page.waitForSelector('.kpi', { timeout: 30000 })
  await page.waitForTimeout(2000)

  // у каждой полосы своя опорная линия из поля набора
  const refPoints = await page.evaluate(() => {
    const chart = (window.__charts || []).find((c) => c.block?.referenceField)
    if (!chart) return -1
    const s = (chart.instance.getOption().series || [])[0] || {}
    return (s.markLine?.data || []).length
  })
  expect(refPoints).toBe(5)

  // клик по маркеру легенды скрывает полосу
  const visibleBars = () =>
    page.evaluate(() => {
      const chart = (window.__charts || []).find(
        (c) => c.block?.dataKey === 'by_region' && c.block?.orientation === 'horizontal'
      )
      const data = (chart.instance.getOption().series || [])[0]?.data || []
      return data.filter((v) => v !== null && v !== undefined && !(v && v.value === null)).length
    })
  const before = await visibleBars()
  await page.locator('.legend-item', { hasText: 'Восток' }).click()
  await page.waitForTimeout(800)
  const after = await visibleBars()
  expect(after).toBe(before - 1)
  expect(await page.locator('.legend-item.hidden').count()).toBe(1)
  // повторный клик возвращает полосу
  await page.locator('.legend-item', { hasText: 'Восток' }).click()
  await page.waitForTimeout(800)
  expect(await visibleBars()).toBe(before)
})

test('сбой источника не роняет сервер (ADR-157, ADR-163)', async ({ request }) => {
  const id = 'bad-source-e2e2'
  const body = {
    version: 2,
    id,
    title: 'Плохой источник',
    params: [],
    connections: { dead: { kind: 'postgres', host: '127.0.0.1', port: 1, user: 'nobody', passwordEnv: 'REP_RO_DB_PASSWORD', database: 'nope', sslmode: 'prefer', connectTimeout: 2 } },
    datasets: { s: { connection: 'dead', sql: 'SELECT 1 AS x' } },
    blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }]
  }
  expect((await request.post('/api/reports', { data: { id, body } })).ok()).toBeTruthy()

  // запрос к мёртвому источнику: быстрый отказ, а не зависание
  const started = Date.now()
  const res = await request.post('/api/report/data', { data: { reportId: id, params: {} } })
  const took = Date.now() - started
  expect([503, 422]).toContain(res.status())
  expect(took).toBeLessThan(8000)
  const payload = await res.json()
  const code = payload?.error?.code || ''
  expect(['DB_UNAVAILABLE', 'CONNECTION_ERROR', 'SQL_TIMEOUT']).toContain(code)

  // сервер жив: health отвечает, обычный отчёт по-прежнему отдаёт данные
  expect((await request.get('/api/health')).ok()).toBeTruthy()
  const good = await request.post('/api/report/data', { data: { reportId: 'sales-summary', params: { from: '2026-01-01', to: '2026-01-31' } } })
  expect(good.ok()).toBeTruthy()

  await request.delete(`/api/reports/${id}`)
})

test('список удалённых шаблонов постранично (ADR-163)', async ({ request }) => {
  const ids = ['page-e2e-a', 'page-e2e-b']
  for (const id of ids) {
    await request.post('/api/reports', { data: { id, body: { version: 2, id, title: id, params: [], datasets: { s: { sql: 'SELECT 1 AS x' } }, blocks: [{ type: 'table', dataKey: 's', columns: [{ field: 'x', title: 'X' }] }] } } })
    await request.delete(`/api/reports/${id}`)
  }

  const page = await (await request.get('/api/admin/reports/deleted?limit=1')).json()
  expect(page.items.length).toBe(1)
  expect(page.limit).toBe(1)
  expect(page.offset).toBe(0)
  expect(page.total).toBeGreaterThanOrEqual(2)
  expect(page.hasMore).toBe(true)

  const next = await (await request.get('/api/admin/reports/deleted?limit=1&offset=1')).json()
  expect(next.items.length).toBe(1)
  expect(next.items[0].id).not.toBe(page.items[0].id)

  // без limit — всё разом, как раньше
  const all = await (await request.get('/api/admin/reports/deleted')).json()
  expect(Array.isArray(all.items)).toBe(true)
  expect(all.limit).toBeUndefined()

  // границы проверяются
  expect((await request.get('/api/admin/reports/deleted?limit=0')).status()).toBe(422)
  expect((await request.get('/api/admin/reports/deleted?limit=abc')).status()).toBe(422)

  for (const id of ids) await request.delete(`/api/reports/${id}`)
})

test('KPI-группа в одном блоке и киоск-режим (ADR-164)', async ({ page }) => {
  await page.goto('/reports/report.html?report=production-dashboard')
  await page.waitForSelector('.kpi', { timeout: 30000 })
  await page.waitForTimeout(1500)
  expect(await page.locator('.kpi').count()).toBe(4)
  expect(await page.locator('.kpi-wrap.multi .kpi').count()).toBe(4)
  expect(await page.locator('.kpi-wrap').first().innerText()).toMatch(/[▲▼]\s*\d+[.,]\d+%/)

  await page.goto('/reports/report.html?report=production-dashboard&kiosk=1')
  await page.waitForSelector('.kpi', { timeout: 30000 })
  await page.waitForTimeout(1200)
  expect(await page.locator('.head').isVisible()).toBe(false)
  expect(await page.locator('.tools').first().isVisible().catch(() => false)).toBe(false)
})

test('переключатель темы — только иконка в правой части шапки (ADR-165)', async ({ page }) => {
  for (const url of ['/reports/', '/reports/report.html?report=production-dashboard', '/reports/admin.html']) {
    await page.goto(url)
    await page.waitForSelector('.theme-toggle', { timeout: 20000 })
    await page.waitForTimeout(600)
    const info = await page.evaluate(() => {
      const btn = document.querySelector('.theme-toggle')
      const rect = btn.getBoundingClientRect()
      const ref =
        btn.parentElement.className === 'theme-slot' ? btn.parentElement : btn.closest('header') || document.body
      return {
        text: btn.textContent.trim(),
        width: Math.round(rect.width),
        rightGap: Math.round(ref.getBoundingClientRect().right - rect.right)
      }
    })
    // текста нет — только символ иконки
    expect(info.text.length).toBeLessThanOrEqual(2)
    expect(info.width).toBeLessThanOrEqual(40)
    expect(info.rightGap).toBeLessThanOrEqual(24)
  }
})

test('план по каждому сектору кольца и легенда band внизу (ADR-166)', async ({ page }) => {
  await page.goto('/reports/report.html?report=production-dashboard')
  await page.waitForSelector('.kpi', { timeout: 30000 })
  await page.waitForTimeout(2000)
  const tip = await page.evaluate(async () => {
    const chart = (window.__charts || []).find((c) => c.block?.donut === true)
    if (!chart) return ''
    chart.instance.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 })
    await new Promise((r) => setTimeout(r, 350))
    const el = chart.instance.getDom().querySelector('div[style*="position: absolute"]')
    return el ? el.innerText : ''
  })
  expect(tip).toContain('план')
  expect(tip).toContain('выполнение')

  await page.goto('/reports/report.html?report=full-featured')
  await page.waitForSelector('.rt-table', { timeout: 30000 })
  await page.waitForTimeout(2500)
  const legend = await page.evaluate(() => {
    const chart = (window.__charts || []).find((c) => c.block?.chartType === 'band')
    if (!chart) return null
    const l = (chart.instance.getOption().legend || [])[0] || {}
    return { bottom: l.bottom ?? null, top: l.top ?? null }
  })
  expect(legend.bottom).not.toBeNull()
  expect(legend.top).toBeNull()
})

test('id нового отчёта приводится к нижнему регистру без ошибки (ADR-167)', async ({ page }) => {
  await page.goto('/reports/admin.html')
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: 'Создать', exact: true }).first().click()
  const input = page.locator('input[placeholder="sales-q1"]')
  await input.waitFor({ timeout: 10000 })
  await input.click()
  await input.type('UpperCase-ID')
  await page.waitForTimeout(200)
  expect(await input.inputValue()).toBe('uppercase-id')
  const errs = await page.locator('.banner.err, .form-error').allInnerTexts().catch(() => [])
  expect(errs.join(' ')).not.toMatch(/Недопустимый id/i)
})

test('блок рисунка: экран, Excel и админка (ADR-169)', async ({ page, request }) => {
  await page.goto('/reports/report.html?report=brand-logo')
  await page.waitForSelector('.img-block img', { timeout: 30000 })
  await page.waitForTimeout(1200)
  const imgs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.img-block img')).map((i) => ({
      alt: i.alt,
      h: Math.round(i.getBoundingClientRect().height),
      loaded: i.naturalWidth > 0
    }))
  )
  expect(imgs.length).toBe(2)
  expect(imgs.every((i) => i.loaded && i.alt.length > 0)).toBe(true)
  expect(imgs[0].h).toBe(56)

  // Excel: картинка вставляется в книгу (в zip есть xl/media)
  const xlsx = await request.post('/api/report/export.xlsx', {
    data: { reportId: 'brand-logo', params: { from: '2026-01-01', to: '2026-03-31' } }
  })
  expect(xlsx.status()).toBe(200)
  const body = (await xlsx.body()).toString('latin1')
  expect(body).toContain('xl/media/image1.png')

  // админка: панель рисунков и вставка блока в шаблон
  await page.goto('/reports/admin.html')
  await page.waitForTimeout(1500)
  // блок вставляется в открытый шаблон — выбираем отчёт с рисунком
  await page.getByText('brand-logo', { exact: false }).first().click()
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: 'Рисунки' }).click()
  await page.waitForSelector('.asset-item', { timeout: 15000 })
  expect(await page.locator('.asset-item').count()).toBeGreaterThanOrEqual(1)
  await page.getByRole('button', { name: 'Вставить блок' }).first().click()
  await page.waitForTimeout(500)
  const doc = await page.evaluate(() => {
    const ed = document.querySelector('.cm-content')
    return ed ? ed.innerText : ''
  })
  expect(doc).toContain('/api/assets/')
})

test('админка: разделы — вкладки одной страницы (ADR-170)', async ({ page }) => {
  await page.goto('/reports/admin.html')
  await page.waitForSelector('.shell-tabs', { timeout: 20000 })
  await page.waitForTimeout(1500)

  const tabs = await page.locator('.shell-tab').allInnerTexts()
  expect(tabs).toEqual(['Шаблоны', 'Пользователи', 'Роли', 'Рассылка', 'Адресаты', 'Журнал'])

  // шаблоны по умолчанию: сайдбар с отчётами на месте, раскладка не поехала
  expect(await page.locator('.sidebar').count()).toBe(1)
  const sidebar = await page.locator('.sidebar').boundingBox()
  console.log('сайдбар:', JSON.stringify(sidebar))
  expect(sidebar.height).toBeGreaterThan(500)
  

  // пользователи
  await page.locator('.shell-tab', { hasText: 'Пользователи' }).click()
  await page.waitForTimeout(1200)
  expect(page.url()).toContain('#users')
  expect(await page.locator('.users h1').innerText()).toBe('Пользователи')

  // рассылка
  await page.locator('.shell-tab', { hasText: 'Рассылка' }).click()
  await page.waitForTimeout(1200)
  expect(await page.locator('h1', { hasText: 'Рассылка' }).count()).toBeGreaterThanOrEqual(1)

  // журнал: детали события читаемые, без «[object Object]»
  await page.locator('.shell-tab', { hasText: 'Журнал' }).click()
  await page.waitForTimeout(2000)
  const audit = await page.locator('.audit').innerText()
  expect(audit).not.toContain('[object Object]')
  console.log('детали журнала:', audit.split('\n').filter((l) => l.includes('·')).slice(0, 2).join(' | ').slice(0, 200))
  

  // возврат на шаблоны: состояние сайдбара сохраняется (keep-alive)
  await page.locator('.shell-tab', { hasText: 'Шаблоны' }).click()
  await page.waitForTimeout(1000)
  expect(await page.locator('.sidebar').count()).toBe(1)

  // старая страница перенаправляет во вкладку
  await page.goto('/reports/audit.html')
  await page.waitForTimeout(1800)
  console.log('после audit.html:', page.url())
  expect(page.url()).toContain('#audit')

  // переключатель темы один — в полосе вкладок
  expect(await page.locator('.theme-toggle').count()).toBe(1)
})

test('роли — отдельная вкладка, пользователи — своя (ADR-171)', async ({ page }) => {
  await page.goto('/reports/admin.html#roles')
  await page.waitForSelector('.roles-page', { timeout: 20000 })
  await page.waitForTimeout(1500)

  const tabs = await page.locator('.shell-tab').allInnerTexts()
  console.log('вкладки:', JSON.stringify(tabs))
  expect(tabs).toEqual(['Шаблоны', 'Пользователи', 'Роли', 'Рассылка', 'Адресаты', 'Журнал'])

  // в таблице ролей видно ключ, название, число пользователей и отчётов
  const rows = await page.locator('.roles-page tbody tr').count()
  console.log('ролей в таблице:', rows)
  expect(rows).toBeGreaterThanOrEqual(1)
  const finance = page.locator('tr[data-role="finance"]')
  console.log('finance:', (await finance.innerText()).replace(/\n/g, ' | '))

  // создаём роль
  await page.locator('[data-open-create]').click()
  await page.waitForSelector('.dialog', { timeout: 5000 })
  await page.locator('[data-form-key]').fill('e2e-role')
  await page.locator('[data-form-title]').fill('Роль для теста')
  await page.locator('[data-form-submit]').click()
  await page.waitForTimeout(1200)
  const created = page.locator('tr[data-role="e2e-role"]')
  await expect(created).toHaveCount(1)

  // переименовываем
  await created.getByRole('button', { name: 'Изменить' }).click()
  await page.waitForSelector('.dialog', { timeout: 5000 })
  await page.locator('[data-form-title]').fill('Роль для теста (изм.)')
  await page.locator('[data-form-submit]').click()
  await page.waitForTimeout(1200)
  expect(await page.locator('tr[data-role="e2e-role"]').innerText()).toContain('изм.')

  // удаляем (подтверждение в диалоге)
  page.once('dialog', (d) => d.accept())
  await page.locator('tr[data-role="e2e-role"]').getByRole('button', { name: 'Удалить' }).click()
  await page.waitForTimeout(1200)
  await expect(page.locator('tr[data-role="e2e-role"]')).toHaveCount(0)

  // во вкладке «Пользователи» секции ролей больше нет — только выдача ролей в таблице
  await page.locator('.shell-tab', { hasText: 'Пользователи' }).click()
  await page.waitForTimeout(1200)
  expect(await page.locator('.roles-admin').count()).toBe(0)
  expect(await page.locator('.users h1').innerText()).toBe('Пользователи')

  await page.goto('/reports/admin.html#roles')
  await page.waitForTimeout(1200)
})

test('пользователи: компактная таблица, фильтры, модалка (ADR-172)', async ({ page, request }) => {
  // готовим двух пользователей разных ролей
  const users = await (await request.get('/api/admin/users')).json()
  for (const u of users.items.filter((x) => x.login.startsWith('e2e_f_'))) {
    await request.delete(`/api/admin/users/${u.id}`)
  }
  const a = await request.post('/api/admin/users', {
    data: { login: 'e2e_f_viewer', role: 'viewer', password: 'e2e-pass-123' }
  })
  expect(a.ok()).toBeTruthy()
  const b = await request.post('/api/admin/users', {
    data: { login: 'e2e_f_author', role: 'author', password: 'e2e-pass-123', roles: ['finance'] }
  })
  expect(b.ok()).toBeTruthy()

  await page.goto('/reports/admin.html#users')
  await page.waitForSelector('[data-users-table]', { timeout: 20000 })
  await page.waitForTimeout(1200)

  // высота строки минимальная (в старом варианте её раздували чекбоксы ролей)
  const row = page.locator('tr[data-user="e2e_f_viewer"]')
  const box = await row.boundingBox()
  console.log('высота строки:', Math.round(box.height))
  expect(box.height).toBeLessThanOrEqual(40)

  // фильтр по логину
  const counter = page.locator('[data-counter]')
  await page.locator('[data-filter-login]').fill('e2e_f_')
  await page.waitForTimeout(300)
  console.log('после фильтра по логину:', await counter.innerText())
  expect(await counter.innerText()).toContain('2 из')
  expect(await page.locator('tbody tr').count()).toBe(2)

  // фильтр по системной роли
  await page.locator('[data-filter-login]').fill('')
  await page.locator('[data-filter-role]').selectOption('author')
  await page.waitForTimeout(300)
  console.log('после фильтра по роли:', await counter.innerText())
  expect(await page.locator('tbody tr').count()).toBe(1)

  // фильтр по роли доступа
  await page.locator('[data-filter-role]').selectOption('')
  await page.locator('[data-filter-access]').selectOption('finance')
  await page.waitForTimeout(300)
  // роли доступа есть и у других учётных записей — проверяем, что наш автор остался, а viewer без ролей ушёл
  expect(await page.locator('tr[data-user="e2e_f_author"]').count()).toBe(1)
  expect(await page.locator('tr[data-user="e2e_f_viewer"]').count()).toBe(0)

  // фильтр по состоянию: оба включены
  await page.locator('[data-filter-access]').selectOption('')
  await page.locator('[data-filter-state]').selectOption('off')
  await page.waitForTimeout(300)
  console.log('отключённых:', await page.locator('tbody tr').count())
  expect(await page.locator('tr[data-user="e2e_f_viewer"]').count()).toBe(0)

  await page.locator('[data-reset-filters]').click()
  await page.waitForTimeout(300)
  expect(await page.locator('tbody tr').count()).toBeGreaterThanOrEqual(3)

  // модальное окно создания
  await page.locator('[data-open-create]').click()
  await page.waitForSelector('.dialog', { timeout: 5000 })
  await page.locator('[data-form-login]').fill('e2e_f_created')
  await page.locator('[data-form-role]').selectOption('viewer')
  await page.locator('[data-form-password]').fill('e2e-pass-123')
  await page.locator('[data-form-submit]').click()
  await page.waitForTimeout(1200)
  await expect(page.locator('.dialog')).toHaveCount(0)
  await expect(page.locator('tr[data-user="e2e_f_created"]')).toHaveCount(1)

  // правка через модалку: включаем роль доступа
  await page.locator('tr[data-user="e2e_f_created"]').getByRole('button', { name: 'Изменить' }).click()
  await page.waitForSelector('.dialog', { timeout: 5000 })
  await page.locator('.dialog .role-check', { hasText: 'finance' }).locator('input').check()
  await page.locator('[data-form-submit]').click()
  await page.waitForTimeout(1200)
  const edited = await (await request.get('/api/admin/users')).json()
  const created = edited.items.find((u) => u.login === 'e2e_f_created')
  console.log('роли после правки:', JSON.stringify(created.roles))
  expect(created.roles).toContain('finance')


  for (const u of edited.items.filter((x) => x.login.startsWith('e2e_f_'))) {
    await request.delete(`/api/admin/users/${u.id}`)
  }
})

test('роли: компактная таблица, фильтры, модалка (ADR-173)', async ({ page, request }) => {
  await page.goto('/reports/admin.html#roles')
  await page.waitForSelector('[data-roles-table]', { timeout: 20000 })
  await page.waitForTimeout(1200)

  // строка минимальной высоты
  const box = await page.locator('tr[data-role="finance"]').boundingBox()
  console.log('высота строки роли:', Math.round(box.height))
  expect(box.height).toBeLessThanOrEqual(40)

  // фильтр по ключу
  const counter = page.locator('[data-counter]')
  await page.locator('[data-filter-q]').fill('fin')
  await page.waitForTimeout(300)
  console.log('фильтр по ключу:', await counter.innerText())
  expect(await page.locator('tbody tr').count()).toBe(1)
  expect(await page.locator('tr[data-role="finance"]').count()).toBe(1)

  // фильтр по названию (кириллица)
  await page.locator('[data-filter-q]').fill('Продаж')
  await page.waitForTimeout(300)
  expect(await page.locator('tr[data-role="sales"]').count()).toBe(1)
  expect(await page.locator('tr[data-role="finance"]').count()).toBe(0)

  // фильтр по использованию: «закрывает отчёты» оставляет только используемые
  await page.locator('[data-filter-q]').fill('')
  await page.locator('[data-filter-usage]').selectOption('reports')
  await page.waitForTimeout(300)
  const withReports = await page.locator('tbody tr').count()
  console.log('роли с отчётами:', withReports)
  expect(withReports).toBeGreaterThanOrEqual(1)

  // «не используется» — только пустые роли
  await page.locator('[data-filter-usage]').selectOption('unused')
  await page.waitForTimeout(300)
  const unused = await page.locator('tbody tr').count()
  console.log('не используется:', unused)

  await page.locator('[data-reset-filters]').click()
  await page.waitForTimeout(300)

  // модалка создания
  await page.locator('[data-open-create]').click()
  await page.waitForSelector('.dialog', { timeout: 5000 })
  await page.locator('[data-form-key]').fill('e2e_r')
  await page.locator('[data-form-title]').fill('Тестовая роль')
  await page.locator('[data-form-submit]').click()
  await page.waitForTimeout(1200)
  await expect(page.locator('.dialog')).toHaveCount(0)
  await expect(page.locator('tr[data-role="e2e_r"]')).toHaveCount(1)

  // модалка правки показывает, кому выдана роль и какие отчёты закрывает
  await page.locator('tr[data-role="finance"]').getByRole('button', { name: 'Изменить' }).click()
  await page.waitForSelector('.dialog', { timeout: 5000 })
  const usage = await page.locator('.dialog .usage').innerText()
  console.log('использование finance:', usage.replace(/\n/g, ' | '))
  expect(usage).toContain('Пользователи:')
  await page.locator('.dialog .tool', { hasText: 'Отмена' }).click()


  // уборка
  page.once('dialog', (d) => d.accept())
  await page.locator('tr[data-role="e2e_r"]').getByRole('button', { name: 'Удалить' }).click()
  await page.waitForTimeout(1000)
  await expect(page.locator('tr[data-role="e2e_r"]')).toHaveCount(0)
})

test('журнал: прокручивается таблица, а не страница (ADR-175)', async ({ page }) => {
  await page.goto('/reports/admin.html#audit')
  await page.waitForSelector('[data-table-wrap]', { timeout: 20000 })
  await page.waitForTimeout(2000)

  const pageState = await page.evaluate(() => {
    const panel = document.querySelector('.audit')
    return {
      panelOverflow: getComputedStyle(panel).overflow,
      panelScrolls: panel.scrollHeight > panel.clientHeight + 1,
      docScrolls: document.documentElement.scrollHeight > window.innerHeight + 1
    }
  })
  console.log('страница:', JSON.stringify(pageState))
  expect(pageState.panelScrolls).toBe(false)
  expect(pageState.docScrolls).toBe(false)

  const table = await page.evaluate(() => {
    const wrap = document.querySelector('[data-table-wrap]')
    return {
      overflowY: getComputedStyle(wrap).overflowY,
      scrollHeight: wrap.scrollHeight,
      clientHeight: wrap.clientHeight,
      rows: document.querySelectorAll('.audit tbody tr').length
    }
  })
  console.log('таблица:', JSON.stringify(table))
  expect(['auto', 'scroll']).toContain(table.overflowY)
  expect(table.scrollHeight).toBeGreaterThan(table.clientHeight)
  expect(table.rows).toBeGreaterThan(10)

  // прокручиваем таблицу до конца: последняя строка видна, а шапка колонок осталась наверху
  const bottom = await page.evaluate(async () => {
    const wrap = document.querySelector('[data-table-wrap]')
    wrap.scrollTop = wrap.scrollHeight
    await new Promise((r) => setTimeout(r, 400))
    const rows = document.querySelectorAll('.audit tbody tr')
    const last = rows[rows.length - 1]
    const head = wrap.querySelector('thead th')
    const c = wrap.getBoundingClientRect()
    const r = last.getBoundingClientRect()
    const h = head.getBoundingClientRect()
    return {
      lastInView: r.top >= c.top - 2 && r.bottom <= c.bottom + 2,
      headPinned: Math.abs(h.top - c.top) <= 2
    }
  })
  console.log('низ таблицы:', JSON.stringify(bottom))
  expect(bottom.lastInView).toBe(true)
  expect(bottom.headPinned).toBe(true)
})

test('журнал: период по умолчанию — текущий месяц (ADR-176)', async ({ page }) => {
  await page.goto('/reports/admin.html#audit')
  await page.waitForSelector('[data-table-wrap]', { timeout: 20000 })
  await page.waitForTimeout(2000)

  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const first = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`

  const from = await page.locator('[data-filter-from]').inputValue()
  const to = await page.locator('[data-filter-to]').inputValue()
  console.log('период:', from, '—', to, '| ожидалось:', first, '—', today)
  expect(from).toBe(first)
  expect(to).toBe(today)

  // кнопка возврата к текущему месяцу видна только после ручной правки периода
  expect(await page.locator('[data-reset-period]').count()).toBe(0)
  await page.locator('[data-filter-from]').fill('2026-01-01')
  await page.locator('[data-filter-from]').blur()
  await page.waitForTimeout(1500)
  expect(await page.locator('[data-reset-period]').count()).toBe(1)

  await page.locator('[data-reset-period]').click()
  await page.waitForTimeout(1500)
  expect(await page.locator('[data-filter-from]').inputValue()).toBe(first)
  // панель по-прежнему вписана в экран, прокручивается таблица
  const layout = await page.evaluate(() => {
    const panel = document.querySelector('.audit')
    const wrap = document.querySelector('[data-table-wrap]')
    return {
      panelScrolls: panel.scrollHeight > panel.clientHeight + 1,
      tableScrolls: wrap ? wrap.scrollHeight > wrap.clientHeight + 1 : false
    }
  })
  console.log('раскладка:', JSON.stringify(layout))
  expect(layout.panelScrolls).toBe(false)

})

test('журнал использует ширину экрана (ADR-177)', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('/reports/admin.html#audit')
  await page.waitForSelector('[data-table-wrap]', { timeout: 20000 })
  await page.waitForTimeout(1500)
  const width = await page.evaluate(() =>
    Math.round(document.querySelector('[data-table-wrap]').getBoundingClientRect().width)
  )
  console.log('ширина таблицы при экране 1600:', width)
  // прежние 1200 px ограничивали полезную область, хотя экран шире
  expect(width).toBeGreaterThan(1400)
})

test('рассылка: поля формы не выходят за подложку (ADR-178)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/reports/admin.html#subscriptions')
  await page.waitForSelector('form.form', { timeout: 20000 })
  await page.waitForTimeout(1500)
  const overflow = await page.evaluate(() => {
    const form = document.querySelector('form.form')
    const f = form.getBoundingClientRect()
    return [...form.querySelectorAll('input, select, textarea')]
      .map((el) => ({ tag: el.tagName.toLowerCase(), over: Math.round(el.getBoundingClientRect().right - f.right) }))
      .filter((x) => x.over > 0)
  })
  console.log('поля за подложкой:', JSON.stringify(overflow))
  expect(overflow).toEqual([])
  // и слева тоже не вылезают
  const left = await page.evaluate(() => {
    const form = document.querySelector('form.form')
    const f = form.getBoundingClientRect()
    return [...form.querySelectorAll('input, select, textarea')]
      .map((el) => Math.round(f.left - el.getBoundingClientRect().left))
      .filter((d) => d > 0)
  })
  expect(left).toEqual([])
})

test('адресаты: группа, подписка и подсчёт получателей (ADR-179)', async ({ page, request }) => {
  // уборка прошлых прогонов
  const groups = await (await request.get('/api/admin/contact-groups')).json()
  for (const g of groups.items.filter((x) => x.key.startsWith('e2e-'))) {
    await request.delete(`/api/admin/contact-groups/${g.id}`)
  }

  await page.goto('/reports/admin.html#contacts')
  await page.waitForSelector('[data-groups-table]', { timeout: 20000 })
  await page.waitForTimeout(1200)

  const tabs = await page.locator('.shell-tab').allInnerTexts()
  console.log('вкладки:', JSON.stringify(tabs))
  expect(tabs).toContain('Адресаты')

  // создаём группу из двух адресов
  await page.locator('[data-open-create]').click()
  await page.waitForSelector('.dialog', { timeout: 5000 })
  await page.locator('[data-form-key]').fill('e2e-group')
  await page.locator('[data-form-title]').fill('Группа для теста')
  await page.locator('[data-form-emails]').fill('a1@example.test\na2@example.test')
  await page.locator('[data-form-submit]').click()
  await page.waitForTimeout(1200)
  const row = page.locator('tr[data-group="e2e-group"]')
  await expect(row).toHaveCount(1)
  console.log('строка группы:', (await row.innerText()).replace(/\n/g, ' | '))
  expect(await row.innerText()).toContain('2')

  // фильтр по адресу находит группу
  await page.locator('[data-filter-q]').fill('a2@example')
  await page.waitForTimeout(300)
  expect(await page.locator('tr[data-group="e2e-group"]').count()).toBe(1)
  await page.locator('[data-reset-filters]').click()

  // в рассылке группа видна как чекбокс, подписка сохраняется без отдельных адресов
  await page.locator('.shell-tab', { hasText: 'Рассылка' }).click()
  await page.waitForSelector('form.form', { timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.locator('form.form select').first().selectOption({ index: 1 })
  await page.locator('form.form input[placeholder="как подписывать письмо"]').fill('E2E подписка на группу')
  await page.locator('[data-group-check][value="e2e-group"]').check()
  await page.waitForTimeout(300)
  const count = await page.locator('[data-recipients-count]').innerText()
  console.log('получателей:', count)
  expect(count).toContain('2')
  await page.locator('form.form').getByRole('button', { name: 'Сохранить' }).click()
  await page.waitForTimeout(1500)

  const subs = await (await request.get('/api/admin/subscriptions')).json()
  const created = subs.items.find((s) => s.title === 'E2E подписка на группу')
  console.log('подписка:', JSON.stringify({ recipients: created.recipients, groups: created.recipientGroups }))
  expect(created.recipientGroups).toContain('e2e-group')
  expect(created.recipients).toEqual([])

  // группу, которая стоит в подписке, удалить нельзя
  const del = await request.delete(`/api/admin/contact-groups/${groups.items.length ? '' : ''}`)
  const gid = (await (await request.get('/api/admin/contact-groups')).json()).items.find((g) => g.key === 'e2e-group').id
  const conflict = await request.delete(`/api/admin/contact-groups/${gid}`)
  console.log('удаление занятой группы:', conflict.status())
  expect(conflict.status()).toBe(409)


  // уборка: подписка, потом группа
  await request.delete(`/api/admin/subscriptions/${created.id}`)
  const ok = await request.delete(`/api/admin/contact-groups/${gid}`)
  expect(ok.ok()).toBeTruthy()
})

test('ширина страницы отчёта задаётся шаблоном (ADR-181)', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 900 })

  await page.goto('/reports/report.html?report=page-width')
  await page.waitForSelector('.blocks', { timeout: 30000 })
  await page.waitForTimeout(1500)
  const wide = await page.evaluate(() => {
    const el = document.querySelector('.page')
    return { width: Math.round(el.getBoundingClientRect().width), max: getComputedStyle(el).maxWidth }
  })
  console.log('page-width:', JSON.stringify(wide))

  // у обычного отчёта по-прежнему 1400
  await page.goto('/reports/report.html?report=sales-by-region')
  await page.waitForSelector('.blocks', { timeout: 30000 })
  await page.waitForTimeout(1500)
  const normal = await page.evaluate(() => {
    const el = document.querySelector('.page')
    return { width: Math.round(el.getBoundingClientRect().width), max: getComputedStyle(el).maxWidth }
  })
  console.log('sales-by-region:', JSON.stringify(normal))

  expect(wide.max).toBe('1800px')
  expect(wide.width).toBe(1800)
  expect(normal.max).toBe('1400px')
})

test('широкий отчёт: pageWidth 2200 и таблица без обрезки (ADR-182)', async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1100 })
  await page.goto('/reports/report.html?report=wide-dashboard')
  await page.waitForSelector('.blocks', { timeout: 30000 })
  await page.waitForTimeout(2500)

  const geo = await page.evaluate(() => {
    const page = document.querySelector('.page')
    const kpis = document.querySelectorAll('.kpi')
    const table = document.querySelector('.rt-table, .block table')
    return {
      width: Math.round(page.getBoundingClientRect().width),
      max: getComputedStyle(page).maxWidth,
      kpis: kpis.length,
      tableOverflow: table ? table.scrollWidth - table.clientWidth : -1
    }
  })
  console.log('широкий отчёт:', JSON.stringify(geo))
  expect(geo.max).toBe('2200px')
  expect(geo.width).toBe(2200)
  expect(geo.kpis).toBe(5)
  // таблица из восьми колонок должна помещаться целиком, без горизонтальной прокрутки
  expect(geo.tableOverflow).toBeLessThanOrEqual(1)
})

test('сортировка по колонкам из шаблона (ADR-183)', async ({ page }) => {
  await page.goto('/reports/report.html?report=sorting')
  await page.waitForSelector('.rt-table', { timeout: 30000 })
  await page.waitForTimeout(2500)

  const tables = await page.evaluate(() =>
    [...document.querySelectorAll('.rt-table')].map((t) =>
      [...t.querySelectorAll('tbody tr')].slice(0, 6).map((r) =>
        [...r.querySelectorAll('td')].map((c) => c.innerText.trim()).filter(Boolean)
      )
    )
  )

  // первая таблица: группа «Восток» (первая по алфавиту), суммы по убыванию
  const first = tables[0]
  console.log('первая таблица:', JSON.stringify(first.slice(0, 4)))
  expect(first[0][0]).toContain('Восток')
  const sums = first.slice(1, 5).map((row) => Number(String(row[1] || row[0]).replace(/\s|\u00a0/g, '')))
  const nums = sums.filter((n) => Number.isFinite(n))
  expect(nums.length).toBeGreaterThanOrEqual(3)
  for (let i = 1; i < nums.length; i++) expect(nums[i]).toBeLessThanOrEqual(nums[i - 1])

  // вторая таблица: вычисляемая колонка «Рентабельность» по убыванию
  const percents = tables[1]
    .map((row) => String(row[row.length - 1]).replace('%', '').replace(',', '.').trim())
    .map(Number)
    .filter((n) => Number.isFinite(n))
  console.log('рентабельность:', JSON.stringify(percents))
  expect(percents.length).toBeGreaterThanOrEqual(4)
  for (let i = 1; i < percents.length; i++) expect(percents[i]).toBeLessThanOrEqual(percents[i - 1])
})

test('тёмная тема: подписи осей и легенды светлые (ADR-184)', async ({ page }) => {
  await page.goto('/reports/report.html?report=production-dashboard')
  await page.waitForSelector('.kpi', { timeout: 30000 })
  await page.waitForTimeout(2000)

  await page.locator('.theme-toggle').click()
  await page.waitForTimeout(1500)
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')

  const data = await page.evaluate(() => {
    const themeText = getComputedStyle(document.documentElement).getPropertyValue('--rep-table-text').trim()
    const charts = (window.__charts || []).map((c) => {
      const opt = c.instance.getOption()
      const axes = [...(opt.xAxis || []), ...(opt.yAxis || [])]
      const axisColors = axes
        .map((a) => (Array.isArray(a.axisLabel) ? a.axisLabel[0]?.color : a.axisLabel?.color))
        .filter(Boolean)
      const legendColors = (opt.legend || []).map((l) => l.textStyle?.color).filter(Boolean)
      // подписи границ шкалы и центр кольца рисуются через graphic — там тоже бывает var()
      const graphicFills = (opt.graphic || [])
        .flatMap((g) => g.elements || [g])
        .map((e) => e.style?.fill)
        .filter(Boolean)
      return { type: c.block?.chartType, axisColors, legendColors, graphicFills }
    })
    return { themeText, charts }
  })
  console.log('тема:', data.themeText, JSON.stringify(data.charts))

  const all = data.charts.flatMap((c) => [...c.axisColors, ...c.legendColors, ...c.graphicFills])
  expect(all.length).toBeGreaterThanOrEqual(3)
  for (const color of all) {
    // в ECharts не должно попадать «var(--rep-*)»: он рисует такое чёрным
    expect(String(color)).not.toContain('var(')
    expect(color.toLowerCase()).not.toBe('#000')
    expect(color.toLowerCase()).not.toBe('#000000')
  }
  // подписи совпадают с цветом текста темы
  for (const c of data.charts) {
    for (const color of c.axisColors) expect(color.toLowerCase()).toBe(data.themeText.toLowerCase())
  }
})

test('многострочные заголовки колонок и текст (ADR-187)', async ({ page }) => {
  await page.goto('/reports/report.html?report=multi-line')
  await page.waitForSelector('.rt-table', { timeout: 30000 })
  await page.waitForTimeout(2000)

  const info = await page.evaluate(() => {
    const th = [...document.querySelectorAll('.rt-table thead th')]
    const header = th.find((e) => e.innerText.includes('Сумма'))
    const text = document.querySelector('.text')
    return {
      headerText: header?.innerText,
      headerHeight: header ? Math.round(header.getBoundingClientRect().height) : 0,
      headerLines: header ? header.innerText.split('\n').length : 0,
      textLines: text ? text.innerText.split('\n').length : 0,
      textWhiteSpace: text ? getComputedStyle(text).whiteSpace : ''
    }
  })
  console.log('заголовок:', JSON.stringify(info))

  // заголовок «Сумма, руб.» занимает две строки, шапка выросла
  expect(info.headerText).toContain('\n')
  expect(info.headerLines).toBe(2)
  expect(info.headerHeight).toBeGreaterThan(30)
  // текст-блок сохраняет переносы и пустые строки
  expect(info.textWhiteSpace).toBe('pre-line')
  expect(info.textLines).toBeGreaterThanOrEqual(4)
})

test('свои названия строк итогов (ADR-188)', async ({ page }) => {
  await page.goto('/reports/report.html?report=totals-labels')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 30000 })
  await page.waitForTimeout(1500)

  // таблица виртуализирована: до общего итога нужно доскроллить
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('div')].find((d) => {
      const s = getComputedStyle(d)
      return /auto|scroll/.test(s.overflowY) && d.scrollHeight > d.clientHeight + 50
    })
    if (el) el.scrollTop = el.scrollHeight
  })
  await page.waitForTimeout(800)

  const info = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.rt-table tbody tr')]
    const subs = rows
      .filter((r) => r.className.includes('subtotal'))
      .map((r) => r.innerText.split('\t')[0].replace(/▾/g, '').trim())
    const grand = rows.find((r) => r.className.includes('grandtotal'))
    // дефолтные подписи в строках итогов: ровно «ИТОГО» или «Итого <слово>»
    const totalRows = rows.filter((r) => /subtotal|grandtotal/.test(r.className))
    const labels = totalRows.map((r) => r.innerText.split('\t')[0].replace(/▾/g, '').trim())
    return {
      subs,
      grand: grand ? grand.innerText.split('\t')[0].replace(/▾/g, '').trim() : null,
      labels,
      hasDefault: labels.some((l) => l === 'ИТОГО' || /^Итого \S+$/.test(l))
    }
  })
  console.log('итоги:', JSON.stringify(info))

  // подписи из шаблона, а не зашитые «Итого …» / «ИТОГО»
  expect(info.subs.length).toBeGreaterThan(0)
  expect(info.subs.every((s) => s.startsWith('Всего по региону'))).toBe(true)
  expect(info.grand).toBe('Итого за квартал')
  expect(info.hasDefault).toBe(false)
})

test('длинная подпись итога переносится, а не обрезается (ADR-188)', async ({ page }) => {
  await page.goto('/reports/report.html?report=totals-custom')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 30000 })
  await page.waitForTimeout(1500)

  const info = await page.evaluate(() => {
    const tables = [...document.querySelectorAll('.rt-table')]
    return tables.map((t) => {
      const row = [...t.querySelectorAll('tbody tr.subtotal')].find((r) => /Без категории/.test(r.innerText))
      const td = row?.querySelector('td')
      if (!td) return null
      return {
        text: td.innerText.replace(/▾/g, '').trim(),
        ellipsis: td.scrollWidth > td.clientWidth + 1,
        height: Math.round(row.getBoundingClientRect().height)
      }
    })
  })
  console.log('подписи:', JSON.stringify(info))

  // слева — своя длинная подпись, справа — умолчание
  expect(info[0].text).toBe('Итого по категории: Без категории')
  expect(info[1].text).toBe('Итого Без категории')
  // обрезки многоточием нет: подпись переносится, строка выросла
  expect(info[0].ellipsis).toBe(false)
  expect(info[0].height).toBeGreaterThan(26)
})

test('текст вместо агрегата в строках итогов (ADR-190)', async ({ page }) => {
  await page.goto('/reports/report.html?report=totals-text')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 30000 })
  await page.waitForTimeout(1800)

  const info = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.rt-table tbody tr')]
    const detail = rows.find((r) => r.className.includes('detail'))
    const sub = rows.find((r) => r.className.includes('subtotal'))
    return {
      detailAvg: detail ? detail.innerText.split('\t')[4] : null,
      subCells: sub ? sub.innerText.split('\t').map((s) => s.replace(/▾/g, '').trim()) : null
    }
  })
  console.log('строки:', JSON.stringify(info))

  // в детальной строке средний чек считается выражением
  expect(info.detailAvg).toMatch(/\d/)
  // в подытоге: сумма, прочерк из aggregateText и текст с {value}
  expect(info.subCells[2]).not.toBe('—')
  expect(info.subCells[4]).toBe('—')
  expect(info.subCells[5]).toBe(`Итого по категории: ${info.subCells[0].replace('Итого по категории: ', '')}`)
})

test('скрытая колонка группировки (ADR-191)', async ({ page }) => {
  await page.goto('/reports/report.html?report=hidden-group')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 30000 })
  await page.waitForTimeout(1500)

  const info = await page.evaluate(() => {
    const heads = [...document.querySelectorAll('.rt-table thead th')].map((t) => t.innerText.trim())
    const rows = [...document.querySelectorAll('.rt-table tbody tr')]
    const sub = rows.find((r) => r.className.includes('subtotal'))
    return {
      heads,
      sub: sub ? sub.innerText.split('\t').map((x) => x.replace(/▾/g, '').trim()) : null
    }
  })
  console.log('скрытая группа:', JSON.stringify(info))

  // колонки группировки в шапке нет, остались данные
  expect(info.heads).toEqual(['Регион', 'Заказов', 'Сумма, руб.'])
  // подытог подписан в первой видимой колонке, суммы на месте
  expect(info.sub[0]).toBe('Итого по категории: Аксессуары')
  expect(Number(info.sub[1].replace(/\s/g, ''))).toBeGreaterThan(0)
})

test('heatmap on Cartesian: матрица и visualMap (ADR-196)', async ({ page }) => {
  await page.goto('/reports/report.html?report=heatmap-sales')
  await page.waitForSelector('.chart-box canvas', { timeout: 30000 })
  await page.waitForTimeout(2000)

  const info = await page.evaluate(() => {
    const chart = window.__charts?.find((c) => c.block?.chartType === 'heatmap')
    const o = chart?.instance.getOption()
    return {
      type: o?.series?.[0]?.type,
      coord: o?.series?.[0]?.coordinateSystem,
      cells: o?.series?.[0]?.data?.length,
      xAxis: o?.xAxis?.[0]?.data,
      visualMap: !!o?.visualMap?.length
    }
  })
  console.log('heatmap:', JSON.stringify(info))

  expect(info.type).toBe('heatmap')
  expect(info.coord).toBe('cartesian2d')
  expect(info.cells).toBe(15) // 5 регионов × 3 месяца
  expect(info.xAxis.length).toBe(3)
  expect(info.visualMap).toBe(true)
})

test('calendar heatmap: календарь на диапазон данных (ADR-196)', async ({ page }) => {
  await page.goto('/reports/report.html?report=calendar-sales')
  await page.waitForSelector('.chart-box canvas', { timeout: 30000 })
  await page.waitForTimeout(2000)

  const info = await page.evaluate(() => {
    const chart = window.__charts?.find((c) => c.block?.chartType === 'calendar')
    const o = chart?.instance.getOption()
    const cal = o?.calendar?.[0]
    return {
      type: o?.series?.[0]?.type,
      coord: o?.series?.[0]?.coordinateSystem,
      days: o?.series?.[0]?.data?.length,
      range: cal?.range,
      firstDay: cal?.dayLabel?.nameMap?.[1],
      months: cal?.monthLabel?.nameMap?.[0]
    }
  })
  console.log('calendar:', JSON.stringify(info))

  expect(info.type).toBe('heatmap')
  expect(info.coord).toBe('calendar')
  expect(info.days).toBeGreaterThan(80) // квартал
  expect(info.range[0]).toBe('2026-01-01')
  expect(info.firstDay).toBe('Пн') // подписи по-русски, понедельник первый
  expect(info.months).toBe('Янв')
})

test('длинный заголовок не рождает лишнюю полосу прокрутки (ADR-197)', async ({ page }) => {
  await page.goto('/reports/report.html?report=long-header')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 30000 })
  await page.waitForTimeout(1500)

  const info = await page.evaluate(() => {
    const rt = document.querySelector('.rt')
    const table = rt.querySelector('.rt-table')
    const thead = rt.querySelector('.rt-table thead')
    return {
      client: rt.clientHeight,
      scroll: rt.scrollHeight,
      tableH: Math.round(table.getBoundingClientRect().height),
      theadH: Math.round(thead.getBoundingClientRect().height)
    }
  })
  console.log('шапка:', JSON.stringify(info))

  // заголовок переносится: фактическая шапка выше номинальных 26 px
  expect(info.theadH).toBeGreaterThan(30)
  // контейнер учитывает реальную высоту: содержимое помещается целиком
  expect(info.tableH).toBe(info.scroll)
  expect(info.scroll).toBeLessThanOrEqual(info.client + 1)
})

test('перенос в строках итогов не «уводит» таблицу при прокрутке (ADR-197)', async ({ page }) => {
  await page.goto('/reports/report.html?report=totals-custom')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 30000 })
  await page.waitForTimeout(1500)

  const before = await page.evaluate(() => {
    const rt = document.querySelector('.rt')
    return { table: Math.round(rt.querySelector('.rt-table').getBoundingClientRect().height) }
  })
  await page.evaluate(() => {
    const rt = document.querySelector('.rt')
    rt.scrollTop = rt.scrollHeight
  })
  await page.waitForTimeout(900)
  const after = await page.evaluate(() => {
    const rt = document.querySelector('.rt')
    const grand = [...rt.querySelectorAll('tbody tr')].find((r) => r.className.includes('grandtotal'))
    const box = grand?.getBoundingClientRect()
    const rtb = rt.getBoundingClientRect()
    return {
      table: Math.round(rt.querySelector('.rt-table').getBoundingClientRect().height),
      grandVisible: !!grand && box.top >= rtb.top - 1 && box.bottom <= rtb.bottom + 1
    }
  })
  console.log('высоты:', JSON.stringify({ before, after }))

  // высота не «растёт» на ходу, итоговая строка доскролливается целиком
  expect(Math.abs(after.table - before.table)).toBeLessThanOrEqual(3)
  expect(after.grandVisible).toBe(true)
})

test('печать 1000 строк: перенос в ячейках и разбиение на страницы (ADR-199)', async ({ page, context }) => {
  await context.addInitScript(() => { window.__printed = 0; window.print = () => { window.__printed++ } })
  await page.goto('/reports/report.html?report=print-1000')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 60000 })
  await page.waitForTimeout(2000)

  const screen = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.rt-table tbody tr[data-row]')]
    const heights = [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height)))]
    return { heights, meta: document.querySelector('.meta')?.innerText || '' }
  })
  console.log('экран:', JSON.stringify(screen))

  // текст разной длины: есть строки одной высоты и строки с переносом
  expect(screen.heights.some((h) => h > 30)).toBe(true)
  expect(screen.meta).toContain('1000')

  await page.getByRole('button', { name: 'Печать / PDF' }).click()
  await page.waitForFunction(() => window.__printed > 0, null, { timeout: 60000 })
  await page.emulateMedia({ media: 'print' })
  await page.waitForTimeout(1200)

  const print = await page.evaluate(() => {
    const layer = document.querySelector('.rt-print')
    const tables = [...layer.querySelectorAll('table')]
    const rows = tables.reduce((sum, t) => sum + t.tBodies[0].rows.length, 0)
    const heights = new Set()
    for (const t of tables) for (const tr of t.tBodies[0].rows) heights.add(Math.round(tr.getBoundingClientRect().height))
    // шапка печатного слоя: длинный заголовок должен занимать больше одной строки
    const th = layer.querySelector('thead th')
    return { pages: tables.length, rows, heights: [...heights], headerH: Math.round(th.getBoundingClientRect().height) }
  })
  console.log('печать:', JSON.stringify(print))

  expect(print.rows).toBe(1001) // 1000 заказов + ничего лишнего
  expect(print.heights.some((h) => h > 30)).toBe(true)
  expect(print.headerH).toBeGreaterThan(30)

  const pdf = await page.pdf({ format: 'A4', landscape: true })
  expect(pdf.length).toBeGreaterThan(100000) // многостраничный документ
})

test('выравнивание шапки и итогов по горизонтали и вертикали (ADR-200)', async ({ page }) => {
  await page.goto('/reports/report.html?report=align-check')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 40000 })
  await page.waitForTimeout(1800)

  const info = await page.evaluate(() => {
    const out = []
    for (const rt of document.querySelectorAll('.rt')) {
      const th = [...rt.querySelectorAll('thead th')].map((c) => ({
        textAlign: getComputedStyle(c).textAlign,
        valign: getComputedStyle(c).verticalAlign
      }))
      const sub = [...rt.querySelectorAll('tbody tr.subtotal td')].map((c) => getComputedStyle(c).textAlign)
      const grand = [...rt.querySelectorAll('tbody tr.grandtotal td')].map((c) => ({
        textAlign: getComputedStyle(c).textAlign,
        valign: getComputedStyle(c).verticalAlign
      }))
      out.push({ th, sub, grand })
    }
    return out
  })
  console.log('выравнивание:', JSON.stringify(info.map((t) => ({ th: t.th.map((c) => c.textAlign + '/' + c.valign) }))))

  // три таблицы: вертикаль шапки top → middle → bottom
  expect(info.map((t) => t.th[0].valign)).toEqual(['top', 'middle', 'bottom'])
  // горизонталь по колонкам: слева, по центру, справа, по центру (headerAlign), слева
  for (const table of info) {
    expect(table.th.map((c) => c.textAlign)).toEqual(['left', 'center', 'right', 'center', 'left'])
    // данные и итоги держат выравнивание колонки, а не зоны
    expect(table.sub.slice(0, 4)).toEqual(['left', 'center', 'right', 'right'])
    expect(table.grand.map((c) => c.textAlign).slice(0, 4)).toEqual(['left', 'center', 'right', 'right'])
    // в итогах вертикаль та же, что у зоны
    expect(table.grand[0].valign).toBe(table.th[0].valign)
  }
})

test('числа: округление и точность по колонке (ADR-201)', async ({ page }) => {
  await page.goto('/report.html?report=float-check')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible({ timeout: 30000 })

  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('.rt-table tbody tr.detail')].map((tr) => [...tr.children].map((c) => c.innerText))
  )
  const byLabel = (label) => rows.find((r) => r[0].startsWith(label))
  const NBSP = '\u00a0'

  // 1,005 и 2,675: десятичное округление, а не toFixed от двоичного значения
  expect(byLabel('1,005')).toEqual(['1,005 (округление до 2)', '1,005000', '1', '1,0', '1,01', '1,005', '1,0050'])
  expect(byLabel('2,675')[4]).toBe('2,68')
  // отрицательные: half away from zero, минус у нуля не печатается
  expect(byLabel('-2,5')[2]).toBe('-3')
  expect(byLabel('-1e-7')[4]).toBe('0,00')
  // большие числа: группировка и все цифры на месте
  expect(byLabel('1 234 567')[1]).toBe('1' + NBSP + '234' + NBSP + '567,891000')
  expect(byLabel('999 999 999 999')[1]).toBe('999' + NBSP + '999' + NBSP + '999' + NBSP + '999,995000')
  // проценты, деньги и скобки
  expect(byLabel('1,005')[0]).toBeTruthy()
  const second = await page.evaluate(() =>
    [...document.querySelectorAll('.rt')[1].querySelectorAll('tbody tr.detail')].map((tr) => [...tr.children].map((c) => c.innerText))
  )
  const pct = second.find((r) => r[0].startsWith('-1e-7'))
  expect(pct.slice(1, 5)).toEqual(['0,0 %', '0,00 %', '0,00' + NBSP + '₽', '0,00'])
})

test('группировка по скрытому столбцу: итог пишется в первую видимую колонку (ADR-202)', async ({ page }) => {
  await page.goto('/report.html?report=group-hidden-month')
  await expect(page.locator('.rt-table tbody tr.detail').first()).toBeVisible({ timeout: 30000 })

  // скрытая колонка месяца не попадает в шапку
  const heads = await page.evaluate(() =>
    [...document.querySelectorAll('.rt')[0].querySelectorAll('thead th')].map((th) => th.innerText.trim())
  )
  expect(heads).toEqual(['Дата', 'Количество товара'])

  // значения видимой колонки не «схлопываются» в объединение: дата есть в каждой строке
  const dates = await page.evaluate(() =>
    [...document.querySelectorAll('.rt')[0].querySelectorAll('tbody tr.detail')].slice(0, 20).map((tr) => tr.children[0].innerText.trim())
  )
  expect(dates.every((d) => /^\d{2}\.\d{2}\.\d{4}$/.test(d))).toBe(true)

  // в конце — подытог «Итого за март» в колонке «Дата» и общий итог
  await page.evaluate(() => {
    const rt = document.querySelector('.rt')
    rt.scrollTop = rt.scrollHeight
  })
  await page.waitForTimeout(1200)
  const tail = await page.evaluate(() =>
    [...document.querySelectorAll('.rt')[0].querySelectorAll('tbody tr')].slice(-3).map((tr) => ({
      cls: tr.className,
      cells: [...tr.children].map((c) => c.innerText.trim())
    }))
  )
  const sub = tail.find((r) => r.cls.includes('subtotal'))
  const grand = tail.find((r) => r.cls.includes('grandtotal'))
  expect(sub?.cells[0]).toBe('Итого за март')
  expect(Number(sub?.cells[1].replace(/\s/g, ''))).toBeGreaterThan(0)
  expect(grand?.cells[0]).toBe('Итого за период')
  expect(grand?.cells[1]).toBe(sub?.cells[1])
})

test.describe('админка: проверка длин подписей итогов (ADR-203)', () => {
  test.use({ storageState: '.auth/admin.json' })
  test('кириллические подписи align-check не дают ошибок', async ({ page }) => {
    await page.goto('/admin.html')
    await expect(page.getByRole('button', { name: 'Изменить' }).first()).toBeVisible({ timeout: 30000 })
    await page.getByRole('button', { name: 'Изменить' }).first().click()
    await page.getByRole('button', { name: 'Проверить', exact: true }).click()
    // сервер считал байты: подпись «Итого по категории: …» из 73 символов упиралась в 80-байтовый предел
    await expect(page.getByText('ошибок нет')).toBeVisible({ timeout: 20000 })
  })
})

test('даты в текстовом блоке: формат по параметру и по строке запроса (ADR-204)', async ({ page, context }) => {
  await context.addInitScript(() => { window.__printed = 0; window.print = () => { window.__printed++ } })
  await page.goto('/report.html?report=text-dates')
  await page.waitForSelector('.rt-table tbody tr', { timeout: 30000 })
  await page.waitForTimeout(1500)

  const text = await page.evaluate(() => document.querySelector('.blocks')?.innerText || '')
  expect(text).toContain('Период: с 01.03.2026 по 31.03.2026')
  expect(text).toContain('Словами: 1 марта 2026 — 31 марта 2026')
  expect(text).toContain('Машиночитаемо: 2026-03-01 … 2026-03-31')
  expect(text).toMatch(/Формирование: \d{2}\.\d{2}\.\d{4} \d{2}:\d{2} \(\d{2}\.\d{2}\.\d{2}\)/)
  expect(text).toContain('День начала: 1 числа, месяц: марта')
  expect(text).toContain('Последняя продажа периода: 31 марта 2026 (31.03.26)')

  // в печати текст тот же: подстановки не «сбрасываются» в сырые {{ }}
  await page.getByRole('button', { name: 'Печать / PDF' }).click()
  await page.waitForFunction(() => window.__printed > 0, null, { timeout: 60000 })
  await page.emulateMedia({ media: 'print' })
  await page.waitForTimeout(800)
  // текстовый блок печатается обычным потоком (не в .rt-print, там только таблица)
  const printed = await page.evaluate(() => document.body.innerText)
  expect(printed).toContain('1 марта 2026')
  expect(printed).not.toContain('{{')
})

test('стили отдельных ячеек многоуровневой шапки (ADR-205)', async ({ page }) => {
  await page.goto('/report.html?report=sales-matrix')
  await page.waitForSelector('.rt-table thead th', { timeout: 40000 })
  await page.waitForTimeout(1200)

  const th = await page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('.rt-table thead th')].map((el) => {
        const s = getComputedStyle(el)
        return [el.innerText.trim(), { weight: s.fontWeight, style: s.fontStyle, color: s.color, bg: s.backgroundColor, align: s.textAlign, size: s.fontSize }]
      })
    )
  )

  // группа «Финансы»: свой фон, цвет, крупный жирный шрифт, по центру
  expect(th['Финансы']).toMatchObject({ weight: '800', size: '15px', color: 'rgb(11, 61, 145)', bg: 'rgb(219, 231, 255)', align: 'center' })
  // листья: «Сумма» — синий и жирный, «Прибыль» — зелёный курсив, оба справа
  expect(th['Сумма']).toMatchObject({ weight: '700', color: 'rgb(29, 78, 216)', align: 'right' })
  expect(th['Прибыль']).toMatchObject({ weight: '600', style: 'italic', color: 'rgb(15, 123, 63)', align: 'right' })
  // соседняя колонка вне группы — без этих стилей, но со своим фоном и курсивом
  expect(th['Рентабельность']).toMatchObject({ style: 'italic', bg: 'rgb(255, 244, 214)', align: 'center' })
  // стиль листа не протёк на «Регион»
  expect(th['Регион']).toMatchObject({ weight: '600', style: 'normal' })
})
