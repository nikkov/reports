<template>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">
        <div>
          <h1>Шаблоны отчётов</h1>
      <button class="subs-link" type="button" :disabled="sourcesBusy" @click="resetSources">
        {{ sourcesBusy ? 'Проверяю источники…' : 'Проверить источники данных' }}
      </button>
      <p v-if="sourcesNote" class="muted">{{ sourcesNote }}</p>
      <ul v-if="sourcesFailed.length" class="sources-failed">
        <li v-for="item in sourcesFailed" :key="item.label">
          <span class="src-label" :title="item.error">{{ item.label }}</span>
          <button type="button" class="src-reset" @click="resetOneSource(item.label)">Сбросить</button>
        </li>
      </ul>
          <p class="brand-sub">Администрирование · JSON + CodeMirror</p>
        </div>
        <button class="btn" type="button" @click="toggleDeleted">
          {{ showDeleted ? 'Скрыть удалённые' : 'Удалённые' }}
        </button>
        <button class="btn primary" @click="openCreate">Создать</button>
      </div>

      <input v-model="query" class="search" type="search" placeholder="Поиск по id или названию" />

      <div v-if="showDeleted" class="deleted-box">
        <p v-if="!deletedList.length" class="muted">удалённых шаблонов нет</p>
        <div v-for="d in deletedList" :key="d.id" class="deleted-item">
          <code>{{ d.id }}</code>
          <span class="dim">{{ d.title }}</span>
          <button type="button" class="src-reset" @click="restoreOne(d.id)">Восстановить</button>
        </div>
        <div v-if="deletedList.length" class="deleted-foot">
          <span class="muted">показано {{ deletedList.length }} из {{ deletedTotal }}</span>
          <button
            v-if="deletedHasMore"
            type="button"
            class="src-reset"
            :disabled="deletedBusy"
            @click="loadDeletedMore"
          >
            {{ deletedBusy ? 'загружаю…' : 'Показать ещё' }}
          </button>
        </div>
      </div>

      <p v-if="listLoading" class="muted">загрузка…</p>
      <p v-else-if="listError" class="banner err">{{ listError }}</p>
      <p v-else-if="!filtered.length" class="muted">Отчётов не найдено.</p>

      <ul class="reports">
        <li
          v-for="r in filtered"
          :key="r.id"
          class="report"
          :class="{ active: r.id === currentId }"
          :data-report="r.id"
        >
          <button class="report-main" type="button" @click="select(r.id)">
            <span class="report-title">{{ r.title || r.id }}</span>
            <span class="report-meta">
              <code>{{ r.id }}</code>
              <span>{{ r.size }} б</span>
              <span>{{ r.updated }}</span>
            </span>
          </button>
          <div class="report-actions">
            <button type="button" @click="select(r.id)">Изменить</button>
            <button type="button" @click="duplicate(r)">Дублировать</button>
            <button type="button" class="danger-text" @click="askDelete(r)">Удалить</button>
            <a :href="reportUrl(r.id)" target="_blank" rel="noopener">Открыть</a>
          </div>
        </li>
      </ul>

      <footer class="side-foot">
        <a href="index.html">← Список отчётов</a>
        <a :href="`${API_BASE}/api/admin/reports`">{{ API_BASE }}/api/admin/reports</a>
      </footer>
    </aside>

    <main class="main">
      <header class="head">
        <div class="head-title">
          <h2>{{ docTitle || currentId || 'Новый отчёт' }}</h2>
          <p class="head-meta">
            <template v-if="currentId">
              <code>{{ currentId }}</code>
              <span v-if="hasDraft" class="draft-chip">черновик{{ draftAt ? ' от ' + draftAt : '' }}</span>
              <span v-if="dirty" class="dirty">● не сохранено</span>
              <span v-else-if="!hasDraft" class="saved">опубликовано</span>
            </template>
            <template v-else>Выберите отчёт слева или создайте новый.</template>
          </p>
        </div>
        <div class="actions">
          <button class="btn" :disabled="!canEdit" @click="runValidate">Проверить</button>
          <button class="btn" :disabled="!canEdit" @click="toggleSqlPanel">
            {{ sqlOpen ? 'Скрыть SQL' : 'Наборы данных (SQL)' }}
          </button>
          <button class="btn" @click="toggleAssetsPanel">
            {{ assetsOpen ? 'Скрыть рисунки' : 'Рисунки' }}
          </button>
          <button v-if="!currentId" class="btn primary" :disabled="!canEdit || saving" @click="save">
            {{ saving ? 'Сохранение…' : 'Создать' }}
          </button>
          <template v-else>
            <button class="btn" :disabled="!canEdit || saving" @click="saveDraftOnly">
              {{ saving ? 'Сохранение…' : 'Сохранить черновик' }}
            </button>
            <button class="btn primary" :disabled="!canEdit || publishing" @click="publishNow">
              {{ publishing ? 'Публикация…' : 'Опубликовать' }}
            </button>
            <button class="btn" :disabled="!hasDraft || publishing" @click="discardNow">Отменить черновик</button>
          </template>
          <button class="btn" :disabled="!canEdit" @click="openSaveAs">Сохранить как…</button>
          <button class="btn" :disabled="!currentId" @click="previewDraft">Предпросмотр (черновик)</button>
          <a
            class="btn link"
            :class="{ disabled: !currentId }"
            :href="currentId ? reportUrl(currentId) : undefined"
            target="_blank"
            rel="noopener"
            @click="onOpenReport"
          >Открыть отчёт</a>
          <button class="btn" :disabled="!currentId" @click="toggleHistory">
            {{ historyOpen ? 'Скрыть историю' : 'История' }}
          </button>
        </div>
      </header>

      <div class="statusbar">
        <span>Размер тела: <b>{{ byteSize }}</b> Б <span class="dim">({{ symbols }} симв.)</span></span>
        <span v-if="savedByteSize !== null" class="dim">в БД: {{ savedByteSize }} Б</span>
        <span class="spacer"></span>
        <span v-if="status" class="status" :class="statusKind">{{ status }}</span>
      </div>

      <section v-if="paramQueries.length" class="params">
        <h3>Параметры <span class="dim">({{ paramQueries.length }})</span></h3>
        <!-- Одна строка на параметр, без SQL: запросы справочников теперь в панели «Наборы
             данных (SQL)». Клик переводит курсор к этому параметру в шаблоне (ADR-141). -->
        <button
          v-for="p in paramQueries"
          :key="p.name"
          type="button"
          class="param-row"
          title="Перейти к параметру в шаблоне"
          @click="focusParam(p.name)"
        >
          <code class="pname">{{ p.name }}</code>
          <span class="ptitle">{{ p.label || '—' }}</span>
          <span class="tag">{{ p.type }}</span>
          <span v-if="p.multiple" class="tag">мультивыбор</span>
          <span v-if="p.dependsOn" class="tag">зависит от {{ p.dependsOn }}</span>
          <span v-if="p.dataset" class="tag">набор: {{ p.dataset }}</span>
        </button>
      </section>

      <section v-if="errors.length || warnings.length" class="problems">
        <div v-if="errors.length" class="problem-group">
          <h3>Ошибки · {{ errors.length }}</h3>
          <ul>
            <li v-for="(e, i) in errors" :key="'e' + i">
              <button type="button" class="problem err" @click="jumpTo(e.path)">
                <code>{{ e.path }}</code><span>{{ e.message }}</span>
              </button>
            </li>
          </ul>
        </div>
        <div v-if="warnings.length" class="problem-group">
          <h3>Предупреждения · {{ warnings.length }}</h3>
          <ul>
            <li v-for="(w, i) in warnings" :key="'w' + i">
              <button type="button" class="problem warn" @click="jumpTo(w.path)">
                <code>{{ w.path }}</code><span>{{ w.message }}</span>
              </button>
            </li>
          </ul>
        </div>
      </section>

      <div ref="editorHost" class="editor" :class="{ empty: !canEdit }"></div>
      <div
        v-if="sqlOpen"
        class="sql-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Изменить высоту панели SQL"
        title="Потяните, чтобы изменить высоту"
        @pointerdown="startSqlResize"
      />
      <section
        v-if="sqlOpen"
        class="sql-panel"
        :style="{ height: sqlHeight + 'px', gridTemplateColumns: sqlListWidth + 'px 6px 1fr' }"
      >
        <div class="sql-list">
          <button
            v-for="d in sqlDatasets"
            :key="d.key"
            type="button"
            class="sql-item"
            :class="{ active: d.key === sqlKey }"
            @click="pickDataset(d.key)"
          >
            {{ d.key }}<span class="muted"> · {{ d.kind }}</span>
          </button>
          <p v-if="!sqlDatasets.length" class="muted">в шаблоне нет наборов данных</p>
        </div>
        <div
          class="sql-col-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Изменить ширину списка наборов"
          title="Потяните, чтобы изменить ширину списка"
          @pointerdown="startListResize"
        />
        <div class="sql-side">
          <div ref="sqlHost" class="sql-editor"></div>
          <p class="muted">{{ sqlHint }}</p>
          <div v-if="sqlCheckParams.length" class="sql-params">
            <label v-for="p in sqlCheckParams" :key="p.name" class="sql-param">
              <span>{{ p.name }}</span>
              <input
                v-model="p.value"
                :type="p.type === 'date' ? 'date' : p.type === 'datetime' ? 'datetime-local' : 'text'"
                :placeholder="p.type === 'date' || p.type === 'datetime' ? 'YYYY-MM-DD' : ''"
              />
            </label>
          </div>
          <div class="sql-actions">
            <button class="btn primary" type="button" :disabled="!sqlKey || !canEdit" @click="applySql">
              {{ sqlKind === 'sql' ? 'Применить SQL в шаблон' : 'Применить в шаблон' }}
            </button>
            <button
              v-if="sqlKind === 'sql'"
              class="btn"
              type="button"
              :disabled="!sqlKey || sqlChecking"
              @click="checkSqlNow"
            >
              {{ sqlChecking ? 'Проверяю…' : 'Проверить SQL' }}
            </button>
            <span v-if="sqlKind !== 'sql'" class="muted">
              набор типа {{ sqlKind }} — правьте секцию JSON, проверка SQL неприменима
            </span>
            <span v-if="sqlNote" class="muted">{{ sqlNote }}</span>
          </div>
          <div v-if="sqlCheck" class="sql-check">
            <p v-if="sqlCheck.error" class="banner err">{{ sqlCheck.error }}</p>
            <template v-else>
              <p class="muted">
                строк: {{ sqlCheck.rows.length }}{{ sqlCheck.truncated ? ' (показаны первые 20)' : '' }}
                · {{ sqlCheck.tookMs }} мс
              </p>
              <table class="sql-check-table">
                <thead>
                  <tr><th v-for="c in sqlCheck.columns" :key="c.name">{{ c.name }}</th></tr>
                </thead>
                <tbody>
                  <tr v-for="(row, i) in sqlCheck.rows" :key="i">
                    <td v-for="(cell, j) in row" :key="j">{{ cell }}</td>
                  </tr>
                </tbody>
              </table>
            </template>
          </div>
        </div>
      </section>


      <!-- Рисунки отчёта (ADR-169): загрузка в хранилище сервера и вставка блока в шаблон -->
      <section v-if="assetsOpen" class="assets-panel">
        <div class="assets-head">
          <h3>Рисунки</h3>
          <label class="btn small" :class="{ disabled: assetBusy }">
            {{ assetBusy ? 'Загрузка…' : 'Загрузить рисунок' }}
            <input
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              :disabled="assetBusy || !canEdit"
              @change="onAssetPicked"
            />
          </label>
          <span class="muted">PNG, JPEG, GIF, WebP — до 2 МБ</span>
          <span v-if="assetNote" class="muted">{{ assetNote }}</span>
        </div>
        <p v-if="assetError" class="banner err">{{ assetError }}</p>
        <p v-if="!assets.length" class="muted">
          Рисунков пока нет: загрузите логотип — он появится здесь и в блоке type=image.
        </p>
        <ul v-else class="assets-list">
          <li v-for="a in assets" :key="a.id" class="asset-item">
            <img :src="assetPreview(a)" :alt="a.name" class="asset-thumb" />
            <span class="asset-name">{{ a.name }}</span>
            <span class="dim">{{ a.width }}×{{ a.height }} · {{ Math.round(a.size / 1024) }} КБ</span>
            <code class="asset-src">{{ a.src }}</code>
            <button class="btn small" type="button" :disabled="!canEdit" @click="insertImageBlock(a)">
              Вставить блок
            </button>
            <button class="btn small" type="button" @click="copyAssetSrc(a)">Ссылка</button>
            <button class="btn small" type="button" :disabled="!canEdit" @click="removeAsset(a)">
              Удалить
            </button>
          </li>
        </ul>
      </section>

      <section v-if="historyOpen" class="history">
        <div class="history-head">
          <h3>История сохранений</h3>
          <button class="btn small" type="button" :disabled="historyLoading" @click="loadHistory">
            Обновить
          </button>
        </div>
        <p v-if="historyLoading" class="muted">загрузка…</p>
        <p v-else-if="historyError" class="banner err">{{ historyError }}</p>
        <p v-else-if="!history.length" class="muted">Сохранённых версий пока нет.</p>
        <ul v-else class="snapshots">
          <li v-for="h in history" :key="h.id">
            <span class="snap-time">{{ h.saved }}</span>
            <span class="snap-title">{{ h.title || currentId }}</span>
            <span class="dim">{{ h.size }} Б</span>
            <button class="btn small" type="button" @click="rollback(h)">Откатить</button>
          </li>
        </ul>
      </section>
    </main>

    <!-- диалог создания -->
    <div v-if="modal === 'create'" class="overlay" @click.self="closeModal">
      <form class="dialog" @submit.prevent="createReport">
        <h3>Новый отчёт</h3>
        <label>
          id
          <input
            v-model.trim="form.id"
            ref="createIdInput"
            placeholder="sales-q1"
            autocomplete="off"
            @input="normalizeId"
          />
        </label>
        <label>
          Название
          <input v-model.trim="form.title" placeholder="Сводная таблица продаж" autocomplete="off" />
        </label>
        <p v-if="form.error" class="banner err">{{ form.error }}</p>
        <p class="muted small">
          Будет создан скелет: все секции шаблона на месте, данные (params, datasets, connections,
          styles) пустые, один текстовый блок с названием — дальше заполните JSON в редакторе.
        </p>
        <div class="dialog-actions">
          <button type="button" class="btn" @click="closeModal">Отмена</button>
          <button type="submit" class="btn primary" :disabled="form.busy">
            {{ form.busy ? 'Создание…' : 'Создать' }}
          </button>
        </div>
      </form>
    </div>

    <!-- диалог «сохранить как» -->
    <div v-if="modal === 'saveas'" class="overlay" @click.self="closeModal">
      <form class="dialog" @submit.prevent="saveAs">
        <h3>Сохранить как новый отчёт</h3>
        <label>
          Новый id
          <input v-model.trim="form.id" placeholder="my-report-copy" autocomplete="off" @input="normalizeId" />
        </label>
        <label>
          Название
          <input v-model.trim="form.title" autocomplete="off" />
        </label>
        <p v-if="form.error" class="banner err">{{ form.error }}</p>
        <div class="dialog-actions">
          <button type="button" class="btn" @click="closeModal">Отмена</button>
          <button type="submit" class="btn primary" :disabled="form.busy">
            {{ form.busy ? 'Сохранение…' : 'Сохранить как' }}
          </button>
        </div>
      </form>
    </div>

    <!-- подтверждение удаления вводом id -->
    <div v-if="modal === 'delete'" class="overlay" @click.self="closeModal">
      <form class="dialog" @submit.prevent="confirmDelete">
        <h3>Удалить «{{ deleteTarget?.id }}»?</h3>
        <p class="muted small">
          Текущая версия попадёт в историю. Чтобы подтвердить, введите id отчёта:
          <code>{{ deleteTarget?.id }}</code>
        </p>
        <input
          v-model.trim="form.id"
          placeholder="id отчёта"
          autocomplete="off"
          :data-expected="deleteTarget?.id"
          @input="normalizeId"
        />
        <p v-if="form.error" class="banner err">{{ form.error }}</p>
        <div class="dialog-actions">
          <button type="button" class="btn" @click="closeModal">Отмена</button>
          <button
            type="submit"
            class="btn danger"
            :disabled="form.busy || form.id !== deleteTarget?.id"
          >
            {{ form.busy ? 'Удаление…' : 'Удалить' }}
          </button>
        </div>
      </form>
    </div>

    <!-- имя нового элемента, добавленного из контекстного меню (ADR-207) -->
    <div v-if="modal === 'name'" class="overlay" @click.self="closeModal">
      <form class="dialog" @submit.prevent="submitNameForm">
        <h3>{{ nameForm.title }}</h3>
        <label>
          {{ nameField(nameForm.section)?.label || 'Имя' }}
          <input ref="nameInput" v-model.trim="nameForm.value" autocomplete="off" />
        </label>
        <p v-if="nameForm.error" class="banner err">{{ nameForm.error }}</p>
        <div class="dialog-actions">
          <button type="button" class="btn" @click="closeModal">Отмена</button>
          <button type="submit" class="btn primary">Добавить</button>
        </div>
      </form>
    </div>

    <!-- контекстное меню редактора: добавить в раздел под курсором (ADR-207) -->
    <div
      v-if="addMenu.open"
      class="cm-add-menu"
      :style="{ left: addMenu.x + 'px', top: addMenu.y + 'px' }"
      @mousedown.stop
    >
      <div class="cm-add-head">{{ addMenu.title }}</div>
      <button
        v-for="item in addMenu.items"
        :key="item.id"
        type="button"
        class="cm-add-item"
        :disabled="!!item.disabled"
        :title="item.disabled || ''"
        @click="pickAddItem(item)"
      >
        {{ item.label }}
        <span v-if="item.disabled" class="cm-add-why">{{ item.disabled }}</span>
      </button>
    </div>
  </div>
