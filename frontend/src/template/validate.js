// Валидация шаблона отчёта: структура (JSON Schema) + семантические правила.
// Блоки проверяются по своей ветке (text/table/chart), поэтому одна ошибка = одно сообщение,
// а не лавина от oneOf на все варианты сразу.
import Ajv2020 from 'ajv/dist/2020.js'
import schema from './schema.js'
import { analyzeExpression } from '../engine/expr.js'
import { looksLikeDateExpr, parseDateExpr, parseParamCalc } from './dates.js'

// Шаблон даты (ADR-88): только известные токены и разделители, и только для формата даты.
const DATE_PATTERN_RE = /YYYY|YY|MM|M|DD|D|HH|H|mm|ss/g
function checkDatePattern(fmt, path, errors) {
  if (!fmt || typeof fmt !== 'object') return
  if (fmt.utcToLocal === true && fmt.style !== 'date' && !fmt.pattern) {
    errors.push({ path: `${path}.utcToLocal`, message: 'utcToLocal допустим только для формата даты/времени' })
  }
  if (fmt.pattern === undefined) return
  if (typeof fmt.pattern !== 'string' || fmt.pattern === '') {
    errors.push({ path: `${path}.pattern`, message: 'pattern: непустая строка с токенами даты' })
    return
  }
  if (fmt.style !== undefined && fmt.style !== 'date') {
    errors.push({ path: `${path}.pattern`, message: 'pattern допустим только для формата даты (style: "date")' })
  }
  const rest = fmt.pattern.replace(DATE_PATTERN_RE, '')
  // как на сервере: после токенов допустимы только цифры и разделители
  if (/[^\d\s.,:/;\-T]/.test(rest)) {
    errors.push({
      path: `${path}.pattern`,
      message: 'pattern: недопустимые буквы; допустимы YYYY, YY, MM, M, DD, D, HH, H, mm, ss'
    })
  }
}


const ajv = new Ajv2020({ allErrors: true, strict: false })

// Корневая проверка без содержимого блоков: их валидируем отдельно по типу.
const rootSchema = {
  $schema: schema.$schema,
  $id: 'https://rep.local/template.root.json',
  $defs: schema.$defs,
  type: 'object',
  additionalProperties: false,
  required: schema.required,
  properties: {
    ...schema.properties,
    blocks: { type: 'array', minItems: 1 }
  }
}

const validateRoot = ajv.compile(rootSchema)
const branchValidator = {
  text: ajv.compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/textBlock' }),
  table: ajv.compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/tableBlock' }),
  chart: ajv.compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/chartBlock' }),
  kpi: ajv.compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/kpiBlock' }),
  legend: ajv.compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/legendBlock' }),
  image: ajv.compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/imageBlock' })
}

const translate = {
  'must be equal to constant': 'ожидалось значение',
  'must match pattern': 'не соответствует шаблону',
  'must have required property': 'отсутствует обязательное поле',
  'must NOT have additional properties': 'недопустимое поле',
  'must be string': 'ожидалась строка',
  'must be integer': 'ожидалось целое число',
  'must be boolean': 'ожидалось true/false',
  'must be array': 'ожидался массив',
  'must be object': 'ожидался объект',
  'must be equal to one of the allowed values': 'недопустимое значение',
  'must NOT have fewer than 1 items': 'пустой массив недопустим',
  'must NOT have fewer than 1 characters': 'пустое значение недопустимо',
  'must be number': 'ожидалось число'
}

function humanMessage(err) {
  let text = err.message || ''
  for (const [en, ru] of Object.entries(translate)) {
    if (text.includes(en)) text = text.replace(en, ru)
  }
  const p = err.params || {}
  if (p.additionalProperty) text += `: «${p.additionalProperty}»`
  if (p.missingProperty) text += `: «${p.missingProperty}»`
  if (p.allowedValues) text += `: ${p.allowedValues.join(', ')}`
  if (err.keyword === 'const' && p.allowedValue !== undefined) text += `: ${p.allowedValue}`
  return text
}

function localPath(err, prefix) {
  const parts = (err.instancePath || '').split('/').filter(Boolean)
  const p = err.params || {}
  if (err.keyword === 'required' && p.missingProperty) parts.push(p.missingProperty)
  if (err.keyword === 'additionalProperties' && p.additionalProperty) parts.push(p.additionalProperty)
  const local = parts.length ? parts.join('.') : '(корень)'
  return prefix ? `${prefix}.${local}` : local
}

/**
 * Проверяет шаблон.
 * @returns {{errors: Array<{path: string, message: string}>, warnings: Array<{path: string, message: string}>}}
 */
// Условное форматирование (ADR-25): правила адресуются колонками таблицы, операторы закрытые.
function checkRules(rules, base, knownFields, errors, warnings) {
  if (!Array.isArray(rules)) return

  if (rules.length > 20) {
    warnings.push({ path: base, message: `правил ${rules.length}: шаблон сложно поддерживать` })
  }

  const walkWhen = (when, path) => {
    if (!when || typeof when !== 'object') return
    for (const group of ['all', 'any']) {
      if (Array.isArray(when[group])) {
        when[group].forEach((leaf, i) => walkWhen(leaf, `${path}.${group}.${i}`))
      }
    }
    if (!when.column) return
    if (knownFields.size && !knownFields.has(when.column)) {
      errors.push({ path: `${path}.column`, message: `правило ссылается на «${when.column}», которого нет в колонках таблицы` })
    }
    if (when.op === 'between' && !(Array.isArray(when.value) && when.value.length === 2)) {
      errors.push({ path: `${path}.value`, message: 'для between нужен массив из двух значений' })
    }
    if (when.op !== 'empty' && when.op !== 'notEmpty' && when.value === undefined) {
      errors.push({ path: `${path}.value`, message: `для оператора ${when.op} нужно значение` })
    }
  }

  rules.forEach((rule, i) => {
    const path = `${base}.${i}`
    walkWhen(rule.when, `${path}.when`)
    if (rule.target && knownFields.size && !knownFields.has(rule.target)) {
      errors.push({ path: `${path}.target`, message: `target «${rule.target}» отсутствует в колонках таблицы` })
    }
    const zones = rule.zones || ['detail', 'subtotal']
    if (!zones.length) errors.push({ path: `${path}.zones`, message: 'zones не может быть пустым' })
    if (rule.apply?.colors?.text && rule.apply.colors.background &&
        String(rule.apply.colors.text).toLowerCase() === String(rule.apply.colors.background).toLowerCase()) {
      warnings.push({ path: `${path}.apply.colors`, message: 'цвет текста правила совпадает с фоном' })
    }
  })
}

// Семантика стилей (ADR-23): схема проверяет форматы, здесь — то, что формой не выразить.
function checkStyles(styles, path, knownFields, errors, warnings, palette = {}) {
  if (!styles) return

  // цвет — hex/transparent или имя из styles.palette; слова вне палитры ловим здесь
  const checkColor = (value, p) => {
    if (typeof value !== 'string') return
    const isHex = /^#[0-9a-fA-F]{3}$|^#[0-9a-fA-F]{6}$/.test(value) || value === 'transparent'
    if (isHex) return
    if (!Object.prototype.hasOwnProperty.call(palette, value)) {
      errors.push({ path: p, message: `цвет «${value}» не hex и не объявлен в styles.palette` })
    }
  }
  for (const zone of ['header', 'body', 'subtotal', 'grandtotal']) {
    for (const key of ['text', 'background', 'border']) {
      const value = styles[zone]?.colors?.[key]
      if (value) checkColor(value, `${path}.${zone}.colors.${key}`)
    }
  }
  for (const key of ['text', 'background', 'border']) {
    if (styles.colors?.[key]) checkColor(styles.colors[key], `${path}.colors.${key}`)
  }
  for (const [field, style] of Object.entries(styles.columns || {})) {
    for (const key of ['text', 'background']) {
      if (style?.colors?.[key]) checkColor(style.colors[key], `${path}.columns.${field}.colors.${key}`)
    }
  }
  const zones = ['header', 'body', 'subtotal', 'grandtotal']
  for (const zone of zones) {
    const z = styles[zone]
    if (!z?.colors?.text || !z?.colors?.background) continue
    if (z.colors.text.toLowerCase() === z.colors.background.toLowerCase()) {
      warnings.push({ path: `${path}.${zone}.colors`, message: 'цвет текста совпадает с фоном — текст не виден' })
    }
  }
  const size = styles.font?.size
  const rowHeight = styles.layout?.rowHeight
  if (size && rowHeight && rowHeight < size * 1.2) {
    warnings.push({
      path: `${path}.layout.rowHeight`,
      message: `высота строки ${rowHeight}px мала для шрифта ${size}px (нужно ≥ ${Math.ceil(size * 1.2)}px)`
    })
  }
  for (const [field, style] of Object.entries(styles.columns || {})) {
    const fmt = style.format
    if (fmt && typeof fmt === 'object') {
      if (fmt.style === 'date' && fmt.decimals !== undefined) {
        warnings.push({ path: `${path}.columns.${field}.format`, message: 'decimals не влияет на формат даты' })
      }
      if (fmt.style === 'integer' && fmt.decimals !== undefined && fmt.decimals > 0) {
        warnings.push({ path: `${path}.columns.${field}.format`, message: 'decimals не влияет на целочисленный формат' })
      }
      checkDatePattern(fmt, `${path}.columns.${field}.format`, errors)
    }
  }

  const columns = styles.columns || {}
  for (const [field, style] of Object.entries(columns)) {
    if (knownFields && knownFields.size && !knownFields.has(field)) {
      errors.push({ path: `${path}.columns.${field}`, message: `стиль задан для поля «${field}», которого нет в колонках таблицы` })
    }
    if (style.minWidth && style.maxWidth && style.minWidth > style.maxWidth) {
      errors.push({ path: `${path}.columns.${field}`, message: 'minWidth больше maxWidth' })
    }
  }
  if (Object.keys(columns).length > 15) {
    warnings.push({ path: `${path}.columns`, message: `переопределений колонок ${Object.keys(columns).length}: шаблон сложно поддерживать, подумайте о пресете` })
  }
}

