<template>
  <div class="rt-wrap">
  <div class="rt rt-screen" :class="['b-' + layout.borders, { zebra: layout.zebra }]" :style="rootStyle" ref="scroller" @scroll="onScroll">
    <table class="rt-table" :style="{ tableLayout: 'fixed' }">
        <colgroup>
          <col v-for="(c, ci) in columns" :key="c.field || ci" :style="colWidth(ci)" />
        </colgroup>
        <thead ref="theadEl">
          <tr v-for="(row, ri) in headerRows" :key="ri">
            <th
              v-for="(cell, ci) in row"
              :key="ci"
              :colspan="cell.colspan || 1"
              :rowspan="cell.rowspan || 1"
              :class="{ num: cell.align === 'right', group: (cell.rowspan || 1) > 1 && ri < headerRows.length - 1 }"
              :style="headerCellStyle(cell)"
            >
              {{ cell.title }}
            </th>
          </tr>
        </thead>
        <tbody>
          <!-- Верхний/нижний спейсер вместо полотна высотой rows*rowHeight (1,3 млн px при 50k). -->
          <tr v-if="topPad > 0" class="spacer" :style="{ height: topPad + 'px' }">
            <td :colspan="columns.length"></td>
          </tr>
          <tr
            v-for="(row, i) in windowRows"
            :key="rowKey(row, i)"
            :data-row="start + i"
            :class="[row.kind, { stripe: isStripe(start + i, row) }]"
          >
            <template v-for="(cell, ci) in cellsAt(start + i)" :key="cell.key">
              <td
                v-if="cell.render"
                :rowspan="cell.rowspan"
                :colspan="cell.colspan"
                :style="cellStyle(cell.col, start + i, row.kind)"
                :class="{
                  num: columns[cell.col]?.align === 'right',
                  ctr: columns[cell.col]?.align === 'center',
                  total: row.kind !== 'detail',
                  inherit: cell.inherit,
                  cont: cell.continued,
                  phantom: cell.hidden,
                  wrap: columns[cell.col]?.wrap
                }"
                @mouseenter="showCellTip($event, cellTextOf(cell))"
                @mouseleave="hideCellTip()"
              >
                <span v-if="cell.toggle" class="chev"            @click.stop="handleToggle(cell.toggle)">{{
                  cell.expanded ? '▾' : '▸'
                }}</span>
                <a
                  v-if="cell.drillable"
                  class="drill"
                  href="#"
                  :title="drill.label || 'Открыть детали'"
                  @click.stop.prevent="emit('drill', { row, spec: drill })"
                ><template v-for="(part, pi) in cellParts(cell)" :key="pi"><mark v-if="part.hit" class="find-hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></a>
                <template v-else-if="searchTerm"><template v-for="(part, pi) in cellParts(cell)" :key="pi"><mark v-if="part.hit" class="find-hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></template>
                <template v-else>{{ cellTextOf(cell) }}</template>
              </td>
            </template>
          </tr>
          <tr v-if="bottomPad > 0" class="spacer" :style="{ height: bottomPad + 'px' }">
            <td :colspan="columns.length"></td>
          </tr>
        </tbody>
      </table>
  </div>

    <!-- Печатный слой (ADR-28): та же модель и те же стили, но таблица нарезана на страницы,
         шапка повторяется, объединения пересчитаны по границам страницы. Виден только в @media print. -->
    <div v-if="printMode" class="rt-print" :class="['b-' + layout.borders, { zebra: layout.zebra }]" :style="printVars">
      <table
        v-for="(chunk, ci) in printChunks"
        :key="ci"
        class="rt-table"
        :class="{ 'no-break': printChunks.length > 1 }"
        :style="{ tableLayout: layout.tableLayout }"
      >
        <colgroup>
          <col v-for="(c, x) in columns" :key="c.field || x" :style="colWidth(x)" />
        </colgroup>
        <thead>
          <tr v-for="(row, ri) in headerRows" :key="ri">
            <th
              v-for="(cell, x) in row"
              :key="x"
              :colspan="cell.colspan || 1"
              :rowspan="cell.rowspan || 1"
              :class="{ num: cell.align === 'right' }"
              :style="headerCellStyle(cell)"
            >{{ cell.title }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="i in chunkRows(chunk)"
            :key="i"
            :class="[rows[i].kind, { stripe: isStripe(i, rows[i]) }]"
          >
            <td
              v-for="cell in printCells(i, chunk)"
              :key="cell.key"
              :rowspan="cell.rowspan"
              :colspan="cell.colspan"
              :style="cellStyle(cell.col, i, rows[i].kind)"
              :class="{
                num: columns[cell.col]?.align === 'right',
                ctr: columns[cell.col]?.align === 'center',
                total: rows[i].kind !== 'detail',
                inherit: cell.inherit,
                cont: cell.continued,
                wrap: columns[cell.col]?.wrap
              }"
            >{{ cellTextOf(cell) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
  <!-- Подсказка с полным текстом ячейки, если он не помещается (ADR-139) -->
  <Teleport to="body">
    <div
      v-if="cellTip.visible"
      class="cell-tip"
      :style="{ left: cellTip.x + 'px', top: cellTip.y + 'px' }"
    >{{ cellTip.text }}</div>
  </Teleport>
</template>

<script setup>
// Подписи групп и итогов приходят из движка с ISO-датами («Итого 2025-10-01»).
// Ячейки данных уже отформатированы TableView по шаблону (pattern даты, ADR-88):
// их трогать нельзя, иначе «2026-03-01» превратится в «01.03.2026».
function pretty(value) {
  return String(value ?? '').replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y, m, d) => `${d}.${m}.${y}`)
}

function cellTextOf(cell) {
  return cell.plain ? String(cell.text ?? '') : pretty(cell.text)
}