</template>

<script setup>
// Админка шаблонов: список отчётов, редактор JSON на CodeMirror 6, проверка и история версий.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { basicSetup } from 'codemirror'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { StreamLanguage } from '@codemirror/language'
import { datasetSpec, listEditableDatasets, setDatasetSql, setDatasetSpec, sqlInfo } from './datasetSql.js'
import { skeletonTemplate } from './skeletonTemplate.js'
import {
  SECTION_TITLES,
  buildInsertion,
  columnSnippet,
  declaredDatasetColumns,
  menuItems,
  nameField,
  parseColumnContext,
  parseContext,
  rootMenuItems,
  sectionValue,
  snippetFor,
  suggestedName,
  validateName
} from './templateMenu.js'
import {
  PROPERTY_TITLES,
  arrayPropertyOnLine,
  mapKeyProblem,
  parsePropertyContext,
  propertyItems
} from './templateProperties.js'
import { resolveDefaultValue } from '../template/dates.js'
import { json, jsonParseLinter } from '@codemirror/lang-json'
import { lintGutter, linter } from '@codemirror/lint'
import { API_BASE, api } from '../api/client.js'
import validateTemplate from '../template/validate.js'
import migrateTemplate from '../template/migrate.js'

const ID_RE = /^[a-z][a-z0-9-]*$/

const reports = ref([])
const query = ref('')
// Удалённые шаблоны (ADR-151): мягкое удаление можно отменить
const showDeleted = ref(false)
const deletedList = ref([])
const deletedTotal = ref(0)
const deletedHasMore = ref(false)
const deletedBusy = ref(false)
// страница списка удалённых (ADR-163): сервер отдаёт limit/offset и total
const DELETED_PAGE = 50

async function toggleDeleted() {
  showDeleted.value = !showDeleted.value
  if (showDeleted.value) await loadDeleted()
}

async function loadDeleted() {
  try {
    const data = await api.deletedReports(DELETED_PAGE, 0)
    deletedList.value = (data && data.items) || []
    deletedTotal.value = (data && typeof data.total === 'number') ? data.total : deletedList.value.length
    deletedHasMore.value = !!(data && data.hasMore)
  } catch (e) {
    deletedList.value = []
    deletedTotal.value = 0
    deletedHasMore.value = false
    setStatus('не удалось получить удалённые: ' + e.message, 'err')
  }
}

async function loadDeletedMore() {
  deletedBusy.value = true
  try {
    const data = await api.deletedReports(DELETED_PAGE, deletedList.value.length)
    deletedList.value = deletedList.value.concat((data && data.items) || [])
    deletedTotal.value = (data && typeof data.total === 'number') ? data.total : deletedTotal.value
    deletedHasMore.value = !!(data && data.hasMore)
  } catch (e) {
    setStatus('не удалось догрузить удалённые: ' + e.message, 'err')
  } finally {
    deletedBusy.value = false
  }
}

async function restoreOne(id) {
  try {
    await api.restoreReport(id)
    await loadDeleted()
    await loadList()
    setStatus(`шаблон восстановлен: ${id}`)
  } catch (e) {
    setStatus('не восстановлено: ' + e.message, 'err')
  }
}

const sourcesBusy = ref(false)
const sourcesNote = ref('')
const sourcesFailed = ref([])

async function loadSources() {
  try {
    const data = await api.datasources()
    sourcesFailed.value = (data && data.items) || []
  } catch {
    sourcesFailed.value = []
  }
}