// Высота блока (ADR-85): пиксели числом или процент от высоты окна строкой.
// У многоуровневого sankey узлов десятки — на 320 px подписи не читаются, но это
// забота шаблона, а не отдельного правила: ограничения общие для таблицы и диаграммы.
function checkBlockHeight(block, base, errors) {
  const height = block.height
  if (height === undefined) return
  if (typeof height === 'number') {
    if (!Number.isInteger(height) || height < 160 || height > 2000) {
      errors.push({ path: `${base}.height`, message: 'height: пиксели — целое 160…2000 или процент от окна («60%»)' })
    }
    return
  }
  if (typeof height === 'string') {
    const m = /^(\d{1,3})%$/.exec(height)
    if (!m) {
      errors.push({ path: `${base}.height`, message: 'height: пиксели — целое 160…2000 или процент от окна («60%»)' })
      return
    }
    const pct = Number(m[1])
    if (pct < 10 || pct > 100) {
      errors.push({ path: `${base}.height`, message: 'height: процент от высоты окна — от 10 до 100 («60%»)' })
    }
    return
  }
  errors.push({ path: `${base}.height`, message: 'height: пиксели — целое 160…2000 или процент от окна («60%»)' })
}

// Есть ли в шаблоне REST-источник (сам или в одной из сторон join) — ADR-104.
function usesRest(template) {
  const datasets = template.datasets || {}
  for (const ds of Object.values(datasets)) {
    if (ds?.rest) return true
    if (ds?.join) {
      const left = ds.join.left?.dataset
      const right = ds.join.right?.dataset
      if (datasets[left]?.rest || datasets[right]?.rest) return true
    }
  }
  return false
}

// Достижим ли набор target по ссылкам join из набора from (защита от циклов, ADR-108).
function reaches(from, target, datasets) {
  const seen = new Set()
  const stack = [from]
  while (stack.length) {
    const current = stack.pop()
    if (!current || seen.has(current)) continue
    seen.add(current)
    const ds = datasets?.[current]
    if (!ds?.join) continue
    for (const side of [ds.join.left, ds.join.right]) {
      const name = side?.dataset || side
      if (!name) continue
      if (name === target) return true
      stack.push(name)
    }
  }
  return false
}

// Глубина цепочки объединений ограничена: длинная цепь не даёт ни выигрыша,
// ни предсказуемого времени выполнения (ADR-111).
export const MAX_JOIN_DEPTH = 8

