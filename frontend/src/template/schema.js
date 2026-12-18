// Каноническая JSON Schema шаблона отчёта (v1).
// docs/template.schema.json генерируется из этого файла: npm run schema:json
export default {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://rep.local/template.schema.json",
  "title": "Report template v1",
  "description": "Декларативное описание отчёта: параметры, наборы данных, блоки (текст/таблица/диаграмма).",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "version",
    "id",
    "title",
    "blocks"
  ],
  "properties": {
    "version": {
      "enum": [
        1,
        2
      ],
      "description": "версия формата шаблона; старые версии сервер мигрирует при сохранении"
    },
    "id": {
      "type": "string",
      "pattern": "^[a-z0-9][a-z0-9_-]*$"
    },
    "title": {
      "type": "string",
      "minLength": 1
    },
    "description": {
      "type": "string"
    },
    "pageWidth": {
      "description": "ширина страницы отчёта: пиксели (640…3840) или full — вся ширина окна (ADR-181). По умолчанию 1400",
      "oneOf": [
        {
          "const": "full"
        },
        {
          "type": "integer",
          "minimum": 640,
          "maximum": 3840
        }
      ]
    },
    "params": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/param"
      }
    },
    "datasets": {
      "type": "object",
      "additionalProperties": {
        "$ref": "#/$defs/dataset"
      }
    },
    "connections": {
      "type": "object",
      "description": "источники данных: адреса, базы и учётные записи; пароль — только именем переменной окружения",
      "additionalProperties": {
        "$ref": "#/$defs/connection"
      }
    },
    "blocks": {
      "type": "array",
      "minItems": 1,
      "items": {
        "$ref": "#/$defs/block"
      }
    },
    "styles": {
      "$ref": "#/$defs/styles"
    },
    "public": {
      "type": "boolean",
      "description": "открывать отчёт по прямой ссылке без входа; важнее accessRoles (ADR-103)"
    },
    "accessRoles": {
      "type": "array",
      "maxItems": 20,
      "items": {
        "type": "string",
        "pattern": "^[a-z][a-z0-9_-]{1,31}$"
      },
      "description": "ключи ролей доступа (ADR-102): видеть отчёт может тот, у кого есть хотя бы одна из них; пусто — доступ всем авторизованным"
    },
    "autoLoad": {
      "type": "boolean",
      "description": "загружать данные при открытии отчёта; false — только по кнопке «Обновить» (ADR-89)"
    },
    "folder": {
      "type": "string",
      "description": "папка в каталоге отчётов"
    },
    "tags": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "теги каталога"
    },
    "refreshSeconds": {
      "type": "integer",
      "minimum": 0,
      "maximum": 3600,
      "description": "период автообновления данных на экране, секунды; 0 или отсутствие — выключено"
    },
    "live": {
      "type": "boolean",
      "description": "обновлять данные по событию с сервера (публикация шаблона) вместо опроса по таймеру"
    }
  },
  "$defs": {
    "blockHeight": {
      "description": "высота блока: число (px, 160…2000) или строка-процент от высоты окна (\"60%\")",
      "oneOf": [
        {
          "type": "integer",
          "minimum": 160,
          "maximum": 2000
        },
        {
          "type": "string",
          "pattern": "^(100|[1-9][0-9]?)%$"
        }
      ]
    },
    "param": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "name",
        "type"
      ],
      "properties": {
        "name": {
          "type": "string",
          "pattern": "^[a-z][a-z0-9_]*$"
        },
        "type": {
          "enum": [
            "date",
            "datetime",
            "int",
            "float",
            "text",
            "bool",
            "select"
          ]
        },
        "localToUtc": {
          "type": "boolean",
          "description": "значение date/datetime выбрано в локальной зоне и перед запросом переводится в UTC (ADR-219)"
        },
        "calc": {
          "type": "string",
          "minLength": 1,
          "description": "расчет значения параметра date/datetime перед подстановкой: value+3h, value-1d и т.п. (ADR-236)"
        },
        "label": {
          "type": "string"
        },
        "required": {
          "type": "boolean"
        },
        "default": {
          "type": [
            "string",
            "number",
            "boolean"
          ]
        },
        "options": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "value",
              "label"
            ],
            "properties": {
              "value": {
                "type": [
                  "string",
                  "number"
                ]
              },
              "label": {
                "type": "string"
              }
            }
          }
        },
        "emptyOption": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "value",
            "label"
          ],
          "properties": {
            "value": {
              "type": [
                "string",
                "number",
                "boolean"
              ]
            },
            "label": {
              "type": "string",
              "minLength": 1
            }
          }
        },
        "source": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "kind"
          ],
          "properties": {
            "kind": {
              "enum": [
                "date",
                "datetime",
                "static",
                "lookup"
              ]
            },
            "queryId": {
              "type": "string",
              "minLength": 1
            },
            "options": {
              "type": "array",
              "minItems": 1,
              "items": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "value",
                  "label"
                ],
                "properties": {
                  "value": {
                    "type": [
                      "string",
                      "number"
                    ]
                  },
                  "label": {
                    "type": "string"
                  }
                }
              }
            },
            "dependsOn": {
              "type": "string",
              "minLength": 1
            },
            "dataset": {
              "type": "string",
              "minLength": 1,
              "description": "набор из datasets, откуда берутся значения справочника (SQL и соединение — там же)"
            }
          }
        },
        "multiple": {
          "type": "boolean"
        }
      }
    },
    "dataset": {
      "type": "object",
      "additionalProperties": false,
      "description": "набор данных: ровно одно из sql (PostgreSQL), rest (REST-сервис) или join (объединение двух наборов, ADR-104)",
      "properties": {
        "sql": {
          "type": "string",
          "minLength": 1
        },
        "rest": {
          "$ref": "#/$defs/rest"
        },
        "join": {
          "$ref": "#/$defs/join"
        },
        "connection": {
          "type": "string",
          "minLength": 1,
          "description": "ключ источника из блока connections; пусто — сервер по умолчанию"
        },
        "params": {
          "type": "object",
          "additionalProperties": {
            "type": "string"
          }
        },
        "styles": {
          "$ref": "#/$defs/styles",
          "description": "стили таблиц этого набора (ADR-91); блок может переопределить"
        }
      }
    },
    "rest": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "path",
        "columns"
      ],
      "properties": {
        "path": {
          "type": "string",
          "pattern": "^/",
          "description": "путь запроса относительно baseUrl источника"
        },
        "method": {
          "enum": [
            "GET",
            "POST"
          ],
          "description": "метод запроса; по умолчанию GET (ADR-117)"
        },
        "query": {
          "type": "object",
          "additionalProperties": {
            "type": "string"
          },
          "description": "query-параметры запроса: литералы или плейсхолдеры $набор.колонка (ADR-117)"
        },
        "body": {
          "description": "шаблон тела POST: произвольный JSON с плейсхолдерами $набор.колонка (ADR-117)"
        },
        "headers": {
          "type": "object",
          "additionalProperties": {
            "type": "string"
          },
          "description": "доп. заголовки набора: значения могут содержать плейсхолдеры $набор.колонка (ADR-118)"
        },
        "dependsOn": {
          "type": "array",
          "maxItems": 8,
          "items": {
            "type": "string",
            "minLength": 1
          },
          "description": "наборы, из которых берутся значения для query/body (ADR-117)"
        },
        "dedupe": {
          "type": "boolean",
          "description": "не повторять одинаковые элементы при развороте массива из набора (ADR-217)"
        },
        "rowsPath": {
          "type": "string",
          "description": "путь к массиву строк в ответе: items, data.rows; пусто — корень (ADR-104)"
        },
        "columns": {
          "type": "array",
          "minItems": 1,
          "items": {
            "$ref": "#/$defs/restColumn"
          }
        },
        "page": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "param"
          ],
          "description": "постраничный REST: сервис отдаёт страницами, набор собирает их до лимита (ADR-104)",
          "properties": {
            "mode": {
              "enum": [
                "page",
                "offset"
              ],
              "description": "page — номер страницы, offset — смещение (ADR-108)"
            },
            "param": {
              "type": "string",
              "minLength": 1
            },
            "sizeParam": {
              "type": "string"
            },
            "size": {
              "type": "integer",
              "minimum": 1,
              "maximum": 50000
            },
            "maxPages": {
              "type": "integer",
              "minimum": 1,
              "maximum": 1000
            },
            "start": {
              "type": "integer",
              "minimum": 0
            }
          }
        }
      }
    },
    "restColumn": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "field"
      ],
      "properties": {
        "field": {
          "type": "string",
          "minLength": 1
        },
        "path": {
          "type": "string",
          "pattern": "^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+)(?:\.(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+))*$",
          "description": "путь к значению в элементе ответа: ключи и числовые индексы через точку (ADR-214); пусто — field"
        },
        "type": {
          "enum": [
            "text",
            "int",
            "float",
            "date",
            "datetime",
            "bool"
          ]
        },
        "title": {
          "type": "string"
        },
        "as": {
          "type": "string"
        }
      }
    },
    "join": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "left",
        "right",
        "on",
        "columns"
      ],
      "properties": {
        "left": {
          "$ref": "#/$defs/joinSide"
        },
        "right": {
          "$ref": "#/$defs/joinSide"
        },
        "on": {
          "type": "array",
          "minItems": 1,
          "maxItems": 4,
          "items": {
            "$ref": "#/$defs/joinKey"
          }
        },
        "type": {
          "enum": [
            "inner",
            "left"
          ]
        },
        "columns": {
          "type": "array",
          "minItems": 1,
          "items": {
            "$ref": "#/$defs/joinColumn"
          }
        }
      }
    },
    "joinSide": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "dataset"
      ],
      "properties": {
        "dataset": {
          "type": "string",
          "minLength": 1
        }
      }
    },
    "joinKey": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "left",
        "right"
      ],
      "properties": {
        "left": {
          "type": "string",
          "minLength": 1
        },
        "right": {
          "type": "string",
          "minLength": 1
        },
        "type": {
          "enum": [
            "text",
            "int",
            "float",
            "date",
            "datetime"
          ]
        }
      }
    },
    "joinColumn": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "field"
      ],
      "properties": {
        "field": {
          "type": "string",
          "minLength": 1
        },
        "as": {
          "type": "string"
        },
        "title": {
          "type": "string"
        },
        "type": {
          "enum": [
            "text",
            "int",
            "float",
            "date",
            "datetime",
            "bool"
          ]
        }
      }
    },
    "connection": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "kind": {
          "enum": [
            "postgres",
            "rest"
          ],
          "description": "тип источника: postgres или rest (ADR-104)"
        },
        "host": {
          "type": "string",
          "minLength": 1
        },
        "port": {
          "type": [
            "string",
            "integer"
          ]
        },
        "database": {
          "type": "string",
          "minLength": 1
        },
        "user": {
          "type": "string",
          "minLength": 1
        },
        "passwordEnv": {
          "type": "string",
          "pattern": "^[A-Za-z_][A-Za-z0-9_]*$",
          "description": "имя переменной окружения с паролем: сам пароль в шаблоне не хранится"
        },
        "schema": {
          "type": "string",
          "pattern": "^(\\$\\{[A-Za-z_][A-Za-z0-9_]*\\}|[A-Za-z_][A-Za-z0-9_]*)$",
          "description": "схема сессии или подстановка ${ИМЯ_ПЕРЕМЕННОЙ}"
        },
        "sslmode": {
          "enum": [
            "disable",
            "allow",
            "prefer",
            "require",
            "verify-ca",
            "verify-full"
          ]
        },
        "sslMode": {
          "enum": [
            "disable",
            "allow",
            "prefer",
            "require",
            "verify-ca",
            "verify-full"
          ]
        },
        "connectTimeout": {
          "type": "integer",
          "minimum": 1,
          "maximum": 120
        },
        "statementTimeoutMs": {
          "type": "integer",
          "minimum": 0,
          "maximum": 600000
        },
        "headers": {
          "type": "object",
          "additionalProperties": {
            "type": "string"
          },
          "description": "заголовки REST-запроса; секреты — только через ${ENV} (ADR-104)"
        },
        "timeoutMs": {
          "type": "integer",
          "minimum": 100,
          "maximum": 600000,
          "description": "таймаут ответа REST-источника, мс (ADR-194): до 10 минут; приложение ждёт не меньше"
        },
        "cacheSeconds": {
          "type": "integer",
          "minimum": 0,
          "maximum": 3600
        },
        "baseUrl": {
          "type": "string",
          "minLength": 1,
          "description": "для kind=rest: адрес API"
        },
        "headers": {
          "type": "object"
        },
        "tokenEnv": {
          "type": "string",
          "pattern": "^[A-Za-z_][A-Za-z0-9_]*$"
        },
        "auth": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "type"
          ],
          "description": "аутентификация REST-источника: BASIC, логин и пароль только из окружения (ADR-121)",
          "properties": {
            "type": {
              "enum": [
                "basic",
                "kerberos"
              ]
            },
            "ccache": {
              "type": "string",
              "minLength": 1,
              "description": "путь к ccache Kerberos (ADR-122); пусто — из окружения при вызове"
            },
            "krb5Config": {
              "type": "string",
              "minLength": 1,
              "description": "путь к krb5.conf (ADR-122); пусто — системный"
            },
            "spn": {
              "type": "string",
              "minLength": 1,
              "description": "SPN сервиса для Kerberos, например HTTP@crm.example; пусто — HTTP@<host> (ADR-122)"
            },
            "userEnv": {
              "type": "string",
              "pattern": "^[A-Za-z_][A-Za-z0-9_]*$"
            },
            "passwordEnv": {
              "type": "string",
              "pattern": "^[A-Za-z_][A-Za-z0-9_]*$"
            }
          }
        }
      }
    },
    "column": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "title"
      ],
      "properties": {
        "field": {
          "type": "string",
          "minLength": 1
        },
        "title": {
          "type": "string",
          "minLength": 1
        },
        "key": {
          "type": "string",
          "pattern": "^[A-Za-z_][A-Za-z0-9_]*$",
          "description": "уникальный ключ колонки для ссылок из expression других колонок (ADR-230)"
        },
        "group": {
          "type": "boolean"
        },
        "groupTogether": {
          "type": "boolean",
          "description": "войти в группу предыдущей групповой колонки: пара значений образует один уровень (ADR-212)"
        },
        "groupWith": {
          "type": "string",
          "minLength": 1,
          "description": "поле (или key/заголовок) групповой колонки выше по таблице, в уровень которой входит эта групповая колонка (ADR-232)"
        },
        "subtotal": {
          "type": "boolean"
        },
        "hideInSubtotal": {
          "type": "boolean",
          "description": "не выводить колонку (групповую) в строках подытогов и общего итога; ADR-228"
        },
        "hidden": {
          "type": "boolean"
        },
        "wrap": {
          "type": "boolean",
          "description": "показывать текст ячейки в несколько строк вместо обрезки многоточием (ADR-199)"
        },
        "aggregate": {
          "enum": [
            "sum",
            "avg",
            "min",
            "max",
            "count",
            "countDistinct"
          ]
        },
        "aggregateFallback": {
          "type": "string",
          "minLength": 1,
          "description": "выражение для итога группы, если агрегат пуст (нужны expression и aggregate; ADR-231)"
        },
        "nullText": {
          "oneOf": [
            {
              "type": "string"
            },
            {
              "type": "number"
            }
          ],
          "description": "что выводить в пустой ячейке колонки вместо «—»/пусто: строка или число (число форматируется по формату колонки; ADR-234)"
        },
        "groupTotal": {
          "type": "boolean",
          "description": "в детальных строках показывать итог ближайшей группы (нужен aggregate или expression; ADR-221)"
        },
        "groupTotalLevel": {
          "type": "string",
          "minLength": 1,
          "description": "поле групповой колонки, итог которой показывать в колонке (вышестоящий уровень; ADR-224)"
        },
        "aggregateText": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "текст в строках итогов вместо суммы; {value} — значение группы (ADR-190); до 200 символов (ADR-203)"
        },
        "aggregate_text": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "синоним aggregateText (ADR-190); до 200 символов (ADR-203)"
        },
        "expression": {
          "type": "string",
          "minLength": 1
        },
        "format": {
          "$ref": "#/$defs/formatSpec"
        },
        "type": {
          "enum": [
            "int",
            "float",
            "text",
            "date",
            "bool"
          ]
        },
        "decimals": {
          "type": "integer",
          "minimum": 0,
          "maximum": 6
        },
        "width": {
          "type": "integer",
          "minimum": 40,
          "maximum": 2000
        },
        "align": {
          "enum": [
            "left",
            "right",
            "center"
          ]
        },
        "children": {
          "type": "array",
          "minItems": 1,
          "items": {
            "$ref": "#/$defs/column"
          }
        },
        "style": {
          "$ref": "#/$defs/columnStyle"
        }
      }
    },
    "textBlock": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "text"
      ],
      "properties": {
        "type": {
          "const": "text"
        },
        "text": {
          "type": "string",
          "minLength": 1
        },
        "dataKey": {
          "type": "string",
          "minLength": 1,
          "description": "набор из datasets, откуда берётся строка для {{data.<колонка>}} (ADR-101)"
        },
        "width": {
          "enum": [
            "full",
            "half"
          ],
          "description": "устаревшая пара ширин: full = 12, half = 6; новая раскладка — span (ADR-96)"
        },
        "card": {
          "type": "boolean",
          "description": "оформление карточки: фон, рамка, скругление и внутренние отступы у блока"
        },
        "span": {
          "type": "integer",
          "minimum": 1,
          "maximum": 12,
          "description": "ширина блока в 12-колоночной сетке: 12 — вся строка, 6 — половина, 4 — треть (ADR-96)"
        }
      }
    },
    "tableBlock": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "dataKey",
        "columns"
      ],
      "properties": {
        "type": {
          "const": "table"
        },
        "dataKey": {
          "type": "string",
          "minLength": 1
        },
        "title": {
          "type": "string",
          "minLength": 1
        },
        "height": {
          "$ref": "#/$defs/blockHeight"
        },
        "detailOrder": {
          "type": "array",
          "minItems": 1,
          "maxItems": 4,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "field"
            ],
            "properties": {
              "field": {
                "type": "string",
                "minLength": 1
              },
              "dir": {
                "type": "string",
                "enum": [
                  "asc",
                  "desc"
                ]
              }
            }
          },
          "description": "порядок деталей при раскрытии группы (только с aggregate)"
        },
        "grandTotalLabel": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "название строки общего итога (по умолчанию «ИТОГО») — ADR-188; до 200 символов (ADR-203)"
        },
        "subtotalLabel": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "название строки подытога; {value} заменяется значением группы (по умолчанию «Итого {value}») — ADR-188"
        },
        "sort": {
          "type": "array",
          "minItems": 1,
          "maxItems": 4,
          "description": "сортировка строк таблицы: первое правило — главное (ADR-183). Поле — данные или заголовок вычисляемой колонки",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "field"
            ],
            "properties": {
              "field": {
                "type": "string",
                "minLength": 1
              },
              "dir": {
                "type": "string",
                "enum": [
                  "asc",
                  "desc"
                ]
              }
            }
          }
        },
        "aggregate": {
          "type": "object",
          "additionalProperties": false,
          "required": [
            "groupBy",
            "measures"
          ],
          "properties": {
            "groupBy": {
              "type": "array",
              "minItems": 1,
              "items": {
                "type": "string",
                "minLength": 1
              }
            },
            "measures": {
              "type": "array",
              "minItems": 1,
              "items": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "field",
                  "agg"
                ],
                "properties": {
                  "field": {
                    "type": "string",
                    "minLength": 1
                  },
                  "agg": {
                    "enum": [
                      "sum",
                      "avg",
                      "min",
                      "max",
                      "count"
                    ]
                  }
                }
              }
            }
          }
        },
        "collapsible": {
          "type": "boolean"
        },
        "grandTotal": {
          "type": "boolean"
        },
        "nullText": {
          "type": "string"
        },
        "width": {
          "enum": [
            "full",
            "half"
          ],
          "description": "устаревшая пара ширин: full = 12, half = 6; новая раскладка — span (ADR-96)"
        },
        "card": {
          "type": "boolean",
          "description": "оформление карточки: фон, рамка, скругление и внутренние отступы у блока"
        },
        "span": {
          "type": "integer",
          "minimum": 1,
          "maximum": 12,
          "description": "ширина блока в 12-колоночной сетке: 12 — вся строка, 6 — половина, 4 — треть (ADR-96)"
        },
        "columns": {
          "type": "array",
          "minItems": 1,
          "items": {
            "$ref": "#/$defs/column"
          }
        },
        "styles": {
          "$ref": "#/$defs/styles"
        },
        "rules": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/rule"
          }
        },
        "drill": {
          "$ref": "#/$defs/drill"
        }
      }
    },
    "chartBlock": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "dataKey",
        "chartType"
      ],
      "properties": {
        "type": {
          "const": "chart"
        },
        "dataKey": {
          "type": "string",
          "minLength": 1
        },
        "chartType": {
          "enum": [
            "line",
            "bar",
            "pie",
            "area",
            "scatter",
            "gauge",
            "sankey",
            "band",
            "sparkline",
            "heatmap",
            "calendar"
          ]
        },
        "dateField": {
          "type": "string",
          "minLength": 1,
          "description": "для chartType=calendar: поле с датой (YYYY-MM-DD) — ADR-196"
        },
        "showValues": {
          "type": "boolean",
          "description": "для chartType=heatmap: подписывать значения в ячейках — ADR-196"
        },
        "orientation": {
          "enum": [
            "vertical",
            "horizontal"
          ],
          "description": "для bar: horizontal — категории по вертикали, значения по горизонтали (bullet)"
        },
        "reference": {
          "description": "опорная линия плана/норматива: число или {value, label, color}",
          "oneOf": [
            {
              "type": "number"
            },
            {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "value"
              ],
              "properties": {
                "value": {
                  "type": "number"
                },
                "label": {
                  "type": "string"
                },
                "color": {
                  "$ref": "#/$defs/color"
                }
              }
            }
          ]
        },
        "showValues": {
          "type": "boolean",
          "description": "подписи значений у горизонтальных полос"
        },
        "area": {
          "type": "boolean",
          "description": "для sparkline: заливка под линией"
        },
        "smooth": {
          "type": "boolean"
        },
        "xField": {
          "type": "string",
          "minLength": 1
        },
        "yField": {
          "type": "string",
          "minLength": 1
        },
        "seriesField": {
          "type": "string"
        },
        "sourceField": {
          "type": "string",
          "minLength": 1
        },
        "targetField": {
          "type": "string",
          "minLength": 1
        },
        "height": {
          "$ref": "#/$defs/blockHeight"
        },
        "bands": {
          "type": "array",
          "minItems": 1,
          "maxItems": 4,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["lowField", "highField"],
            "properties": {
              "lowField": { "type": "string", "minLength": 1 },
              "highField": { "type": "string", "minLength": 1 },
              "color": { "type": "string", "minLength": 1 },
              "name": { "type": "string", "minLength": 1 }
            }
          },
          "description": "band: несколько коридоров {lowField, highField, color?, name?}"
        },
        "levels": {
          "type": "array",
          "minItems": 2,
          "maxItems": 4,
          "items": {
            "type": "string",
            "minLength": 1
          },
          "description": "sankey: цепочка уровней (регион → категория → товар); заменяет sourceField/targetField"
        },
        "valueField": {
          "type": "string",
          "minLength": 1
        },
        "min": {
          "type": "number"
        },
        "max": {
          "type": "number"
        },
        "donut": {
          "type": "boolean",
          "description": "для pie: кольцо вместо полного круга (итерация 2 дашборда)"
        },
        "centerField": {
          "type": "string",
          "minLength": 1,
          "description": "для pie/donut: поле, чьё значение показывается числом в центре"
        },
        "target": {
          "type": "number",
          "description": "цель (план): в центре кольца показывается доля от цели в процентах"
        },
        "goalField": {
          "type": "string",
          "minLength": 1,
          "description": "поле цели в наборе: сумма целей по строкам заменяет target (у sankey targetField — целевой узел, поэтому имя другое)"
        },
        "referenceField": {
          "type": "string",
          "minLength": 1,
          "description": "поле опорной линии по каждой категории (bar): свой план у каждой полосы"
        },
        "semi": {
          "type": "boolean",
          "description": "для gauge: полукольцо 180° вместо полного"
        },
        "showLimits": {
          "type": "boolean",
          "description": "для gauge: подписи нижней и верхней границы шкалы"
        },
        "unit": {
          "type": "string",
          "maxLength": 8
        },
        "lowField": {
          "type": "string",
          "minLength": 1
        },
        "highField": {
          "type": "string",
          "minLength": 1
        },
        "bandColor": {
          "$ref": "#/$defs/color"
        },
        "thresholds": {
          "type": "array",
          "minItems": 2,
          "maxItems": 8,
          "items": {
            "type": "number"
          }
        },
        "zoneColors": {
          "type": "array",
          "minItems": 3,
          "maxItems": 9,
          "items": {
            "$ref": "#/$defs/color"
          }
        },
        "aggregate": {
          "enum": [
            "sum",
            "avg",
            "min",
            "max",
            "count",
            "countDistinct"
          ]
        },
        "drill": {
          "$ref": "#/$defs/drill"
        },
        "title": {
          "type": "string"
        },
        "width": {
          "enum": [
            "full",
            "half"
          ],
          "description": "устаревшая пара ширин: full = 12, half = 6; новая раскладка — span (ADR-96)"
        },
        "card": {
          "type": "boolean",
          "description": "оформление карточки: фон, рамка, скругление и внутренние отступы у блока"
        },
        "span": {
          "type": "integer",
          "minimum": 1,
          "maximum": 12,
          "description": "ширина блока в 12-колоночной сетке: 12 — вся строка, 6 — половина, 4 — треть (ADR-96)"
        }
      }
    },
    "block": {
      "oneOf": [
        {
          "$ref": "#/$defs/textBlock"
        },
        {
          "$ref": "#/$defs/tableBlock"
        },
        {
          "$ref": "#/$defs/chartBlock"
        },
        {
          "$ref": "#/$defs/kpiBlock"
        },
        {
          "$ref": "#/$defs/legendBlock"
        },
        {
          "$ref": "#/$defs/imageBlock"
        }
      ]
    },
    "legendBlock": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "items"
      ],
      "properties": {
        "type": {
          "const": "legend"
        },
        "title": {
          "type": "string",
          "minLength": 1
        },
        "forDataKey": {
          "type": "string",
          "description": "набор, серии которого фильтруются кликом по маркеру"
        },
        "items": {
          "type": "array",
          "minItems": 1,
          "maxItems": 12,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "label"
            ],
            "properties": {
              "label": {
                "type": "string",
                "minLength": 1
              },
              "color": {
                "$ref": "#/$defs/color"
              },
              "shape": {
                "enum": [
                  "square",
                  "line",
                  "circle"
                ]
              },
              "series": {
                "type": "string",
                "description": "имя серии для фильтрации, если отличается от подписи"
              }
            }
          }
        },
        "height": {
          "$ref": "#/$defs/blockHeight"
        },
        "width": {
          "enum": [
            "full",
            "half"
          ]
        },
        "card": {
          "type": "boolean"
        },
        "span": {
          "type": "integer",
          "minimum": 1,
          "maximum": 12
        }
      }
    },
    "imageBlock": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "src",
        "alt"
      ],
      "properties": {
        "type": {
          "const": "image"
        },
        "title": {
          "type": "string",
          "minLength": 1
        },
        "src": {
          "type": "string",
          "pattern": "^/api/assets/[a-z0-9]{16}$",
          "description": "рисунок из хранилища сервера: /api/assets/{id} (ADR-169)"
        },
        "alt": {
          "type": "string",
          "minLength": 1,
          "maxLength": 200,
          "description": "текст для незрячих и для случая, когда картинка не загрузилась"
        },
        "height": {
          "type": "integer",
          "minimum": 24,
          "maximum": 600,
          "description": "высота рисунка в пикселях; ширина подстраивается по пропорциям"
        },
        "fit": {
          "enum": [
            "contain",
            "cover"
          ],
          "description": "contain — целиком в рамке, cover — заполнить рамку с обрезкой"
        },
        "align": {
          "enum": [
            "left",
            "center",
            "right"
          ]
        },
        "link": {
          "type": "string",
          "pattern": "^https?://",
          "description": "куда ведёт клик по рисунку (открывается в новой вкладке)"
        },
        "card": {
          "type": "boolean",
          "description": "оформление карточки: фон, рамка, скругление и внутренние отступы"
        },
        "span": {
          "type": "integer",
          "minimum": 1,
          "maximum": 12,
          "description": "ширина блока в 12-колоночной сетке (ADR-96)"
        },
        "styles": {
          "$ref": "#/$defs/styles"
        }
      }
    },
    "kpiBlock": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "dataKey"
      ],
      "properties": {
        "type": {
          "const": "kpi"
        },
        "items": {
          "type": "array",
          "minItems": 1,
          "maxItems": 12,
          "description": "несколько показателей в одном блоке: каждая карточка со своими полями (ADR-164)",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "valueField"
            ],
            "properties": {
              "title": {
                "type": "string",
                "minLength": 1
              },
              "valueField": {
                "type": "string",
                "minLength": 1
              },
              "compareField": {
                "type": "string",
                "minLength": 1
              },
              "compareLabel": {
                "type": "string",
                "minLength": 1
              },
              "deltaField": {
                "type": "string",
                "minLength": 1
              },
              "sparkField": {
                "type": "string",
                "minLength": 1
              },
              "unit": {
                "type": "string"
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 6
              },
              "goodWhen": {
                "enum": [
                  "up",
                  "down"
                ]
              }
            }
          }
        },
        "dataKey": {
          "type": "string",
          "minLength": 1
        },
        "title": {
          "type": "string",
          "minLength": 1
        },
        "valueField": {
          "type": "string",
          "minLength": 1,
          "description": "поле с текущим значением (первая строка набора)"
        },
        "compareField": {
          "type": "string",
          "minLength": 1,
          "description": "поле для сравнения: план, лучший результат, прошлый период"
        },
        "compareLabel": {
          "type": "string",
          "minLength": 1
        },
        "deltaField": {
          "type": "string",
          "minLength": 1,
          "description": "готовое отклонение в процентах из набора; иначе считается из valueField/compareField"
        },
        "sparkField": {
          "type": "string",
          "minLength": 1,
          "description": "поле для спарклайна; по умолчанию — valueField"
        },
        "sparkDataKey": {
          "type": "string",
          "minLength": 1,
          "description": "набор для ряда спарклайна, если значение и тренд лежат в разных наборах"
        },
        "unit": {
          "type": "string"
        },
        "decimals": {
          "type": "integer",
          "minimum": 0,
          "maximum": 6
        },
        "goodWhen": {
          "enum": [
            "up",
            "down"
          ],
          "description": "рост значения хорош (up) или плох (down)"
        },
        "height": {
          "$ref": "#/$defs/blockHeight"
        },
        "width": {
          "enum": [
            "full",
            "half"
          ]
        },
        "card": {
          "type": "boolean",
          "description": "оформление карточки: фон, рамка, скругление и внутренние отступы у блока"
        },
        "span": {
          "type": "integer",
          "minimum": 1,
          "maximum": 12
        }
      }
    },
    "color": {
      "type": "string",
      "pattern": "^#[0-9a-fA-F]{3}$|^#[0-9a-fA-F]{6}$|^transparent$"
    },
    "padding": {
      "type": "string",
      "pattern": "^\\d{1,2}px( \\d{1,2}px){0,3}$"
    },
    "styleObject": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "font": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "family": {
              "enum": [
                "system-ui",
                "Inter",
                "Roboto",
                "Arial",
                "Georgia",
                "Times New Roman",
                "Courier New",
                "monospace"
              ]
            },
            "size": {
              "type": "integer",
              "minimum": 8,
              "maximum": 32
            },
            "weight": {
              "enum": [
                300,
                400,
                500,
                600,
                700,
                800
              ]
            },
            "style": {
              "enum": [
                "normal",
                "italic"
              ]
            },
            "lineHeight": {
              "type": "number",
              "minimum": 1,
              "maximum": 2
            }
          }
        },
        "colors": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "text": {
              "$ref": "#/$defs/colorToken"
            },
            "background": {
              "$ref": "#/$defs/colorToken"
            },
            "border": {
              "$ref": "#/$defs/colorToken"
            }
          }
        },
        "align": {
          "enum": [
            "left",
            "right",
            "center"
          ]
        },
        "verticalAlign": {
          "enum": [
            "top",
            "middle",
            "bottom"
          ]
        },
        "padding": {
          "$ref": "#/$defs/padding"
        }
      }
    },
    "layout": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "rowHeight": {
          "type": "integer",
          "minimum": 16,
          "maximum": 120
        },
        "headerHeight": {
          "type": "integer",
          "minimum": 16,
          "maximum": 120
        },
        "subtotalHeight": {
          "type": "integer",
          "minimum": 16,
          "maximum": 120
        },
        "grandtotalHeight": {
          "type": "integer",
          "minimum": 16,
          "maximum": 120
        },
        "cellPadding": {
          "$ref": "#/$defs/padding"
        },
        "borders": {
          "enum": [
            "none",
            "horizontal",
            "grid"
          ]
        },
        "zebra": {
          "type": "boolean"
        },
        "stripeColor": {
          "$ref": "#/$defs/colorToken"
        },
        "tableLayout": {
          "enum": [
            "auto",
            "fixed"
          ]
        },
        "numericAlign": {
          "enum": [
            "right",
            "left",
            "center",
            "inherit"
          ]
        }
      }
    },
    "styles": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "preset": {
          "enum": [
            "default",
            "compact",
            "print",
            "dark"
          ]
        },
        "font": {
          "$ref": "#/$defs/styleObject/properties/font"
        },
        "colors": {
          "$ref": "#/$defs/styleObject/properties/colors"
        },
        "layout": {
          "$ref": "#/$defs/layout"
        },
        "header": {
          "$ref": "#/$defs/styleObject"
        },
        "body": {
          "$ref": "#/$defs/styleObject"
        },
        "subtotal": {
          "$ref": "#/$defs/styleObject"
        },
        "grandtotal": {
          "$ref": "#/$defs/styleObject"
        },
        "columns": {
          "type": "object",
          "additionalProperties": {
            "$ref": "#/$defs/columnStyle"
          }
        },
        "palette": {
          "$ref": "#/$defs/palette"
        }
      }
    },
    "columnStyle": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "width": {
          "oneOf": [
            {
              "type": "integer",
              "minimum": 40,
              "maximum": 2000
            },
            {
              "type": "string",
              "pattern": "^([1-9]|[1-9][0-9]|100)%$"
            }
          ]
        },
        "minWidth": {
          "type": "integer",
          "minimum": 20,
          "maximum": 2000
        },
        "maxWidth": {
          "type": "integer",
          "minimum": 20,
          "maximum": 4000
        },
        "align": {
          "enum": [
            "left",
            "right",
            "center"
          ]
        },
        "font": {
          "$ref": "#/$defs/styleObject/properties/font"
        },
        "colors": {
          "$ref": "#/$defs/styleObject/properties/colors"
        },
        "padding": {
          "$ref": "#/$defs/padding"
        },
        "format": {
          "$ref": "#/$defs/formatSpec"
        },
        "headerAlign": {
          "enum": [
            "left",
            "right",
            "center"
          ]
        }
      }
    },
    "formatObject": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "style": {
          "enum": [
            "number",
            "integer",
            "percent",
            "currency",
            "date"
          ]
        },
        "decimals": {
          "type": "integer",
          "minimum": 0,
          "maximum": 6
        },
        "group": {
          "type": "string",
          "maxLength": 3
        },
        "decimal": {
          "type": "string",
          "maxLength": 1
        },
        "prefix": {
          "type": "string",
          "maxLength": 4
        },
        "suffix": {
          "type": "string",
          "maxLength": 4
        },
        "negative": {
          "enum": [
            "minus",
            "parentheses"
          ]
        },
        "pattern": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40,
          "description": "шаблон даты: YYYY, YY, MM, M, DD, D, HH, H, mm, ss и разделители (ADR-88)"
        },
        "utcToLocal": {
          "type": "boolean",
          "description": "переводить время с явной зоной (Z/+03:00) в локальную зону браузера (ADR-218)"
        }
      }
    },
    "formatSpec": {
      "oneOf": [
        {
          "enum": [
            "number",
            "integer",
            "percent",
            "currency",
            "date"
          ]
        },
        {
          "$ref": "#/$defs/formatObject"
        }
      ]
    },
    "condition": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "column": {
          "type": "string",
          "minLength": 1
        },
        "op": {
          "enum": [
            "=",
            "!=",
            ">",
            ">=",
            "<",
            "<=",
            "between",
            "empty",
            "notEmpty",
            "contains"
          ]
        },
        "value": {
          "type": [
            "number",
            "string",
            "boolean",
            "array"
          ]
        },
        "all": {
          "type": "array",
          "minItems": 2,
          "maxItems": 5,
          "items": {
            "$ref": "#/$defs/conditionLeaf"
          }
        },
        "any": {
          "type": "array",
          "minItems": 2,
          "maxItems": 5,
          "items": {
            "$ref": "#/$defs/conditionLeaf"
          }
        }
      }
    },
    "conditionLeaf": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "column",
        "op"
      ],
      "properties": {
        "column": {
          "type": "string",
          "minLength": 1
        },
        "op": {
          "enum": [
            "=",
            "!=",
            ">",
            ">=",
            "<",
            "<=",
            "between",
            "empty",
            "notEmpty",
            "contains"
          ]
        },
        "value": {
          "type": [
            "number",
            "string",
            "boolean",
            "array"
          ]
        }
      }
    },
    "rule": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "when",
        "apply"
      ],
      "properties": {
        "when": {
          "$ref": "#/$defs/condition"
        },
        "apply": {
          "$ref": "#/$defs/styleObject"
        },
        "scope": {
          "enum": [
            "cell",
            "row"
          ]
        },
        "target": {
          "type": "string",
          "minLength": 1
        },
        "zones": {
          "type": "array",
          "minItems": 1,
          "items": {
            "enum": [
              "detail",
              "subtotal",
              "grandtotal"
            ]
          }
        },
        "priority": {
          "type": "integer",
          "minimum": -100,
          "maximum": 100
        }
      }
    },
    "palette": {
      "type": "object",
      "additionalProperties": {
        "$ref": "#/$defs/color"
      }
    },
    "colorToken": {
      "oneOf": [
        {
          "$ref": "#/$defs/color"
        },
        {
          "type": "string",
          "pattern": "^[a-z][a-zA-Z0-9_]*$"
        }
      ]
    },
    "drill": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "report"
      ],
      "properties": {
        "report": {
          "type": "string",
          "minLength": 1
        },
        "label": {
          "type": "string"
        },
        "params": {
          "type": "object",
          "additionalProperties": {
            "type": "string"
          }
        }
      }
    }
  }
}