// Снять карантин с одного источника, не трогая остальные (ADR-148)
async function resetOneSource(label) {
  try {
    const res = await api.resetDatasource(label)
    sourcesNote.value = res && res.cleared ? `карантин снят: ${label}` : `источник не был в карантине: ${label}`
  } catch (e) {
    sourcesNote.value = `не удалось снять карантин: ${e.message}`
  }
  await loadSources()
}

// Карантин внешнего источника живёт 30 с; кнопка снимает его сразу после правки шаблона (ADR-130)
async function resetSources() {
  sourcesBusy.value = true
  sourcesNote.value = ''
  try {
    const data = await api.resetDatasources()
    await loadSources()
    sourcesNote.value = data && data.cleared
      ? `карантин снят, источников было: ${data.cleared}`
      : 'карантина не было — все источники проверяются заново при следующем запросе'
  } catch (e) {
    sourcesNote.value = `не удалось снять карантин: ${e.message}`
  } finally {
    sourcesBusy.value = false
  }
}

const listLoading = ref(true)
const listError = ref('')

const currentId = ref('')
const savedTitle = ref('')
const text = ref('')
const savedText = ref('')
const savedByteSize = ref(null)

const status = ref('')
const statusKind = ref('info')
// Мини-подсветка SQL: ключевые слова, строки, комментарии, числа. Отдельный пакет
// @codemirror/lang-sql не используется: подсветки ключевых слов достаточно (ADR-134).
const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'group', 'by', 'order', 'having', 'limit', 'offset', 'join', 'left',
  'right', 'inner', 'outer', 'full', 'on', 'as', 'and', 'or', 'not', 'in', 'is', 'null', 'case',
  'when', 'then', 'else', 'end', 'union', 'all', 'distinct', 'with', 'insert', 'update', 'delete',
  'into', 'values', 'set', 'create', 'table', 'view', 'between', 'like', 'exists', 'asc', 'desc'
])
const SQL_FUNCS = new Set(['count', 'sum', 'avg', 'min', 'max', 'coalesce', 'now', 'date_trunc', 'cast'])

const sqlLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null
    if (stream.match('--')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match('/*')) {
      while (!stream.eol()) {
        if (stream.match('*/')) return 'comment'
        stream.next()
      }
      return 'comment'
    }
    if (stream.match(/'([^']|'')*'/)) return 'string'
    if (stream.match(/"(?:[^"]|"")*"/)) return 'string'
    if (stream.match(/\d+(\.\d+)?/)) return 'number'
    if (stream.match(/[a-zA-Z_][\w$]*/)) {
      const word = stream.current().toLowerCase()
      if (SQL_KEYWORDS.has(word)) return 'keyword'
      if (SQL_FUNCS.has(word)) return 'typeName'
      return 'variableName'
    }
    if (stream.match(/[(),;.*+\-\/<>!=|:]+/)) return 'operator'
    stream.next()
    return null
  }
})

const errors = ref([])

// === Панель «Наборы данных»: многострочный SQL (ADR-134) ===
const sqlOpen = ref(false)
const sqlKey = ref('')
const sqlDatasets = ref([])
// вид выбранного набора: sql правится как текст, rest/join — как JSON-секция (ADR-161)
const sqlKind = ref('sql')
const sqlNote = ref('')
const sqlHint = ref('')
const sqlHost = ref(null)
const sqlCheck = ref(null)
const sqlChecking = ref(false)
// Значения параметров для проверки SQL: по умолчанию берём из шаблона (включая выражения
// дат вроде year(*)), автор может поправить их прямо в панели (ADR-140).
const sqlCheckParams = ref([])
const sqlHeight = ref(260)
const sqlListWidth = ref(210)
let sqlView = null
let resizeState = null
let listResizeState = null

const SQL_HEIGHT_KEY = 'rep.admin.sqlHeight'
const SQL_LIST_WIDTH_KEY = 'rep.admin.sqlListWidth'

// Высота панели запоминается между сессиями: у автора свой удобный размер (ADR-135)
try {
  const saved = Number(localStorage.getItem(SQL_HEIGHT_KEY))
  if (Number.isFinite(saved) && saved >= 140 && saved <= 700) sqlHeight.value = saved
  const savedWidth = Number(localStorage.getItem(SQL_LIST_WIDTH_KEY))
  if (Number.isFinite(savedWidth) && savedWidth >= 120 && savedWidth <= 420) {
    sqlListWidth.value = savedWidth
  }
} catch {
  // localStorage может быть недоступен (приватный режим) — молча оставляем значение по умолчанию
}

// Ширина списка наборов: перетаскивание по вертикальному разделителю (ADR-142)
function startListResize(event) {
  event.preventDefault()
  listResizeState = { startX: event.clientX, startWidth: sqlListWidth.value }
  window.addEventListener('pointermove', onListResize)
  window.addEventListener('pointerup', stopListResize)
  document.body.classList.add('resizing-horizontal')
}

function onListResize(event) {
  if (!listResizeState) return
  const next = listResizeState.startWidth + (event.clientX - listResizeState.startX)
  sqlListWidth.value = Math.min(420, Math.max(120, Math.round(next)))
}

function stopListResize() {
  window.removeEventListener('pointermove', onListResize)
  window.removeEventListener('pointerup', stopListResize)
  document.body.classList.remove('resizing-horizontal')
  listResizeState = null
  try {
    localStorage.setItem(SQL_LIST_WIDTH_KEY, String(sqlListWidth.value))
  } catch {
    // без сохранения: ширина просто не запомнится
  }
}

function startSqlResize(event) {
  event.preventDefault()
  resizeState = { startY: event.clientY, startHeight: sqlHeight.value }
  window.addEventListener('pointermove', onSqlResize)
  window.addEventListener('pointerup', stopSqlResize)
  document.body.classList.add('resizing-vertical')
}

function onSqlResize(event) {
  if (!resizeState) return
  const next = resizeState.startHeight + (resizeState.startY - event.clientY)
  sqlHeight.value = Math.min(700, Math.max(140, Math.round(next)))
}

function stopSqlResize() {
  window.removeEventListener('pointermove', onSqlResize)
  window.removeEventListener('pointerup', stopSqlResize)
  document.body.classList.remove('resizing-vertical')
  resizeState = null
  try {
    localStorage.setItem(SQL_HEIGHT_KEY, String(sqlHeight.value))
  } catch {
    // без сохранения: высота просто не запомнится
  }
}

// === Панель «Рисунки» (ADR-169) ===
const assetsOpen = ref(false)
const assets = ref([])
const assetBusy = ref(false)
const assetNote = ref('')
const assetError = ref('')

async function loadAssets() {
  try {
    const res = await api.assets()
    assets.value = res.items || []
    assetError.value = ''
  } catch (e) {
    assetError.value = e.message
  }
}

function toggleAssetsPanel() {
  assetsOpen.value = !assetsOpen.value
  if (assetsOpen.value) loadAssets()
}

function assetPreview(a) {
  return api.assetUrl(a.src)
}

async function onAssetPicked(event) {
  const file = event.target.files && event.target.files[0]
  event.target.value = ''
  if (!file) return
  assetBusy.value = true
  assetError.value = ''
  assetNote.value = ''
  try {
    const res = await api.uploadAsset(file)
    assetNote.value = `загружен «${res.name}» (${res.width}×${res.height})`
    await loadAssets()
  } catch (e) {
    assetError.value = e.message
  } finally {
    assetBusy.value = false
  }
}

// Вставка блока: рисунок уже в хранилище, в шаблон уходит только ссылка и высота
function insertImageBlock(a) {
  const tpl = parseTemplateText()
  if (!tpl) {
    assetError.value = 'JSON не разбирается — исправьте его в редакторе'
    return
  }
  tpl.blocks = Array.isArray(tpl.blocks) ? tpl.blocks : []
  tpl.blocks.push({
    type: 'image',
    src: a.src,
    alt: a.name || 'рисунок',
    height: Math.min(200, a.height || 64),
    span: 3
  })
  const pretty = JSON.stringify(tpl, null, 2)
  setDoc(pretty)
  text.value = pretty
  errors.value = []
  assetNote.value = `блок добавлен в конец: ${a.src}`
}

async function copyAssetSrc(a) {
  try {
    await navigator.clipboard.writeText(a.src)
    assetNote.value = `ссылка скопирована: ${a.src}`
  } catch {
    assetNote.value = `ссылка: ${a.src}`
  }
}

async function removeAsset(a) {
  assetError.value = ''
  try {
    await api.deleteAsset(a.id)
    assetNote.value = 'рисунок удалён'
    await loadAssets()
  } catch (e) {
    assetError.value = e.message
  }
}

function parseTemplateText() {
  try {
    return JSON.parse(text.value)
  } catch {
    return null
  }
}

// === Контекстное меню добавления (ADR-207) ===
// Правый клик внутри раздела шаблона предлагает готовые элементы: блоки, параметры,
// наборы, соединения, стили, теги, роли. Что именно вставить и куда — считает templateMenu.js.
function templateObject() {
  const parsed = parseTemplateText()
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
}

function onEditorContextMenu(event, editorView) {
  const tpl = templateObject()
  if (!tpl) return false // битый JSON — оставляем браузерное меню
  const pos = editorView.posAtCoords({ x: event.clientX, y: event.clientY })
  if (pos == null) return false
  const docText = editorView.state.doc.toString()
  // Свойства объекта (ADR-209): курсор внутри колонки/блока/параметра/набора/соединения/styles.
  // На строке имени массива («columns», «blocks»…) работает меню раздела, а не свойств.
  if (!arrayPropertyOnLine(docText, pos)) {
    const propertyContext = parsePropertyContext(docText, pos)
    if (propertyContext) {
      openPropertyMenu(propertyContext, event)
      return true
    }
  }
  // Колонки таблицы (ADR-208): пункты — колонки набора, а не элементы blocks.
  const columnContext = parseColumnContext(docText, pos)
  if (columnContext) {
    openColumnMenu(columnContext, event)
    return true
  }
  const context = parseContext(docText, pos)
  if (!context) return false
  const items = context.section === 'root' ? rootMenuItems(tpl) : menuItems(context.section, tpl)
  if (!items.length) return false
  event.preventDefault()
  addMenu.section = context.section
  addMenu.context = context
  addMenu.items = items
  addMenu.title = SECTION_TITLES[context.section] || 'Добавить'
  addMenu.x = Math.max(8, Math.min(event.clientX, window.innerWidth - 300))
  addMenu.y = Math.max(8, Math.min(event.clientY, window.innerHeight - 48 - items.length * 34))
  addMenu.open = true
  return true
}

function closeAddMenu() {
  addMenu.open = false
}

// Клик мимо меню закрывает его; клики внутри обрабатывает само меню.
function onWindowMouseDown(event) {
  if (!addMenu.open) return
  if (event.target && event.target.closest && event.target.closest('.cm-add-menu')) return
  closeAddMenu()
}