// --- Подсветка совпадений поиска (ADR-144) ---
// Текст ячейки разбивается на части: совпадения оборачиваются в <mark>, остальное — текстом.
function cellParts(cell) {
  const text = cellTextOf(cell)
  const term = (props.searchTerm || '').trim()
  if (!term || !text) return [{ text, hit: false }]
  // разделитель тысяч — неразрывный пробел (U+00A0/U+202F): при сравнении считаем его обычным,
  // длина не меняется, поэтому индексы годятся для подсветки (ADR-145)
  const squash = (s) => s.replace(/[\u00A0\u202F]/g, ' ')
  const lowerText = squash(text).toLowerCase()
  const lowerTerm = squash(term).toLowerCase()
  const parts = []
  let from = 0
  for (;;) {
    const at = lowerText.indexOf(lowerTerm, from)
    if (at < 0) break
    if (at > from) parts.push({ text: text.slice(from, at), hit: false })
    parts.push({ text: text.slice(at, at + term.length), hit: true })
    from = at + term.length
  }
  if (!parts.length) return [{ text, hit: false }]
  if (from < text.length) parts.push({ text: text.slice(from), hit: false })
  return parts
}

// --- Подсказка с полным текстом ячейки (ADR-139) ---
// Показываем только если текст не помещается: иначе подсказка повторяла бы то, что видно.
const cellTip = reactive({ visible: false, text: '', x: 0, y: 0 })
let cellTipTimer = null

function showCellTip(event, text) {
  const el = event && event.currentTarget
  if (!el || !text) return
  // scrollWidth учитывает обрезку (ellipsis), clientWidth — видимую ширину
  if (el.scrollWidth <= el.clientWidth + 1) return
  hideCellTip()
  cellTipTimer = setTimeout(() => {
    const rect = el.getBoundingClientRect()
    cellTip.text = String(text)
    cellTip.x = Math.max(8, Math.round(rect.left))
    cellTip.y = Math.max(8, Math.round(rect.top - 30))
    cellTip.visible = true
  }, 350)
}

function hideCellTip() {
  if (cellTipTimer) {
    clearTimeout(cellTipTimer)
    cellTipTimer = null
  }
  cellTip.visible = false
}

// Свой рендерер таблицы отчёта (ADR-20): нативная <table>, объединения из модели.
// Стили (ADR-23) приходят разрешёнными из шаблона и уходят в CSS-переменные:
// inline-стили на ячейках — только для переопределений конкретной колонки.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { DEFAULTS, rowHeightFor, zoneVars } from '../template/styles.js'

const props = defineProps({
  rows: { type: Array, required: true },
  columns: { type: Array, required: true }, // [{field,title,align,width}]
  merges: { type: Array, default: () => [] }, // [{row,col,rowspan,colspan}]
  groupCount: { type: Number, default: 0 }, // колонки-группы (объединяются)
  // индекс группы (в groupPath) для каждой видимой колонки, -1 — не групповая (ADR-202):
  // при скрытой колонке группировки номер видимой колонки не совпадает с номером группы
  groupIndexes: { type: Array, default: null },
  height: { type: Number, default: 520 },
  overscan: { type: Number, default: 8 },
  // печать: включаем печатный слой (ADR-28), экран остаётся виртуализированным
  printMode: { type: Boolean, default: false },
  // поиск по всему набору (ADR-144): термин подсвечивается в видимых ячейках,
  // searchRow — индекс строки активного совпадения, к ней прокручиваемся
  searchTerm: { type: String, default: '' },
  searchRow: { type: Number, default: -1 },
  searchCol: { type: Number, default: -1 },
  // drill-through (ADR-29): описание перехода из подытога в другой отчёт
  drill: { type: Object, default: null },
  // печать: рендерим весь отчёт, без окна виртуализации (ADR-28)
  virtual: { type: Boolean, default: true },
  expanded: { type: Set, default: () => new Set() },
  // collapsible: false — группы не сворачиваются: ни шеврона, ни клика (ADR-90)
  collapsible: { type: Boolean, default: true },
  cellText: { type: Function, required: true }, // (row, colField) => string
  // (rowIndex, columnKey|null, zone) => CSS-объект правила или null (ADR-25)
  ruleStyle: { type: Function, default: null },
  onToggle: { type: Function, default: null }, // (groupPath) => void — надёжнее emit из вложенного шаблона
  // разрешённые стили: { layout, header, body, subtotal, grandtotal, columns, font, colors }
  styles: {
    type: Object,
    default: () => ({
      layout: DEFAULTS.layout,
      header: { ...DEFAULTS.header, font: DEFAULTS.font, colors: DEFAULTS.colors, padding: DEFAULTS.layout.cellPadding },
      body: { ...DEFAULTS.body, font: DEFAULTS.font, colors: DEFAULTS.colors, padding: DEFAULTS.layout.cellPadding },
      subtotal: { ...DEFAULTS.subtotal, font: DEFAULTS.font, colors: DEFAULTS.colors, padding: DEFAULTS.layout.cellPadding },
      grandtotal: { ...DEFAULTS.grandtotal, font: DEFAULTS.font, colors: DEFAULTS.colors, padding: DEFAULTS.layout.cellPadding },
      columns: {}
    })
  }
})

const emit = defineEmits(['toggle', 'drill'])

const scroller = ref(null)
const scrollTop = ref(0)
// Ширина окна таблицы: нужна, чтобы вычисленные ширины колонок вписывались в контейнер
// (иначе таблица перерастает его и появляется горизонтальная прокрутка — заметный «скачок»).
const containerWidth = ref(0)
let widthObserver = null
onMounted(() => {
  if (!scroller.value) return
  // прокрутка и изменение размера: подсказка привязана к координатам, её надо убрать
  scroller.value.addEventListener('scroll', hideCellTip, { passive: true })
  window.addEventListener('resize', hideCellTip)
  containerWidth.value = scroller.value.clientWidth
  if (typeof ResizeObserver !== 'undefined') {
    widthObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width
      if (width && Math.abs(width - containerWidth.value) > 1) {
        // ширина изменилась — перенос в ячейках мог измениться, прежние замеры не годятся
        measuredRows.value = new Map()
        rowFactors.value = { detail: 1, subtotal: 1, grandtotal: 1 }
        containerWidth.value = width
      }
    })
    widthObserver.observe(scroller.value)
  }
})
onBeforeUnmount(() => {
  hideCellTip()
  if (widthObserver) widthObserver.disconnect()
  widthObserver = null
})

const layout = computed(() => props.styles.layout)

