#include "validate.h"

#include <functional>

#include "dates_expr.h"
#include "template_migrate.h"

#include <algorithm>
#include <cctype>
#include <map>
#include <regex>
#include <set>
#include <sstream>

namespace rep {

// Ограничение глубины цепочки объединений (ADR-111), совпадает с клиентом.
static constexpr int kMaxJoinDepth = 8;

namespace {
bool CheckParamCalcSyntax(const std::string &expr, std::string &error) {
    size_t b = 0, e = expr.size();
    while (b < e && std::isspace(static_cast<unsigned char>(expr[b]))) ++b;
    while (e > b && std::isspace(static_cast<unsigned char>(expr[e - 1]))) --e;
    const std::string s = expr.substr(b, e - b);
    if (s.rfind("value", 0) != 0) {
        error = "ожидается value и смещения: «" + s + "»";
        return false;
    }
    size_t i = 5;
    while (i < s.size() && std::isspace(static_cast<unsigned char>(s[i]))) ++i;
    while (i < s.size()) {
        const char sign = s[i];
        if (sign != '+' && sign != '-') {
            error = "не разобрано «" + s.substr(i) + "»: ожидается смещение вида +3h, -1d, +30min";
            return false;
        }
        size_t j = i + 1;
        while (j < s.size() && std::isspace(static_cast<unsigned char>(s[j]))) ++j;
        size_t digits = 0;
        while (j < s.size() && std::isdigit(static_cast<unsigned char>(s[j]))) {
            ++j;
            ++digits;
        }
        if (digits == 0) {
            error = "не разобрано «" + s.substr(i) + "»: ожидается смещение вида +3h, -1d, +30min";
            return false;
        }
        while (j < s.size() && std::isspace(static_cast<unsigned char>(s[j]))) ++j;
        if (s.compare(j, 3, "min") == 0) {
            j += 3;
        } else if (j < s.size() && (s[j] == 'h' || s[j] == 'd' || s[j] == 'w' || s[j] == 'm' || s[j] == 'y')) {
            ++j;
        } else {
            error = "не разобрано «" + s.substr(i) + "»: ожидается смещение вида +3h, -1d, +30min";
            return false;
        }
        i = j;
        while (i < s.size() && std::isspace(static_cast<unsigned char>(s[i]))) ++i;
    }
    return true;
}
}  // namespace
namespace {

// Длина в символах UTF-8, а не в байтах: «Итого за март» — это 13 символов, хотя байтов 24.
// Раньше текстовые лимиты считали байты, и кириллическая подпись упиралась в предел вдвое раньше (ADR-203)
std::size_t utf8Length(const std::string &s) {
    std::size_t count = 0;
    for (unsigned char c : s) {
        if ((c & 0xC0) != 0x80) ++count; // байт-продолжение 10xxxxxx не открывает символ
    }
    return count;
}

bool isParamName(const std::string &s) {
    if (s.empty() || !std::islower(static_cast<unsigned char>(s[0]))) return false;
    for (char c : s) {
        if (!(std::islower(static_cast<unsigned char>(c)) || std::isdigit(static_cast<unsigned char>(c)) || c == '_')) {
            return false;
        }
    }
    return true;
}

// Имя переменной окружения: PGPASSWORD, REP_CONN_FINANCE_PASSWORD — буквы любого
// регистра, цифры и подчёркивание, начинается с буквы или подчёркивания.
bool isEnvName(const std::string &s) {
    if (s.empty()) return false;
    const auto first = static_cast<unsigned char>(s[0]);
    if (!std::isalpha(first) && first != '_') return false;
    for (char c : s) {
        const auto ch = static_cast<unsigned char>(c);
        if (!std::isalnum(ch) && ch != '_') return false;
    }
    return true;
}

// Значение поля источника может быть целиком подстановкой ${ИМЯ} (ADR-77).
bool isEnvRefValue(const std::string &s) {
    if (s.size() < 4 || s.rfind("${", 0) != 0 || s.back() != '}') return false;
    const std::string name = s.substr(2, s.size() - 3);
    return isEnvName(name);
}

bool isIdName(const std::string &s) {
    if (s.empty()) return false;
    if (!std::islower(static_cast<unsigned char>(s[0])) && !std::isdigit(static_cast<unsigned char>(s[0]))) {
        return false;
    }
    for (char c : s) {
        if (!(std::islower(static_cast<unsigned char>(c)) || std::isdigit(static_cast<unsigned char>(c)) ||
              c == '_' || c == '-')) {
            return false;
        }
    }
    return true;
}

bool isOneOf(const std::string &v, const std::vector<std::string> &list) {
    return std::find(list.begin(), list.end(), v) != list.end();
}

std::string asString(const Json::Value &v) {
    return v.isString() ? v.asString() : std::string();
}

void addError(ValidationResult &r, const std::string &path, const std::string &message) {
    r.errors.push_back({path, message});
}

void addWarning(ValidationResult &r, const std::string &path, const std::string &message) {
    r.warnings.push_back({path, message});
}

// drill: ссылки на значения точки/строки, текущие параметры или литерал (ADR-29, ADR-43)
void checkDrill(ValidationResult &r, const Json::Value &block, const std::string &base, bool isTable, bool isChart) {
    if (!block.isMember("drill")) return;
    const Json::Value &drill = block["drill"];
    if (!isTable && !isChart) {
        addError(r, base + ".drill", "drill допустим только в табличном блоке или диаграмме");
        return;
    }
    if (!drill.isObject()) {
        addError(r, base + ".drill", "drill должен быть объектом");
        return;
    }
    if (asString(drill["report"]).empty()) {
        addError(r, base + ".drill.report", "drill.report обязателен");
    }
    if (!drill.isMember("params")) return;
    if (!drill["params"].isObject()) {
        addError(r, base + ".drill.params", "drill.params должен быть объектом");
        return;
    }
    // у gauge нет ни категории, ни серии: подставлять нечего (ADR-56)
    const bool gauge = isChart && asString(block["chartType"]) == "gauge";
    // цепочка уровней sankey умеет отдавать значения уровней в переход (ADR-72)
    const bool chain = isChart && asString(block["chartType"]) == "sankey" && block["levels"].isArray();
    for (const auto &name : drill["params"].getMemberNames()) {
        const std::string ref = asString(drill["params"][name]);
        const std::string path = base + ".drill.params." + name;
        if (ref.empty()) {
            addError(r, path, "значение должно быть строкой");
            continue;
        }
        if (gauge && (ref == "x" || ref == "series")) {
            addError(r, path, "у диаграммы gauge нет x и series: подставляйте param.<name> или литерал");
            continue;
        }
        if (ref == "node") {
            if (!chain) addError(r, path, "node допустим только в sankey с levels");
            continue;
        }
        if (ref.rfind("level.", 0) == 0) {
            if (!chain) {
                addError(r, path, "level.<поле> допустим только в sankey с levels");
                continue;
            }
            const std::string field = ref.substr(6);
            bool found = false;
            for (const auto &level : block["levels"]) {
                if (asString(level) == field) found = true;
            }
            if (!found) addError(r, path, "уровня «" + field + "» нет в levels");
            continue;
        }
        if (ref[0] == '$') {
            addError(r, path, std::string("неизвестная ссылка: используйте ") +
                                  (isChart ? "x, series, " : "group.<field>, ") + "param.<name> или строку");
            continue;
        }
        const bool known = ref.rfind("param.", 0) == 0 || (isChart && !gauge && (ref == "x" || ref == "series")) ||
                           (isTable && ref.rfind("group.", 0) == 0);
        if (!known && (ref.rfind("group.", 0) == 0 || ref == "x" || ref == "series")) {
            addError(r, path, "в диаграмме допустимы только x, series, param.<name> или литерал");
        }
    }
}

// объявлены ниже: нужны и табличному блоку, и диаграмме
void checkBlockHeight(ValidationResult &r, const Json::Value &block, const std::string &path);
void checkDateFormat(ValidationResult &r, const Json::Value &fmt, const std::string &path);

void checkTableBlock(ValidationResult &r,
                     const Json::Value &block,
                     const std::string &base,
                     const std::map<std::string, std::set<std::string>> &columnsByDataKey) {
    (void)columnsByDataKey;
    checkBlockHeight(r, block, base);
    // поля этой таблицы: по ним проверяются правила и стили
    std::set<std::string> known;
    std::function<void(const Json::Value &)> collect = [&](const Json::Value &col) {
        if (col["children"].isArray()) {
            for (const auto &child : col["children"]) collect(child);
            return;
        }
        const std::string field = asString(col["field"]);
        if (!field.empty()) known.insert(field);
        const std::string expr = asString(col["expression"]);
        if (!expr.empty() && !asString(col["title"]).empty()) known.insert(asString(col["title"]));
    };
    for (const auto &col : block["columns"]) collect(col);

    bool seenLeaf = false;
    std::set<std::string> leafFields;
    std::set<std::string> seenGroupNames;

    std::function<void(const Json::Value &, const std::string &, bool)> walk =
        [&](const Json::Value &col, const std::string &cpath, bool topLevel) {
            const bool hasChildren = col["children"].isArray();
            const bool hasField = !asString(col["field"]).empty();
            const bool hasExpr = !asString(col["expression"]).empty();

            if (hasChildren) {
                if (hasField || hasExpr || !col["aggregate"].isNull() || col["group"].asBool() ||
                    col["subtotal"].asBool()) {
                    addError(r, cpath,
                             "у колонки-группы с children не может быть field/expression/aggregate/group");
                }
                if (topLevel && col["group"].asBool()) {
                    addError(r, cpath, "группировать по колонке-заголовку нельзя: нужна колонка с field");
                }
                Json::ArrayIndex ci = 0;
                for (const auto &child : col["children"]) {
                    walk(child, cpath + ".children." + std::to_string(ci), false);
                    ++ci;
                }
                return;
            }

            // Колонка без данных допустима, если в итогах она печатает текст (ADR-190)
            const bool onlyText = col.isMember("aggregateText") || col.isMember("aggregate_text");
            if (!hasField && !hasExpr && !onlyText) addError(r, cpath, "нужно указать field или expression");
            if (hasField && hasExpr) addError(r, cpath, "нельзя указывать одновременно field и expression");
            if (col.isMember("nullText")) {
                const Json::Value &nt = col["nullText"];
                if (!nt.isString() && !nt.isNumeric()) {
                    addError(r, cpath + ".nullText", "nullText колонки — строка или число");
                }
            }
            if (col.isMember("aggregateFallback")) {
                const Json::Value &fb = col["aggregateFallback"];
                if (!fb.isString() || fb.asString().empty()) {
                    addError(r, cpath + ".aggregateFallback", "aggregateFallback не может быть пустым");
                } else if (!hasExpr || col["aggregate"].isNull()) {
                    addError(r, cpath + ".aggregateFallback",
                             "aggregateFallback требует expression и aggregate");
                }
            }

            const bool group = col["group"].asBool();
            if (group && seenLeaf) {
                addError(r, cpath, "групповая колонка должна идти до обычных: порядок колонок задаёт порядок группировки");
            }
            if (!group) seenLeaf = true;
            if (col.isMember("groupWith")) {
                const std::string gw = asString(col["groupWith"]);
                if (gw.empty()) {
                    addError(r, cpath + ".groupWith", "groupWith не может быть пустым");
                } else if (!group) {
                    addError(r, cpath + ".groupWith", "groupWith допустим только у групповой колонки");
                } else if (col["groupTogether"].asBool()) {
                    addError(r, cpath + ".groupWith", "groupWith несовместим с groupTogether");
                } else if (!seenGroupNames.count(gw)) {
                    addError(r, cpath + ".groupWith",
                             "groupWith: «" + gw + "» не является групповой колонкой выше в таблице");
                }
            }
            if (group) {
                for (const std::string &name : {asString(col["field"]), asString(col["key"]), asString(col["title"])}) {
                    if (!name.empty()) seenGroupNames.insert(name);
                }
            }
            if (col["subtotal"].asBool() && !group) {
                addError(r, cpath, "подытог допустим только у групповой колонки");
            }
            if (col["wrap"].asBool() && (!col["aggregate"].isNull() || hasExpr)) {
                addWarning(r, cpath,
                           "wrap у вычисляемой колонки: числа переносятся редко, проверьте ширину");
            }
            if (!group && !col["aggregate"].isNull() && !hasField && !hasExpr) {
                addError(r, cpath, "агрегат требует field или expression");
            }
            // Текст в строках итогов вместо суммы (ADR-190); aggregate_text — синоним
            const bool hasAggText = col.isMember("aggregateText") || col.isMember("aggregate_text");
            if (hasAggText) {
                const std::string text = col.isMember("aggregateText") ? asString(col["aggregateText"])
                                                                       : asString(col["aggregate_text"]);
                if (text.empty()) {
                    addError(r, cpath, "aggregateText не может быть пустым");
                } else if (utf8Length(text) > 200) {
                    addError(r, cpath, "aggregateText: не длиннее 200 символов");
                }
                if (col["subtotal"].asBool()) {
                    addError(r, cpath,
                             "aggregateText не для колонки с subtotal: подпись итога задаётся subtotalLabel");
                }
                if (!col["aggregate"].isNull()) {
                    addWarning(r, cpath, "заданы и aggregate, и aggregateText: в итогах будет текст");
                }
            }
            // Скрытая колонка (ADR-158): значение нужно для вычислений, ячейки на экране нет,
            // поэтому группой/подытогом она быть не может — подпись группы печатается в её ячейке
            if (col["hidden"].asBool()) {
                if (!hasField) {
                    addError(r, cpath, "у скрытой колонки должен быть field: значения нужны для вычислений");
                }
                // Скрытая группа допустима (ADR-191): группировка и подытоги считаются по её значениям
            }
            checkDateFormat(r, col["format"], cpath + ".format");
            if (hasField) leafFields.insert(asString(col["field"]));
        };

    Json::ArrayIndex ci = 0;
    for (const auto &col : block["columns"]) {
        walk(col, base + ".columns." + std::to_string(ci), true);
        ++ci;
    }

    // правила условного форматирования адресуются колонкам этой же таблицы
    if (block["rules"].isArray()) {
        Json::ArrayIndex ri = 0;
        for (const auto &rule : block["rules"]) {
            const std::string rpath = base + ".rules." + std::to_string(ri);
            const auto checkWhen = [&](const Json::Value &when, const std::string &wpath) {
                if (!when.isObject()) return;
                std::function<void(const Json::Value &, const std::string &)> walkWhen =
                    [&](const Json::Value &node, const std::string &np) {
                        for (const auto &group : {"all", "any"}) {
                            if (!node[group].isArray()) continue;
                            Json::ArrayIndex gi = 0;
                            for (const auto &leaf : node[group]) {
                                walkWhen(leaf, np + "." + group + "." + std::to_string(gi));
                                ++gi;
                            }
                        }
                        const std::string column = asString(node["column"]);
                        if (column.empty()) return;
                        if (!known.empty() && !known.count(column)) {
                            addError(r, np + ".column",
                                     "правило ссылается на «" + column + "», которого нет в колонках таблицы");
                        }
                        const std::string op = asString(node["op"]);
                        if (op == "between" && (!node["value"].isArray() || node["value"].size() != 2)) {
                            addError(r, np + ".value", "для between нужен массив из двух значений");
                        }
                        if (op != "empty" && op != "notEmpty" && !node.isMember("value")) {
                            addError(r, np + ".value", "для оператора " + op + " нужно значение");
                        }
                    };
                walkWhen(when, wpath);
            };
            checkWhen(rule["when"], rpath + ".when");
            const std::string target = asString(rule["target"]);
            if (!target.empty() && !known.empty() && !known.count(target)) {
                addError(r, rpath + ".target", "target «" + target + "» отсутствует в колонках таблицы");
            }
            if (rule["zones"].isArray() && rule["zones"].empty()) {
                addError(r, rpath + ".zones", "zones не может быть пустым");
            }
            ++ri;
        }
    }

    // стили: цвет либо hex/transparent, либо из палитры; minWidth ≤ maxWidth
    const Json::Value &styles = block["styles"];
    if (styles.isObject() && styles["columns"].isObject()) {
        std::set<std::string> palette;
        for (const auto &name : styles["palette"].getMemberNames()) palette.insert(name);
        for (const auto &field : styles["columns"].getMemberNames()) {
            const std::string spath = base + ".styles.columns." + field;
            if (!known.empty() && !known.count(field)) {
                addError(r, spath, "стиль задан для поля «" + field + "», которого нет в колонках таблицы");
            }
            const Json::Value &style = styles["columns"][field];
            if (style["minWidth"].isNumeric() && style["maxWidth"].isNumeric() &&
                style["minWidth"].asInt() > style["maxWidth"].asInt()) {
                addError(r, spath, "minWidth больше maxWidth");
            }
            const auto checkColor = [&](const std::string &value, const std::string &cpath) {
                if (value.empty() || value == "transparent") return;
                const bool hex = value.size() == 4 || value.size() == 7;
                if (hex && value[0] == '#') return;
                if (!palette.count(value)) {
                    addError(r, cpath, "цвет «" + value + "» не hex и не объявлен в styles.palette");
                }
            };
            checkColor(asString(style["colors"]["text"]), spath + ".colors.text");
            checkColor(asString(style["colors"]["background"]), spath + ".colors.background");
            checkDateFormat(r, style["format"], spath + ".format");
        }
    }
    (void)leafFields;
}

// Глобальные styles.columns: шаблон даты проверяется так же, как у блока (ADR-88).
void checkGlobalStyleColumns(ValidationResult &r, const Json::Value &root) {
    const Json::Value &styles = root["styles"];
    if (!styles.isObject() || !styles["columns"].isObject()) return;
    for (const auto &field : styles["columns"].getMemberNames()) {
        const Json::Value &style = styles["columns"][field];
        checkDateFormat(r, style["format"], "styles.columns." + field + ".format");
    }
}

// Высота блока (ADR-85): пиксели целым числом или процент от высоты окна строкой «60%».
// Ограничения общие для таблицы и диаграммы; клиент переводит процент в пиксели.
// Шаблон даты в format.pattern (ADR-88): известные токены и разделители,
// обязателен год. Те же правила, что в клиентском валидаторе (parity).
void checkDateFormat(ValidationResult &r, const Json::Value &fmt, const std::string &path) {
    if (!fmt.isObject() || !fmt.isMember("pattern") || fmt["pattern"].isNull()) return;
    const std::string pattern = asString(fmt["pattern"]);
    if (pattern.empty()) {
        addError(r, path + ".pattern", "pattern: непустая строка с токенами даты");
        return;
    }
    if (!fmt["style"].isNull() && asString(fmt["style"]) != "date") {
        addError(r, path + ".pattern", "pattern допустим только для формата даты (style: \"date\")");
    }
    static const std::vector<std::string> tokens = {"YYYY", "YY", "MM", "M", "DD", "D", "HH", "H", "mm", "ss"};
    size_t i = 0;
    while (i < pattern.size()) {
        bool matched = false;
        for (const auto &t : tokens) {
            if (pattern.compare(i, t.size(), t) == 0) {
                i += t.size();
                matched = true;
                break;
            }
        }
        if (matched) continue;
        const unsigned char c = static_cast<unsigned char>(pattern[i]);
        const bool separator = std::isdigit(c) || c == ' ' || c == '.' || c == ',' || c == ':' ||
                               c == '/' || c == ';' || c == '-' || c == 'T';
        if (!separator) {
            addError(r, path + ".pattern",
                     "pattern: недопустимые буквы; допустимы YYYY, YY, MM, M, DD, D, HH, H, mm, ss");
            return;
        }
        ++i;
    }
}

void checkBlockHeight(ValidationResult &r, const Json::Value &block, const std::string &path) {
    if (!block.isMember("height") || block["height"].isNull()) return;
    const Json::Value &h = block["height"];
    const std::string hint = "height: пиксели — целое 160…2000 или процент от окна («60%»)";
    if (h.isInt()) {
        const int px = h.asInt();
        if (px < 160 || px > 2000) addError(r, path + ".height", hint);
        return;
    }
    if (h.isString()) {
        const std::string s = h.asString();
        if (s.size() < 2 || s.size() > 4 || s.back() != '%') {
            addError(r, path + ".height", hint);
            return;
        }
        const std::string digits = s.substr(0, s.size() - 1);
        if (digits.find_first_not_of("0123456789") != std::string::npos) {
            addError(r, path + ".height", hint);
            return;
        }
        const int pct = std::stoi(digits);
        if (pct < 10 || pct > 100) {
            addError(r, path + ".height", "height: процент от высоты окна — от 10 до 100 («60%»)");
        }
        return;
    }
    addError(r, path + ".height", hint);
}

void checkChartBlock(ValidationResult &r, const Json::Value &block, const std::string &base) {
    checkBlockHeight(r, block, base);
    static const std::vector<std::string> types = {"bar",   "line", "pie",    "area",
                                                   "scatter", "gauge", "sankey", "band",
                                                   "sparkline", "heatmap", "calendar"};
    const std::string type = asString(block["chartType"]);
    if (!isOneOf(type, types)) {
        addError(r, base + ".chartType",
                 "chartType должен быть одним из: bar, line, pie, area, scatter, gauge, sankey, band, "
                 "sparkline, heatmap, calendar");
        // для неизвестного вида поля всё равно проверяем: сообщений об опечатках должно быть больше одного
        if (asString(block["xField"]).empty()) addError(r, base + ".xField", "xField обязателен");
        if (asString(block["yField"]).empty()) addError(r, base + ".yField", "yField обязателен");
        return;
    }

    // Состав полей зависит от вида диаграммы (ADR-56); правила зеркалят клиентский валидатор.
    const auto need = [&](const char *field) {
        if (asString(block[field]).empty()) {
            addError(r, base + "." + field, std::string("для диаграммы «") + type + "» обязательно поле " + field);
        }
    };
    const auto forbid = [&](const char *field, const char *why) {
        if (!block[field].isNull()) {
            addError(r, base + "." + field, std::string("для диаграммы «") + type + "» " + field +
                                                " не используется: " + why);
        }
    };

    // Поля дашборда (ADR-159/160/161): кольцо, полукруг, план по категориям — только своим видам.
    // Правила зеркалят клиентский валидатор, иначе parity расходится.
    const auto onlyFor = [&](const std::vector<std::string> &fields, const std::string &allowed) {
        for (const auto &field : fields) {
            if (!block[field].isNull() && type != allowed) {
                addError(r, base + "." + field, field + " задаётся только для " + allowed);
            }
        }
    };
    onlyFor({"donut", "centerField", "target", "goalField"}, "pie");
    onlyFor({"semi", "showLimits"}, "gauge");
    onlyFor({"referenceField"}, "bar");
    onlyFor({"showValues"}, "bar");
    if (!block["orientation"].isNull() && type != "bar") {
        addError(r, base + ".orientation", "orientation задаётся только для bar");
    }
    if (block["orientation"].isString()) {
        const std::string o = block["orientation"].asString();
        if (o != "horizontal" && o != "vertical") {
            addError(r, base + ".orientation", "orientation: horizontal или vertical");
        }
    }
    if (!block["reference"].isNull()) {
        const Json::Value &ref = block["reference"];
        const bool okNumber = ref.isNumeric();
        const bool okObject = ref.isObject() && ref["value"].isNumeric();
        if (!okNumber && !okObject) {
            addError(r, base + ".reference", "reference: число или объект {value, label?, color?}");
        }
    }
    if (!block["target"].isNull() && (!block["target"].isNumeric() || block["target"].asDouble() <= 0)) {
        addError(r, base + ".target", "target: положительное число (цель)");
    }

    if (type == "gauge") {
        need("yField");
        forbid("xField", "значение одно, категории нет");
        forbid("seriesField", "значение одно, серий нет");
        if (block["min"].isNumeric() && block["max"].isNumeric() &&
            block["max"].asDouble() <= block["min"].asDouble()) {
            addError(r, base + ".max", "max должен быть больше min");
        }
        // Цветовые зоны: N границ → N+1 зона и столько же цветов (ADR-57).
        const bool hasZones = block.isMember("thresholds") || block.isMember("zoneColors");
        if (hasZones) {
            const Json::Value &th = block["thresholds"];
            const Json::Value &colors = block["zoneColors"];
            // границы схемы (2…8) и цвета (3…9) зеркалят JSON Schema клиента
            if (colors.isArray() && colors.size() < 3) {
                addError(r, base + ".zoneColors", "нужно не меньше трёх цветов — по одному на зону");
            } else if (colors.isArray() && colors.size() > 9) {
                addError(r, base + ".zoneColors", "больше девяти цветов не поддерживается");
            }
            if (!th.isArray() || th.size() < 2) {
                addError(r, base + ".thresholds", "нужно не меньше двух границ (например p1…p4)");
            } else if (th.size() > 8) {
                addError(r, base + ".thresholds", "больше восьми границ не поддерживается");
            } else {
                for (Json::ArrayIndex i = 1; i < th.size(); ++i) {
                    if (!th[i].isNumeric() || !th[i - 1].isNumeric() ||
                        th[i].asDouble() <= th[i - 1].asDouble()) {
                        addError(r, base + ".thresholds." + std::to_string(i),
                                 "границы должны возрастать: каждое значение больше предыдущего");
                    }
                }
                if (!colors.isArray()) {
                    addError(r, base + ".zoneColors",
                             "нужно " + std::to_string(th.size() + 1) + " цвет(а/ов) — по одному на зону");
                } else if (colors.size() != th.size() + 1) {
                    addError(r, base + ".zoneColors",
                             "границ " + std::to_string(th.size()) + " — зон " + std::to_string(th.size() + 1) +
                                 ", а цветов " + std::to_string(colors.size()));
                }
            }
        }
        if (!block["levels"].isNull()) {
            addError(r, base + ".levels", "levels допустимы только для sankey");
        }
        if (!block["bands"].isNull()) {
            addError(r, base + ".bands", "bands допустимы только для band");
        }
    } else if (type == "band") {
        // значение и одна или несколько пар границ (ADR-58, ADR-69)
        need("xField");
        need("yField");
        forbid("seriesField", "в полосе одна серия значений");
        const std::string y = asString(block["yField"]);
        if (!block["bands"].isNull()) {
            const Json::Value &bands = block["bands"];
            if (!bands.isArray() || bands.size() < 1 || bands.size() > 4) {
                addError(r, base + ".bands", "bands: от 1 до 4 коридоров");
            } else {
                for (Json::ArrayIndex i = 0; i < bands.size(); ++i) {
                    const Json::Value &corridor = bands[i];
                    const std::string path = base + ".bands." + std::to_string(i);
                    if (!corridor.isObject()) {
                        addError(r, path, "коридор — объект { lowField, highField }");
                        continue;
                    }
                    const std::string lo = asString(corridor["lowField"]);
                    const std::string hi = asString(corridor["highField"]);
                    if (lo.empty()) addError(r, path + ".lowField", "нужен lowField");
                    if (hi.empty()) addError(r, path + ".highField", "нужен highField");
                    if (!lo.empty() && lo == hi) {
                        addError(r, path + ".highField", "границы коридора — разные поля");
                    }
                    if (!y.empty() && (y == lo || y == hi)) {
                        addError(r, path + ".lowField", "значение должно быть отдельным полем, не границей");
                    }
                }
                if (!block["lowField"].isNull() || !block["highField"].isNull()) {
                    addError(r, base + ".lowField", "вместе с bands поля lowField/highField не задаются");
                }
            }
        } else {
            need("lowField");
            need("highField");
            const std::string lo = asString(block["lowField"]);
            const std::string hi = asString(block["highField"]);
            if (!lo.empty() && lo == hi) {
                addError(r, base + ".highField", "lower и upper — разные поля");
            }
            if (!y.empty() && (y == lo || y == hi)) {
                addError(r, base + ".yField", "значение должно быть отдельным полем, не границей");
            }
        }
        if (!block["levels"].isNull()) {
            addError(r, base + ".levels", "levels допустимы только для sankey");
        }
    } else if (type == "sankey") {
        // Поток задаётся либо парой source/target, либо цепочкой уровней (ADR-68)
        need("valueField");
        std::vector<std::string> chain;
        const bool hasLevels = !block["levels"].isNull();
        if (hasLevels) {
            if (!block["levels"].isArray() || block["levels"].size() < 2 || block["levels"].size() > 4) {
                addError(r, base + ".levels", "levels: от 2 до 4 полей");
            } else {
                for (const auto &item : block["levels"]) {
                    const std::string field = asString(item);
                    if (field.empty()) {
                        addError(r, base + ".levels", "в levels только непустые имена полей");
                    }
                    chain.push_back(field);
                }
                if (std::set<std::string>(chain.begin(), chain.end()).size() != chain.size()) {
                    addError(r, base + ".levels", "поля уровней не должны повторяться");
                }
                if (!block["sourceField"].isNull() || !block["targetField"].isNull()) {
                    addError(r, base + ".sourceField", "у цепочки уровней sourceField/targetField не задаются");
                }
            }
        } else {
            need("sourceField");
            need("targetField");
        }
        forbid("xField", "узлы задаются sourceField/targetField или levels");
        forbid("yField", "вес потока задаётся valueField");
        std::vector<std::string> names;
        if (hasLevels) {
            for (const auto &field : chain) {
                if (!field.empty()) names.push_back(field);
            }
            const std::string weight = asString(block["valueField"]);
            if (!weight.empty()) names.push_back(weight);
            if (std::set<std::string>(names.begin(), names.end()).size() != names.size()) {
                addError(r, base + ".levels", "поля уровней и веса должны быть разными");
            }
        } else {
            for (const char *field : {"sourceField", "targetField", "valueField"}) {
                const std::string value = asString(block[field]);
                if (!value.empty()) names.push_back(value);
            }
            if (std::set<std::string>(names.begin(), names.end()).size() != names.size()) {
                addError(r, base + ".targetField",
                         "sourceField, targetField и valueField должны быть разными полями");
            }
        }
    } else if (type == "heatmap") {
        // матрица «категория × категория × значение» (ADR-196)
        need("xField");
        need("yField");
        need("valueField");
        for (const char *field : {"lowField", "highField", "bands", "levels", "sourceField", "targetField",
                                  "dateField"}) {
            if (!block[field].isNull()) {
                addError(r, base + "." + field, std::string(field) + " не используется в heatmap");
            }
        }
    } else if (type == "calendar") {
        // календарь: одна дата и одно значение на день (ADR-196)
        need("dateField");
        need("valueField");
        for (const char *field : {"xField", "yField", "seriesField", "lowField", "highField", "bands",
                                  "levels", "sourceField", "targetField"}) {
            if (!block[field].isNull()) {
                addError(r, base + "." + field, std::string(field) + " не используется в calendar");
            }
        }
    } else {
        need("xField");
        need("yField");
        if (!block["sourceField"].isNull() || !block["targetField"].isNull() || !block["valueField"].isNull()) {
            addError(r, base + ".chartType", "sourceField/targetField/valueField допустимы только для sankey");
        }
        if (!block["lowField"].isNull() || !block["highField"].isNull()) {
            addError(r, base + ".chartType", "lowField/highField допустимы только для band");
        }
        if (!block["levels"].isNull()) {
            addError(r, base + ".levels", "levels допустимы только для sankey");
        }
        if (!block["bands"].isNull()) {
            addError(r, base + ".bands", "bands допустимы только для band");
        }
    }
}

} // namespace

bool isReadOnlySql(const std::string &sql, std::string &err) {
    // Лексемный разбор, а не поиск подстроки (ADR-155): иначе `is_delete` принимался за DELETE,
    // а `for update` в склейке «forupdate» проскакивал. Проверяются только целые слова вне
    // строковых литералов, "кавычек" и dollar-quoted блоков.
    static const std::set<std::string> forbidden = {"insert", "update", "delete", "drop",   "alter", "create",
                                                    "truncate", "grant", "revoke", "copy", "merge", "call",
                                                    "do", "vacuum", "reindex"};
    std::vector<std::string> words;
    const std::size_t n = sql.size();
    std::size_t i = 0;
    while (i < n) {
        const char c = sql[i];
        if (c == '\'') { // строковый литерал: '...' с удвоенной кавычкой внутри
            ++i;
            bool closed = false;
            while (i < n) {
                if (sql[i] == '\'') {
                    if (i + 1 < n && sql[i + 1] == '\'') {
                        i += 2;
                        continue;
                    }
                    ++i;
                    closed = true;
                    break;
                }
                ++i;
            }
            if (!closed) {
                err = "SQL содержит незакрытый строковый литерал";
                return false;
            }
            continue;
        }
        if (c == '"') { // "идентификатор" — регистр и содержимое не проверяем
            ++i;
            const std::size_t close = sql.find('"', i);
            if (close == std::string::npos) {
                err = "SQL содержит незакрытую кавычку";
                return false;
            }
            i = close + 1;
            continue;
        }
        if (c == '$') { // dollar-quoted: $$...$$ или $tag$...$tag$
            std::size_t j = i + 1;
            std::string tag;
            while (j < n && (std::isalnum(static_cast<unsigned char>(sql[j])) || sql[j] == '_')) {
                tag.push_back(sql[j++]);
            }
            if (j < n && sql[j] == '$') {
                const std::string delim = "$" + tag + "$";
                const std::size_t close = sql.find(delim, j + 1);
                if (close != std::string::npos) {
                    i = close + delim.size();
                    continue;
                }
                err = "SQL содержит незакрытый dollar-quoted блок";
                return false;
            }
            ++i; // «$1» — позиционный параметр, просто пропускаем
            continue;
        }
        if (c == ';') {
            err = "SQL не может содержать ';'";
            return false;
        }
        if (c == '-' && i + 1 < n && sql[i + 1] == '-') {
            err = "SQL не может содержать '--'";
            return false;
        }
        if (c == '/' && i + 1 < n && sql[i + 1] == '*') {
            err = "SQL не может содержать '/*'";
            return false;
        }
        if (std::isalpha(static_cast<unsigned char>(c)) || c == '_') {
            std::string word;
            while (i < n) {
                const char ch = sql[i];
                if (std::isalnum(static_cast<unsigned char>(ch)) || ch == '_' || ch == '$') {
                    word.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(ch))));
                    ++i;
                    continue;
                }
                break;
            }
            words.push_back(word);
            continue;
        }
        ++i;
    }
    if (words.empty() || (words.front() != "select" && words.front() != "with")) {
        err = "SQL должен начинаться с SELECT или WITH";
        return false;
    }
    for (const auto &word : words) {
        if (forbidden.count(word)) {
            err = "SQL содержит запрещённую операцию «" + word + "»";
            return false;
        }
    }
    return true;
}