function pickAddItem(item) {
  if (item.disabled) return
  const { section, context } = addMenu
  closeAddMenu()
  if (section === 'columns') {
    applyColumn(context, item)
    return
  }
  if (section === 'properties') {
    // Запись map-объекта с произвольным ключом: сначала спрашиваем ключ.
    if (item.mapEntry && item.prompt) {
      nameForm.title = item.prompt
      nameForm.section = 'mapKey'
      nameForm.itemId = item.id
      nameForm.context = context
      nameForm.pendingItem = item
      nameForm.value = ''
      nameForm.error = ''
      modal.value = 'name'
      nextTick(() => {
        nameInput.value?.focus()
        nameInput.value?.select()
      })
      return
    }
    applyProperty(context, item)
    return
  }
  if (nameField(section)) {
    // Параметр, набор, соединение, тег и роль спрашивают имя/значение до вставки (ADR-207).
    nameForm.title = item.label
    nameForm.section = section
    nameForm.itemId = item.id
    nameForm.context = context
    nameForm.value = suggestedName(section, templateObject() || {})
    nameForm.error = ''
    modal.value = 'name'
    nextTick(() => {
      nameInput.value?.focus()
      nameInput.value?.select()
    })
    return
  }
  applyAddSnippet(section, item.id, context, null, item.label)
}

function submitNameForm() {
  if (nameForm.section === 'mapKey') {
    const problem = mapKeyProblem(nameForm.value, (nameForm.context && nameForm.context.existing) || [])
    if (problem) {
      nameForm.error = problem
      return
    }
    const { context, pendingItem } = nameForm
    modal.value = ''
    applyProperty(context, pendingItem, nameForm.value)
    return
  }
  const problem = validateName(nameForm.section, nameForm.value, templateObject() || {})
  if (problem) {
    nameForm.error = problem
    return
  }
  const { section, itemId, context, title } = nameForm
  modal.value = ''
  applyAddSnippet(section, itemId, context, nameForm.value, title)
}

function applyAddSnippet(section, itemId, context, name, label) {
  const tpl = templateObject()
  if (!tpl || !view) return
  const snippet =
    section === 'root'
      ? { key: itemId, value: sectionValue(itemId) }
      : snippetFor(section, itemId, tpl, name)
  if (!snippet) return
  const doc = view.state.doc.toString()
  const ins = buildInsertion(doc, context, snippet.key, snippet.value)
  view.dispatch({
    changes: { from: ins.from, to: ins.to, insert: ins.insert },
    selection: { anchor: Math.min(ins.anchor, ins.from + ins.insert.length) },
    scrollIntoView: true
  })
  view.focus()
  // Панели наборов и параметров читают текст шаблона — после вставки их надо пересобрать.
  refreshCheckParams()
  refreshSqlDatasets()
  setStatus(`Добавлено: ${label || SECTION_TITLES[section] || section}`)
}

// === Колонки таблицы (ADR-208) ===
// Колонки SQL-набора узнаём серверной проверкой (как «Проверить SQL»): те же параметры
// по умолчанию и соединения из шаблона. REST и join отдают объявленные columns.
const datasetColumnsCache = new Map()
let columnMenuSeq = 0

function checkParamValues(tpl) {
  const values = {}
  for (const def of tpl.params || []) {
    const value = resolveDefaultValue(def)
    if (value !== '' && value !== undefined && value !== null) values[def.name] = value
  }
  return values
}

async function datasetColumns(tpl, dataKey) {
  const ds = (tpl.datasets || {})[dataKey]
  if (!ds) return { error: `набор «${dataKey}» не объявлен` }
  if (ds.rest || ds.join) return { columns: declaredDatasetColumns(ds) }
  if (!ds.sql) return { error: 'у набора нет SQL или объявленных колонок' }
  const params = checkParamValues(tpl)
  const cacheKey = JSON.stringify([dataKey, ds.sql, params, tpl.connections || {}])
  if (datasetColumnsCache.has(cacheKey)) return datasetColumnsCache.get(cacheKey)
  try {
    const res = await api.checkSql(ds.sql, {
      connections: tpl.connections || {},
      connection: ds.connection || '',
      params
    })
    const result = { columns: (res.columns || []).map((c) => ({ field: c.name, type: c.type })) }
    datasetColumnsCache.set(cacheKey, result)
    return result
  } catch (e) {
    return { error: e.message || 'не удалось выполнить запрос набора' }
  }
}

async function openColumnMenu(context, event) {
  const tpl = templateObject()
  if (!tpl) return
  const seq = ++columnMenuSeq
  event.preventDefault()
  addMenu.section = 'columns'
  addMenu.context = context
  addMenu.title = 'Добавить колонку'
  addMenu.items = [{ id: 'loading', label: 'Загружаю колонки набора…', disabled: 'подождите' }]
  addMenu.x = Math.max(8, Math.min(event.clientX, window.innerWidth - 300))
  addMenu.y = Math.max(8, Math.min(event.clientY, window.innerHeight - 90))
  addMenu.open = true
  const result = context.dataKey
    ? await datasetColumns(tpl, context.dataKey)
    : { error: 'у таблицы нет dataKey — выберите набор данных' }
  // пока шёл запрос, меню могли закрыть или открыть в другом месте
  if (seq !== columnMenuSeq || !addMenu.open || addMenu.section !== 'columns') return
  if (result.error) {
    addMenu.items = [{ id: 'error', label: result.error, disabled: 'исправьте набор данных' }]
    return
  }
  const used = new Set(context.usedFields)
  const free = (result.columns || []).filter((col) => col.field && !used.has(col.field))
  addMenu.items = free.length
    ? free.map((col) => ({
        id: `column:${col.field}`,
        label: `${col.field} · ${col.type || 'text'}`,
        disabled: null,
        field: col.field,
        type: col.type
      }))
    : [{ id: 'empty', label: 'Все колонки набора уже добавлены', disabled: 'добавьте колонку вручную' }]
}

function applyColumn(context, item) {
  if (!view) return
  const doc = view.state.doc.toString()
  const ins = buildInsertion(doc, context, null, columnSnippet(item.field, item.type))
  view.dispatch({
    changes: { from: ins.from, to: ins.to, insert: ins.insert },
    selection: { anchor: Math.min(ins.anchor, ins.from + ins.insert.length) },
    scrollIntoView: true
  })
  view.focus()
  setStatus(`Добавлено: колонка ${item.field}`)
}

// === Свойства объектов (ADR-209, вложенные уровни — ADR-210) ===
function openPropertyMenu(context, event) {
  const tpl = templateObject()
  if (!tpl) return
  const items = propertyItems(context, tpl)
  event.preventDefault()
  addMenu.section = 'properties'
  addMenu.context = context
  addMenu.title = PROPERTY_TITLES[context.defKey] || 'Свойства'
  addMenu.items = items.length
    ? items
    : [{ id: 'empty', label: 'Все свойства уже заданы', disabled: 'добавьте вручную' }]
  addMenu.x = Math.max(8, Math.min(event.clientX, window.innerWidth - 300))
  addMenu.y = Math.max(8, Math.min(event.clientY, window.innerHeight - 48 - addMenu.items.length * 34))
  addMenu.open = true
}

function applyProperty(context, item, mapKey) {
  if (!view) return
  const doc = view.state.doc.toString()
  const name = item.mapEntry ? mapKey || item.key : item.name
  const ins = buildInsertion(doc, context, name, item.value)
  view.dispatch({
    changes: { from: ins.from, to: ins.to, insert: ins.insert },
    selection: { anchor: Math.min(ins.anchor, ins.from + ins.insert.length) },
    scrollIntoView: true
  })
  view.focus()
  refreshCheckParams()
  refreshSqlDatasets()
  setStatus(`Добавлено свойство: ${name}`)
}

function setSqlDoc(value) {
  if (!sqlView) return
  sqlView.dispatch({ changes: { from: 0, to: sqlView.state.doc.length, insert: value || '' } })
}

function refreshCheckParams() {
  const tpl = parseTemplateText()
  const defs = (tpl && Array.isArray(tpl.params)) ? tpl.params : []
  sqlCheckParams.value = defs
    .filter((p) => p && p.name)
    .map((p) => ({
      name: p.name,
      type: p.type || 'text',
      value: resolveDefaultValue(p) || ''
    }))
}

function refreshSqlDatasets() {
  refreshCheckParams()
  const tpl = parseTemplateText()
  // панель правит все виды наборов: SQL — как текст, rest/join — как JSON-секцию (ADR-161)
  sqlDatasets.value = listEditableDatasets(tpl)
  const current = sqlDatasets.value.find((d) => d.key === sqlKey.value)
  if (current) {
    const spec = datasetSpec(tpl, current.key)
    setSqlDoc(spec.text)
    sqlHint.value = hintFor(current.kind, spec.text)
  } else if (sqlDatasets.value.length) {
    pickDataset(sqlDatasets.value[0].key)
  }
}

// Подсказка под редактором зависит от вида набора.
function hintFor(kind, text) {
  if (kind === 'sql') {
    const info = sqlInfo(text)
    return `SQL: строк ${info.lines}, символов ${info.chars}`
  }
  const lines = String(text || '').split('\n').length
  return `JSON-секция ${kind}: ${lines} строк — правьте запрос, заголовки и тело здесь, а не в общем JSON`
}

function pickDataset(key) {
  const ds = sqlDatasets.value.find((d) => d.key === key)
  sqlKey.value = key
  sqlKind.value = ds ? ds.kind : 'sql'
  sqlCheck.value = null // другой набор — прежний результат неактуален
  const spec = datasetSpec(parseTemplateText(), key)
  setSqlDoc(spec.text)
  sqlHint.value = hintFor(spec.kind, spec.text)
  sqlNote.value = ''
}

function destroySqlEditor() {
  if (sqlView) {
    sqlView.destroy()
    sqlView = null
  }
}

function initSqlEditor() {
  // Панель скрывали (v-if) — узел пересоздан, старый редактор держит отвязанный DOM:
  // без пересоздания окно SQL остаётся пустым до перезагрузки страницы (ADR-135)
  if (sqlView && !document.body.contains(sqlView.dom)) destroySqlEditor()
  if (sqlView || !sqlHost.value) return
  sqlView = new EditorView({
    parent: sqlHost.value,
    state: EditorState.create({
      doc: '',
      extensions: [
        basicSetup,
        keymap.of([indentWithTab]),
        sqlLanguage,
        EditorView.updateListener.of((update) => {
          // текст изменился — показанный результат проверки уже не соответствует запросу
          if (update.docChanged) sqlCheck.value = null
        }),
        EditorView.lineWrapping,
        EditorView.theme({ '&': { height: '100%', fontSize: '13px' } })
      ]
    })
  })
  refreshSqlDatasets()
}