// Короткий отчёт не должен оставлять пустое поле под последней строкой:
// контейнер сжимается по содержимому, длинный — остаётся окном фиксированной высоты.
const containerHeight = computed(() =>
  Math.min(props.height, Math.max(layout.value.rowHeight, totalHeight.value + headerHeight.value))
)

const rootStyle = computed(() => {
  const { layout, header, body, subtotal, grandtotal } = props.styles
  return {
    height: containerHeight.value + 'px',
    '--rt-border': body.colors.border,
    '--rt-stripe': layout.stripeColor,
    '--rt-row-height': layout.rowHeight + 'px',
    '--rt-header-height': layout.headerHeight + 'px',
    '--rt-subtotal-height': layout.subtotalHeight + 'px',
    '--rt-grandtotal-height': layout.grandtotalHeight + 'px',
    '--rt-cell-padding': layout.cellPadding,
    ...zoneVars(header, 'h'),
    ...zoneVars(body, 'b'),
    ...zoneVars(subtotal, 's'),
    ...zoneVars(grandtotal, 'g')
  }
})

// Многоуровневый заголовок: группы берут colspan по числу листьев, листья —
// rowspan на остаток строк; колонка без группы занимает все строки заголовка.
const headerRows = computed(() => {
  const cols = props.columns
  const depth = Math.max(1, ...cols.map((c) => (c.headerPath?.length || 0) + 1))
  const rows = Array.from({ length: depth }, () => [])
  const runs = Array.from({ length: depth }, () => new Map())

  for (const col of cols) {
    const path = col.headerPath || []
    for (let l = 0; l < path.length; l++) {
      const prefix = path.slice(0, l + 1).join('\u0001')
      const existing = runs[l].get(prefix)
      if (existing) {
        existing.colspan++
        continue
      }
      // Группа заголовка выравнивается как зона header.align, а не жёстко влево (ADR-200);
      // узел группы нужен, чтобы применить её стиль (columns[].style у группы, ADR-205)
      const cell = { title: path[l], colspan: 1, rowspan: 1, node: col.headerNodes?.[l] }
      runs[l].set(prefix, cell)
      rows[l].push(cell)
    }
    rows[path.length].push({
      title: col.title,
      colspan: 1,
      rowspan: depth - path.length,
      align: col.headerAlign || (col.align === 'right' ? 'right' : undefined),
      leaf: col
    })
  }
  return rows
})

// Виртуализация по высотам зон (ADR-23): одна строка может быть выше другой,
// поэтому смещения считаются префиксными суммами, а не умножением на константу.
// Фактические высоты строк: ячейка с переносом текста (заголовок-абзац в ADR-187,
// подпись итога в ADR-189) выше номинальной. Без замера виртуализация считает окно
// по 26 px и «съедает» разницу — появляется полоса прокрутки там, где всё помещается (ADR-197).
const measuredRows = ref(new Map())
// Множитель высоты по виду строки: если перенос текста встречается у видимых строк,
// он есть и у невидимых. Без множителя суммарная высота «росла» при прокрутке,
// и до последней строки нельзя было доскроллить (ADR-197).
const rowFactors = ref({ detail: 1, subtotal: 1, grandtotal: 1 })
const offsets = computed(() => {
  const rows = props.rows
  const off = new Float64Array(rows.length + 1)
  const m = measuredRows.value
  const f = rowFactors.value
  for (let i = 0; i < rows.length; i++) {
    const nominal = rowHeightFor(layout.value, rows[i].kind)
    const real = m.get(i)
    off[i + 1] = off[i] + (real || nominal * (f[rows[i].kind] || 1))
  }
  return off
})

const totalHeight = computed(() => offsets.value[props.rows.length] || 0)

// Свёртывание группы сокращает модель, но элемент прокрутки упирается в свой новый
// максимум молча: событие scroll при этом не приходит, и окно остаётся посчитанным по
// прежнему scrollTop — таблица показывает хвост, а над первой строкой висит пустота.
// Поэтому после каждого изменения модели забираем фактический scrollTop у элемента.
watch([() => props.rows.length, totalHeight], async () => {
  await nextTick()
  if (scroller.value) scrollTop.value = scroller.value.scrollTop
})

// Заголовок перекрывает строки только когда прокрутка началась: при scrollTop = 0
// первые строки (например, «Итого» свёрнутой группы) видны полностью.
// Высота шапки: номинальная, пока не измерена фактическая. Заголовок в две строки выше
// номинала — тогда контейнер должен быть выше, иначе скролл «не уходит» (ADR-197).
const theadEl = ref(null)
const measuredHeader = ref(0)
const headerHeight = computed(
  () => measuredHeader.value || headerRows.value.length * layout.value.headerHeight
)