ValidationResult validateTemplateJson(const Json::Value &root,
                                      const std::string &urlId,
                                      std::size_t maxBytes,
                                      const SqlCheck &sqlCheck) {
    ValidationResult r;
    const SqlCheck checkSql = sqlCheck ? sqlCheck : SqlCheck(isReadOnlySql);

    if (!root.isObject()) {
        addError(r, "(корень)", "шаблон должен быть JSON-объектом");
        return r;
    }
    if (maxBytes) {
        Json::StreamWriterBuilder wb;
        wb["indentation"] = "";
        const std::string raw = Json::writeString(wb, root);
        if (raw.size() > maxBytes) {
            addError(r, "(корень)", "шаблон больше " + std::to_string(maxBytes) + " байт");
            return r;
        }
    }

    if (root["version"].isNull()) {
        addError(r, "version", "version обязателен");
    } else if (!root["version"].isInt() || root["version"].asInt() < 1 ||
               root["version"].asInt() > kCurrentTemplateVersion) {
        addError(r, "version", "version должен быть от 1 до " +
                                   std::to_string(kCurrentTemplateVersion) + " (старые версии мигрируются)");
    }

    const std::string id = asString(root["id"]);
    if (id.empty()) {
        addError(r, "id", "id обязателен");
    } else if (!isIdName(id)) {
        // id — ключ в URL и в БД: строчные буквы, цифры, '_' и '-'
        addError(r, "id", "id должен соответствовать ^[a-z0-9][a-z0-9_-]*$");
    } else if (!urlId.empty() && id != urlId) {
        addError(r, "id", "id в шаблоне не совпадает с URL");
    }

    if (asString(root["title"]).empty()) addError(r, "title", "title обязателен");

    // Ширина страницы (ADR-181): пиксели 640…3840 или "full" — вся ширина окна
    if (root.isMember("pageWidth") && !root["pageWidth"].isNull()) {
        const auto &width = root["pageWidth"];
        if (width.isString()) {
            if (width.asString() != "full") {
                addError(r, "pageWidth", "pageWidth: число 640…3840 или \"full\"");
            }
        } else if (!width.isInt() || width.asInt() < 640 || width.asInt() > 3840) {
            addError(r, "pageWidth", "pageWidth: число 640…3840 или \"full\"");
        }
    }

    if (!root["blocks"].isArray() || root["blocks"].empty()) {
        addError(r, "blocks", "blocks должен быть непустым массивом");
    }
    if (!root["params"].isNull() && !root["params"].isArray()) {
        addError(r, "params", "params должен быть массивом");
    }
    if (!root["datasets"].isNull() && !root["datasets"].isObject()) {
        addError(r, "datasets", "datasets должен быть объектом");
    }

    // Публичный отчёт (ADR-103) важнее ролей: роли в нём не нужны
    if (root["public"].asBool() && root["accessRoles"].isArray() && !root["accessRoles"].empty()) {
        addWarning(r, "accessRoles",
                   "отчёт публичный (public: true): роли доступа не нужны и игнорируются");
    }

    // Роли доступа к отчёту (ADR-102): ключи в нижнем регистре, без повторов
    if (root["accessRoles"].isArray()) {
        std::set<std::string> seen;
        int ri = 0;
        static const std::regex keyRe("^[a-z][a-z0-9_-]{1,31}$");
        for (const auto &key : root["accessRoles"]) {
            if (!key.isString()) {
                addError(r, "accessRoles." + std::to_string(ri), "роль должна быть строкой-ключом");
            } else {
                const std::string k = key.asString();
                if (!std::regex_match(k, keyRe)) {
                    addError(r, "accessRoles." + std::to_string(ri),
                             "ключ роли задаётся латиницей: ^[a-z][a-z0-9_-]{1,31}$");
                }
                if (!seen.insert(k).second) {
                    addError(r, "accessRoles." + std::to_string(ri), "роль «" + k + "» указана дважды");
                }
            }
            ++ri;
        }
    }

    // Источники данных (ADR-76): блок connections описывает, КУДА идти за данными —
    // адрес, базу, пользователя, схему и переменную окружения с паролем. Пароль в шаблоне
    // хранить нельзя, поэтому поле password — ошибка, а не предупреждение. Наборы и
    // справочники ссылаются на источник по ключу; `default` (и пустое значение) — окружение
    // сервера, объявлять его не обязательно.
    // ключи наборов нужны и для ссылок source.dataset (ADR-78), поэтому собираем заранее
    std::set<std::string> datasetKeys;
    if (root["datasets"].isObject()) {
        for (const auto &key : root["datasets"].getMemberNames()) datasetKeys.insert(key);
    }

    std::set<std::string> connKeys;
    std::map<std::string, std::string> connKinds; // ключ → kind (ADR-104)
    if (!root["connections"].isNull()) {
        if (!root["connections"].isObject()) {
            addError(r, "connections", "connections должен быть объектом");
        } else {
            static const std::set<std::string> kinds = {"postgres", "rest"};
            for (const auto &key : root["connections"].getMemberNames()) {
                const std::string base = "connections." + key;
                const Json::Value &conn = root["connections"][key];
                if (!conn.isObject()) {
                    addError(r, base, "источник должен быть объектом");
                    continue;
                }
                if (!isIdName(key)) {
                    addError(r, base, "ключ источника должен соответствовать ^[a-z0-9][a-z0-9_-]*$");
                }
                connKeys.insert(key);
                const std::string kind = conn.get("kind", "postgres").asString();
                connKinds[key] = kind;
                if (!kinds.count(kind)) {
                    addError(r, base + ".kind",
                             "неизвестный kind «" + kind + "»: поддержаны postgres и rest");
                    continue;
                }
                if (conn.isMember("password")) {
                    addError(r, base + ".password",
                             "пароль в шаблоне не хранится: укажите passwordEnv с именем переменной окружения");
                }
                const Json::Value &auth = conn["auth"];
            if (!auth.isNull()) {
                const std::string apath = "connections." + key + ".auth";
                if (kind != "rest") {
                    addError(r, apath, "auth допустим только у источника kind: \"rest\"");
                } else if (!auth.isObject()) {
                    addError(r, apath, "нужен объект auth");
                } else {
                    const std::string authType = asString(auth["type"]);
                    if (authType != "basic" && authType != "kerberos") {
                        addError(r, apath + ".type",
                                 "поддерживаются type: \"basic\" и \"kerberos\"");
                    }
                    if (authType == "kerberos") {
                        // SPN необязателен: пусто — HTTP@<host> источника; задан — HTTP@host
                        const std::string spn = asString(auth["spn"]);
                        static const std::regex spnName("^[A-Za-z]+@[^\\s]+$");
                        if (!spn.empty() && !std::regex_match(spn, spnName)) {
                            addError(r, apath + ".spn", "SPN задаётся как HTTP@host (или HTTP/host)");
                        }
                    } else {
                        for (const char *field : {"userEnv", "passwordEnv"}) {
                            const std::string value = asString(auth[field]);
                            static const std::regex envName("^[A-Za-z_][A-Za-z0-9_]*$");
                            if (value.empty() || !std::regex_match(value, envName)) {
                                addError(r, apath + "." + field,
                                         "нужно имя переменной окружения (заглавные буквы, цифры, «_»)");
                            }
                        }
                    }
                }
                if (kind == "rest") {
                    if (asString(conn["baseUrl"]).empty()) {
                        addError(r, base + ".baseUrl", "для rest-источника нужен baseUrl");
                    }
            }
                    const Json::Value &headers = conn["headers"];
                    if (!headers.isNull() && !headers.isObject()) {
                        addError(r, base + ".headers", "headers должен быть объектом строк");
                    } else if (headers.isObject()) {
                        for (const auto &h : headers.getMemberNames()) {
                            const std::string value = asString(headers[h]);
                            const bool looksSecret =
                                value.find("Bearer ") != std::string::npos ||
                                value.find("bearer ") != std::string::npos ||
                                value.find("token=") != std::string::npos ||
                                value.find("api_key") != std::string::npos ||
                                value.find("apikey") != std::string::npos ||
                                value.find("password") != std::string::npos ||
                                value.find("secret") != std::string::npos;
                            if (looksSecret && value.find("${") == std::string::npos) {
                                addError(r, base + ".headers." + h,
                                         "секрет в шаблоне запрещён: значение заголовка задаётся через "
                                         "${ИМЯ_ПЕРЕМЕННОЙ}");
                            }
                        }
                    }
                }
                if (kind == "postgres") {
                    if (asString(conn["host"]).empty()) addError(r, base + ".host", "для postgres нужен host");
                    if (asString(conn["database"]).empty()) {
                        addError(r, base + ".database", "для postgres нужна database");
                    }
                    if (asString(conn["user"]).empty()) addError(r, base + ".user", "для postgres нужен user");
                    // подстановка окружения допускается только целым значением поля: так
                    // видно, что именно берётся извне, и ошибочная запись ловится заранее
                    for (const char *field : {"host", "port", "database", "user", "schema"}) {
                        const std::string raw = asString(conn[field]);
                        if (raw.find("${") == std::string::npos) continue;
                        if (!isEnvRefValue(raw)) {
                            addError(r, base + "." + field,
                                     "подстановка окружения задаётся целиком: ${ИМЯ_ПЕРЕМЕННОЙ}");
                        }
                    }
                    const std::string pwEnv = asString(conn["passwordEnv"]);
                    if (pwEnv.empty()) {
                        addError(r, base + ".passwordEnv",
                                 "для postgres нужен passwordEnv — имя переменной окружения с паролем");
                    } else if (!isEnvName(pwEnv)) {
                        addError(r, base + ".passwordEnv", "passwordEnv должен быть именем переменной окружения");
                    }
                    if (conn.isMember("port") && !conn["port"].isString() && !conn["port"].isInt()) {
                        addError(r, base + ".port", "port должен быть числом или строкой");
                    }
                    const std::string schema = asString(conn["schema"]);
                    if (!schema.empty() && !isIdName(schema) && !isEnvRefValue(schema)) {
                        addError(r, base + ".schema", "schema должен быть идентификатором или ${ИМЯ_ПЕРЕМЕННОЙ}");
                    }
                    const std::string ssl = asString(conn.isMember("sslmode") ? conn["sslmode"] : conn["sslMode"]);
                    if (!ssl.empty()) {
                        static const std::set<std::string> modes = {"disable", "allow", "prefer",
                                                                    "require", "verify-ca", "verify-full"};
                        if (!modes.count(ssl)) {
                            addError(r, base + ".sslmode",
                                     "sslmode: disable, allow, prefer, require, verify-ca или verify-full");
                        }
                    }
                    if (conn.isMember("timeoutMs")) {
                        const auto &value = conn["timeoutMs"];
                        if (!value.isInt() || value.asInt() < 100 || value.asInt() > 600000) {
                            addError(r, base + ".timeoutMs", "timeoutMs — целое 100…600000 (мс)");
                        }
                    }
                    if (conn.isMember("connectTimeout")) {
                        const auto &value = conn["connectTimeout"];
                        if (!value.isInt() || value.asInt() < 1 || value.asInt() > 120) {
                            addError(r, base + ".connectTimeout", "connectTimeout — целое 1…120 секунд");
                        }
                    }
                    if (conn.isMember("statementTimeoutMs")) {
                        const auto &value = conn["statementTimeoutMs"];
                        if (!value.isInt() || value.asInt() < 0 || value.asInt() > 600000) {
                            addError(r, base + ".statementTimeoutMs",
                                     "statementTimeoutMs — целое 0…600000 (0 — без ограничения)");
                        }
                    }
                } else {  // rest — структура зарезервирована под будущие источники
                    if (asString(conn["baseUrl"]).empty()) addError(r, base + ".baseUrl", "для rest нужен baseUrl");
                    if (conn.isMember("headers") && !conn["headers"].isObject()) {
                        addError(r, base + ".headers", "headers должен быть объектом");
                    }
                }
            }
        }
    }
    // Источник по умолчанию — окружение сервера: объявлять его не обязательно, а если
    // объявлен, он должен быть postgres (rest на месте default сломал бы все отчёты).
    if (connKeys.count("default") && root["connections"]["default"].isObject() &&
        root["connections"]["default"].get("kind", "postgres").asString() != "postgres") {
        addError(r, "connections.default", "источник default должен быть postgres");
    }
    if (root.isMember("folder") && !root["folder"].isString()) {
        addError(r, "folder", "folder должен быть строкой");
    }
    if (root.isMember("tags")) {
        if (!root["tags"].isArray()) {
            addError(r, "tags", "tags должен быть массивом строк");
        } else {
            for (const auto &t : root["tags"]) {
                if (!t.isString()) {
                    addError(r, "tags", "tags должен быть массивом строк");
                    break;
                }
            }
        }
    }
    if (root.isMember("live") && !root["live"].isBool()) {
        addError(r, "live", "live должен быть true или false");
    }

    // автообновление: целое 0…3600, меньше 5 — предупреждение (ADR-39)
    if (root.isMember("refreshSeconds") && !root["refreshSeconds"].isNull()) {
        const Json::Value &refresh = root["refreshSeconds"];
        if (!refresh.isInt()) {
            addError(r, "refreshSeconds", "refreshSeconds должен быть целым числом");
        } else if (refresh.asInt() < 0 || refresh.asInt() > 3600) {
            addError(r, "refreshSeconds", "refreshSeconds: допустимо 0…3600");
        } else if (refresh.asInt() > 0 && refresh.asInt() < 5) {
            addWarning(r, "refreshSeconds", "меньше 5 секунд — лишняя нагрузка на базу");
        }
    }

    // объявленные параметры: имена, уникальность, типы
    std::map<std::string, int> paramIndex;
    static const std::vector<std::string> paramTypes = {"date", "datetime", "int", "float", "text", "bool", "select"};
    if (root["params"].isArray()) {
        int index = 0;
        for (const auto &param : root["params"]) {
            const std::string path = "params." + std::to_string(index);
            const std::string name = asString(param["name"]);
            if (name.empty()) {
                addError(r, path + ".name", "name обязателен");
            } else if (!isParamName(name)) {
                addError(r, path + ".name", "имя параметра должно соответствовать ^[a-z][a-z0-9_]*$");
            } else if (paramIndex.count(name)) {
                addError(r, path + ".name", "параметр «" + name + "» уже объявлен");
            } else {
                paramIndex[name] = index;
            }
            const std::string type = asString(param["type"]);
            if (!type.empty() && !isOneOf(type, paramTypes)) {
                addError(r, path + ".type", "неизвестный тип параметра «" + type + "»");
            }
            // Арифметика дат в default (ADR-92): выражения допустимы у date и datetime.
            // Разбор тот же, что у клиента (frontend/src/template/dates.js), — см. фикстуры parity.
            if ((type == "date" || type == "datetime") && param["default"].isString()) {
                const std::string def = param["default"].asString();
                std::string derr;
                if (LooksLikeDateExpr(def) && !CheckDateExprSyntax(def, derr)) {
                    addError(r, path + ".default", "default: " + derr);
                }
            }
            if (param.isMember("calc")) {
                const Json::Value &calc = param["calc"];
                if (!calc.isString() || calc.asString().empty()) {
                    addError(r, path + ".calc", "calc не может быть пустым");
                } else if (type != "date" && type != "datetime") {
                    addError(r, path + ".calc", "calc допустим только для параметра date/datetime");
                } else {
                    std::string cerr;
                    if (!CheckParamCalcSyntax(calc.asString(), cerr)) {
                        addError(r, path + ".calc", "calc: " + cerr);
                    }
                }
            }
            ++index;
        }
    }

    // параметры: способы получения значений (ADR-22) и каскад (dependsOn)
    if (root["params"].isArray()) {
        int index = 0;
        for (const auto &param : root["params"]) {
            const std::string path = "params." + std::to_string(index);
            const std::string type = asString(param["type"]);
            const Json::Value &src = param["source"];
            const std::string kind = src.isObject() ? asString(src["kind"]) : "";

            // Явный пустой элемент списка (ADR-84): интерфейс больше не подставляет «—»,
            // шаблон сам говорит, что добавить в начало списка и с каким значением.
            // Проверяется до раннего выхода: от source не зависит.
            if (param.isMember("emptyOption")) {
                const Json::Value &blank = param["emptyOption"];
                if (kind != "lookup") {
                    addError(r, path + ".emptyOption",
                             "emptyOption допустим только у справочника (source.kind=lookup)");
                }
                if (param["multiple"].asBool()) {
                    addError(r, path + ".emptyOption",
                             "emptyOption не сочетается с multiple: пустой элемент — для одиночного выбора");
                }
                if (!blank.isObject()) {
                    addError(r, path + ".emptyOption",
                             "emptyOption должен быть объектом {value, label}");
                } else {
                    if (!blank.isMember("value") ||
                        !(blank["value"].isString() || blank["value"].isNumeric() || blank["value"].isBool())) {
                        addError(r, path + ".emptyOption.value",
                                 "emptyOption.value должен быть строкой, числом или логическим значением");
                    }
                    if (!blank["label"].isString() || asString(blank["label"]).empty()) {
                        addError(r, path + ".emptyOption.label",
                                 "emptyOption.label должен быть непустой строкой");
                    }
                    for (const auto &name : blank.getMemberNames()) {
                        if (name != "value" && name != "label") {
                            addError(r, path + ".emptyOption." + name,
                                     "недопустимое поле: «" + name + "»");
                        }
                    }
                }
            }

            if (src.isNull()) {
                if (type == "select" && (!param["options"].isArray() || param["options"].empty())) {
                    addError(r, path, "для select нужен source.options или source.kind=lookup");
                }
                ++index;
                continue;
            }
            if (!src.isObject()) {
                addError(r, path + ".source", "source должен быть объектом");
                ++index;
                continue;
            }

            static const std::vector<std::string> kinds = {"lookup", "static", "date", "datetime"};
            if (!kind.empty() && !isOneOf(kind, kinds)) {
                addError(r, path + ".source", "неизвестный source.kind «" + kind + "»");
            }

            if (kind == "lookup") {
                // Справочник — это набор данных (ADR-78): SQL и соединение живут в datasets,
                // параметр ссылается на набор. Старый source.sql отклоняется с подсказкой.
                if (src.isMember("sql")) {
                    addError(r, path + ".source.sql",
                             "SQL справочника задаётся набором datasets.<ключ>: source.sql больше не поддерживается");
                }
                const std::string dataset = asString(src["dataset"]);
                if (dataset.empty()) {
                    addError(r, path + ".source",
                             "для source.kind=lookup обязателен dataset — набор из datasets");
                } else if (!datasetKeys.count(dataset)) {
                    addError(r, path + ".source.dataset",
                             "набор «" + dataset + "» не объявлен в datasets");
                }
                if (src.isMember("queryId")) {
                    addError(r, path + ".source", "queryId больше не поддерживается");
                }
                if (src.isMember("options")) addError(r, path + ".source", "lookup и options взаимоисключающие");
                if (src.isMember("connection")) {
                    addError(r, path + ".source.connection",
                             "соединение задаётся в datasets.<ключ>.connection");
                }
                if (type != "select") addError(r, path + ".type", "параметр со справочником должен иметь type=select");
            } else if (kind == "static") {
                if (!src["options"].isArray() || src["options"].empty()) {
                    addError(r, path + ".source", "для source.kind=static нужен непустой options");
                }
                if (src.isMember("queryId") || src.isMember("sql")) {
                    addError(r, path + ".source", "static не принимает queryId/sql");
                }
                if (type != "select") {
                    addError(r, path + ".type", "параметр со статическим набором должен иметь type=select");
                }
            } else if (kind == "date" || kind == "datetime") {
                if (src.isMember("queryId") || src.isMember("sql") || src.isMember("options")) {
                    addError(r, path + ".source", "для даты/времени queryId и options недопустимы");
                }
                if (type != kind) addError(r, path + ".type", "для source.kind=" + kind + " ожидался type=" + kind);
                if (src.isMember("dataset")) {
                    addError(r, path + ".source.dataset", "dataset допустим только у source.kind=lookup");
                }
            } else if (src.isMember("dataset")) {
                addError(r, path + ".source.dataset", "dataset допустим только у source.kind=lookup");
            }

            // соединение и набор — свойства datasets (ADR-78), у параметра их быть не может
            if (kind != "lookup" && src.isMember("connection")) {
                addError(r, path + ".source.connection", "соединение задаётся в datasets.<ключ>.connection");
            }

            if (param["multiple"].asBool() && kind != "lookup" && kind != "static") {
                addError(r, path + ".multiple", "множественный выбор допустим только для справочника или набора");
            }


            const std::string parentName = asString(src["dependsOn"]);
            if (!parentName.empty()) {
                const auto parent = paramIndex.find(parentName);
                if (parent == paramIndex.end()) {
                    addError(r, path + ".source.dependsOn", "неизвестный параметр-родитель «" + parentName + "»");
                } else {
                    if (parent->second > index) {
                        addError(r, path + ".source.dependsOn", "параметр-родитель должен быть объявлен выше");
                    }
                    if (root["params"][parent->second]["multiple"].asBool()) {
                        addError(r, path + ".source.dependsOn", "зависимость от множественного выбора не поддерживается");
                    }
                }
            }
            ++index;
        }
    }

    // наборы данных: SQL в шаблоне, ссылки только на объявленные параметры (ADR-27)
    std::map<std::string, std::set<std::string>> columnsByDataKey;
    if (root["datasets"].isObject()) {
        for (const auto &key : root["datasets"].getMemberNames()) {
            const Json::Value &ds = root["datasets"][key];
            const std::string path = "datasets." + key;
            if (!ds.isObject()) {
                addError(r, path, "набор данных должен быть объектом");
                continue;
            }
            if (ds.isMember("queryId")) {
                // два пути, как у клиента: поле не по схеме + смысловая подсказка
                addError(r, path + ".queryId", "недопустимое поле: «queryId»");
                addError(r, path, "queryId больше не поддерживается: SQL задаётся в datasets.<key>.sql");
            }
            // Вид набора (ADR-104): ровно одно из sql / rest / join
            const std::string sql = asString(ds["sql"]);
            const bool hasRest = ds.isMember("rest");
            const bool hasJoin = ds.isMember("join");
            const int kindsCount = (sql.empty() ? 0 : 1) + (hasRest ? 1 : 0) + (hasJoin ? 1 : 0);
            if (kindsCount == 0) {
                addError(r, path, "нужен SQL, rest или join");
            } else if (kindsCount > 1) {
                addError(r, path, "у набора может быть только одно из sql / rest / join");
            }
            if (!sql.empty()) {
                std::string sqlErr;
                if (!checkSql(sql, sqlErr)) addError(r, path, sqlErr);
            }
            const std::string dsConn = asString(ds["connection"]);
            if (hasRest) {
                if (dsConn.empty()) {
                    addError(r, path + ".connection", "для rest-набора нужен connection");
                } else if (connKeys.count(dsConn) && connKinds[dsConn] != "rest") {
                    addError(r, path + ".connection",
                             "источник «" + dsConn + "» не помечен kind: \"rest\"");
                }
                const Json::Value &page = ds["rest"]["page"];
                if (page.isObject()) {
                    if (asString(page["param"]).empty()) {
                        addError(r, path + ".rest.page.param",
                                 "rest.page.param обязателен: имя query-параметра страницы");
                    }
                    if (page.isMember("size")) {
                        const int size = page["size"].asInt();
                        if (size < 1 || size > 50000) {
                            addError(r, path + ".rest.page.size", "rest.page.size: 1…50000");
                        }
                    }
                    if (page.isMember("maxPages")) {
                        const int pages = page["maxPages"].asInt();
                        if (pages < 1 || pages > 1000) {
                            addError(r, path + ".rest.page.maxPages", "rest.page.maxPages: 1…1000");
                        }
                    }
                    if (page.isMember("start") && page["start"].asInt() < 0) {
                        addError(r, path + ".rest.page.start", "rest.page.start: не меньше 0");
                    }
                }
                // ADR-117: метод, тело и наборы-источники значений
                const std::string method = asString(ds["rest"]["method"]).empty()
                                               ? "GET"
                                               : asString(ds["rest"]["method"]);
                if (method != "GET" && method != "POST") {
                    addError(r, path + ".rest.method", "допустимо GET или POST");
                }
                const Json::Value &restBody = ds["rest"]["body"];
                if (method == "POST" && restBody.isNull()) {
                    addError(r, path + ".rest.body", "для POST нужен шаблон тела");
                }
                if (!restBody.isNull() && !restBody.isObject() && !restBody.isArray()) {
                    addError(r, path + ".rest.body", "ожидается объект или массив");
                }
                const Json::Value &deps = ds["rest"]["dependsOn"];
                std::set<std::string> declaredDeps;
                if (!deps.isNull()) {
                    if (!deps.isArray()) {
                        addError(r, path + ".rest.dependsOn", "нужен массив ключей наборов");
                    } else {
                        for (Json::ArrayIndex i = 0; i < deps.size(); ++i) {
                            const std::string dep = asString(deps[i]);
                            const std::string dpath = path + ".rest.dependsOn." + std::to_string(i);
                            if (dep.empty()) {
                                addError(r, dpath, "ожидается ключ набора");
                            } else if (dep == key) {
                                addError(r, dpath, "набор не может зависеть сам от себя");
                            } else if (!root["datasets"].isMember(dep)) {
                                addError(r, dpath, "набор «" + dep + "» не объявлен в datasets");
                            } else {
                                declaredDeps.insert(dep);
                            }
                        }
                    }
                }
                // цикл по dependsOn (ADR-118): REST→REST не должен возвращаться к себе
                if (deps.isArray() && !deps.empty()) {
                    std::function<bool(const std::string &, const std::string &,
                                       std::set<std::string> &)>
                        reaches = [&](const std::string &from, const std::string &target,
                                      std::set<std::string> &seen) -> bool {
                        if (from == target) return true;
                        if (!seen.insert(from).second) return false;
                        const Json::Value &nested = root["datasets"][from]["rest"]["dependsOn"];
                        if (!nested.isArray()) return false;
                        for (const auto &n : nested) {
                            const std::string name = asString(n);
                            if (!name.empty() && reaches(name, target, seen)) return true;
                        }
                        return false;
                    };
                    for (Json::ArrayIndex i = 0; i < deps.size(); ++i) {
                        const std::string dep = asString(deps[i]);
                        if (dep.empty()) continue;
                        std::set<std::string> seen;
                        if (reaches(dep, key, seen)) {
                            addError(r, path + ".rest.dependsOn." + std::to_string(i),
                                     "цикл зависимостей: набор ссылается сам на себя через цепочку "
                                     "dependsOn");
                        }
                    }
                }

                // ADR-118: плейсхолдеры внутри строки (path, headers) — любое вхождение
                {
                    std::function<void(const std::string &, const std::string &)> checkInline =
                        [&](const std::string &text, const std::string &where) {
                            if (text.find('$') == std::string::npos) return;
                            size_t pos = 0;
                            bool found = false;
                            while ((pos = text.find('$', pos)) != std::string::npos) {
                                pos += 1;
                                const size_t start = pos;
                                while (pos < text.size() &&
                                       (std::isalnum(static_cast<unsigned char>(text[pos])) ||
                                        text[pos] == '_' || text[pos] == '-')) {
                                    pos += 1;
                                }
                                const std::string dep = text.substr(start, pos - start);
                                if (pos < text.size() && text[pos] == '.' && !dep.empty()) {
                                    pos += 1;
                                    const size_t colStart = pos;
                                    while (pos < text.size() &&
                                           (std::isalnum(static_cast<unsigned char>(text[pos])) ||
                                            text[pos] == '_' || text[pos] == '.' || text[pos] == '-')) {
                                        pos += 1;
                                    }
                                    const std::string col = text.substr(colStart, pos - colStart);
                                    if (!col.empty()) {
                                        found = true;
                                        if (!declaredDeps.count(dep)) {
                                            addError(r, where,
                                                     "плейсхолдер «$" + dep + "." + col +
                                                         "»: набор «" + dep +
                                                         "» не указан в rest.dependsOn");
                                        }
                                    }
                                }
                            }
                            if (!found) {
                                addError(r, where, "плейсхолдер: ожидается $набор.колонка");
                            }
                        };
                    checkInline(asString(ds["rest"]["path"]), path + ".rest.path");
                    const Json::Value &hdrs = ds["rest"]["headers"];
                    if (hdrs.isObject()) {
                        for (auto it = hdrs.begin(); it != hdrs.end(); ++it) {
                            checkInline(asString(*it), path + ".rest.headers." + it.name());
                        }
                    }
                }

                // плейсхолдеры $набор.колонка: только из declaredDeps, формат — набор.колонка
                const std::set<std::string> usedDeps = [&] {
                    std::set<std::string> used;
                    std::function<void(const Json::Value &, const std::string &)> walk =
                        [&](const Json::Value &value, const std::string &vpath) {
                            if (value.isString()) {
                                const std::string text = value.asString();
                                if (text.empty() || text[0] != '$') return;
                                const auto dot = text.find('.', 1);
                                if (dot == std::string::npos || dot == 1 || dot + 1 >= text.size()) {
                                    addError(r, vpath,
                                             "плейсхолдер «" + text + "»: ожидается $набор.колонка");
                                    return;
                                }
                                const std::string dep = text.substr(1, dot - 1);
                                const std::string col = text.substr(dot + 1);
                                if (!declaredDeps.count(dep)) {
                                    addError(r, vpath, "плейсхолдер «" + text + "»: набор «" + dep +
                                                           "» не указан в rest.dependsOn");
                                    return;
                                }
                                const Json::Value &depCols = root["datasets"][dep]["rest"]["columns"];
                                if (depCols.isArray()) {
                                    bool found = false;
                                    for (const auto &c : depCols) {
                                        const std::string name =
                                            asString(c["as"]).empty() ? asString(c["field"])
                                                                     : asString(c["as"]);
                                        if (name == col) found = true;
                                    }
                                    if (!found) {
                                        addError(r, vpath, "плейсхолдер «" + text +
                                                               "»: в наборе «" + dep +
                                                               "» нет колонки «" + col + "»");
                                    }
                                }
                                used.insert(dep);
                                return;
                            }
                            if (value.isArray()) {
                                for (Json::ArrayIndex i = 0; i < value.size(); ++i) {
                                    walk(value[i], vpath + "." + std::to_string(i));
                                }
                                return;
                            }
                            if (value.isObject()) {
                                for (auto it = value.begin(); it != value.end(); ++it) {
                                    walk(*it, vpath + "." + it.name());
                                }
                            }
                        };
                    walk(ds["rest"]["body"], path + ".rest.body");
                    walk(ds["rest"]["query"], path + ".rest.query");
                    return used;
                }();
                for (const auto &dep : declaredDeps) {
                    if (!usedDeps.count(dep)) {
                        addWarning(r, path + ".rest.dependsOn",
                                   "набор «" + dep + "» объявлен в dependsOn, но не используется");
                    }
                }

                const Json::Value &cols = ds["rest"]["columns"];
                if (!cols.isArray() || cols.empty()) {
                    addError(r, path + ".rest.columns", "rest.columns: нужен непустой массив колонок");
                } else {
                    // path (ADR-214): сегменты-ключи или числовые индексы через точку
                    const auto validPath = [](const std::string &value) {
                        std::string seg;
                        std::istringstream in(value);
                        bool first = true;
                        while (std::getline(in, seg, '.')) {
                            if (seg.empty()) return false;
                            const bool digits = std::all_of(seg.begin(), seg.end(), [](unsigned char c) {
                                return std::isdigit(c) != 0;
                            });
                            const bool ident = std::isalpha(static_cast<unsigned char>(seg[0])) || seg[0] == '_';
                            if (!digits && !ident) return false;
                            for (const char c : seg) {
                                if (!(std::isalnum(static_cast<unsigned char>(c)) || c == '_')) return false;
                            }
                            first = false;
                        }
                        return !first && !value.empty();
                    };
                    std::set<std::string> names;
                    for (Json::ArrayIndex i = 0; i < cols.size(); ++i) {
                        const std::string field = asString(cols[i]["field"]);
                        if (field.empty()) {
                            addError(r, path + ".rest.columns." + std::to_string(i),
                                     "у колонки нет field");
                            continue;
                        }
                        const std::string colPath = asString(cols[i]["path"]);
                        if (!colPath.empty() && !validPath(colPath)) {
                            addError(r, path + ".rest.columns." + std::to_string(i) + ".path",
                                     "path: ключи и числовые индексы через точку");
                        }
                        const std::string name = asString(cols[i]["as"]).empty() ? field : asString(cols[i]["as"]);
                        if (!names.insert(name).second) {
                            addError(r, path + ".rest.columns." + std::to_string(i),
                                     "колонка «" + name + "» повторяется");
                        }
                    }
                }
            }
            if (hasJoin) {
                const Json::Value &join = ds["join"];
                // достижимость по ссылкам join: защита от циклов при цепочках
                auto reaches = [&root](const std::string &from, const std::string &target) {
                    std::set<std::string> seen;
                    std::vector<std::string> stack{from};
                    while (!stack.empty()) {
                        const std::string cur = stack.back();
                        stack.pop_back();
                        if (!seen.insert(cur).second) continue;
                        const Json::Value &d = root["datasets"][cur];
                        if (!d.isObject() || !d.isMember("join")) continue;
                        for (const char *side : {"left", "right"}) {
                            const std::string name = asString(d["join"][side]["dataset"]);
                            if (name.empty()) continue;
                            if (name == target) return true;
                            stack.push_back(name);
                        }
                    }
                    return false;
                };
                for (const char *side : {"left", "right"}) {
                    const Json::Value &s = join[side];
                    const std::string ref = s.isObject() ? asString(s["dataset"]) : asString(s);
                    const std::string spath = path + ".join." + side + ".dataset";
                    if (ref.empty()) {
                        addError(r, spath, "нужен набор-источник");
                    } else if (ref == key) {
                        addError(r, spath, "набор не может объединяться сам с собой");
                    } else if (!root["datasets"].isMember(ref)) {
                        addError(r, spath, "набор «" + ref + "» не объявлен в datasets");
                    } else if (reaches(ref, key)) {
                        // цепочки A⋈B⋈C разрешены, цикл — нет (ADR-108)
                        addError(r, spath, "цикл объединений: набор ссылается сам на себя через цепочку");
                    }
                }
                // глубина цепочки: A⋈B⋈C разрешены, но не безгранично (ADR-111)
                std::function<int(const std::string &, std::set<std::string>)> depthOf =
                    [&root, &depthOf](const std::string &name, std::set<std::string> seen) -> int {
                    if (name.empty() || seen.count(name)) return 0;
                    const Json::Value &nested = root["datasets"][name];
                    if (!nested.isObject() || !nested.isMember("join")) return 1;
                    seen.insert(name);
                    const Json::Value &j = nested["join"];
                    int best = 0;
                    for (const char *side : {"left", "right"}) {
                        const Json::Value &sv = j[side];
                        const std::string ref = sv.isObject() ? asString(sv["dataset"]) : asString(sv);
                        best = std::max(best, depthOf(ref, seen));
                    }
                    return 1 + best;
                };
                const int chainDepth = depthOf(key, {});
                if (chainDepth > kMaxJoinDepth) {
                    addError(r, path + ".join",
                             "глубина цепочки объединений " + std::to_string(chainDepth) +
                                 " больше допустимой " + std::to_string(kMaxJoinDepth));
                }
                const Json::Value &cols = join["columns"];
                std::set<std::string> asNames;
                if (cols.isArray()) {
                    for (Json::ArrayIndex i = 0; i < cols.size(); ++i) {
                        const std::string field = asString(cols[i]["field"]);
                        if (field.empty()) {
                            addError(r, path + ".join.columns." + std::to_string(i),
                                     "у колонки нет field");
                            continue;
                        }
                        const std::string name = asString(cols[i]["as"]).empty() ? field : asString(cols[i]["as"]);
                        if (!asNames.insert(name).second) {
                            addError(r, path + ".join.columns." + std::to_string(i),
                                     "имя «" + name + "» повторяется");
                        }
                    }
                }
                const Json::Value &on = join["on"];
                if (on.isArray()) {
                    for (Json::ArrayIndex i = 0; i < on.size(); ++i) {
                        const std::string leftCol = asString(on[i]["left"]);
                        const std::string rightCol = asString(on[i]["right"]);
                        if (leftCol.empty() || rightCol.empty()) {
                            addError(r, path + ".join.on." + std::to_string(i),
                                     "у пары нужны left и right");
                            continue;
                        }
                        // тип ключа должен совпадать с объявленным типом колонки REST-стороны,
                        // иначе ключи молча не совпадут (ADR-108)
                        const std::string keyType = asString(on[i]["type"]).empty()
                                                        ? "text"
                                                        : asString(on[i]["type"]);
                        for (const char *side : {"left", "right"}) {
                            const std::string ref = asString(join[side]["dataset"]);
                            const Json::Value &sideDs = root["datasets"][ref];
                            if (!sideDs.isObject() || !sideDs.isMember("rest")) continue;
                            const std::string column = std::string(side) == "left" ? leftCol : rightCol;
                            for (const auto &c : sideDs["rest"]["columns"]) {
                                const std::string name = asString(c["as"]).empty() ? asString(c["field"])
                                                                                  : asString(c["as"]);
                                if (name != column) continue;
                                const std::string colType =
                                    asString(c["type"]).empty() ? "text" : asString(c["type"]);
                                if (colType != keyType) {
                                    addError(r, path + ".join.on." + std::to_string(i) + "." + side,
                                             "тип ключа «" + keyType +
                                                 "» не совпадает с типом колонки «" + colType + "»");
                                }
                            }
                        }
                    }
                }
            }
            if (!dsConn.empty() && dsConn != "default" && !connKeys.count(dsConn)) {
                addError(r, path + ".connection", "источник «" + dsConn + "» не объявлен в connections");
            }
            if (ds["params"].isObject()) {
                for (const auto &paramName : ds["params"].getMemberNames()) {
                    const Json::Value &source = ds["params"][paramName];
                    if (!source.isString()) continue;
                    const std::string ref = source.asString();
                    if (ref.empty() || ref[0] != '$') continue;
                    if (!paramIndex.count(ref.substr(1))) {
                        addError(r, path + ".params." + paramName,
                                 "ссылка на необъявленный параметр «" + ref.substr(1) + "»");
                    }
                }
            }

            // Стили набора (ADR-91): блоки этого набора наследуют их, block.styles перекрывает.
            // Поля колонок набора статически неизвестны, поэтому проверяем формат даты и цвета.
            const Json::Value &dsStyles = ds["styles"];
            if (dsStyles.isObject() && dsStyles["columns"].isObject()) {
                std::set<std::string> palette;
                for (const auto &name : root["styles"]["palette"].getMemberNames()) palette.insert(name);
                for (const auto &field : dsStyles["columns"].getMemberNames()) {
                    const std::string spath = path + ".styles.columns." + field;
                    const Json::Value &style = dsStyles["columns"][field];
                    checkDateFormat(r, style["format"], spath + ".format");
                    for (const char *zone : {"text", "background"}) {
                        const std::string value = asString(style["colors"][zone]);
                        if (value.empty() || value == "transparent") continue;
                        const bool hex = value.size() == 4 || value.size() == 7;
                        if (hex && value[0] == '#') continue;
                        if (!palette.count(value)) {
                            addError(r, spath + ".colors." + zone,
                                     "цвет «" + value + "» не hex и не объявлен в styles.palette");
                        }
                    }
                }
            }
        }
    }

    // блоки: тип, набор данных, колонки, диаграммы, текст
    if (root["blocks"].isArray()) {
        Json::ArrayIndex index = 0;
        for (const auto &block : root["blocks"]) {
            const std::string base = "blocks." + std::to_string(index);
            const std::string type = asString(block["type"]);
            const bool isTable = type == "table";
            const bool isChart = type == "chart";
            const bool isKpi = type == "kpi";
            const bool isLegend = type == "legend";
            const bool isImage = type == "image";

            if (type != "text" && !isTable && !isChart && !isKpi && !isLegend && !isImage) {
                addError(r, base + ".type", "неизвестный тип блока «" + (type.empty() ? "—" : type) +
                                                "» (допустимо: text, table, chart, kpi, legend, image)");
                ++index;
                continue;
            }

            // Рисунок (ADR-169): ссылка на хранилище сервера, alt обязателен. Внешние URL
            // не принимаем — иначе сервер не знает, что отрисует браузер, и картинка
            // может пропасть вместе с чужим сайтом.
            if (isImage) {
                static const std::regex assetSrcRe("^/api/assets/[a-z0-9]{16}$");
                const std::string src = asString(block["src"]);
                if (src.empty()) {
                    addError(r, base + ".src", "src обязателен: /api/assets/{id}");
                } else if (!std::regex_match(src, assetSrcRe)) {
                    addError(r, base + ".src",
                             "src должен быть ссылкой на рисунок сервера: /api/assets/{id}");
                }
                const std::string alt = asString(block["alt"]);
                if (alt.empty()) {
                    addError(r, base + ".alt", "alt обязателен: текст для незрячих");
                } else if (utf8Length(alt) > 200) {
                    addError(r, base + ".alt", "alt: не длиннее 200 символов");
                }
                if (block.isMember("height") && !block["height"].isNull()) {
                    const auto h = block["height"];
                    if (!h.isInt() || h.asInt() < 24 || h.asInt() > 600) {
                        addError(r, base + ".height", "height рисунка: целое 24…600");
                    }
                }
                if (block.isMember("fit") && !block["fit"].isNull()) {
                    const std::string fit = asString(block["fit"]);
                    if (fit != "contain" && fit != "cover") {
                        addError(r, base + ".fit", "fit: contain или cover");
                    }
                }
                if (block.isMember("align") && !block["align"].isNull()) {
                    const std::string align = asString(block["align"]);
                    if (align != "left" && align != "center" && align != "right") {
                        addError(r, base + ".align", "align: left, center или right");
                    }
                }
                if (block.isMember("link") && !block["link"].isNull()) {
                    static const std::regex linkRe("^https?://[^\\s]+$");
                    const std::string link = asString(block["link"]);
                    if (!link.empty() && !std::regex_match(link, linkRe)) {
                        addError(r, base + ".link", "link: ссылка http(s)://");
                    }
                }
                ++index;
                continue;
            }

            // KPI-карточка (ADR-159): набор обязателен, значение — поле первой строки
            if (isKpi) {
                checkBlockHeight(r, block, base);
                const std::string kpiKey = asString(block["dataKey"]);
                if (kpiKey.empty()) {
                    addError(r, base + ".dataKey", "dataKey обязателен");
                } else if (!root["datasets"].isObject() || !root["datasets"].isMember(kpiKey)) {
                    addError(r, base + ".dataKey", "набор данных «" + kpiKey + "» не объявлен в datasets");
                }
                // Либо одна карточка (valueField), либо список показателей items[] (ADR-164)
                const bool hasItems = block["items"].isArray() && !block["items"].empty();
                if (hasItems) {
                    Json::ArrayIndex i = 0;
                    for (const auto &item : block["items"]) {
                        if (!item.isObject() || asString(item["valueField"]).empty()) {
                            addError(r, base + ".items." + std::to_string(i) + ".valueField",
                                     "у показателя нужно поле valueField");
                        }
                        if (item.isMember("decimals") && !item["decimals"].isNull()) {
                            const auto d = item["decimals"];
                            if (!d.isInt() || d.asInt() < 0 || d.asInt() > 6) {
                                addError(r, base + ".items." + std::to_string(i) + ".decimals",
                                         "decimals: целое 0…6");
                            }
                        }
                        ++i;
                    }
                    if (!asString(block["valueField"]).empty()) {
                        addWarning(r, base + ".valueField", "valueField блока игнорируется: задан items[]");
                    }
                } else if (asString(block["valueField"]).empty()) {
                    addError(r, base + ".valueField", "KPI-карточке нужно поле valueField");
                }
                if (block.isMember("decimals") && !block["decimals"].isNull()) {
                    const auto d = block["decimals"];
                    if (!d.isInt() || d.asInt() < 0 || d.asInt() > 6) {
                        addError(r, base + ".decimals", "decimals: целое 0…6");
                    }
                }
                ++index;
                continue;
            }

            // Легенда (ADR-160): оформление, набор данных не нужен, но маркеры без подписи бесполезны
            if (isLegend) {
                checkBlockHeight(r, block, base);
                if (!block["items"].isArray() || block["items"].empty()) {
                    addError(r, base + ".items", "items должен быть непустым массивом");
                } else {
                    for (Json::ArrayIndex i = 0; i < block["items"].size(); ++i) {
                        const auto &item = block["items"][i];
                        if (!item.isObject() || asString(item["label"]).empty()) {
                            // путь совпадает с клиентским, иначе parity расходится
                            addError(r, base + ".items." + std::to_string(i) + ".label",
                                     "у маркера нужна подпись label");
                        }
                    }
                }
                ++index;
                continue;
            }

            // Ширина в 12-колоночной сетке (ADR-96): span 1…12, старый width — совместимость
            if (block.isMember("span") && !block["span"].isNull()) {
                const Json::Value &span = block["span"];
                if (!span.isInt() || span.asInt() < 1 || span.asInt() > 12) {
                    addError(r, base + ".span", "span — целое число от 1 до 12");
                }
            }

            if (type == "text") {
                if (block.isMember("height") && !block["height"].isNull()) {
                    addError(r, base + ".height", "height допустим только у таблицы и диаграммы");
                }
                // Строка для {{data.<колонка>}} берётся из набора данных (ADR-101)
                const std::string textKey = asString(block["dataKey"]);
                if (!textKey.empty() && !datasetKeys.count(textKey)) {
                    addError(r, base + ".dataKey", "набор «" + textKey + "» не объявлен в datasets");
                }
                const std::string textBody = asString(block["text"]);
                if (textKey.empty() && textBody.find("{{data.") != std::string::npos) {
                    addError(r, base + ".text",
                             "подстановка {{data.<колонка>}} требует dataKey — набор, откуда брать строку");
                }
                const std::string text = asString(block["text"]);
                if (text.empty()) addError(r, base + ".text", "text обязателен для текстового блока");
                for (std::size_t pos = 0; (pos = text.find("{{", pos)) != std::string::npos;) {
                    const std::size_t end = text.find("}}", pos);
                    if (end == std::string::npos) break;
                    std::string expr = text.substr(pos + 2, end - pos - 2);
                    // Фильтр формата отделяется «|»: {{from | date:DD.MM.YYYY}} (ADR-204)
                    std::string filter;
                    const auto bar = expr.find('|');
                    if (bar != std::string::npos) {
                        filter = expr.substr(bar + 1);
                        expr = expr.substr(0, bar);
                    }
                    if (!filter.empty()) {
                        std::string kind = filter;
                        const auto colon = kind.find(':');
                        const std::string pattern = colon == std::string::npos ? "" : kind.substr(colon + 1);
                        if (colon != std::string::npos) kind = kind.substr(0, colon);
                        kind.erase(std::remove_if(kind.begin(), kind.end(),
                                                  [](unsigned char c) { return std::isspace(c) != 0; }),
                                   kind.end());
                        const bool known = kind == "date" || kind == "datetime" || kind == "time" ||
                                           kind == "long" || kind == "iso";
                        if (!known) {
                            addError(r, base + ".text",
                                     "неизвестный формат даты в подстановке: «" + kind +
                                         "» (date, datetime, time, long, iso)");
                        } else if (kind == "date" || kind == "datetime") {
                            // свой паттерн после «:» — проверяем, что в нём есть токен даты
                            if (!pattern.empty() && pattern.find_first_of("YMDHms") == std::string::npos) {
                                addWarning(r, base + ".text",
                                           "в шаблоне даты нет токенов (YYYY, MM, DD, HH, mm): подстановка "
                                           "останется текстом");
                            }
                        }
                    }
                    std::string name = expr;
                    name.erase(std::remove_if(name.begin(), name.end(),
                                              [](unsigned char c) { return std::isspace(c) != 0; }),
                               name.end());
                    // {{data.<колонка>}} — не параметр, а колонка строки набора (ADR-101)
                    const bool isDataRef = name.rfind("data.", 0) == 0;
                    if (!name.empty() && !isDataRef && !paramIndex.count(name)) {
                        addError(r, base + ".text", "в тексте используется необъявленный параметр «" + name + "»");
                    }
                    pos = end + 2;
                }
                checkDrill(r, block, base, false, false);
                ++index;
                continue;
            }

            const std::string dataKey = asString(block["dataKey"]);
            if (dataKey.empty()) {
                addError(r, base + ".dataKey", "dataKey обязателен");
            } else if (!root["datasets"].isObject() || !root["datasets"].isMember(dataKey)) {
                addError(r, base + ".dataKey", "набор данных «" + dataKey + "» не объявлен в datasets");
            }

            if (isTable) {
                if (!block["columns"].isArray() || block["columns"].empty()) {
                    addError(r, base + ".columns", "columns должен быть непустым массивом");
                } else {
                    checkTableBlock(r, block, base, columnsByDataKey);
                    if (block["grandTotal"].asBool()) {
                        bool hasLeaf = false;
                        for (const auto &col : block["columns"]) {
                            if (!col["group"].asBool()) hasLeaf = true;
                        }
                        if (!hasLeaf) {
                            addWarning(r, base + ".grandTotal", "нет листовых колонок для строки ИТОГО");
                        }
                    }
                }
                // порядок деталей группы (ADR-71): только у блока с серверной агрегацией
                if (!block["detailOrder"].isNull()) {
                    const Json::Value &order = block["detailOrder"];
                    const bool aggregated = block["aggregate"].isObject();
                    if (!order.isArray() || order.size() < 1 || order.size() > 4) {
                        addError(r, base + ".detailOrder", "detailOrder: от 1 до 4 полей");
                    } else if (!aggregated) {
                        addError(r, base + ".detailOrder", "detailOrder имеет смысл только с aggregate");
                    } else {
                        for (Json::ArrayIndex i = 0; i < order.size(); ++i) {
                            const Json::Value &item = order[i];
                            const std::string path = base + ".detailOrder." + std::to_string(i);
                            if (!item.isObject()) {
                                addError(r, path, "элемент — объект {field, dir}");
                                continue;
                            }
                            const std::string field = item["field"].asString();
                            if (field.empty() || !std::all_of(field.begin(), field.end(), [](unsigned char c) {
                                    return std::isalnum(c) || c == '_';
                                }) || std::isdigit(static_cast<unsigned char>(field[0]))) {
                                addError(r, path + ".field", "нужно имя поля");
                            }
                            if (!item["dir"].isNull()) {
                                const std::string dir = item["dir"].asString();
                                if (dir != "asc" && dir != "desc") {
                                    addError(r, path + ".dir", "направление: asc или desc");
                                }
                            }
                        }
                    }
                }
                // Названия строк итогов (ADR-188)
                if (block.isMember("grandTotalLabel") && !block["grandTotalLabel"].isNull()) {
                    const std::string v = asString(block["grandTotalLabel"]);
                    if (v.empty()) {
                        addError(r, base + ".grandTotalLabel", "название итога не может быть пустым");
                    } else if (utf8Length(v) > 200) {
                        addError(r, base + ".grandTotalLabel", "название итога: не длиннее 200 символов");
                    } else if (utf8Length(v) > 80) {
                        addWarning(r, base + ".grandTotalLabel",
                                   "длинное название итога: не поместится в ячейку без переноса (wrap)");
                    }
                }
                if (block.isMember("subtotalLabel") && !block["subtotalLabel"].isNull()) {
                    const std::string v = asString(block["subtotalLabel"]);
                    if (v.empty()) {
                        addError(r, base + ".subtotalLabel", "название подытога не может быть пустым");
                    } else if (utf8Length(v) > 200) {
                        addError(r, base + ".subtotalLabel", "название подытога: не длиннее 200 символов");
                    } else if (v.find("{value}") == std::string::npos) {
                        addWarning(r, base + ".subtotalLabel",
                                   "в подписи нет {value}: значение группы будет добавлено в конец");
                    } else if (utf8Length(v) > 80) {
                        addWarning(r, base + ".subtotalLabel",
                                   "длинное название подытога: не поместится в ячейку без переноса (wrap)");
                    }
                }
                // Сортировка таблицы (ADR-183): поле данных или заголовок вычисляемой колонки
                if (block.isMember("sort") && !block["sort"].isNull()) {
                    const Json::Value &sort = block["sort"];
                    if (!sort.isArray() || sort.size() < 1 || sort.size() > 4) {
                        addError(r, base + ".sort", "sort: от 1 до 4 правил");
                    } else {
                        // имена, которые видит пользователь: поля листьев и заголовки выражений
                        std::set<std::string> names;
                        std::function<void(const Json::Value &)> collect = [&](const Json::Value &col) {
                            if (col["children"].isArray()) {
                                for (const auto &child : col["children"]) collect(child);
                                return;
                            }
                            const std::string f = asString(col["field"]);
                            if (!f.empty()) names.insert(f);
                            if (!asString(col["expression"]).empty() && !asString(col["title"]).empty()) {
                                names.insert(asString(col["title"]));
                            }
                        };
                        for (const auto &col : block["columns"]) collect(col);
                        for (Json::ArrayIndex i = 0; i < sort.size(); ++i) {
                            const Json::Value &item = sort[i];
                            const std::string path = base + ".sort." + std::to_string(i);
                            if (!item.isObject()) {
                                addError(r, path, "элемент — объект {field, dir}");
                                continue;
                            }
                            const std::string field = asString(item["field"]);
                            if (field.empty()) {
                                addError(r, path + ".field", "нужно имя поля");
                            } else if (!names.count(field)) {
                                addError(r, path + ".field",
                                         "колонки «" + field +
                                             "» нет в таблице: укажите поле данных или заголовок вычисляемой колонки");
                            }
                            if (!item["dir"].isNull()) {
                                const std::string dir = asString(item["dir"]);
                                if (dir != "asc" && dir != "desc") {
                                    addError(r, path + ".dir", "направление: asc или desc");
                                }
                            }
                        }
                    }
                }
                checkDrill(r, block, base, true, false);
            } else {
                checkChartBlock(r, block, base);
                checkDrill(r, block, base, false, true);
            }
            ++index;
        }
    }

    checkGlobalStyleColumns(r, root);

    return r;
}

} // namespace rep