async function toggleSqlPanel() {
  sqlOpen.value = !sqlOpen.value
  if (!sqlOpen.value) {
    destroySqlEditor()
    return
  }
  await nextTick()
  initSqlEditor()
  refreshSqlDatasets()
}

// Проверка запроса без сохранения: сервер выполнит его с LIMIT 21 под ролью только-чтения
async function checkSqlNow() {
  if (!sqlView || sqlChecking.value) return
  const tpl = parseTemplateText()
  const ds = (tpl && tpl.datasets && tpl.datasets[sqlKey.value]) || {}
  sqlChecking.value = true
  sqlCheck.value = null
  try {
    const params = {}
    for (const p of sqlCheckParams.value) {
      if (p.value !== '' && p.value !== undefined && p.value !== null) params[p.name] = p.value
    }
    sqlCheck.value = await api.checkSql(sqlView.state.doc.toString(), {
      connections: (tpl && tpl.connections) || {},
      connection: ds.connection || '',
      params
    })
  } catch (e) {
    sqlCheck.value = { error: e.message }
  } finally {
    sqlChecking.value = false
  }
}

function applySql() {
  sqlCheck.value = null
  const tpl = parseTemplateText()
  if (!tpl) {
    sqlNote.value = 'JSON не разбирается — исправьте его в редакторе слева'
    return
  }
  if (!sqlView) return
  const editorText = sqlView.state.doc.toString()
  let next = tpl
  if (sqlKind.value === 'sql') {
    next = setDatasetSql(tpl, sqlKey.value, editorText)
  } else {
    const res = setDatasetSpec(tpl, sqlKey.value, sqlKind.value, editorText)
    if (res.error) {
      sqlNote.value = res.error
      return
    }
    // Проверка по схеме (ADR-164): синтаксиса JSON мало — rest/join должны пройти те же правила,
    // что применяет сервер при сохранении шаблона. Иначе в шаблон попадёт {"path": 5}.
    const check = validateTemplate(res.template)
    const prefix = `datasets.${sqlKey.value}.${sqlKind.value}`
    const own = (check.errors || []).filter((e) => (e.path || '').startsWith(prefix))
    if (own.length) {
      sqlNote.value =
        `секция ${sqlKind.value} не проходит проверку: ` +
        own.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join('; ')
      return
    }
    next = res.template
  }
  const pretty = JSON.stringify(next, null, 2)
  setDoc(pretty)
  text.value = pretty
  errors.value = []
  sqlHint.value = hintFor(sqlKind.value, editorText)
  const lines = String(editorText || '').split('\n').length
  sqlNote.value = sqlKind.value === 'sql'
    ? `SQL набора «${sqlKey.value}» перенесён в шаблон (${lines} строк)`
    : `Секция ${sqlKind.value} набора «${sqlKey.value}» перенесена в шаблон`
}

// Показать место ошибки в тексте: ищем последний сегмент пути (blocks.0.span → "span")
// и ставим туда курсор — редактор сам прокручивает документ (ADR-132).
// Переход к параметру в тексте шаблона: ищем "name": "<имя>" внутри params (ADR-141).
function focusParam(name) {
  if (!view || !name) return
  const doc = view.state.doc.toString()
  const paramsAt = doc.indexOf('"params"')
  const needle = `"name": "${name}"`
  const spaced = `"name": "${name}"`
  let at = paramsAt >= 0 ? doc.indexOf(needle, paramsAt) : -1
  if (at < 0) at = doc.indexOf(spaced)
  if (at < 0) {
    // шаблон мог быть отформатирован иначе — ищем имя параметра как значение ключа name
    const re = new RegExp('"name"\\s*:\\s*"' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"')
    const m = re.exec(paramsAt >= 0 ? doc.slice(paramsAt) : doc)
    if (!m) return
    at = (paramsAt >= 0 ? paramsAt : 0) + m.index
  }
  view.dispatch({ selection: { anchor: at, head: at + needle.length }, scrollIntoView: true })
  view.focus()
}

function focusProblem(problem) {
  if (!problem || !view) return
  const key = String(problem.path || '').split('.').filter(Boolean).pop()
  if (!key) return
  const doc = view.state.doc.toString()
  const at = doc.indexOf('"' + key + '"')
  if (at < 0) return
  view.dispatch({
    selection: { anchor: at, head: at + key.length + 2 },
    scrollIntoView: true
  })
  view.focus()
}
const warnings = ref([])
const saving = ref(false)
const publishing = ref(false)
const hasDraft = ref(false)
const draftAt = ref('')

const historyOpen = ref(false)
const history = ref([])
const historyLoading = ref(false)
const historyError = ref('')

const modal = ref('')
const form = reactive({ id: '', title: '', error: '', busy: false })
// Контекстное меню добавления (ADR-207): раздел под курсором, пункты и координаты клика.
const addMenu = reactive({ open: false, x: 0, y: 0, section: '', title: '', items: [], context: null })
// Диалог имени нового элемента: параметры, наборы и соединения спрашивают ключ до вставки.
const nameForm = reactive({ value: '', error: '', title: '', section: '', itemId: '', context: null, pendingItem: null })
const nameInput = ref(null)
const deleteTarget = ref(null)
const createIdInput = ref(null)
const editorHost = ref(null)

let view = null
let suppressUpdate = false
// Тела, которые уже загружены/сохранены в этой сессии: серверный GET отдаёт снимок
// in-memory кэша на момент старта, поэтому свежие правки надёжнее держать локально.
const bodyCache = new Map()
const bodyKey = (id) => `rep:admin:body:${id}`

function rememberBody(id, tpl) {
  bodyCache.set(id, tpl)
  try {
    localStorage.setItem(bodyKey(id), JSON.stringify(tpl))
  } catch {
    // приватный режим/переполнение — не критично, кэш в памяти уже обновлён
  }
}

function forgetBody(id) {
  bodyCache.delete(id)
  try {
    localStorage.removeItem(bodyKey(id))
  } catch {
    /* ignore */
  }
}

function readRemembered(id) {
  try {
    const raw = localStorage.getItem(bodyKey(id))
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return reports.value
  return reports.value.filter(
    (r) => (r.title || '').toLowerCase().includes(q) || r.id.toLowerCase().includes(q)
  )
})

const canEdit = computed(() => text.value.trim().length > 0)
const dirty = computed(() => canEdit.value && text.value !== savedText.value)
const docTitle = computed(() => {
  try {
    const t = JSON.parse(text.value)
    return typeof t?.title === 'string' ? t.title : ''
  } catch {
    return savedTitle.value
  }
})
const byteSize = computed(() => new TextEncoder().encode(text.value).length)
const symbols = computed(() => text.value.length)

function reportUrl(id) {
  return `report.html?report=${encodeURIComponent(id)}`
}

function setStatus(message, kind = 'info') {
  status.value = message
  statusKind.value = kind
}

function clearProblems() {
  errors.value = []
  warnings.value = []
}

function humanError(e) {
  switch (e?.code) {
    case 'TEMPLATE_INVALID':
      return `Шаблон не принят: ${e.message}`
    case 'REPORT_EXISTS':
      return `Отчёт уже существует: ${e.message}`
    case 'ADMIN_DISABLED':
      return 'Админка выключена на сервере: запустите сервис с REP_ADMIN=1'
    case 'REPORT_NOT_FOUND':
      return `Отчёт не найден: ${e.message}`
    case 'SNAPSHOT_NOT_FOUND':
      return 'Версия для отката не найдена (возможно, история обновилась)'
    case 'INVALID_ID':
      return `Недопустимый id: ${e.message}`
    default:
      return e?.message || 'Неизвестная ошибка'
  }
}

async function loadList() {
  listLoading.value = true
  listError.value = ''
  try {
    reports.value = await api.adminReports()
  } catch (e) {
    listError.value = humanError(e)
  } finally {
    listLoading.value = false
  }
}

function refreshCurrentRow() {
  const row = reports.value.find((r) => r.id === currentId.value)
  if (row) savedByteSize.value = row.size
}

function setDoc(value) {
  if (!view) return
  suppressUpdate = true
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
  suppressUpdate = false
  text.value = value
}

async function showTemplate(id, tpl) {
  currentId.value = id
  savedTitle.value = tpl.title || ''
  const pretty = JSON.stringify(tpl, null, 2)
  setDoc(pretty)
  savedText.value = pretty
  refreshCurrentRow()
  historyOpen.value = false
  clearProblems()
  setStatus('')
  rememberBody(id, tpl)

  // черновик (ADR-31): редактор открывает его, если он есть; публичный отчёт не меняется
  hasDraft.value = false
  draftAt.value = ''
  const row = reports.value.find((r) => r.id === id)
  if (row?.hasDraft) {
    hasDraft.value = true
    draftAt.value = row.draftAt || ''
    try {
      const draft = await api.adminDraft(id)
      const migratedDraft = migrateTemplate(draft)
      const body = migratedDraft.ok ? migratedDraft.doc : draft
      setDoc(JSON.stringify(body, null, 2)) // редактор синхронизируем через CodeMirror
      rememberBody(id, body)
    } catch {
      /* черновик мог быть опубликован другим пользователем — остаёмся на опубликованной версии */
    }
  }
}

async function loadTemplate(id, force = false) {
  if (!force && dirty.value && !confirm('Есть несохранённые изменения. Перейти без сохранения?')) {
    return
  }
  clearProblems()
  setStatus('')
  // версия формата (ADR-51): старый шаблон показываем уже мигрированным,
  // сохранится он тоже в актуальной версии
  const migrated = (value) => {
    const result = migrateTemplate(value)
    if (!result.ok) throw Object.assign(new Error(result.error), { code: 'VERSION' })
    if (result.steps.length) {
      setStatus(`Шаблон переведён в версию ${result.toVersion}: ${result.steps.join('; ')}`, 'warn')
    }
    return result.doc
  }
  try {
    let tpl = bodyCache.get(id)
    if (!tpl) {
      tpl = await api.adminTemplate(id)
      rememberBody(id, tpl)
    }
    showTemplate(id, migrated(tpl))
  } catch (e) {
    // Если сервер не отдаёт тело (устаревший in-memory снимок после создания/правки),
    // показываем последнюю версию, сохранённую этой админкой.
    const fallback = e?.code === 'REPORT_NOT_FOUND' ? readRemembered(id) : null
    if (fallback) {
      showTemplate(id, fallback)
      setStatus('Сервер не отдал шаблон — показана локально сохранённая версия', 'warn')
      return
    }
    setStatus(humanError(e), 'err')
    errors.value = [{ path: '(загрузка)', message: humanError(e) }]
  }
}

async function select(id) {
  if (id === currentId.value) return
  await loadTemplate(id)
  // Панель SQL показывает наборы прошлого шаблона, если её не обновить (ADR-135)
  if (sqlOpen.value) {
    sqlKey.value = ''
    sqlNote.value = ''
    sqlCheck.value = null // результат проверки относится к прошлому шаблону (ADR-137)
    await nextTick()
    if (sqlHost.value && (!sqlView || !document.body.contains(sqlView.dom))) {
      initSqlEditor()
    }
    refreshSqlDatasets()
  }
}

// Параметры шаблона и их запросы: администратору нужно видеть SQL справочников,
// не разыскивая его в JSON. guard — та же проверка «только SELECT», что на сервере.
const paramQueries = computed(() => {
  try {
    const tpl = JSON.parse(text.value)
    const datasets = tpl.datasets || {}
    return (tpl.params || []).map((p) => {
      const src = p?.source || {}
      return {
        name: p.name || '',
        label: p.label || '',
        type: p.type || '',
        multiple: !!p.multiple,
        dependsOn: src.dependsOn || '',
        // SQL справочника живёт в datasets и редактируется в панели «Наборы данных (SQL)»
        dataset: src.dataset || ''
      }
    })
  } catch {
    return []
  }
})

function parseDraft() {
  try {
    return { value: JSON.parse(text.value) }
  } catch (e) {
    const match = /position (\d+)/.exec(String(e.message))
    let where = ''
    if (match) {
      const pos = Number(match[1])
      const before = text.value.slice(0, pos)
      const line = before.split('\n').length
      const column = pos - before.lastIndexOf('\n')
      where = ` (строка ${line}, колонка ${column})`
    }
    errors.value = [{ path: 'JSON', message: `Невалидный JSON${where}: ${e.message}` }]
    warnings.value = []
    setStatus('JSON не разбирается — исправьте синтаксис', 'err')
    return { error: true }
  }
}

async function runValidate() {
  clearProblems()
  setStatus('Проверка…')
  const parsed = parseDraft()
  if (parsed.error) return
  const tpl = parsed.value
  if (!tpl || typeof tpl !== 'object' || Array.isArray(tpl)) {
    errors.value = [{ path: '(корень)', message: 'Шаблон должен быть JSON-объектом' }]
    setStatus('Проверка не пройдена', 'err')
    return
  }

  // 1) клиентская валидация: та же схема и правила, что у сервера
  try {
    const result = validateTemplate(tpl)
    errors.value = result.errors
    warnings.value = result.warnings
  } catch (e) {
    errors.value = [{ path: '(валидатор)', message: String(e.message || e) }]
    warnings.value = []
  }

  // 2) серверная проверка: JSON Schema + SQL/семантика на бэкенде
  const reportId = currentId.value || tpl.id || 'draft'
  try {
    const res = await api.validateReport(reportId, tpl)
    if (!res?.ok) {
      // сервер отдаёт полный список замечаний с путями — показываем их как есть
      const serverErrors = (res?.errors || []).map((e) => ({ path: `(сервер) ${e.path}`, message: e.message }))
      errors.value = [
        ...errors.value,
        ...(serverErrors.length ? serverErrors : [{ path: '(сервер)', message: res?.error || 'сервер отклонил шаблон' }])
      ]
    }
    if (res?.warnings?.length) {
      warnings.value = [
        ...warnings.value,
        ...res.warnings.map((w) => ({ path: `(сервер) ${w.path}`, message: w.message }))
      ]
    }
  } catch (e) {
    errors.value = [...errors.value, { path: '(сервер)', message: humanError(e) }]
  }

  if (errors.value.length) {
    setStatus(`Проверка не пройдена: ошибок ${errors.value.length}`, 'err')
  } else if (warnings.value.length) {
    setStatus(`Проверка пройдена, предупреждений ${warnings.value.length}`, 'warn')
  } else {
    setStatus('Проверка пройдена: ошибок нет', 'ok')
  }
}

function jumpTo(path) {
  if (!view) return
  const segments = String(path || '')
    .split('.')
    .filter((s) => s && !s.startsWith('(') && !/^\d+$/.test(s))
  const needle = segments.length ? segments[segments.length - 1] : ''
  if (!needle) return

  const doc = view.state.doc
  let targetLine = 0
  for (let i = 1; i <= doc.lines && !targetLine; i++) {
    if (doc.line(i).text.includes(`"${needle}"`)) targetLine = i
  }
  // путь может указывать на элемент массива — тогда ищем хотя бы сам сегмент
  if (!targetLine) {
    for (let i = 1; i <= doc.lines && !targetLine; i++) {
      if (doc.line(i).text.includes(needle)) targetLine = i
    }
  }
  if (!targetLine) {
    setStatus(`Не удалось найти «${needle}» в тексте`, 'info')
    return
  }
  const line = doc.line(targetLine)
  view.dispatch({ selection: { anchor: line.from, head: line.to }, scrollIntoView: true })
  view.focus()
}

// Сохранить правку как черновик: публичный отчёт не меняется до публикации.
async function saveDraftOnly() {
  if (!canEdit.value || saving.value) return
  clearProblems()
  const parsed = parseDraft()
  if (parsed.error) return
  const body = parsed.value
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    errors.value = [{ path: '(корень)', message: 'Шаблон должен быть JSON-объектом' }]
    return
  }
  body.id = currentId.value
  saving.value = true
  setStatus('Сохранение черновика…')
  try {
    const saved = await api.saveDraft(currentId.value, body)
    hasDraft.value = true
    draftAt.value = new Date().toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    await loadList()
    if (saved && saved.valid === false) {
      // черновик с ошибками хранится, но данные и публикация по нему запрещены (ADR-131)
      // сервер вернул полный список — показываем все, а не по одной (ADR-132)
      const list = Array.isArray(saved.errors)
        ? saved.errors
        : [{ path: '(шаблон)', message: String(saved.errors || 'есть ошибки') }]
      errors.value = list
      focusProblem(list[0])
      setStatus('черновик сохранён с ошибками: ' + list.length + ' — просмотр и публикация недоступны', 'err')
    } else {
      setStatus('черновик сохранён — отчёт пока не изменился')
    }
  } catch (e) {
    setStatus('не сохранено: ' + e.message, 'err')
  } finally {
    saving.value = false
  }
}