function lowerBound(arr, value) {
  let lo = 0
  let hi = arr.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

// В координатах строк (префиксных сумм) верх видимой части таблицы равен scrollTop:
// шапка липкая и «съедает» столько же, сколько занимает в потоке. Прибавка её высоты
// здесь давала сдвиг на строку вниз: подпись группы уезжала, а строка под ней оставалась
// с пустой групповой колонкой.
// Замер фактических высот (ADR-197): шапка и строки с переносом текста выше номинала.
// Меряем только отрендеренное окно — этого достаточно, потому что offsets уточняются
// по мере прокрутки, а суммарная высота сразу становится правильной.
const measureRendered = () => {
  const head = theadEl.value
  if (head) {
    const h = Math.round(head.getBoundingClientRect().height)
    if (h > 0 && Math.abs(h - measuredHeader.value) > 0.5) measuredHeader.value = h
  }
  const table = scroller.value?.querySelector('.rt-table')
  if (!table) return
  const next = new Map(measuredRows.value)
  let changed = false
  for (const tr of table.querySelectorAll('tbody tr[data-row]')) {
    const idx = Number(tr.dataset.row)
    if (!Number.isFinite(idx)) continue
    // spacer не имеет data-row, но высоту строки берём по content-box
    const h = Math.round(tr.getBoundingClientRect().height)
    if (h > 0 && Math.abs((next.get(idx) || 0) - h) > 0.5) {
      next.set(idx, h)
      changed = true
    }
  }
  if (changed) measuredRows.value = next

  // множитель по виду строки: первая же увиденная строка с переносом задаёт его всем
  const factors = { ...rowFactors.value }
  let factorsChanged = false
  for (const [idx, h] of next) {
    const row = props.rows[idx]
    if (!row) continue
    const nominal = rowHeightFor(layout.value, row.kind)
    if (!nominal) continue
    const factor = h / nominal
    if (factor > factors[row.kind] + 0.01) {
      factors[row.kind] = factor
      factorsChanged = true
    }
  }
  if (factorsChanged) {
    // сохраняем позицию: пересчёт высот не должен «уводить» таблицу от читателя
    const anchorRow = lowerBound(offsets.value, scrollTop.value)
    const anchorOffset = scrollTop.value - (offsets.value[anchorRow] || 0)
    rowFactors.value = factors
    nextTick(() => {
      if (!scroller.value) return
      const off = offsets.value[anchorRow] || 0
      scroller.value.scrollTop = Math.max(0, off + anchorOffset)
      scrollTop.value = scroller.value.scrollTop
    })
  }
}

// Активация совпадения: прокрутка к строке, даже если она далеко за окном (ADR-144)
watch(
  () => props.searchRow,
  (row) => {
    if (row === undefined || row === null || row < 0 || !scroller.value) return
    const off = offsets.value[row] || 0
    const half = Math.max(0, (scroller.value.clientHeight || 0) / 2 - 40)
    scroller.value.scrollTop = Math.max(0, off - half)
    scrollTop.value = scroller.value.scrollTop
  }
)

const anchor = computed(() => scrollTop.value)

// Окно начинается со строки, которая пересекает верх окна, а не со следующей за ней.
// Если брать первую строку НИЖЕ верха, между шапкой и первой строкой остаётся полоса
// высотой «остаток предыдущей строки» — у таблиц с подытогами он доходит до 20 px и
// читается как пустой промежуток под заголовком. Последняя строка перед окном
// добавляется, чтобы её видимый остаток закрыл эту полосу.
const start = computed(() => {
  if (!props.virtual) return 0
  const n = props.rows.length
  if (!n) return 0
  let index = lowerBound(offsets.value, scrollTop.value)
  if (index > 0 && offsets.value[index] > scrollTop.value) index -= 1
  return Math.max(0, Math.min(index, n - 1))
})

const end = computed(() => {
  if (!props.virtual) return props.rows.length
  const n = props.rows.length
  const off = offsets.value
  const limit = off[start.value] + props.height + props.overscan * layout.value.rowHeight
  let i = start.value
  while (i < n && off[i] < limit) i++
  return Math.min(n, i + 1)
})

const topPad = computed(() => (props.virtual ? offsets.value[start.value] || 0 : 0))
const bottomPad = computed(() =>
  props.virtual ? Math.max(0, totalHeight.value - (offsets.value[end.value] || 0)) : 0
)

// Первая реально видимая строка (без overscan): на ней показываем подпись группы,
// чей объединённый блок начался выше окна.
const firstVisible = computed(() => lowerBound(offsets.value, scrollTop.value))

const windowRows = computed(() => props.rows.slice(start.value, end.value))

// После любого изменения содержимого меряем заново: ширина, шрифт, тема и перенос
// меняют высоту строк, а значит и общую высоту таблицы.
watch(
  [windowRows, () => props.columns, () => props.height, containerWidth],
  async () => {
    await nextTick()
    measureRendered()
  },
  { immediate: true }
)


// Ширины колонок считаются ПО МОДЕЛИ, а не по попавшим в окно строкам (ADR-64).
// При table-layout: auto ширину задаёт видимый набор строк: пока в окне детальные строки,
// колонка узкая, а как только в окно попадает строка итога с более длинной подписью
// («Итого …»), колонка скачком расширяется, таблица выходит за контейнер и появляется
// горизонтальная прокрутка. Окно меняется на каждом шаге прокрутки — таблица «дышит».
// Поэтому: измеряем самый длинный текст каждой колонки по всей модели (кэш по модели и
// стилям), подставляем ширины в <colgroup> и раскладываем таблицу fixed.
const colWidths = computed(() => {
  const cols = props.columns
  const styles = props.styles
  const rows = props.rows
  const fontOf = (zone) =>
    `${zone?.font?.style || 'normal'} ${zone?.font?.weight || 400} ${zone?.font?.size || 13}px ` +
    `${zone?.font?.family || 'system-ui'}, system-ui, sans-serif`
  const fonts = {
    header: fontOf(styles.header),
    detail: fontOf(styles.body),
    subtotal: fontOf(styles.subtotal),
    grandtotal: fontOf(styles.grandtotal)
  }
  const padOf = (padding) => {
    const parts = String(padding || '2px 8px').split(' ')
    const h = parts.length > 1 ? parseFloat(parts[1]) : parseFloat(parts[0]) || 8
    return (Number.isFinite(h) ? h : 8) * 2
  }
  // кандидаты: шапка + самые длинные тексты зон; измеряем только их, а не все строки
  const step = rows.length > 20000 ? Math.ceil(rows.length / 20000) : 1
  const candidates = cols.map((col) => {
    const long = []
    const push = (text, font) => {
      if (text) long.push({ len: text.length, text, font })
    }
    push(String(col.title ?? ''), fonts.header)
    for (let i = 0; i < rows.length; i += step) {
      const row = rows[i]
      const font = row.kind === 'grandtotal' ? fonts.grandtotal
        : row.kind === 'subtotal' ? fonts.subtotal : fonts.detail
      const text = props.cellText(row, col.field)
      push(row.kind === 'detail' ? String(text ?? '') : pretty(text), font)
    }
    return long.sort((a, b) => b.len - a.len).slice(0, 12)
  })

  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null
  const ctx = canvas ? canvas.getContext('2d') : null
  const natural = cols.map((col, index) => {
    if (!ctx) return 120
    let textWidth = 0
    for (const item of candidates[index]) {
      ctx.font = item.font
      textWidth = Math.max(textWidth, ctx.measureText(item.text).width)
    }
    const groupCol = groupOfColumn(index) >= 0
    const padding = padOf(styles.body.padding)
    // +1 px на границу, +16 px на шеврон у групповой колонки, +4 px запас на округление
    return Math.ceil(textWidth) + padding + 1 + (groupCol ? 16 : 0) + 4
  })

  // Явные ширины из шаблона не трогаем; остальные сжимаем пропорционально, если сумма
  // не влезает в контейнер. Так таблица не «выезжает» и не появляется горизонтальная
  // прокрутка при смене модели (например, после «Свернуть всё»).
  const pinned = cols.map((col, index) => {
    const override = styles.columns?.[col?.columnKey] || {}
    const width = override.width ?? col?.width
    return typeof width === 'number' ? width : null
  })
  const pinnedSum = pinned.reduce((acc, w) => acc + (w || 0), 0)
  const free = cols.reduce((acc, _, index) => acc + (pinned[index] ? 0 : natural[index]), 0)
  const available = containerWidth.value - pinnedSum
  if (containerWidth.value > 0 && available > 0 && free > available) {
    const factor = available / free
    return natural.map((w, index) => (pinned[index] ? w : Math.max(60, Math.floor(w * factor))))
  }
  return natural
})

// Ширина и границы колонки: явная из шаблона (px-число или «N%») главнее вычисленной.
function colWidth(index) {
  const col = props.columns[index]
  const override = props.styles.columns?.[col?.columnKey] || {}
  const width = override.width ?? col?.width ?? colWidths.value[index]
  const style = { minWidth: override.minWidth ? override.minWidth + 'px' : undefined,
                  maxWidth: override.maxWidth ? override.maxWidth + 'px' : undefined }
  if (typeof width === 'number') style.width = width + 'px'
  else if (typeof width === 'string') style.width = width
  else style.width = 'auto'
  return style
}

// Переопределения конкретной колонки (цвет/шрифт/выравнивание) — единственные inline-стили.
function cellStyle(index, rowIndex, zone) {
  const col = props.columns[index]
  const o = props.styles.columns?.[col?.columnKey]
  // Стиль самой колонки (columns[].style, ADR-205) действует и на ячейки тела
  const own = col?.style || {}
  const rule = props.ruleStyle ? props.ruleStyle(rowIndex, col?.columnKey, zone) : null
  // Выравнивание колонки (columns[].align) действует и в строках итогов: раньше правило зоны
  // (.rt-table tr.subtotal td) перебивало его, и числа в итогах уезжали влево (ADR-200)
  const columnAlign = col?.align
  if (!o && !rule && !columnAlign && !Object.keys(own).length) return undefined
  const style = { ...(rule || {}) }
  if (columnAlign && !o?.align) style.textAlign = columnAlign
  if (!o) return style
  if (o.align) style.textAlign = o.align
  if (o.colors?.text) style.color = o.colors.text
  if (o.colors?.background) style.background = o.colors.background
  if (o.padding) style.padding = o.padding
  if (o.font?.family) style.fontFamily = o.font.family + ', system-ui, sans-serif'
  if (o.font?.size) style.fontSize = o.font.size + 'px'
  if (o.font?.weight) style.fontWeight = String(o.font.weight)
  if (o.font?.style) style.fontStyle = o.font.style
  // Собственный стиль колонки главнее стиля из styles.columns (ADR-205)
  if (own.align) style.textAlign = own.align
  if (own.colors?.text) style.color = own.colors.text
  if (own.colors?.background) style.background = own.colors.background
  if (own.padding) style.padding = own.padding
  if (own.font?.family) style.fontFamily = own.font.family + ', system-ui, sans-serif'
  if (own.font?.size) style.fontSize = own.font.size + 'px'
  if (own.font?.weight) style.fontWeight = String(own.font.weight)
  if (own.font?.style) style.fontStyle = own.font.style
  return style
}

function isStripe(index, row) {
  return layout.value.zebra && row.kind === 'detail' && index % 2 === 1
}

function handleToggle(path) {
  if (!props.collapsible) return
  if (!path) return
  if (props.onToggle) props.onToggle(path)
  else emit('toggle', path)
}

function onScroll(e) {
  scrollTop.value = e.target.scrollTop
}

function rowKey(row, i) {
  return (row.groupId || 'r') + ':' + (start.value + i)
}

// Серии одинакового groupPath внутри окна. Подпись рисуется на начале серии и,
// если серия началась выше окна, ещё раз на первой видимой строке — иначе при прокрутке
// внутри блока в тысячи строк название группы исчезает.
// строка итога уровня L входит в объединения колонок-предков (col < L)
const member = (row, col) =>
  row.kind === 'detail' || (row.kind === 'subtotal' && col < (row.groupPath?.length ?? 0) - 1)

const runs = computed(() => {
  const rows = windowRows.value
  const count = props.groupCount || 0
  const byCol = Array.from({ length: count }, () => [])
  for (let col = 0; col < count; col++) {
    let i = 0
    while (i < rows.length) {
      if (!member(rows[i], col)) {
        i++
        continue
      }
      const prefix = (rows[i].groupPath || []).slice(0, col + 1).join('\u0001')
      let j = i + 1
      while (
        j < rows.length &&
        member(rows[j], col) &&
        (rows[j].groupPath || []).slice(0, col + 1).join('\u0001') === prefix
      ) {
        j++
      }
      byCol[col].push({ start: i, end: j })
      i = j
    }
  }
  return byCol
})

const firstVisibleRel = computed(() => Math.max(0, firstVisible.value - start.value))

// Прогоны групп по всей модели (не по окну): нужны печатному слою.
const allRuns = computed(() => {
  const rows = props.rows
  const count = props.groupCount || 0
  const byCol = Array.from({ length: count }, () => [])
  for (let col = 0; col < count; col++) {
    let i = 0
    while (i < rows.length) {
      if (!member(rows[i], col)) {
        i++
        continue
      }
      const prefix = (rows[i].groupPath || []).slice(0, col + 1).join('\u0001')
      let j = i + 1
      while (
        j < rows.length &&
        member(rows[j], col) &&
        (rows[j].groupPath || []).slice(0, col + 1).join('\u0001') === prefix
      ) {
        j++
      }
      byCol[col].push({ start: i, end: j })
      i = j
    }
  }
  return byCol
})

// Объединения него-колонок из модели (groupTotal, ADR-221): group-колонки считаются
// отдельно по groupPath, остальные берут интервалы из props.merges.
const mergeRuns = computed(() => {
  const map = new Map()
  for (const m of props.merges || []) {
    if (groupOfColumn(m.col) >= 0) continue
    const span = Number(m.rowspan) || 1
    if (span <= 1) continue
    if (!map.has(m.col)) map.set(m.col, [])
    map.get(m.col).push({ start: m.row, end: m.row + span })
  }
  for (const arr of map.values()) arr.sort((a, b) => a.start - b.start)
  return map
})

function mergeRunAt(col, index, boundStart, boundEnd) {
  const arr = mergeRuns.value.get(col)
  if (!arr) return null
  const run = arr.find((r) => index >= r.start && index < r.end)
  if (!run) return null
  const from = Math.max(run.start, boundStart)
  const to = Math.min(run.end, boundEnd)
  if (index < from || index >= to) return null
  return { from, to, origStart: run.start }
}

// Высота A4 landscape за вычетом полей и повторяемой шапки — по ней режем страницы.
const PRINT_PAGE_PX = 660
// Сколько места на первой печатной странице уже занято заголовком отчёта и текстовыми блоками.
// Без этого первый кусок таблицы не влезал в остаток страницы, и браузер переносил всю
// таблицу на вторую страницу, оставляя первую пустой (ADR-98).
const printTop = ref(0)
const printHeadPx = computed(() => headerRows.value.length * layout.value.headerHeight)
const fitRows = (available) => {
  const head = printHeadPx.value
  const row = layout.value.rowHeight || 24
  return Math.max(4, Math.floor((Math.max(0, available) - head) / row))
}
const rowsPerChunk = computed(() => fitRows(PRINT_PAGE_PX))

// Позицию таблицы на печатной странице измеряем в момент включения печати: экранный слой
// ещё виден (он скрывается только в @media print) и стоит там же, где будет печатный.
watch(
  () => props.printMode,
  async (on) => {
    if (!on) {
      printTop.value = 0
      return
    }
    await nextTick()
    const el = scroller.value
    if (!el) return
    const page = el.closest('.page') || document.documentElement
    printTop.value = Math.max(0, Math.round(el.getBoundingClientRect().top - page.getBoundingClientRect().top))
  }
)

const printChunks = computed(() => {
  const total = props.rows.length
  // Плоская таблица (без группировок) печатается одним куском: браузер сам разрывает её
  // по страницам и повторяет шапку только сверху. Резать её на чанки нельзя — при разрыве
  // куска шапка оказывалась в середине страницы (ADR-99).
  if (!props.groupCount) return total > 0 ? [{ start: 0, end: total }] : []
  const per = rowsPerChunk.value
  // Первая порция короче ровно на занятое сверху место. Если таблица стоит ниже первой
  // страницы (второй блок отчёта), считаем, что она начнётся с новой страницы.
  const top = printTop.value
  const first = top <= 0 || top >= PRINT_PAGE_PX ? per : fitRows(PRINT_PAGE_PX - top)
  const chunks = []
  let s = 0
  if (total > 0) {
    const end = Math.min(total, first)
    chunks.push({ start: 0, end })
    s = end
  }
  for (; s < total; s += per) chunks.push({ start: s, end: Math.min(total, s + per) })
  return chunks
})

function chunkRows(chunk) {
  const out = []
  for (let i = chunk.start; i < chunk.end; i++) out.push(i)
  return out
}

// Ячейки страницы: объединение, начатое на прошлой странице, повторяется в её первой строке
// с rowspan, обрезанным по границе страницы.
function printCells(index, chunk) {
  const row = props.rows[index]
  if (!row) return []
  const cells = []
  for (let col = 0; col < props.columns.length; col++) {
    const g = groupOfColumn(col)
    const extra = g < 0 ? mergeRunAt(col, index, chunk.start, chunk.end) : null
    if (extra) {
      if (index !== extra.from) continue
      cells.push({
        key: col,
        col,
        rowspan: extra.to - extra.from,
        colspan: 1,
        continued: extra.from > extra.origStart,
        text: props.cellText(props.rows[extra.origStart], props.columns[col].field),
        plain: row.kind === 'detail',
        inherit: false
      })
      continue
    }
    const groupCol = g >= 0 && member(row, g)
    if (!groupCol) {
      cells.push({
        key: col,
        col,
        rowspan: 1,
        colspan: 1,
        continued: false,
        text: props.cellText(row, props.columns[col].field),
        plain: row.kind === 'detail',
        inherit: row.kind === 'subtotal' && g < row.level
      })
      continue
    }
    const run = allRuns.value[g].find((r) => index >= r.start && index < r.end)
    if (!run) continue
    const from = Math.max(run.start, chunk.start)
    if (index !== from) continue
    const to = Math.min(run.end, chunk.end)
    cells.push({
      key: col,
      col,
      rowspan: to - from,
      colspan: 1,
      continued: from > run.start,
      text: props.cellText(props.rows[run.start], props.columns[col].field),
      plain: row.kind === 'detail',
      inherit: row.kind === 'subtotal' && g < row.level
    })
  }
  return cells
}

// переменные шаблона без фиксированной высоты: печатный слой течёт по страницам
const printVars = computed(() => {
  const { height, ...rest } = rootStyle.value
  return rest
})

// Стиль ячейки заголовка (ADR-205): собственный стиль узла (колонки или группы) главнее
// стиля колонки из styles.columns, а тот — зоны header. Шрифт, цвета, отступы и выравнивание.
function headerCellStyle(cell) {
  const own = cell?.node?.style || cell?.leaf?.style || {}
  const columnKey = cell?.leaf?.columnKey
  const columnStyle = columnKey ? props.styles?.columns?.[columnKey] || {} : {}
  const merged = { ...columnStyle, ...own }
  const style = {}
  const align = merged.headerAlign || merged.align || cell?.align
  if (align) style.textAlign = align
  if (merged.colors?.text) style.color = merged.colors.text
  if (merged.colors?.background) style.background = merged.colors.background
  if (merged.padding) style.padding = merged.padding
  if (merged.font?.family) style.fontFamily = merged.font.family + ', system-ui, sans-serif'
  if (merged.font?.size) style.fontSize = merged.font.size + 'px'
  if (merged.font?.weight) style.fontWeight = String(merged.font.weight)
  if (merged.font?.style) style.fontStyle = merged.font.style
  return Object.keys(style).length ? style : undefined
}

// Индекс группы для видимой колонки: скрытая колонка группировки сдвигает номера,
// поэтому «колонка 0» не всегда «группа 0» (ADR-202)
function groupOfColumn(col) {
  const map = props.groupIndexes
  if (Array.isArray(map) && map[col] !== undefined) return map[col]
  return col < (props.groupCount || 0) ? col : -1
}

function cellsAt(index) {
  const row = props.rows[index]
  if (!row) return []
  const rel = index - start.value
  const cells = []

  for (let col = 0; col < props.columns.length; col++) {
    const g = groupOfColumn(col)
    const extra = g < 0 ? mergeRunAt(col, index, start.value, Math.min(props.rows.length, end.value)) : null
    if (extra) {
      if (index !== extra.from) continue
      cells.push({
        key: col,
        col,
        render: true,
        rowspan: extra.to - extra.from,
        colspan: 1,
        continued: extra.from > extra.origStart,
        hidden: false,
        text: props.cellText(props.rows[extra.origStart], props.columns[col].field),
        plain: row.kind === 'detail',
        inherit: false,
        toggle: null,
        drillable: false,
        expanded: false
      })
      continue
    }
    const isGroupCol = g >= 0 && member(row, g)
    if (!isGroupCol) {
      cells.push({
        key: col,
        col,
        render: true,
        rowspan: 1,
        colspan: 1,
        continued: false,
        text: props.cellText(row, props.columns[col].field),
        plain: row.kind === 'detail',
        inherit: row.kind === 'subtotal' && g >= 0 && g < row.level,
        // строка итога: клик по её подписи разворачивает группу обратно
        toggle: props.collapsible && row.kind === 'subtotal' && g === row.level ? row.groupPath : null,
        // переход доступен и с подытога, и с ячейки группы в детальной строке
        drillable:
          Boolean(props.drill) &&
          (row.kind === 'detail' ? g >= 0 : row.kind === 'subtotal' && g === row.level),
        expanded: g >= 0 && props.expanded.has((row.groupPath || []).slice(0, g + 1).join('\u0001'))
      })
      continue
    }

    const run = runs.value[g].find((r) => rel >= r.start && rel < r.end)
    if (!run) continue

    // Серия, начавшаяся выше окна, не должна рисовать подпись под шапкой: её там не видно.
    // Поэтому объединение режется на две ячейки: прозрачную часть над шапкой (она держит
    // выравнивание колонок) и подпись, которая начинается на первой ПОЛНОСТЬЮ видимой строке.
    const headAbs = start.value + run.start
    const tailAbs = start.value + run.end
    // Подпись берётся у головы серии: в модели значение групповой колонки заполнено
    // только на первой строке группы, у остальных строк этой колонки нет значения.
    const headRow = props.rows[headAbs]
    let labelAbs = headAbs
    const limit = anchor.value
    while (labelAbs < tailAbs && offsets.value[labelAbs] < limit) labelAbs++

    if (index === headAbs && labelAbs > headAbs) {
      cells.push({
        key: col,
        col,
        render: true,
        rowspan: labelAbs - headAbs,
        colspan: 1,
        continued: true,
        hidden: true,
        text: '',
        inherit: row.kind === 'subtotal' && g < row.level,
        toggle: null,
        drillable: false,
        expanded: false
      })
    }
    if (index !== labelAbs) continue

    cells.push({
      key: col,
      col,
      render: true,
      rowspan: tailAbs - labelAbs,
      colspan: 1,
      continued: false,
      // ячейка группы-предка в строке итога: фон и начертание как у обычных строк
      inherit: row.kind === 'subtotal' && g < row.level,
      text: props.cellText(headRow, props.columns[col].field),
      // у детальной строки сворачиваем группу этого уровня, у строки итога — саму группу
      toggle:
        props.collapsible && (headRow.kind === 'detail' || headRow.kind === 'subtotal')
          ? (headRow.groupPath || []).slice(0, g + 1)
          : null,
      drillable: Boolean(props.drill) && row.kind === 'detail',
        // направление шеврона — всегда по префиксу своей колонки: свёрнутость категории
        // не должна переключать галочку региона
        expanded: props.expanded.has((headRow.groupPath || []).slice(0, g + 1).join('\u0001'))
    })
  }
  return cells
}
</script>

<style scoped>
.find-hit {
  background: var(--rep-warn-bg);
  color: inherit;
  padding: 0 1px;
  border-radius: 2px;
}
.cell-tip {
  position: fixed;
  z-index: 3000;
  max-width: 420px;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--rep-accent);
  color: var(--rep-accent-soft);
  font-size: 12px;
  line-height: 1.35;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  pointer-events: none;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.25);
}
.rt {
  overflow: auto;
  background: var(--rt-b-bg, var(--rep-surface));
  border: 1px solid var(--rt-border, var(--rep-border));
  border-radius: 8px;
  position: relative;
  contain: strict;
}
.rt-table {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  table-layout: fixed;
  background: var(--rt-b-bg, var(--rep-surface));
  color: var(--rt-b-color, var(--rep-text));
  font-family: var(--rt-b-font-family, system-ui);
  font-size: var(--rt-b-font-size, 13px);
  font-weight: var(--rt-b-font-weight, 400);
  font-style: var(--rt-b-font-style, normal);
  line-height: var(--rt-b-line-height, 1.4);
}
/* sticky на весь блок: иначе вторая строка заголовка (Сумма/Прибыль)
   перекрывает первую (группу «Финансы») при прокрутке */