export function validateTemplate(template) {
  const errors = []
  const warnings = []

  if (!validateRoot(template)) {
    for (const err of validateRoot.errors || []) {
      errors.push({ path: localPath(err), message: humanMessage(err) })
    }
    // Структура корня сломана — дальше проверять нечего, кроме блоков, если массив есть.
    if (!Array.isArray(template?.blocks)) return { errors, warnings }
  }

  // версия формата (ADR-51): старую поднимет сервер, новую он не поймёт
  if (Number.isInteger(template.version) && template.version < 2) {
    warnings.push({ path: 'version', message: `шаблон версии ${template.version}: при сохранении будет переведён в версию 2` })
  }

  // Публичный отчёт (ADR-103) важнее ролей: роли в нём не нужны
  if (template.public === true && Array.isArray(template.accessRoles) && template.accessRoles.length) {
    warnings.push({
      path: 'accessRoles',
      message: 'отчёт публичный (public: true): роли доступа не нужны и игнорируются'
    })
  }

  // Роли доступа к отчёту (ADR-102): ключи в нижнем регистре, без повторов
  if (Array.isArray(template.accessRoles)) {
    const seen = new Set()
    template.accessRoles.forEach((key, i) => {
      if (seen.has(key)) {
        errors.push({ path: `accessRoles.${i}`, message: `роль «${key}» указана дважды` })
      }
      seen.add(key)
    })
  }

  const params = template.params || []
  const datasetNames = Object.keys(template.datasets || {})
  const datasetKeys = new Set(datasetNames)

  // Источники данных (ADR-76): блок connections описывает, куда идти за данными —
  // адрес, базу, пользователя, схему, режим SSL и имя переменной окружения с паролем.
  // Пароль в шаблоне не хранится (решение PO), поэтому поле password — ошибка.
  // Наборы и справочники ссылаются на источник по ключу; `default` — сервер из
  // окружения, его можно не объявлять.
  const connections = template.connections && typeof template.connections === 'object' ? template.connections : {}
  const connKeys = new Set(Object.keys(connections))
  const connKnown = (key) => !key || key === 'default' || connKeys.has(key)
  const idPattern = /^[a-z0-9][a-z0-9_-]*$/
  const envPattern = /^[A-Za-z_][A-Za-z0-9_]*$/
  const sslModes = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']
  // Значение поля источника может быть целиком подстановкой ${ИМЯ} (ADR-77):
  // адрес и база берутся из окружения, а в шаблоне остаётся видно, откуда они.
  const envRefPattern = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/
  const isRef = (value) => typeof value === 'string' && envRefPattern.test(value)
  const refValid = (value) => value === undefined || !String(value).includes('${') || isRef(String(value))

  for (const [key, conn] of Object.entries(connections)) {
    const base = `connections.${key}`
    if (!idPattern.test(key)) {
      errors.push({ path: base, message: 'ключ источника должен соответствовать ^[a-z0-9][a-z0-9_-]*$' })
    }
    if (!conn || typeof conn !== 'object' || Array.isArray(conn)) {
      errors.push({ path: base, message: 'источник должен быть объектом' })
      continue
    }
    if (Object.prototype.hasOwnProperty.call(conn, 'password')) {
      errors.push({
        path: `${base}.password`,
        message: 'пароль в шаблоне не хранится: укажите passwordEnv с именем переменной окружения'
      })
    }
    const kind = conn.kind || 'postgres'
    if (!['postgres', 'rest'].includes(kind)) {
      errors.push({ path: `${base}.kind`, message: `неизвестный kind «${kind}»: поддержаны postgres и rest` })
      continue
    }
    if (kind === 'postgres') {
      if (!conn.host) errors.push({ path: `${base}.host`, message: 'для postgres нужен host' })
      if (!conn.database) errors.push({ path: `${base}.database`, message: 'для postgres нужна database' })
      if (!conn.user) errors.push({ path: `${base}.user`, message: 'для postgres нужен user' })
      if (!conn.passwordEnv) {
        errors.push({
          path: `${base}.passwordEnv`,
          message: 'для postgres нужен passwordEnv — имя переменной окружения с паролем'
        })
      } else if (!envPattern.test(conn.passwordEnv)) {
        errors.push({ path: `${base}.passwordEnv`, message: 'passwordEnv должен быть именем переменной окружения' })
      }
      if (conn.schema && !envPattern.test(conn.schema) && !isRef(conn.schema)) {
        errors.push({ path: `${base}.schema`, message: 'schema должен быть идентификатором или ${ИМЯ_ПЕРЕМЕННОЙ}' })
      }
      const ssl = conn.sslmode || conn.sslMode
      if (ssl && !sslModes.includes(ssl)) {
        errors.push({
          path: `${base}.sslmode`,
          message: 'sslmode: disable, allow, prefer, require, verify-ca или verify-full'
        })
      }
      if (conn.connectTimeout !== undefined &&
          !(Number.isInteger(conn.connectTimeout) && conn.connectTimeout >= 1 && conn.connectTimeout <= 120)) {
        errors.push({ path: `${base}.connectTimeout`, message: 'connectTimeout — целое 1…120 секунд' })
      }
      for (const field of ['host', 'port', 'database', 'user', 'schema']) {
        if (!refValid(conn[field])) {
          errors.push({
            path: `${base}.${field}`,
            message: 'подстановка окружения задаётся целиком: ${ИМЯ_ПЕРЕМЕННОЙ}'
          })
        }
      }
      if (conn.statementTimeoutMs !== undefined &&
          !(Number.isInteger(conn.statementTimeoutMs) &&
            conn.statementTimeoutMs >= 0 && conn.statementTimeoutMs <= 600000)) {
        errors.push({
          path: `${base}.statementTimeoutMs`,
          message: 'statementTimeoutMs — целое 0…600000 (0 — без ограничения)'
        })
      }
    } else {
      // rest зарезервирован: структура проверяется, исполнение появится позже
      if (!conn.baseUrl) errors.push({ path: `${base}.baseUrl`, message: 'для rest нужен baseUrl' })
    }
  }
  if (connections.default && (connections.default.kind || 'postgres') !== 'postgres') {
    errors.push({ path: 'connections.default', message: 'источник default должен быть postgres' })
  }

  // Способы получения значений параметров (ADR-22): дата/время, статический набор, справочник из БД.
  const paramsByName = new Map(params.map((p) => [p.name, p]))

  // Текстовый блок может брать строку из набора данных (ADR-101): набор обязан быть объявлен,
  // а подстановки {{data.<колонка>}} без dataKey не на что опереть.
  ;(template.blocks || []).forEach((b, index) => {
    if (b?.type !== 'text') return
    if (b.dataKey && !datasetKeys.has(b.dataKey)) {
      errors.push({
        path: `blocks.${index}.dataKey`,
        message: `набор «${b.dataKey}» не объявлен в datasets`
      })
      return
    }
    if (!b.dataKey && /\{\{[^}]*\bdata\./.test(String(b.text || ''))) {
      errors.push({
        path: `blocks.${index}.text`,
        message: 'подстановка {{data.<колонка>}} требует dataKey — набор, откуда брать строку'
      })
    }
  })

  params.forEach((p, index) => {
    const path = `params.${index}`
    const src = p.source
    const kind = src?.kind

    // Арифметика дат в default (ADR-92): выражения допустимы у date и datetime,
    // опечатка в шаблоне — ошибка, а не пустое значение.
    if ((p.type === 'date' || p.type === 'datetime') && p.default !== undefined && looksLikeDateExpr(p.default)) {
      const parsed = parseDateExpr(p.default)
      if (!parsed.ok) {
        errors.push({ path: `${path}.default`, message: `default: ${parsed.error}` })
      }
    }

    // Расчет параметра перед запросом (ADR-236): только date/datetime и синтаксис value+смещения.
    if (p.calc !== undefined) {
      if (typeof p.calc !== 'string' || !p.calc.trim()) {
        errors.push({ path: `${path}.calc`, message: 'calc не может быть пустым' })
      } else if (p.type !== 'date' && p.type !== 'datetime') {
        errors.push({ path: `${path}.calc`, message: 'calc допустим только для параметра date/datetime' })
      } else {
        const parsed = parseParamCalc(p.calc)
        if (!parsed.ok) errors.push({ path: `${path}.calc`, message: `calc: ${parsed.error}` })
      }
    }

    // Пустой элемент списка задаётся шаблоном явно (ADR-84): интерфейс больше не
    // подставляет «—» сам. Значения value/label проверяет схема, здесь — область действия.
    // Проверяем до раннего выхода: она не зависит от source.
    if (p.emptyOption !== undefined) {
      if (kind !== 'lookup') {
        errors.push({ path: `${path}.emptyOption`, message: 'emptyOption допустим только у справочника (source.kind=lookup)' })
      }
      if (p.multiple) {
        errors.push({ path: `${path}.emptyOption`, message: 'emptyOption не сочетается с multiple: пустой элемент — для одиночного выбора' })
      }
    }

    if (!src) {
      // старый стиль: select обязан иметь options, иначе пользователю нечего выбрать
      if (p.type === 'select' && !(p.options && p.options.length)) {
        errors.push({ path, message: 'для select нужен source.options или source.kind=lookup' })
      }
      return
    }

    if (kind === 'lookup') {
      // Справочник — это набор данных (ADR-78): SQL и соединение живут в datasets,
      // параметр ссылается на набор. Старый source.sql отклоняется с подсказкой.
      if (src.sql) {
        errors.push({
          path: `${path}.source.sql`,
          message: 'SQL справочника задаётся набором datasets.<ключ>: source.sql больше не поддерживается'
        })
      }
      if (!src.dataset) {
        errors.push({ path: `${path}.source`, message: 'для source.kind=lookup обязателен dataset — набор из datasets' })
      } else if (!datasetKeys.has(src.dataset)) {
        errors.push({ path: `${path}.source.dataset`, message: `набор «${src.dataset}» не объявлен в datasets` })
      }
      if (src.queryId) {
        errors.push({ path: `${path}.source`, message: 'queryId больше не поддерживается' })
      }
      if (src.options) errors.push({ path: `${path}.source`, message: 'lookup и options взаимоисключающие' })
      if (src.connection) {
        errors.push({ path: `${path}.source.connection`, message: 'соединение задаётся в datasets.<ключ>.connection' })
      }
      if (p.type !== 'select') {
        errors.push({ path: `${path}.type`, message: 'параметр со справочником должен иметь type=select' })
      }
    } else if (src.dataset) {
      errors.push({ path: `${path}.source.dataset`, message: 'dataset допустим только у source.kind=lookup' })
    }

    if (kind === 'static') {
      if (!src.options || !src.options.length) {
        errors.push({ path: `${path}.source`, message: 'для source.kind=static нужен непустой options' })
      }
      if (src.queryId || src.sql) errors.push({ path: `${path}.source`, message: 'static не принимает queryId/sql' })
      if (p.type !== 'select') {
        errors.push({ path: `${path}.type`, message: 'параметр со статическим набором должен иметь type=select' })
      }
    }

    if (kind === 'date' || kind === 'datetime') {
      if (src.queryId || src.sql || src.options) {
        errors.push({ path: `${path}.source`, message: 'для даты/времени queryId и options недопустимы' })
      }
      if (p.type !== 'date' && p.type !== 'datetime') {
        errors.push({ path: `${path}.type`, message: `для source.kind=${kind} ожидался type=${kind}` })
      }
    }


    if (p.multiple && kind !== 'lookup' && kind !== 'static') {
      errors.push({ path: `${path}.multiple`, message: 'множественный выбор допустим только для справочника или набора' })
    }
    if (p.localToUtc && p.type !== 'date' && p.type !== 'datetime') {
      errors.push({ path: `${path}.localToUtc`, message: 'localToUtc допустим только для параметра date/datetime' })
    }

    if (src.dependsOn) {
      const parent = paramsByName.get(src.dependsOn)
      if (!parent) {
        errors.push({ path: `${path}.source.dependsOn`, message: `неизвестный параметр-родитель «${src.dependsOn}»` })
      } else {
        if (params.indexOf(parent) > index) {
          errors.push({ path: `${path}.source.dependsOn`, message: 'параметр-родитель должен быть объявлен выше' })
        }
        if (parent.multiple) {
          errors.push({ path: `${path}.source.dependsOn`, message: 'зависимость от множественного выбора не поддерживается' })
        }
      }
    }
  })

  // автообновление: целое число секунд, 0 выключает
  if (template.refreshSeconds !== undefined) {
    const r = template.refreshSeconds
    if (!Number.isInteger(r)) {
      errors.push({ path: 'refreshSeconds', message: 'refreshSeconds должен быть целым числом' })
    } else if (r < 0 || r > 3600) {
      errors.push({ path: 'refreshSeconds', message: 'refreshSeconds: допустимо 0…3600' })
    } else if (r > 0 && r < 5) {
      warnings.push({ path: 'refreshSeconds', message: 'меньше 5 секунд — лишняя нагрузка на базу' })
    }
  }

  // каталог: папка и теги
  if (template.folder !== undefined && typeof template.folder !== 'string') {
    errors.push({ path: 'folder', message: 'folder должен быть строкой' })
  }
  if (template.tags !== undefined && (!Array.isArray(template.tags) || template.tags.some((t) => typeof t !== 'string'))) {
    errors.push({ path: 'tags', message: 'tags должен быть массивом строк' })
  }

  // Цветовые зоны gauge (ADR-57): N границ дают N+1 зону, значит и N+1 цвет.
function checkGaugeZones(block, base, errors) {
  const thresholds = block.thresholds
  const colors = block.zoneColors
  if (thresholds === undefined && colors === undefined) return
  if (!Array.isArray(thresholds) || thresholds.length < 2) {
    errors.push({ path: `${base}.thresholds`, message: 'нужно не меньше двух границ (например p1…p4)' })
    return
  }
  for (let i = 1; i < thresholds.length; i++) {
    if (!(thresholds[i] > thresholds[i - 1])) {
      errors.push({
        path: `${base}.thresholds.${i}`,
        message: 'границы должны возрастать: каждое значение больше предыдущего'
      })
    }
  }
  if (!Array.isArray(colors)) {
    errors.push({ path: `${base}.zoneColors`, message: `нужно ${thresholds.length + 1} цвет(а/ов) — по одному на зону` })
    return
  }
  if (colors.length !== thresholds.length + 1) {
    errors.push({
      path: `${base}.zoneColors`,
      message: `границ ${thresholds.length} — зон ${thresholds.length + 1}, а цветов ${colors.length}`
    })
  }
  const palette = {} // hex проверяется схемой; токены палитры проверит styles
  for (const [i, color] of colors.entries()) {
    if (typeof color !== 'string' || (!/^#[0-9a-fA-F]{3}$|^#[0-9a-fA-F]{6}$|^transparent$/.test(color) && !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(color))) {
      errors.push({ path: `${base}.zoneColors.${i}`, message: 'цвет — hex или имя из styles.palette' })
    }
  }
  void palette
}

// drill-through: из подытога таблицы (ADR-29) или из точки диаграммы (ADR-43)
  ;(template.blocks || []).forEach((block, i) => {
    if (!block.drill) return
    const isTable = block.type === 'table'
    const isChart = block.type === 'chart'
    if (!isTable && !isChart) {
      errors.push({ path: `blocks.${i}.drill`, message: 'drill допустим только в табличном блоке или диаграмме' })
      return
    }
    if (!block.drill.report) {
      errors.push({ path: `blocks.${i}.drill.report`, message: 'drill.report обязателен' })
    }
    // у gauge нет ни категории, ни серии: подставлять нечего (ADR-56)
    const gauge = isChart && block.chartType === 'gauge'
    // цепочка уровней sankey отдаёт значения уровней в переход (ADR-72)
    const chain = isChart && block.chartType === 'sankey' && Array.isArray(block.levels)
    const allowed = isChart && !gauge ? ['x', 'series'] : []
    for (const [name, ref] of Object.entries(block.drill.params || {})) {
      if (typeof ref !== 'string' || !ref) {
        errors.push({ path: `blocks.${i}.drill.params.${name}`, message: 'значение должно быть строкой' })
        continue
      }
      if (ref === 'node') {
        if (!chain) {
          errors.push({ path: `blocks.${i}.drill.params.${name}`, message: 'node допустим только в sankey с levels' })
        }
        continue
      }
      if (ref.startsWith('level.')) {
        const field = ref.slice(6)
        if (!chain) {
          errors.push({
            path: `blocks.${i}.drill.params.${name}`,
            message: 'level.<поле> допустим только в sankey с levels'
          })
        } else if (!block.levels.includes(field)) {
          errors.push({ path: `blocks.${i}.drill.params.${name}`, message: `уровня «${field}» нет в levels` })
        }
        continue
      }
      if (ref.startsWith('$')) {
        errors.push({ path: `blocks.${i}.drill.params.${name}`, message: 'неизвестная ссылка: используйте ' + (isChart ? 'x, series, ' : '') + 'param.<name> или строку' })
        continue
      }
      const known =
        ref.startsWith('param.') || allowed.includes(ref) || (isTable && ref.startsWith('group.'))
      if (gauge && (ref === 'x' || ref === 'series')) {
        errors.push({
          path: `blocks.${i}.drill.params.${name}`,
          message: 'у диаграммы gauge нет x и series: подставляйте param.<name> или литерал'
        })
        continue
      }
      if (!known && /^(group\.|x$|series$)/.test(ref)) {
        errors.push({ path: `blocks.${i}.drill.params.${name}`, message: 'в диаграмме допустимы только x, series, param.<name> или литерал' })
      }
    }
  })

  for (const [key, conn] of Object.entries(template.connections || {})) {
    if (conn?.kind === 'rest' && !conn.baseUrl) {
      errors.push({ path: `connections.${key}.baseUrl`, message: 'для rest-источника нужен baseUrl' })
    }
    // BASIC-аутентификация REST (ADR-121): только имена переменных, пароля в шаблоне нет
    if (conn?.auth !== undefined) {
      const auth = conn.auth
      if (conn.kind !== 'rest') {
        errors.push({
          path: `connections.${key}.auth`,
          message: 'auth допустим только у источника kind: "rest"'
        })
      } else if (!auth || typeof auth !== 'object') {
        errors.push({ path: `connections.${key}.auth`, message: 'нужен объект auth' })
      } else {
        if (auth.type !== 'basic' && auth.type !== 'kerberos') {
          errors.push({
            path: `connections.${key}.auth.type`,
            message: 'поддерживаются type: "basic" и "kerberos"'
          })
        }
        const envFields = auth.type === 'kerberos' ? ['spn'] : ['userEnv', 'passwordEnv']
        for (const field of envFields) {
          const value = auth[field]
          if (field === 'spn') {
            // SPN необязателен: пусто — сервер возьмёт HTTP@<host> источника
            if (value !== undefined && (typeof value !== 'string' || !/^[A-Za-z]+@[^\s]+$/.test(value))) {
              errors.push({
                path: `connections.${key}.auth.spn`,
                message: 'SPN задаётся как HTTP@host (или HTTP/host)'
              })
            }
            continue
          }
          if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
            errors.push({
              path: `connections.${key}.auth.${field}`,
              message: `нужно имя переменной окружения (заглавные буквы, цифры, «_»), например CRM_${
                field === 'userEnv' ? 'USER' : 'PASSWORD'
              }`
            })
          }
        }
      }
    }
    for (const [header, value] of Object.entries(conn?.headers || {})) {
      // секрет в шаблоне запрещён: только ${ИМЯ_ПЕРЕМЕННОЙ} (ADR-104)
      if (typeof value === 'string' && /(bearer\s+\S|token=|api[-_]?key|password|secret)/i.test(value) &&
          !value.includes('${')) {
        errors.push({
          path: `connections.${key}.headers.${header}`,
          message: 'секрет в шаблоне запрещён: значение заголовка задаётся через ${ИМЯ_ПЕРЕМЕННОЙ}'
        })
      }
    }
  }

  for (const [key, ds] of Object.entries(template.datasets || {})) {
    if (ds?.queryId) {
      errors.push({ path: `datasets.${key}`, message: 'queryId больше не поддерживается: SQL задаётся в datasets.<key>.sql' })
    }
    if (ds?.connection && !connKnown(ds.connection)) {
      errors.push({
        path: `datasets.${key}.connection`,
        message: `источник «${ds.connection}» не объявлен в connections`
      })
    }
    for (const [paramName, source] of Object.entries(ds.params || {})) {
      if (typeof source === 'string' && source.startsWith('$')) {
        const ref = source.slice(1)
        if (!params.some((p) => p.name === ref)) {
          errors.push({
            path: `datasets.${key}.params.${paramName}`,
            message: `ссылка на необъявленный параметр «${ref}»`
          })
        }
      }
    }

    // Вид набора (ADR-104): ровно одно из sql / rest / join
    const kinds = ['sql', 'rest', 'join'].filter((k) => ds?.[k] !== undefined)
    if (kinds.length === 0) {
      errors.push({ path: `datasets.${key}`, message: 'нужен SQL, rest или join' })
    } else if (kinds.length > 1) {
      errors.push({
        path: `datasets.${key}`,
        message: `у набора может быть только одно из sql / rest / join (есть: ${kinds.join(', ')})`
      })
    }

    if (ds?.rest) {
      if (!ds.connection) {
        errors.push({ path: `datasets.${key}.connection`, message: 'для rest-набора нужен connection' })
      } else {
        const conn = template.connections?.[ds.connection]
        if (conn && conn.kind !== 'rest') {
          errors.push({
            path: `datasets.${key}.connection`,
            message: `источник «${ds.connection}» не помечен kind: "rest"`
          })
        }
      }
      const names = new Set()
      for (const [ci, col] of (ds.rest.columns || []).entries()) {
        const name = col?.as || col?.field
        if (!name) continue
        if (names.has(name)) {
          errors.push({ path: `datasets.${key}.rest.columns.${ci}`, message: `колонка «${name}» повторяется` })
        }
        names.add(name)
      }
    }

    if (ds?.rest) {
      const rest = ds.rest
      const method = rest.method || 'GET'
      if (method !== 'GET' && method !== 'POST') {
        errors.push({ path: `datasets.${key}.rest.method`, message: 'допустимо GET или POST' })
      }
      if (method === 'POST' && rest.body === undefined) {
        errors.push({ path: `datasets.${key}.rest.body`, message: 'для POST нужен шаблон тела' })
      }
      if (method !== 'POST' && rest.body !== undefined) {
        warnings.push({
          path: `datasets.${key}.rest.body`,
          message: 'body используется только при method: "POST" — при GET он игнорируется'
        })
      }
      const deps = rest.dependsOn
      if (deps !== undefined) {
        if (!Array.isArray(deps) || deps.some((d) => typeof d !== 'string' || !d)) {
          errors.push({
            path: `datasets.${key}.rest.dependsOn`,
            message: 'нужен массив ключей наборов'
          })
        } else {
          for (const [i, dep] of deps.entries()) {
            if (dep === key) {
              errors.push({
                path: `datasets.${key}.rest.dependsOn.${i}`,
                message: 'набор не может зависеть сам от себя'
              })
            } else if (!template.datasets?.[dep]) {
              errors.push({
                path: `datasets.${key}.rest.dependsOn.${i}`,
                message: `набор «${dep}» не объявлен в datasets`
              })
            }
          }
        }
      }

      // ADR-117: плейсхолдеры $набор.колонка — только из объявленных dependsOn
      const declared = Array.isArray(deps) ? new Set(deps) : new Set()
      const seen = new Set()
      // ADR-118: плейсхолдеры внутри строки (path, headers) — любое вхождение $набор.колонка
      const checkInline = (text, where) => {
        if (typeof text !== 'string' || !text.includes('$')) return
        const re = /\$([A-Za-z0-9_-]+)\.([A-Za-z0-9_.-]+)/g
        let found = false
        let m
        while ((m = re.exec(text)) !== null) {
          found = true
          const depName = m[1]
          const column = m[2]
          if (!declared.has(depName)) {
            errors.push({
              path: where,
              message: 'плейсхолдер «$' + depName + '.' + column + '»: набор «' + depName +
                '» не указан в rest.dependsOn'
            })
            continue
          }
          const cols = template.datasets?.[depName]?.rest?.columns
          if (Array.isArray(cols) && !cols.some((c) => (c.as || c.field) === column)) {
            errors.push({
              path: where,
              message: 'плейсхолдер «$' + depName + '.' + column + '»: в наборе «' + depName +
                '» нет колонки «' + column + '»'
            })
          }
          seen.add(depName)
        }
        if (!found) errors.push({ path: where, message: 'плейсхолдер: ожидается $набор.колонка' })
      }
      checkInline(rest.path, `datasets.${key}.rest.path`)
      for (const [headerName, headerValue] of Object.entries(rest.headers || {})) {
        checkInline(headerValue, `datasets.${key}.rest.headers.${headerName}`)
      }
      // ADR-118: цикл по dependsOn — REST→REST не должен возвращаться к себе
      if (Array.isArray(deps) && deps.length) {
        const reaches = (from, target, seenSets = new Set()) => {
          if (from === target) return true
          if (seenSets.has(from)) return false
          seenSets.add(from)
          const nested = template.datasets?.[from]?.rest?.dependsOn
          if (!Array.isArray(nested)) return false
          return nested.some((n) => reaches(n, target, seenSets))
        }
        for (const [i, dep] of deps.entries()) {
          if (typeof dep === 'string' && reaches(dep, key)) {
            errors.push({
              path: `datasets.${key}.rest.dependsOn.${i}`,
              message: 'цикл зависимостей: набор ссылается сам на себя через цепочку dependsOn'
            })
          }
        }
      }

      const walk = (value, path) => {
        if (typeof value === 'string') {
          const m = /^\$([A-Za-z0-9_-]+)\.([A-Za-z0-9_.-]+)$/.exec(value)
          if (!m) {
            if (value.startsWith('$')) {
              errors.push({
                path,
                message: `плейсхолдер «${value}»: ожидается $набор.колонка`
              })
            }
            return
          }
          const [, depName, column] = m
          if (!declared.has(depName)) {
            errors.push({
              path,
              message: `плейсхолдер «${value}»: набор «${depName}» не указан в rest.dependsOn`
            })
            return
          }
          const src = template.datasets?.[depName]
          const cols = src?.rest?.columns
          if (Array.isArray(cols) && !cols.some((c) => (c.as || c.field) === column)) {
            errors.push({
              path,
              message: `плейсхолдер «${value}»: в наборе «${depName}» нет колонки «${column}»`
            })
          }
          seen.add(depName)
          return
        }
        if (Array.isArray(value)) {
          for (const [i, item] of value.entries()) walk(item, `${path}.${i}`)
          return
        }
        if (value && typeof value === 'object') {
          for (const [k, item] of Object.entries(value)) walk(item, `${path}.${k}`)
        }
      }
      walk(rest.body, `datasets.${key}.rest.body`)
      walk(rest.query, `datasets.${key}.rest.query`)
      if (Array.isArray(deps)) {
        for (const dep of deps) {
          if (!seen.has(dep)) {
            warnings.push({
              path: `datasets.${key}.rest.dependsOn`,
              message: `набор «${dep}» объявлен в dependsOn, но не используется в шаблоне`
            })
          }
        }
      }
    }

    if (ds?.join) {
      const join = ds.join
      for (const [sideName, side] of [['left', join.left], ['right', join.right]]) {
        const name = typeof side === 'string' ? side : side?.dataset
        const path = `datasets.${key}.join.${sideName}.dataset`
        if (!name) {
          errors.push({ path, message: 'нужен набор-источник' })
        } else if (name === key) {
          errors.push({ path, message: 'набор не может объединяться сам с собой' })
        } else if (!template.datasets?.[name]) {
          errors.push({ path, message: `набор «${name}» не объявлен в datasets` })
        } else if (name === key || reaches(name, key, template.datasets)) {
          // цепочки A⋈B⋈C разрешены, цикл — нет
          errors.push({ path, message: 'цикл объединений: набор ссылается сам на себя через цепочку' })
        }
      }
      // глубина цепочки: A⋈B⋈C разрешены, но не безгранично (ADR-111)
      const depthOf = (name, seen) => {
        if (!name || seen.has(name)) return 0
        const nested = template.datasets?.[name]
        if (!nested?.join) return 1
        const nextSeen = new Set(seen)
        nextSeen.add(name)
        const left = typeof nested.join.left === 'string' ? nested.join.left : nested.join.left?.dataset
        const right =
          typeof nested.join.right === 'string' ? nested.join.right : nested.join.right?.dataset
        return 1 + Math.max(depthOf(left, nextSeen), depthOf(right, nextSeen))
      }
      const depth = depthOf(key, new Set())
      if (depth > MAX_JOIN_DEPTH) {
        errors.push({
          path: `datasets.${key}.join`,
          message: `глубина цепочки объединений ${depth} больше допустимой ${MAX_JOIN_DEPTH}`
        })
      }
      const asNames = new Set()
      for (const [ci, col] of (join.columns || []).entries()) {
        const name = col?.as || col?.field
        if (!name) continue
        if (asNames.has(name)) {
          errors.push({ path: `datasets.${key}.join.columns.${ci}`, message: `имя «${name}» повторяется` })
        }
        asNames.add(name)
      }
      for (const [ki, keyPair] of (join.on || []).entries()) {
        if (!keyPair?.left || !keyPair?.right) {
          errors.push({ path: `datasets.${key}.join.on.${ki}`, message: 'у пары нужны left и right' })
          continue
        }
        // тип ключа должен совпадать с объявленным типом колонки, иначе ключи не совпадут
        const keyType = keyPair.type || 'text'
        const checkSide = (sideName, sideSpec, columnName) => {
          const restCols = sideSpec?.rest?.columns
          if (!Array.isArray(restCols)) return
          const column = restCols.find((c) => (c.as || c.field) === columnName || c.field === columnName)
          if (!column) {
            errors.push({
              path: `datasets.${key}.join.on.${ki}.${sideName}`,
              message: `в наборе нет колонки «${columnName}»`
            })
            return
          }
          if ((column.type || 'text') !== keyType) {
            errors.push({
              path: `datasets.${key}.join.on.${ki}.${sideName}`,
              message: `тип ключа «${keyType}» не совпадает с типом колонки «${column.type}»`
            })
          }
        }
        const leftName = join.left?.dataset || join.left
        const rightName = join.right?.dataset || join.right
        checkSide('left', template.datasets?.[leftName], keyPair.left)
        checkSide('right', template.datasets?.[rightName], keyPair.right)
      }
    }
  }

  // Публичный отчёт с REST: данные REST уйдут анонимному пользователю — предупреждаем
  if (template.public === true && usesRest(template)) {
    warnings.push({
      path: 'public',
      message: 'отчёт публичный и использует REST-источник: данные увидит любой по ссылке'
    })
  }

  const columnsByDataKey = {}

  template.blocks.forEach((block, index) => {
    const base = `blocks.${index}`

    const validator = block && branchValidator[block.type]
    if (!validator) {
      errors.push({
        path: `${base}.type`,
        message: `неизвестный тип блока «${block?.type ?? '—'}» (допустимо: text, table, chart, kpi, legend)`
      })
      return
    }

    if (!validator(block)) {
      for (const err of validator.errors || []) {
        errors.push({ path: localPath(err, base), message: humanMessage(err) })
      }
      return
    }

    if (block.type === 'text') {
      // {{param}} и {{param | date:DD.MM.YYYY}} — фильтр формата (ADR-204)
      for (const m of block.text.matchAll(/\{\{\s*([a-z][a-z0-9_]*)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g)) {
        if (!params.some((p) => p.name === m[1])) {
          errors.push({ path: `${base}.text`, message: `в тексте используется необъявленный параметр «${m[1]}»` })
        }
        const filter = (m[2] || '').trim()
        if (!filter) continue
        const kind = filter.split(':')[0].trim().toLowerCase()
        if (!['date', 'datetime', 'time', 'long', 'iso'].includes(kind)) {
          errors.push({
            path: `${base}.text`,
            message: `неизвестный формат даты в подстановке: «${kind}» (date, datetime, time, long, iso)`
          })
        }
      }
      return
    }

    // легенда и рисунок — оформление, набор данных им не нужен (ADR-160, ADR-169)
    if (block.type === 'legend' || block.type === 'image') return

    if (!datasetNames.includes(block.dataKey)) {
      errors.push({
        path: `${base}.dataKey`,
        message: `набор данных «${block.dataKey}» не объявлен в datasets (есть: ${datasetNames.join(', ') || '—'})`
      })
    }

    if (block.type === 'table') {
      columnsByDataKey[block.dataKey] = columnsByDataKey[block.dataKey] || []

      // заголовок-группа (children) — только визуальная группировка колонок
      const walkColumn = (col, cpath) => {
        if (Array.isArray(col.children)) {
          if (col.field || col.expression || col.aggregate || col.group || col.subtotal) {
            errors.push({
              path: cpath,
              message: 'у колонки-группы с children не может быть field/expression/aggregate/group'
            })
          }
          col.children.forEach((child, ci) => walkColumn(child, `${cpath}.children.${ci}`))
          return
        }
        columnsByDataKey[block.dataKey].push({ col, path: cpath })
      }

      const tableNames = new Set()
      for (const c of block.columns) {
        if (c.field) tableNames.add(c.field)
        if (c.expression && c.title) tableNames.add(c.title)
        if (Array.isArray(c.children)) {
          for (const child of c.children) {
            if (child.field) tableNames.add(child.field)
            if (child.expression && child.title) tableNames.add(child.title)
          }
        }
      }
      // Названия строк итогов (ADR-188): пустые не допускаются, в подытоге полезно {value}
      if (block.grandTotalLabel !== undefined) {
        const label = String(block.grandTotalLabel)
        if (!label.trim()) {
          errors.push({ path: `${base}.grandTotalLabel`, message: 'название итога не может быть пустым' })
        } else if (label.length > 200) {
          errors.push({ path: `${base}.grandTotalLabel`, message: 'название итога: не длиннее 200 символов' })
        } else if (label.length > 80) {
          warnings.push({
            path: `${base}.grandTotalLabel`,
            message: 'длинное название итога: не поместится в ячейку без переноса (wrap)'
          })
        }
      }
      if (block.subtotalLabel !== undefined) {
        const label = String(block.subtotalLabel)
        if (!label.trim()) {
          errors.push({ path: `${base}.subtotalLabel`, message: 'название подытога не может быть пустым' })
        } else if (label.length > 200) {
          errors.push({ path: `${base}.subtotalLabel`, message: 'название подытога: не длиннее 200 символов' })
        } else if (!label.includes('{value}')) {
          warnings.push({
            path: `${base}.subtotalLabel`,
            message: 'в подписи нет {value}: значение группы будет добавлено в конец'
          })
        } else if (label.length > 80) {
          warnings.push({
            path: `${base}.subtotalLabel`,
            message: 'длинное название подытога: не поместится в ячейку без переноса (wrap)'
          })
        }
      }
      // Сортировка таблицы (ADR-183): правила ссылаются на поле данных или заголовок
      // вычисляемой колонки; неизвестное имя — ошибка, иначе сортировка молча не работала бы
      if (block.sort !== undefined) {
        const list = block.sort
        if (!Array.isArray(list) || list.length < 1 || list.length > 4) {
          errors.push({ path: `${base}.sort`, message: 'sort: от 1 до 4 правил' })
        } else {
          list.forEach((item, i) => {
            const path = `${base}.sort.${i}`
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              errors.push({ path, message: 'элемент — объект {field, dir}' })
              return
            }
            if (typeof item.field !== 'string' || !item.field) {
              errors.push({ path: `${path}.field`, message: 'нужно имя поля' })
              return
            }
            if (!tableNames.has(item.field)) {
              errors.push({
                path: `${path}.field`,
                message: `колонки «${item.field}» нет в таблице: укажите поле данных или заголовок вычисляемой колонки`
              })
            }
            if (item.dir !== undefined && item.dir !== 'asc' && item.dir !== 'desc') {
              errors.push({ path: `${path}.dir`, message: 'направление: asc или desc' })
            }
          })
        }
      }
      checkRules(block.rules, `${base}.rules`, tableNames, errors, warnings)
      checkStyles(block.styles, `${base}.styles`, new Set(block.columns.filter((c) => c.field).map((c) => c.field)), errors, warnings, template?.styles?.palette || {})

      const firstNew = columnsByDataKey[block.dataKey].length
      block.columns.forEach((col, ci) => walkColumn(col, `${base}.columns.${ci}`))

      // Уникальные key колонок (ADR-230): по ним expression ссылается на другие колонки,
      // включая расчётные; key не должен совпадать с полем другой колонки.
      const keyNames = new Map()
      const fieldNames = new Map()
      block.columns.forEach((col, ci) => {
        if (!col || typeof col !== 'object') return
        if (typeof col.field === 'string' && col.field && !fieldNames.has(col.field)) fieldNames.set(col.field, ci)
        if (typeof col.key !== 'string' || !col.key) return
        if (keyNames.has(col.key)) {
          errors.push({ path: `${base}.columns.${ci}.key`, message: `key «${col.key}» уже занят` })
        } else {
          keyNames.set(col.key, ci)
          if (fieldNames.has(col.key) && fieldNames.get(col.key) !== ci) {
            errors.push({ path: `${base}.columns.${ci}.key`, message: `key «${col.key}» совпадает с полем другой колонки` })
          }
        }
      })

      // Имена полей групповых колонок — идентификаторы уровней для groupTotalLevel и
      // второго аргумента groupSum() (ADR-224). Дубли неоднозначны.
      const groupFields = new Set()
      block.columns.forEach((col, ci) => {
        if (!col || !col.group || typeof col.field !== 'string' || !col.field) return
        if (groupFields.has(col.field)) {
          errors.push({
            path: `${base}.columns.${ci}.field`,
            message: `поле групповой колонки «${col.field}» повторяется: уровень задаётся именем поля`
          })
        }
        groupFields.add(col.field)
      })

      // выражения разбираются статически: грамматика — ошибка, неизвестное поле — предупреждение
      const knownFields = new Set(
        columnsByDataKey[block.dataKey].slice(firstNew).map(({ col }) => col.field).filter(Boolean)
      )
      for (const { col } of columnsByDataKey[block.dataKey].slice(firstNew)) {
        if (typeof col.key === 'string' && col.key) knownFields.add(col.key)
      }
      for (const { col, path } of columnsByDataKey[block.dataKey].slice(firstNew)) {
        if (typeof col.expression !== 'string' || !col.expression) continue
        try {
          const { fields, groupAggs } = analyzeExpression(col.expression)
          for (const name of fields) {
            if (knownFields.size && !knownFields.has(name)) {
              warnings.push({
                path,
                message: `в выражении поле «${name}» не встречается в колонках таблицы этого набора — проверьте имя`
              })
            }
          }
          for (const g of groupAggs || []) {
            if (g.level && !groupFields.has(g.level)) {
              errors.push({
                path,
                message: `в выражении уровень «${g.level}» не является групповой колонкой этой таблицы`
              })
            }
          }
        } catch (e) {
          errors.push({ path, message: `ошибка выражения: ${e.message}` })
        }
        if (col.aggregateFallback !== undefined) {
          if (typeof col.aggregateFallback !== 'string' || !col.aggregateFallback.trim()) {
            errors.push({ path: `${path}.aggregateFallback`, message: 'aggregateFallback не может быть пустым' })
          } else if (!col.aggregate) {
            errors.push({ path: `${path}.aggregateFallback`, message: 'aggregateFallback требует aggregate' })
          } else {
            try {
              analyzeExpression(col.aggregateFallback)
            } catch (e) {
              errors.push({ path: `${path}.aggregateFallback`, message: `ошибка выражения: ${e.message}` })
            }
          }
        }
      }

      let seenLeaf = false
      block.columns.forEach((col, ci) => {
        const cpath = `${base}.columns.${ci}`
        const hasField = typeof col.field === 'string' && col.field.length > 0
        const hasExpr = typeof col.expression === 'string' && col.expression.length > 0

        if (Array.isArray(col.children)) {
          if (col.group) {
            errors.push({ path: cpath, message: 'группировать по колонке-заголовку нельзя: нужна колонка с field' })
          }
          return
        }
        // Колонка без данных допустима, если в итогах она печатает текст (ADR-190):
        // в детальных строках такая ячейка остаётся пустой
        const onlyText = col.aggregateText !== undefined || col.aggregate_text !== undefined
        if (!hasField && !hasExpr && !onlyText) {
          errors.push({ path: cpath, message: 'нужно указать field или expression' })
        }
        if (hasField && hasExpr) {
          errors.push({ path: cpath, message: 'нельзя указывать одновременно field и expression' })
        }
        if (col.group && seenLeaf) {
          errors.push({
            path: cpath,
            message: 'групповая колонка должна идти до обычных: порядок колонок задаёт порядок группировки'
          })
        }
        if (!col.group && !seenLeaf) seenLeaf = true

        if (col.subtotal && !col.group) {
          errors.push({ path: cpath, message: 'подытог допустим только у групповой колонки' })
        }
        if (col.hideInSubtotal && !col.group) {
          errors.push({ path: cpath, message: 'hideInSubtotal допустим только у групповой колонки' })
        }
        if (col.aggregateFallback !== undefined && (typeof col.expression !== 'string' || !col.expression)) {
          errors.push({ path: `${cpath}.aggregateFallback`, message: 'aggregateFallback требует expression и aggregate' })
        }
        if (col.nullText !== undefined && !(typeof col.nullText === 'string' || (typeof col.nullText === 'number' && Number.isFinite(col.nullText)))) {
          errors.push({ path: `${cpath}.nullText`, message: 'nullText колонки — строка или число' })
        }
        if (col.groupTotal) {
          if (col.group) {
            errors.push({ path: cpath, message: 'groupTotal не для групповой колонки' })
          } else if (!col.aggregate && !hasExpr) {
            errors.push({ path: cpath, message: 'groupTotal требует aggregate или expression' })
          }
        }
        if (col.groupTotalLevel !== undefined) {
          if (col.group) {
            errors.push({ path: cpath, message: 'groupTotalLevel не для групповой колонки' })
          } else if (!col.aggregate && !hasExpr) {
            errors.push({ path: cpath, message: 'groupTotalLevel требует aggregate или expression' })
          } else if (col.groupTotal === false) {
            errors.push({ path: cpath, message: 'groupTotalLevel несовместим с groupTotal: false' })
          } else if (typeof col.groupTotalLevel !== 'string' || !col.groupTotalLevel || !groupFields.has(col.groupTotalLevel)) {
            errors.push({
              path: cpath,
              message: `groupTotalLevel: «${col.groupTotalLevel}» не является групповой колонкой этой таблицы`
            })
          }
        }
        if (col.groupTogether) {
          if (!col.group) {
            errors.push({ path: cpath, message: 'groupTogether допустим только у групповой колонки' })
          } else if (!block.columns.slice(0, ci).some((c) => c.group)) {
            errors.push({
              path: cpath,
              message: 'groupTogether нужен предыдущий уровень: перед колонкой должна быть групповая колонка'
            })
          }
        }
        if (col.groupWith !== undefined) {
          if (typeof col.groupWith !== 'string' || !col.groupWith.trim()) {
            errors.push({ path: `${cpath}.groupWith`, message: 'groupWith не может быть пустым' })
          } else if (!col.group) {
            errors.push({ path: `${cpath}.groupWith`, message: 'groupWith допустим только у групповой колонки' })
          } else if (col.groupTogether) {
            errors.push({ path: `${cpath}.groupWith`, message: 'groupWith несовместим с groupTogether' })
          } else {
            const anchor = block.columns.slice(0, ci).find(
              (c) => c && c.group && !Array.isArray(c.children) && [c.field, c.key, c.title].includes(col.groupWith.trim())
            )
            if (!anchor) {
              errors.push({
                path: `${cpath}.groupWith`,
                message: `groupWith: «${col.groupWith}» не является групповой колонкой выше в таблице`
              })
            }
          }
        }
        // Скрытая колонка (ADR-158): значения берутся из источника, но на экран не попадают.
        // Группой она быть не может: подпись группы выводится в её же ячейку, а ячейки нет.
        if (col.hidden) {
          if (!hasField) {
            errors.push({ path: cpath, message: 'у скрытой колонки должен быть field: значения нужны для вычислений' })
          }
          // Скрытая группа допустима (ADR-191): группировка и подытоги считаются по её значениям,
          // а подпись итога выводится в первую видимую колонку строки
        }
        if (col.wrap && (col.aggregate || hasExpr)) {
          warnings.push({
            path: cpath,
            message: 'wrap у вычисляемой колонки: числа переносятся редко, проверьте ширину'
          })
        }
        if (!col.group && col.aggregate && !hasField && !hasExpr) {
          errors.push({ path: cpath, message: 'агрегат требует field или expression' })
        }
        // Текст в строках итогов вместо суммы (ADR-190)
        const aggText = col.aggregateText ?? col.aggregate_text
        if (aggText !== undefined) {
          const text = String(aggText)
          if (!text.trim()) {
            errors.push({ path: cpath, message: 'aggregateText не может быть пустым' })
          } else if (text.length > 200) {
            // 200 символов, а не 60: подпись с переносом (ADR-199) бывает длинной,
            // а сервер раньше считал ещё и байты, поэтому кириллица упиралась вдвое раньше (ADR-203)
            errors.push({ path: cpath, message: 'aggregateText: не длиннее 200 символов' })
          }
          if (col.subtotal) {
            errors.push({
              path: cpath,
              message: 'aggregateText не для колонки с subtotal: подпись итога задаётся subtotalLabel'
            })
          }
          if (col.aggregate) {
            warnings.push({
              path: cpath,
              message: 'заданы и aggregate, и aggregateText: в итогах будет текст'
            })
          }
        }
        checkDatePattern(col.format, `${cpath}.format`, errors)
        if (col.format === 'percent' && hasField && !col.aggregate && !hasExpr) {
          warnings.push({
            path: cpath,
            message: 'percent без выражения покажет долю из значения поля как есть'
          })
        }
      })

      if (block.grandTotal && !block.columns.some((c) => !c.group)) {
        warnings.push({ path: `${base}.grandTotal`, message: 'нет листовых колонок для строки ИТОГО' })
      }

      // Порядок деталей группы (ADR-71): имеет смысл только там, где группа раскрывается,
      // то есть у блока с серверной агрегацией
      if (block.detailOrder !== undefined) {
        const list = block.detailOrder
        const aggregated = block.aggregate && typeof block.aggregate === 'object'
        if (!Array.isArray(list) || list.length < 1 || list.length > 4) {
          errors.push({ path: `${base}.detailOrder`, message: 'detailOrder: от 1 до 4 полей' })
        } else if (!aggregated) {
          errors.push({ path: `${base}.detailOrder`, message: 'detailOrder имеет смысл только с aggregate' })
        } else {
          list.forEach((item, i) => {
            const path = `${base}.detailOrder.${i}`
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              errors.push({ path, message: 'элемент — объект {field, dir}' })
              return
            }
            if (typeof item.field !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(item.field)) {
              errors.push({ path: `${path}.field`, message: 'нужно имя поля' })
            }
            if (item.dir !== undefined && item.dir !== 'asc' && item.dir !== 'desc') {
              errors.push({ path: `${path}.dir`, message: 'направление: asc или desc' })
            }
          })
        }
      }
    }

    // Легенда (ADR-160): маркеры без подписи бессмысленны
    if (block.type === 'legend' && Array.isArray(block.items)) {
      block.items.forEach((item, i) => {
        if (!item || typeof item !== 'object' || typeof item.label !== 'string' || !item.label) {
          errors.push({ path: `${base}.items.${i}`, message: 'у маркера нужна подпись label' })
        }
      })
    }

    // KPI-карточка (ADR-159): одна строка набора — одно число, плюс сравнение и отклонение.
    if (block.type === 'kpi') {
      const needField = (field) => {
        if (typeof block[field] !== 'string' || !block[field]) {
          errors.push({ path: `${base}.${field}`, message: `KPI-карточке нужно поле ${field}` })
        }
      }
      // Либо одна карточка (valueField), либо список показателей items[] (ADR-164)
      const hasItems = Array.isArray(block.items) && block.items.length > 0
      if (hasItems) {
        block.items.forEach((item, i) => {
          if (!item || typeof item !== 'object' || typeof item.valueField !== 'string' || !item.valueField) {
            errors.push({ path: `${base}.items.${i}.valueField`, message: 'у показателя нужно поле valueField' })
          }
        })
        if (block.valueField) {
          warnings.push({ path: `${base}.valueField`, message: 'valueField блока игнорируется: задан items[]' })
        }
      } else {
        needField('valueField')
      }
      if (block.deltaField && !block.compareField) {
        warnings.push({
          path: `${base}.deltaField`,
          message: 'задано готовое отклонение: compareField не используется, сравнение не покажется'
        })
      }
      if (!block.deltaField && !block.compareField) {
        warnings.push({
          path: `${base}.compareField`,
          message: 'без compareField и deltaField карточка покажет только значение, без отклонения'
        })
      }
      if (typeof block.decimals === 'number' && (block.decimals < 0 || block.decimals > 6)) {
        errors.push({ path: `${base}.decimals`, message: 'decimals: 0…6' })
      }
    }

    if (block.type === 'chart') {
      // Состав полей зависит от вида диаграммы (ADR-56): линия/столбцы/точки/круг —
      // категория + значение, gauge — одно значение, sankey — пара узлов и вес потока.
      const type = block.chartType
      // sparkline (ADR-159) — та же пара категория+значение, но без осей
      if (type === 'sparkline') {
        for (const field of ['xField', 'yField']) {
          if (typeof block[field] !== 'string' || !block[field]) {
            errors.push({ path: `${base}.${field}`, message: `для диаграммы «sparkline» обязательно поле ${field}` })
          }
        }
      }
      if (block.orientation !== undefined) {
        if (type !== 'bar') {
          errors.push({ path: `${base}.orientation`, message: 'orientation задаётся только для bar' })
        } else if (block.orientation !== 'horizontal' && block.orientation !== 'vertical') {
          errors.push({ path: `${base}.orientation`, message: 'orientation: horizontal или vertical' })
        }
      }
      if (block.reference !== undefined) {
        const ref = block.reference
        const okNumber = typeof ref === 'number' && Number.isFinite(ref)
        const okObject = ref && typeof ref === 'object' && !Array.isArray(ref) &&
          typeof ref.value === 'number' && Number.isFinite(ref.value)
        if (!okNumber && !okObject) {
          errors.push({ path: `${base}.reference`, message: 'reference: число или объект {value, label?, color?}' })
        }
      }
      if (block.showValues !== undefined && type !== 'bar' && type !== 'heatmap') {
        errors.push({ path: `${base}.showValues`, message: 'showValues задаётся только для bar и heatmap' })
      }
      if (block.dateField !== undefined && type !== 'calendar') {
        errors.push({ path: `${base}.dateField`, message: 'dateField задаётся только для calendar' })
      }
      // поля кольца (ADR-160) — только у pie, поля полукруга — только у gauge
      for (const field of ['donut', 'centerField', 'target', 'goalField']) {
        if (block[field] !== undefined && type !== 'pie') {
          errors.push({ path: `${base}.${field}`, message: `${field} задаётся только для pie` })
        }
      }
      if (block.referenceField !== undefined && type !== 'bar') {
        errors.push({ path: `${base}.referenceField`, message: 'referenceField задаётся только для bar' })
      }
      for (const field of ['semi', 'showLimits']) {
        if (block[field] !== undefined && type !== 'gauge') {
          errors.push({ path: `${base}.${field}`, message: `${field} задаётся только для gauge` })
        }
      }
      if (type === 'pie' && block.target !== undefined && !(typeof block.target === 'number' && block.target > 0)) {
        errors.push({ path: `${base}.target`, message: 'target: положительное число (цель)' })
      }

      const need = (field) => {
        if (typeof block[field] !== 'string' || !block[field]) {
          errors.push({
            path: `${base}.${field}`,
            message: `для диаграммы «${type}» обязательно поле ${field}`
          })
        }
      }
      const forbid = (field, why) => {
        if (block[field] !== undefined) {
          errors.push({ path: `${base}.${field}`, message: `для диаграммы «${type}» ${field} не используется: ${why}` })
        }
      }

      if (type === 'gauge') {
        need('yField')
        forbid('xField', 'значение одно, категории нет')
        forbid('seriesField', 'значение одно, серий нет')
        checkGaugeZones(block, base, errors)
        if (typeof block.min === 'number' && typeof block.max === 'number' && block.max <= block.min) {
          errors.push({ path: `${base}.max`, message: 'max должен быть больше min' })
        }
        if (block.aggregate === 'countDistinct') {
          warnings.push({
            path: `${base}.aggregate`,
            message: 'countDistinct на одном показателе даёт 1 — вероятно, нужен count или sum'
          })
        }
      } else if (type === 'band') {
        // полоса: значение и одна или несколько пар границ (ADR-58, ADR-69)
        need('xField')
        need('yField')
        forbid('seriesField', 'в полосе одна серия значений')
        if (block.bands !== undefined) {
          if (!Array.isArray(block.bands) || block.bands.length < 1 || block.bands.length > 4) {
            errors.push({ path: `${base}.bands`, message: 'bands: от 1 до 4 коридоров' })
          } else {
            block.bands.forEach((corridor, i) => {
              const path = `${base}.bands.${i}`
              if (!corridor || typeof corridor !== 'object' || Array.isArray(corridor)) {
                errors.push({ path, message: 'коридор — объект { lowField, highField }' })
                return
              }
              if (!corridor.lowField) errors.push({ path: `${path}.lowField`, message: 'нужен lowField' })
              if (!corridor.highField) errors.push({ path: `${path}.highField`, message: 'нужен highField' })
              if (corridor.lowField && corridor.highField && corridor.lowField === corridor.highField) {
                errors.push({ path: `${path}.highField`, message: 'границы коридора — разные поля' })
              }
              const bounds = [corridor.lowField, corridor.highField].filter(Boolean)
              if (block.yField && bounds.includes(block.yField)) {
                errors.push({ path: `${path}.lowField`, message: 'значение должно быть отдельным полем, не границей' })
              }
            })
            if (block.lowField !== undefined || block.highField !== undefined) {
              errors.push({
                path: `${base}.lowField`,
                message: 'вместе с bands поля lowField/highField не задаются'
              })
            }
          }
        } else {
          need('lowField')
          need('highField')
          const names = [block.lowField, block.highField].filter(Boolean)
          if (names.length === 2 && block.lowField === block.highField) {
            errors.push({ path: `${base}.highField`, message: 'lower и upper — разные поля' })
          }
          if (block.lowField && block.highField && block.yField &&
              [block.lowField, block.highField].includes(block.yField)) {
            errors.push({ path: `${base}.yField`, message: 'значение должно быть отдельным полем, не границей' })
          }
        }
        if (block.sourceField !== undefined || block.targetField !== undefined || block.valueField !== undefined) {
          errors.push({ path: `${base}.chartType`, message: 'sourceField/targetField/valueField допустимы только для sankey' })
        }
        if (block.levels !== undefined) {
          errors.push({ path: `${base}.levels`, message: 'levels допустимы только для sankey' })
        }
      } else if (type === 'sankey') {
        // Поток задаётся либо парой source/target, либо цепочкой уровней (ADR-68)
        need('valueField')
        if (block.levels !== undefined) {
          if (!Array.isArray(block.levels) || block.levels.length < 2 || block.levels.length > 4) {
            errors.push({ path: `${base}.levels`, message: 'levels: от 2 до 4 полей' })
          } else {
            if (block.levels.some((f) => typeof f !== 'string' || !f)) {
              errors.push({ path: `${base}.levels`, message: 'в levels только непустые имена полей' })
            } else if (new Set(block.levels).size !== block.levels.length) {
              errors.push({ path: `${base}.levels`, message: 'поля уровней не должны повторяться' })
            }
            if (block.sourceField !== undefined || block.targetField !== undefined) {
              errors.push({
                path: `${base}.sourceField`,
                message: 'у цепочки уровней sourceField/targetField не задаются'
              })
            }
          }
        } else {
          need('sourceField')
          need('targetField')
        }
        forbid('xField', 'узлы задаются sourceField/targetField или levels')
        forbid('yField', 'вес потока задаётся valueField')
        if (block.bands !== undefined) {
          errors.push({ path: `${base}.bands`, message: 'bands допустимы только для band' })
        }
        const names = (Array.isArray(block.levels)
          ? [...block.levels, block.valueField]
          : [block.sourceField, block.targetField, block.valueField]).filter(Boolean)
        if (new Set(names).size !== names.length) {
          errors.push({
            path: Array.isArray(block.levels) ? `${base}.levels` : `${base}.targetField`,
            message: Array.isArray(block.levels)
              ? 'поля уровней и веса должны быть разными'
              : 'sourceField, targetField и valueField должны быть разными полями'
          })
        }
        if (block.aggregate && !['sum', 'avg', 'min', 'max', 'count'].includes(block.aggregate)) {
          errors.push({ path: `${base}.aggregate`, message: 'для sankey агрегат: sum, avg, min, max, count' })
        }
      } else if (type === 'heatmap') {
        // матрица «категория × категория × значение» (ADR-196)
        need('xField')
        need('yField')
        need('valueField')
        for (const field of ['lowField', 'highField', 'bands', 'levels', 'sourceField', 'targetField', 'dateField']) {
          if (block[field] !== undefined) {
            errors.push({ path: `${base}.${field}`, message: `${field} не используется в heatmap` })
          }
        }
        const same = [block.xField, block.yField, block.valueField].filter(Boolean)
        if (new Set(same).size !== same.length) {
          errors.push({ path: `${base}.chartType`, message: 'xField, yField и valueField должны быть разными полями' })
        }
      } else if (type === 'calendar') {
        // календарь: одна дата и одно значение на день (ADR-196)
        need('dateField')
        need('valueField')
        for (const field of ['xField', 'yField', 'seriesField', 'lowField', 'highField', 'bands', 'levels', 'sourceField', 'targetField']) {
          if (block[field] !== undefined) {
            errors.push({ path: `${base}.${field}`, message: `${field} не используется в calendar` })
          }
        }
      } else {
        need('xField')
        need('yField')
        if (block.sourceField !== undefined || block.targetField !== undefined || block.valueField !== undefined) {
          errors.push({
            path: `${base}.chartType`,
            message: 'sourceField/targetField/valueField допустимы только для sankey'
          })
        }
        if (block.lowField !== undefined || block.highField !== undefined) {
          errors.push({ path: `${base}.chartType`, message: 'lowField/highField допустимы только для band' })
        }
        if (block.levels !== undefined) {
          errors.push({ path: `${base}.levels`, message: 'levels допустимы только для sankey' })
        }
        if (block.bands !== undefined) {
          errors.push({ path: `${base}.bands`, message: 'bands допустимы только для band' })
        }
        if (type === 'pie' && block.seriesField) {
          warnings.push({ path: `${base}.seriesField`, message: 'круговая диаграмма показывает одну серию' })
        }
      }

      if (block.min !== undefined || block.max !== undefined || block.unit !== undefined) {
        if (type !== 'gauge') {
          warnings.push({ path: `${base}.chartType`, message: 'min/max/unit учитываются только у gauge' })
        }
      }
      if ((block.thresholds !== undefined || block.zoneColors !== undefined) && type !== 'gauge') {
        warnings.push({ path: `${base}.chartType`, message: 'thresholds/zoneColors учитываются только у gauge' })
      }

      const cols = (columnsByDataKey[block.dataKey] || []).map((c) => c.col)
      const known = new Set(cols.map((c) => c.field).filter(Boolean))
      if (known.size) {
        for (const field of ['xField', 'yField', 'sourceField', 'targetField', 'valueField', 'lowField', 'highField']) {
          if (!block[field]) continue
          if (!known.has(block[field])) {
            // диаграмма читает сырые строки набора и не обязана совпадать с колонками таблицы,
            // поэтому это предупреждение (опечатка), а не ошибка
            warnings.push({
              path: `${base}.${field}`,
              message:
                `поле «${block[field]}» не встречается в колонках таблицы этого набора — ` +
                `проверьте имя (для диаграммы это нормально, если колонка есть в SQL набора)`
            })
          }
        }
      }
    }
  })

  const allFields = new Set()
  for (const list of Object.values(columnsByDataKey)) {
    for (const { col } of list) if (col.field) allFields.add(col.field)
  }
  checkStyles(template?.styles, 'styles', allFields, errors, warnings, template?.styles?.palette || {})

  // Стили набора (ADR-91): действуют на блоки этого набора, блок может переопределить.
  // Поля для styles.columns берём из блоков набора; палитра — общая, из styles шаблона.
  for (const [key, ds] of Object.entries(template.datasets || {})) {
    if (!ds?.styles) continue
    const fields = new Set(
      (columnsByDataKey[key] || []).map(({ col }) => col.field).filter(Boolean)
    )
    checkStyles(ds.styles, `datasets.${key}.styles`, fields, errors, warnings, template?.styles?.palette || {})
  }

  // Автозагрузка (ADR-89): с выключенной автозагрузкой фоновые обновления не запустятся
  if (template.autoLoad === false) {
    if (Number(template.refreshSeconds) > 0) {
      warnings.push({
        path: 'autoLoad',
        message: 'refreshSeconds не сработает: данные загружаются только по кнопке (autoLoad: false)'
      })
    }
    if (template.live === true) {
      warnings.push({
        path: 'autoLoad',
        message: 'live не сработает: данные загружаются только по кнопке (autoLoad: false)'
      })
    }
  }

  // Высота блоков (ADR-85): у таблицы, диаграммы, KPI-карточки и легенды — пиксели или процент
  ;(template.blocks || []).forEach((block, i) => {
    // у рисунка height — высота картинки (24…600, проверена схемой), а не высота блока
    if (block.type === 'image') return
    if (block.type !== 'table' && block.type !== 'chart' && block.type !== 'kpi' && block.type !== 'legend') {
      if (block.height !== undefined) {
        errors.push({ path: `blocks.${i}.height`, message: 'height допустим только у таблицы и диаграммы' })
      }
      return
    }
    checkBlockHeight(block, `blocks.${i}`, errors)
  })

  return { errors, warnings }
}

export default validateTemplate