async function publishNow() {
  if (!canEdit.value || publishing.value) return
  publishing.value = true
  setStatus('Публикация…')
  try {
    await api.publishDraft(currentId.value)
    const published = await api.adminTemplate(currentId.value)
    setDoc(JSON.stringify(published, null, 2))
    savedText.value = text.value
    hasDraft.value = false
    draftAt.value = ''
    await loadList()
    rememberBody(currentId.value, published)
    setStatus('опубликовано')
  } catch (e) {
    setStatus('не опубликовано: ' + e.message, 'err')
  } finally {
    publishing.value = false
  }
}

async function discardNow() {
  if (!hasDraft.value) return
  try {
    await api.discardDraft(currentId.value)
    const published = await api.adminTemplate(currentId.value)
    setDoc(JSON.stringify(published, null, 2))
    savedText.value = text.value
    hasDraft.value = false
    draftAt.value = ''
    await loadList()
    setStatus('черновик отменён')
  } catch (e) {
    setStatus('не удалось отменить: ' + e.message, 'err')
  }
}

async function save() {
  if (!canEdit.value || saving.value) return
  clearProblems()
  const parsed = parseDraft()
  if (parsed.error) return
  const body = parsed.value
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    errors.value = [{ path: '(корень)', message: 'Шаблон должен быть JSON-объектом' }]
    return
  }

  const id = currentId.value || String(body.id || '').trim()
  if (!ID_RE.test(id)) {
    setStatus('В шаблоне не задан корректный id', 'err')
    errors.value = [{ path: 'id', message: 'id должен соответствовать ^[a-z][a-z0-9-]*$' }]
    return
  }
  body.id = id
  if (!body.title) body.title = id

  saving.value = true
  setStatus('Сохранение…')
  try {
    if (currentId.value) {
      await api.updateReport(id, body)
    } else {
      await api.createReport(id, body.title, body)
      currentId.value = id
    }
    rememberBody(id, body)
    savedTitle.value = body.title
    savedText.value = text.value
    await loadList()
    refreshCurrentRow()
    setStatus('Сохранено', 'ok')
  } catch (e) {
    const message = humanError(e)
    setStatus(message, 'err')
    errors.value = [{ path: `(сервер: ${e.code || 'ERROR'})`, message }]
  } finally {
    saving.value = false
  }
}

// id отчёта — только строчная латиница (сервер проверяет ^[a-z][a-z0-9-]*$).
// Ввод в верхнем регистре приводим к нижнему сразу, чтобы автор не получал ошибку (ADR-167).
function normalizeId() {
  const lower = (form.id || '').toLowerCase()
  if (lower !== form.id) form.id = lower
}

function openCreate() {
  form.id = ''
  form.title = ''
  form.error = ''
  form.busy = false
  modal.value = 'create'
  nextTick(() => createIdInput.value?.focus())
}

async function createReport() {
  form.error = ''
  if (!ID_RE.test(form.id)) {
    form.error = 'id задаётся латиницей: ^[a-z][a-z0-9-]*$'
    return
  }
  if (!form.title) {
    form.error = 'Укажите название отчёта'
    return
  }
  form.busy = true
  // Скелет (ADR-206): обязательные ключи, пустые params/datasets и один текстовый блок
  // с названием — автор видит, куда добавлять параметры, запросы и блоки.
  const body = skeletonTemplate(form.id, form.title)
  try {
    await api.createReport(form.id, form.title, body)
    const id = form.id
    closeModal()
    await loadList()
    showTemplate(id, body)
    setStatus('Отчёт создан', 'ok')
  } catch (e) {
    form.error = humanError(e)
  } finally {
    form.busy = false
  }
}

function openSaveAs() {
  form.id = currentId.value ? `${currentId.value}-copy` : ''
  form.title = docTitle.value ? `${docTitle.value} (копия)` : ''
  form.error = ''
  form.busy = false
  modal.value = 'saveas'
}

async function saveAs() {
  form.error = ''
  if (!ID_RE.test(form.id)) {
    form.error = 'id задаётся латиницей: ^[a-z][a-z0-9-]*$'
    return
  }
  const parsed = parseDraft()
  if (parsed.error) {
    form.error = 'Текущий текст — невалидный JSON'
    return
  }
  const body = parsed.value
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    form.error = 'Шаблон должен быть JSON-объектом'
    return
  }
  form.busy = true
  body.id = form.id
  body.title = form.title || form.id
  try {
    await api.createReport(form.id, body.title, body)
    const id = form.id
    closeModal()
    await loadList()
    showTemplate(id, body)
    setStatus('Сохранено как новый отчёт', 'ok')
  } catch (e) {
    form.error = humanError(e)
  } finally {
    form.busy = false
  }
}