.rt-table thead {
  position: sticky;
  top: 0;
  z-index: 3;
}
.rt-table th {
  height: var(--rt-header-height, 26px);
  box-sizing: border-box;
  background: var(--rt-h-bg, var(--rep-surface-alt));
  color: var(--rt-h-color, var(--rep-text));
  font-family: var(--rt-h-font-family, system-ui);
  font-size: var(--rt-h-font-size, 13px);
  font-weight: var(--rt-h-font-weight, 600);
  font-style: var(--rt-h-font-style, normal);
  text-align: var(--rt-h-align, left);
  vertical-align: var(--rt-h-valign, middle);
  padding: var(--rt-h-padding, 2px 8px);
  /* заголовок может быть в несколько строк: в шаблоне «Сумма,\nруб.» (ADR-187) */
  white-space: pre-line;
  border-bottom: 1px solid var(--rt-border, var(--rep-accent-soft));
}
.rt-table td {
  height: var(--rt-row-height, 26px);
  box-sizing: border-box;
  padding: var(--rt-b-padding, 2px 8px);
  color: var(--rt-b-color, var(--rep-text));
  background: var(--rt-b-bg, var(--rep-surface));
  font-family: var(--rt-b-font-family, system-ui);
  font-size: var(--rt-b-font-size, 13px);
  font-weight: var(--rt-b-font-weight, 400);
  font-style: var(--rt-b-font-style, normal);
  text-align: var(--rt-b-align, left);
  vertical-align: var(--rt-b-valign, middle);
  border-bottom: 1px solid color-mix(in srgb, var(--rt-border, var(--rep-code-bg)) 45%, transparent);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.rt-table tr.subtotal td {
  height: var(--rt-subtotal-height, 26px);
  background: var(--rt-s-bg, var(--rep-bg));
  color: var(--rt-s-color, var(--rep-text));
  font-family: var(--rt-s-font-family, system-ui);
  font-size: var(--rt-s-font-size, 13px);
  font-weight: var(--rt-s-font-weight, 600);
  font-style: var(--rt-s-font-style, normal);
  text-align: var(--rt-s-align, left);
  vertical-align: var(--rt-s-valign, middle);
  padding: var(--rt-s-padding, 2px 8px);
}
.rt-table tr.grandtotal td {
  height: var(--rt-grandtotal-height, 26px);
  background: var(--rt-g-bg, var(--rep-accent-soft));
  color: var(--rt-g-color, var(--rep-text));
  font-family: var(--rt-g-font-family, system-ui);
  font-size: var(--rt-g-font-size, 13px);
  font-weight: var(--rt-g-font-weight, 700);
  font-style: var(--rt-g-font-style, normal);
  text-align: var(--rt-g-align, left);
  vertical-align: var(--rt-g-valign, middle);
  padding: var(--rt-g-padding, 2px 8px);
  border-top: 2px solid color-mix(in srgb, var(--rt-border, var(--rep-focus)) 70%, transparent);
}
/* Перенос в ячейке (ADR-199): колонка с wrap: true показывает текст в несколько строк —
   высоту строки подстраивает замер (ADR-197), в печати строка переносится на страницу */
.rt-table td.wrap {
  white-space: pre-line;
  overflow: visible;
  text-overflow: clip;
  overflow-wrap: anywhere;
}
/* Подпись итога может быть длинной («Итого по категории: Без категории») — переносим её,
   а не обрезаем многоточием; \n из шаблона тоже работает (ADR-187, ADR-188) */
.rt-table tr.subtotal td,
.rt-table tr.grandtotal td {
  white-space: pre-line;
  overflow: visible;
  text-overflow: clip;
}
/* ячейки групп-предков внутри строки итога остаются обычными */
.rt-table tr.subtotal td.inherit,
.rt-table tr.grandtotal td.inherit {
  background: var(--rt-b-bg, var(--rep-surface));
  color: var(--rt-b-color, var(--rep-text));
  font-weight: var(--rt-b-font-weight, 400);
}
.rt-table td.num,
.rt-table th.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.rt-table td.ctr,
.rt-table th.ctr {
  text-align: center;
}
.rt.zebra .rt-table tr.detail.stripe td {
  background: var(--rt-stripe, var(--rep-bg));
}
.rt.b-grid .rt-table th,
.rt.b-grid .rt-table td {
  border-right: 1px solid var(--rt-border, var(--rep-accent-soft));
}
.rt.b-none .rt-table td {
  border-bottom: 0;
}
.rt-table tr.spacer td {
  padding: 0;
  border: 0;
  background: transparent;
}
.rt-table td.cont {
  color: color-mix(in srgb, var(--rt-b-color, var(--rep-text-faint)) 55%, transparent);
  font-style: italic;
}
/* Прозрачная часть разрезанного объединения: держит выравнивание колонок, но не рисует
   границу — иначе на месте разреза появляется линия, читаемая как граница группы,
   хотя группа продолжается (дефект: «линия сверху при прокрутке»). */
.rt-table td.phantom {
  border-bottom-color: transparent;
  background: transparent;
}
/* Печатный слой: на экране скрыт, в печати заменяет экранную таблицу целиком. */
.rt-print {
  display: none;
}
@page {
  size: A4 landscape;
  margin: 10mm 8mm;
}
@media print {
  .rt-screen {
    display: none !important;
  }
  /* Браузер по умолчанию не печатает фоны. Условное форматирование задаёт именно фон,
     поэтому просим печатать цвета как есть (ADR-100). */
  .rt-print,
  .rt-print table,
  .rt-print th,
  .rt-print td {
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .rt-print {
    display: block !important;
    overflow: visible !important;
    contain: none !important;
  }
  .rt-print .rt-table {
    width: 100%;
    margin: 0 0 4px;
  }
  .rt-print .rt-table thead {
    position: static !important;
    display: table-header-group;
  }
  .rt-print .rt-table tr {
    break-inside: avoid;
  }
  /* Куски сгруппированной таблицы не разрываются: шапка куска иначе встанет в середине
     страницы. Расчёт строк (ADR-98) гарантирует, что кусок влезает в печатную полосу. */
  .rt-print .rt-table.no-break {
    break-inside: avoid;
  }
}
.drill {
  color: var(--rep-accent);
  text-decoration: underline dotted;
  cursor: pointer;
}
.drill::after {
  content: ' →';
  text-decoration: none;
}
.chev {
  cursor: pointer;
  color: var(--rep-focus);
  user-select: none;
  margin-right: 4px;
}
</style>