async function duplicate(row) {
  if (dirty.value && !confirm('Есть несохранённые изменения. Всё равно дублировать сохранённую версию?')) {
    return
  }
  try {
    let tpl = bodyCache.get(row.id) || readRemembered(row.id)
    if (!tpl) tpl = await api.adminTemplate(row.id)
    const existing = new Set(reports.value.map((r) => r.id))
    let newId = `${row.id}-copy`
    let n = 2
    while (existing.has(newId)) newId = `${row.id}-copy-${n++}`
    tpl.id = newId
    tpl.title = `${tpl.title || row.id} (копия)`
    await api.createReport(newId, tpl.title, tpl)
    await loadList()
    showTemplate(newId, tpl)
    setStatus(`Создана копия ${newId}`, 'ok')
  } catch (e) {
    setStatus(humanError(e), 'err')
  }
}

function askDelete(row) {
  deleteTarget.value = row
  form.id = ''
  form.error = ''
  form.busy = false
  modal.value = 'delete'
}

async function confirmDelete() {
  if (!deleteTarget.value || form.id !== deleteTarget.value.id) return
  form.busy = true
  form.error = ''
  const id = deleteTarget.value.id
  try {
    await api.deleteReport(id)
    forgetBody(id)
    const wasCurrent = currentId.value === id
    closeModal()
    await loadList()
    if (wasCurrent) {
      currentId.value = ''
      savedTitle.value = ''
      setDoc('')
      savedText.value = ''
      savedByteSize.value = null
      clearProblems()
      historyOpen.value = false
    }
    setStatus(`Отчёт ${id} удалён`, 'ok')
  } catch (e) {
    form.error = humanError(e)
  } finally {
    form.busy = false
  }
}

function previewDraft() {
  if (!currentId.value) return
  const key = `rep:draft:${currentId.value}`
  try {
    localStorage.setItem(key, text.value)
  } catch (e) {
    setStatus(`Не удалось сохранить черновик в localStorage: ${e.message}`, 'err')
    return
  }
  window.open(`${reportUrl(currentId.value)}&draft=1`, '_blank', 'noopener')
  setStatus(`Черновик сохранён в localStorage (${key}) и открыт в новой вкладке`, 'ok')
}

function onOpenReport(event) {
  if (!currentId.value) {
    event.preventDefault()
    setStatus('Сначала выберите отчёт', 'info')
  }
}

async function loadHistory() {
  if (!currentId.value) return
  historyLoading.value = true
  historyError.value = ''
  try {
    history.value = await api.adminHistory(currentId.value)
  } catch (e) {
    historyError.value = humanError(e)
    history.value = []
  } finally {
    historyLoading.value = false
  }
}

async function toggleHistory() {
  historyOpen.value = !historyOpen.value
  if (historyOpen.value) await loadHistory()
}

async function rollback(snapshot) {
  if (!currentId.value) return
  const ok = confirm(
    `Откатить «${currentId.value}» к версии от ${snapshot.saved}?\nТекущая версия будет сохранена в историю.`
  )
  if (!ok) return
  try {
    await api.adminRollback(currentId.value, snapshot.id)
    // после отката локальный кэш неактуален — перечитываем с сервера
    forgetBody(currentId.value)
    await loadTemplate(currentId.value, true)
    await loadHistory()
    await loadList()
    refreshCurrentRow()
    setStatus(`Откат к версии от ${snapshot.saved} выполнен`, 'ok')
  } catch (e) {
    setStatus(humanError(e), 'err')
    historyError.value = humanError(e)
  }
}

function closeModal() {
  modal.value = ''
  form.error = ''
  form.busy = false
  deleteTarget.value = null
}

function onKeydown(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    save()
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    runValidate()
  }
  if (e.key === 'Escape' && addMenu.open) {
    closeAddMenu()
    return
  }
  if (e.key === 'Escape' && modal.value) closeModal()
}

function onBeforeUnload(e) {
  if (!dirty.value) return
  e.preventDefault()
  e.returnValue = ''
}

onMounted(() => {
  loadSources()
  view = new EditorView({
    parent: editorHost.value,
    state: EditorState.create({
      doc: '',
      extensions: [
        basicSetup,
        // Tab внутри редактора: отступ (и Shift+Tab — обратно), а не уход фокуса в браузере (ADR-133)
        keymap.of([indentWithTab]),
        json(),
        lintGutter(),
        // пустой редактор не должен сразу краснеть: линтуем только непустой текст
        linter((v) => (v.state.doc.toString().trim() ? jsonParseLinter()(v) : [])),
        // Правый клик внутри раздела шаблона — меню «добавить» (ADR-207)
        EditorView.domEventHandlers({ contextmenu: onEditorContextMenu }),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || suppressUpdate) return
          text.value = update.state.doc.toString()
          // Колонки набора зависят от SQL и параметров — после правки кэш неактуален.
          datasetColumnsCache.clear()
          if (addMenu.open) closeAddMenu()
        }),
        EditorView.theme({
          '&': { height: '100%', fontSize: '13px', backgroundColor: 'var(--rep-surface)' },
          '.cm-scroller': {
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
            lineHeight: '1.55'
          },
          '.cm-content': { padding: '10px 0' },
          '.cm-gutters': { backgroundColor: 'var(--rep-bg)', color: 'var(--rep-text-faint)', border: 'none' },
          '.cm-activeLineGutter': { backgroundColor: 'var(--rep-accent-soft)' }
        })
      ]
    })
  })
  loadList()
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('beforeunload', onBeforeUnload)
  window.addEventListener('mousedown', onWindowMouseDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('mousedown', onWindowMouseDown)
  if (view) view.destroy()
  view = null
})
</script>

<style>
html,
body,
#app {
  height: 100%;
}
body {
  margin: 0;
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  color: var(--rep-text);
  background: var(--rep-bg);
}
* {
  box-sizing: border-box;
}

/* переключатель темы — самая правая кнопка шапки (ADR-156) */
.head > .theme-toggle {
  margin-left: auto;
}

/* CodeMirror рисует собственные фоны мимо токенов: в тёмной теме выравниваем (ADR-156) */
:root[data-theme='dark'] .cm-editor,
:root[data-theme='dark'] .cm-editor .cm-scroller,
:root[data-theme='dark'] .cm-editor .cm-content {
  background: var(--rep-surface);
  color: var(--rep-text);
}
:root[data-theme='dark'] .cm-editor .cm-gutters {
  background: var(--rep-surface-alt);
  color: var(--rep-text-dim);
  border-right: 1px solid var(--rep-border);
}
:root[data-theme='dark'] .cm-editor .cm-activeLine,
:root[data-theme='dark'] .cm-editor .cm-activeLineGutter {
  background: var(--rep-surface-hover);
}
.assets-panel {
  grid-column: 1 / -1;
  border-top: 1px solid var(--rep-border);
  background: var(--rep-surface);
  padding: 10px 14px 14px;
  max-height: 280px;
  overflow: auto;
}
.assets-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.assets-head h3 {
  margin: 0;
  font-size: 13px;
}
.assets-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.asset-item {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}
.asset-thumb {
  height: 32px;
  width: auto;
  max-width: 96px;
  object-fit: contain;
  border: 1px solid var(--rep-border);
  border-radius: 4px;
  background: #fff;
}
.asset-name {
  min-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.asset-src {
  color: var(--rep-text-muted);
  font-size: 11px;
}
</style>

<style scoped>
.subs-link {
  display: inline-block;
  margin: 0 0 10px;
  padding: 0;
  /* кнопка-ссылка: без этого браузер рисует светлую плашку, которая ломает тёмную тему */
  background: none;
  border: 0;
  font: inherit;
  color: var(--rep-focus);
  text-align: left;
  text-decoration: none;
  font-size: 13px;
  cursor: pointer;
}
.subs-link:hover {
  text-decoration: underline;
}
/* Параметры и SQL справочников: видимая часть админки, а не 「найди в JSON」 */
.params {
  margin: 0 0 10px;
  padding: 10px 12px;
  background: var(--rep-surface);
  border: 1px solid var(--rep-border);
  border-radius: 8px;
  max-height: none;
  display: grid;
  gap: 8px;
}
.params h3 {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--rep-text);
}
.param {
  padding: 6px 8px;
  border: 1px solid var(--rep-code-bg);
  border-radius: 6px;
  background: var(--rep-accent-soft);
}
.param-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}
.pname {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  background: var(--rep-bg);
  border-radius: 4px;
  padding: 1px 6px;
  color: var(--rep-accent);
}
.ptitle {
  color: var(--rep-text-muted);
}
.tag {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--rep-code-bg);
  color: var(--rep-text-muted);
}
.tag.kind {
  background: var(--rep-ok-bg);
  color: var(--rep-ok);
}
.tag.ok {
  background: var(--rep-surface);
  color: var(--rep-ok);
}
.tag.bad {
  background: var(--rep-danger-bg);
  color: var(--rep-danger-strong);
}
.psql {
  margin: 6px 0 0;
  padding: 6px 8px;
  background: var(--rep-bg);
  border: 1px solid var(--rep-accent-soft);
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--rep-accent);
}
.small {
  font-size: 11.5px;
}
.shell {
  display: flex;
  height: 100%;
  min-height: 100%;
}

/* ---------- левая колонка ---------- */
.sidebar {
  width: 360px;
  flex: 0 0 360px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px 16px;
  background: var(--rep-surface);
  border-right: 1px solid var(--rep-accent-soft);
  overflow: auto;
}
.brand {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}
h1 {
  margin: 0;
  font-size: 17px;
  letter-spacing: -0.01em;
}
.brand-sub {
  margin: 3px 0 0;
  font-size: 11px;
  color: var(--rep-text-dim);
}
.search {
  font: inherit;
  font-size: 13px;
  padding: 7px 10px;
  border: 1px solid var(--rep-border-strong);
  border-radius: 8px;
  background: var(--rep-accent-soft);
  width: 100%;
}
.search:focus,
.dialog input:focus {
  outline: 2px solid var(--rep-focus);
  outline-offset: 0;
  border-color: var(--rep-focus);
}
.reports {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}
.report {
  border: 1px solid var(--rep-accent-soft);
  border-radius: 9px;
  background: var(--rep-surface);
  padding: 8px 10px;
  display: grid;
  gap: 4px;
}
.report.active {
  border-color: var(--rep-focus);
  background: var(--rep-accent-soft);
  box-shadow: 0 0 0 1px var(--rep-accent-soft) inset;
}
.report-main {
  all: unset;
  cursor: pointer;
  display: grid;
  gap: 3px;
}
.report-title {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.3;
}
.report-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  font-size: 11px;
  color: var(--rep-text-dim);
  align-items: baseline;
}
.report-meta code,
.head-meta code,
.problem code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.report-meta code {
  background: var(--rep-accent-soft);
  border-radius: 4px;
  padding: 0 4px;
  color: var(--rep-accent);
}
.report-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11.5px;
}
.report-actions button,
.report-actions a {
  all: unset;
  cursor: pointer;
  color: var(--rep-accent);
  padding: 1px 0;
}
.report-actions button:hover,
.report-actions a:hover {
  text-decoration: underline;
}
.report-actions .danger-text {
  color: var(--rep-danger);
}
.side-foot {
  margin-top: auto;
  padding-top: 10px;
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
}
.side-foot a {
  color: var(--rep-text-dim);
}

/* ---------- правая колонка ---------- */
.main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 20px 20px;
  height: 100%;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
  flex-wrap: wrap;
}
.head-title h2 {
  margin: 0 0 3px;
  font-size: 18px;
  letter-spacing: -0.01em;
}
.head-meta {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--rep-text-muted);
}
.head-meta code {
  background: var(--rep-bg);
  padding: 1px 6px;
  border-radius: 4px;
  color: var(--rep-text-muted);
}
.draft-chip {
  font-size: 11px;
  color: var(--rep-warn);
  background: var(--rep-warn-bg);
  border: 1px solid var(--rep-warn-bg);
  border-radius: 999px;
  padding: 1px 8px;
}
.dirty {
  color: var(--rep-warn);
}
.saved {
  color: var(--rep-ok);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}
.btn {
  all: unset;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  font-size: 12.5px;
  line-height: 1.2;
  padding: 7px 11px;
  border: 1px solid var(--rep-border-strong);
  border-radius: 7px;
  background: var(--rep-surface);
  color: var(--rep-accent);
  white-space: nowrap;
}
.btn:hover {
  background: var(--rep-accent-soft);
  border-color: var(--rep-focus);
}
.btn.primary {
  background: var(--rep-accent);
  border-color: var(--rep-accent);
  color: var(--rep-surface);
}
.btn.primary:hover {
  background: var(--rep-accent);
}
.btn.danger {
  background: var(--rep-danger);
  border-color: var(--rep-danger);
  color: var(--rep-surface);
}
.btn.danger:hover {
  background: var(--rep-danger);
}
.btn.small {
  padding: 4px 8px;
  font-size: 11.5px;
}
.btn[disabled],
.btn.disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}
.btn.link {
  text-decoration: none;
}

.statusbar {
  display: flex;
  gap: 12px;
  align-items: center;
  font-size: 11.5px;
  color: var(--rep-text-muted);
  min-height: 17px;
}
.spacer {
  flex: 1;
}
.dim {
  color: var(--rep-text-faint);
}
.status.ok {
  color: var(--rep-ok);
}
.status.err {
  color: var(--rep-danger);
}
.status.warn {
  color: var(--rep-warn);
}

.sql-resizer {
  flex: 0 0 auto;
  /* gap родителя (10px) сверху и снизу съедал место у редакторов: перекрываем его,
     оставляя только 12px полосы для захвата мышью */
  height: 12px;
  /* снизу gap даёт на 8px больше, чем сверху: перекрываем и его */
  margin: -10px 0 -18px;
  cursor: row-resize;
  border-top: 1px solid transparent;
  position: relative;
}
.sql-resizer::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 5px;
  width: 22px;
  height: 2px;
  margin-left: -11px;
  border-radius: 2px;
  background: var(--rep-border);
}
.sql-resizer:hover::after,
body.resizing-vertical .sql-resizer::after {
  background: var(--rep-focus);
}
body.resizing-vertical {
  user-select: none;
  cursor: row-resize;
}
.sql-panel {
  flex: 0 0 auto;
  min-height: 140px;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: 210px 6px 1fr;
  gap: 8px;
  height: 260px;
  margin-top: 8px;
  border-top: 1px solid var(--rep-border);
  padding-top: 8px;
}
.sql-list {
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sql-col-resizer {
  cursor: col-resize;
  position: relative;
}
.sql-col-resizer::after {
  content: '';
  position: absolute;
  left: 2px;
  top: 50%;
  width: 2px;
  height: 22px;
  margin-top: -11px;
  border-radius: 2px;
  background: var(--rep-border);
}
.sql-col-resizer:hover::after,
body.resizing-horizontal .sql-col-resizer::after {
  background: var(--rep-focus);
}
body.resizing-horizontal {
  user-select: none;
  cursor: col-resize;
}
.sql-item {
  text-align: left;
  border: 1px solid var(--rep-border);
  background: var(--rep-surface);
  border-radius: 6px;
  padding: 4px 8px;
  cursor: pointer;
  font: inherit;
}
.sql-item.active {
  border-color: var(--rep-focus);
  background: var(--rep-accent-soft);
}
.sql-side {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.sql-editor {
  flex: 1;
  min-height: 0;
  border: 1px solid var(--rep-border);
  border-radius: 6px;
  overflow: auto;
}
.sql-params {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin-top: 6px;
  font-size: 12px;
}
.sql-param {
  display: flex;
  align-items: center;
  gap: 4px;
}
.sql-param input {
  width: 120px;
  padding: 2px 6px;
  border: 1px solid var(--rep-border);
  border-radius: 5px;
  font: inherit;
}
.sql-check {
  margin-top: 6px;
  max-height: 180px;
  overflow: auto;
}
.sql-check-table {
  border-collapse: collapse;
  font-size: 12px;
}
.sql-check-table th,
.sql-check-table td {
  border: 1px solid var(--rep-border);
  padding: 2px 6px;
  text-align: left;
  white-space: nowrap;
}
.sql-check-table th {
  background: var(--rep-accent-soft);
  position: sticky;
  top: 0;
}
.sql-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.deleted-box {
  margin: 6px 0;
  padding: 6px;
  border: 1px dashed var(--rep-border);
  border-radius: 6px;
  font-size: 12px;
}
.deleted-item {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 3px;
}
.deleted-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.deleted-item code {
  font-weight: 600;
}
.sources-failed {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  font-size: 12px;
}
.sources-failed li {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 2px;
}
.src-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--rep-danger);
}
.src-reset {
  border: 1px solid var(--rep-border);
  background: var(--rep-surface);
  border-radius: 5px;
  font-size: 11px;
  padding: 1px 6px;
  cursor: pointer;
}
.param-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  text-align: left;
  border: 1px solid var(--rep-border);
  background: var(--rep-surface);
  border-radius: 6px;
  padding: 4px 8px;
  margin-bottom: 4px;
  cursor: pointer;
  font: inherit;
}
.param-row:hover {
  border-color: var(--rep-focus);
  background: var(--rep-accent-soft);
}
.param-row .pname {
  font-weight: 600;
}
.problems {
  flex: 0 0 auto;
  background: var(--rep-surface);
  border: 1px solid var(--rep-accent-soft);
  border-radius: 9px;
  padding: 8px 12px;
  max-height: 190px;
  overflow: auto;
  display: grid;
  gap: 6px;
}
.problem-group h3 {
  margin: 0 0 4px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--rep-text-dim);
}
.problem-group ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 2px;
}
.problem {
  all: unset;
  cursor: pointer;
  display: flex;
  gap: 8px;
  align-items: baseline;
  font-size: 12px;
  padding: 3px 4px;
  border-radius: 5px;
  width: 100%;
}
.problem:hover {
  background: var(--rep-accent-soft);
}
.problem code {
  font-size: 11px;
  color: var(--rep-text-muted);
  background: var(--rep-accent-soft);
  border-radius: 4px;
  padding: 0 5px;
  white-space: nowrap;
}
.problem.err span {
  color: var(--rep-danger-strong);
}
.problem.warn span {
  color: var(--rep-warn);
}

.editor {
  flex: 1 1 auto;
  min-height: 320px;
  background: var(--rep-surface);
  border: 1px solid var(--rep-accent-soft);
  border-radius: 10px;
  overflow: hidden;
}
.editor.empty {
  background: var(--rep-accent-soft);
}
.banner {
  margin: 0;
  font-size: 12.5px;
  padding: 8px 10px;
  border-radius: 7px;
}
.banner.err {
  background: var(--rep-danger-bg);
  border: 1px solid var(--rep-danger-bg);
  color: var(--rep-danger-strong);
}
.muted {
  margin: 0;
  color: var(--rep-text-dim);
  font-size: 12.5px;
}
.small {
  font-size: 11.5px;
  line-height: 1.4;
}

/* ---------- история ---------- */
.history {
  flex: 0 0 auto;
  background: var(--rep-surface);
  border: 1px solid var(--rep-accent-soft);
  border-radius: 10px;
  padding: 10px 14px;
  max-height: 220px;
  overflow: auto;
}
.history-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}
.history-head h3 {
  margin: 0;
  font-size: 13px;
}
.snapshots {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 2px;
}
.snapshots li {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  padding: 4px 2px;
  border-bottom: 1px solid var(--rep-accent-soft);
}
.snapshots li:last-child {
  border-bottom: none;
}
.snap-time {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--rep-text-muted);
  font-size: 11.5px;
}
.snap-title {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--rep-text-muted);
}

/* ---------- диалоги ---------- */
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(24, 32, 44, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  z-index: 50;
}
.dialog {
  width: 420px;
  max-width: 100%;
  background: var(--rep-surface);
  border-radius: 12px;
  box-shadow: 0 18px 50px rgba(22, 34, 51, 0.22);
  padding: 18px;
  display: grid;
  gap: 10px;
}
.dialog h3 {
  margin: 0;
  font-size: 16px;
}
.dialog label {
  display: grid;
  gap: 4px;
  font-size: 11.5px;
  color: var(--rep-text-muted);
}
.dialog input {
  font: inherit;
  font-size: 13px;
  padding: 7px 9px;
  border: 1px solid var(--rep-border-strong);
  border-radius: 7px;
}
.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

/* контекстное меню добавления (ADR-207) */
.cm-add-menu {
  position: fixed;
  z-index: 60;
  min-width: 250px;
  max-width: 320px;
  padding: 4px;
  background: var(--rep-surface);
  border: 1px solid var(--rep-border-strong);
  border-radius: 8px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.18);
}
.cm-add-head {
  padding: 6px 10px 4px;
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--rep-text-dim);
}
.cm-add-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--rep-text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.cm-add-item:hover:not(:disabled) {
  background: var(--rep-accent-soft);
}
.cm-add-item:disabled {
  color: var(--rep-text-faint);
  cursor: default;
}
.cm-add-why {
  font-size: 11px;
  color: var(--rep-text-faint);
}

@media (max-width: 1100px) {
  .shell {
    display: block;
    height: auto;
  }
  .sidebar {
    width: 100%;
    flex: none;
    border-right: none;
    border-bottom: 1px solid var(--rep-accent-soft);
    max-height: 46vh;
  }
  .main {
    height: auto;
    min-height: 70vh;
  }
  .editor {
    height: 60vh;
    flex: none;
  }
}
</style>
