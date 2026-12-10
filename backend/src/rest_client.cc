#include "rest_client.h"

#include "negotiate.h"

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <set>
#include <sstream>

#include <cstdio>
#include <iomanip>
#include <limits>

#include <drogon/HttpClient.h>

#include "env.h"

namespace rep {

namespace {

// Короткое тело ответа для лога: одна строка, без переводов строк, не длиннее limit байт.
std::string bodyPreview(const std::string &body, std::size_t limit = 400) {
    std::string out;
    out.reserve(std::min(limit, body.size()));
    bool space = false;
    for (const char c : body) {
        if (out.size() >= limit) break;
        if (std::isspace(static_cast<unsigned char>(c))) {
            space = true;
            continue;
        }
        if (space && !out.empty()) out.push_back(' ');
        space = false;
        out.push_back(c);
    }
    if (body.size() > out.size()) out += "…";
    return out;
}

std::string trim(const std::string &s) {
    size_t a = 0, b = s.size();
    while (a < b && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
    while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
    return s.substr(a, b - a);
}

// Хост и порт из baseUrl: "http://crm.example.com:8080/api" → "crm.example.com:8080".
bool splitHost(const std::string &baseUrl, std::string &hostPort, std::string &error) {
    std::string rest = baseUrl;
    const auto scheme = rest.find("://");
    if (scheme != std::string::npos) {
        const std::string proto = rest.substr(0, scheme);
        if (proto != "http" && proto != "https") {
            error = "источник REST: поддерживаются только http и https";
            return false;
        }
        rest = rest.substr(scheme + 3);
    }
    const auto slash = rest.find('/');
    if (slash != std::string::npos) rest = rest.substr(0, slash);
    if (rest.empty()) {
        error = "источник REST: в baseUrl нет хоста";
        return false;
    }
    hostPort = rest;
    return true;
}

std::string jsonScalar(const Json::Value &v) {
    if (v.isNull()) return {};
    if (v.isBool()) return v.asBool() ? "true" : "false";
    if (v.isInt64()) return std::to_string(v.asInt64());
    if (v.isUInt64()) return std::to_string(v.asUInt64());
    if (v.isDouble()) {
        // max_digits10: иначе dval -5.55086612701416 терял точность до 6 значащих цифр
        std::ostringstream os;
        os << std::setprecision(std::numeric_limits<double>::max_digits10) << v.asDouble();
        return os.str();
    }
    if (v.isObject() || v.isArray()) {
        Json::StreamWriterBuilder wb;
        wb["indentation"] = "";
        return Json::writeString(wb, v);
    }
    return v.asString();
}

// Путь к значению в элементе REST-ответа: ключи объектов и числовые индексы массивов.
// Пусто — значение не найдено (ячейка остаётся пустой), а не ошибка всего набора (ADR-214).
const Json::Value *jsonPath(const Json::Value &root, const std::string &path) {
    const Json::Value *node = &root;
    std::string seg;
    std::istringstream in(path);
    while (std::getline(in, seg, '.')) {
        if (seg.empty()) return nullptr;
        if (node->isObject() && node->isMember(seg)) {
            node = &(*node)[seg];
        } else if (node->isArray() && std::all_of(seg.begin(), seg.end(), [](unsigned char c) {
                       return std::isdigit(c) != 0;
                   })) {
            const auto idx = static_cast<Json::ArrayIndex>(std::stoul(seg));
            if (idx >= node->size()) return nullptr;
            node = &(*node)[idx];
        } else {
            return nullptr;
        }
    }
    return node;
}

// Значение приводится к объявленному типу: int — целое, float — число, bool — true/false,
// дата и текст — как есть. Несовместимое значение остаётся текстом (видно в отчёте).
std::string coerce(const std::string &raw, const std::string &type) {
    if (raw.empty() || type == "text") return raw;
    if (type == "int") {
        try {
            return std::to_string(std::stoll(trim(raw)));
        } catch (...) {
            return raw;
        }
    }
    if (type == "float") {
        try {
            const double d = std::stod(trim(raw));
            std::ostringstream os;
            // max_digits10: не терять точность dval при нормализации типа (ADR-214)
            os << std::setprecision(std::numeric_limits<double>::max_digits10) << d;
            return os.str();
        } catch (...) {
            return raw;
        }
    }
    if (type == "bool") {
        const std::string low = trim(raw);
        if (low == "true" || low == "1" || low == "yes") return "true";
        if (low == "false" || low == "0" || low == "no") return "false";
        return raw;
    }
    return raw;
}

std::string urlEncode(const std::string &value) {
    static const char *hex = "0123456789ABCDEF";
    std::string out;
    for (unsigned char c : value) {
        if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
            out += static_cast<char>(c);
        } else {
            out += '%';
            out += hex[c >> 4];
            out += hex[c & 0xF];
        }
    }
    return out;
}

}  // namespace

bool parseRestSpec(const Json::Value &rest, RestSpec &out, std::string &error) {
    out = RestSpec{};
    if (!rest.isObject()) {
        error = "datasets.<key>.rest должен быть объектом";
        return false;
    }
    out.path = rest.get("path", "").asString();
    if (out.path.empty() || out.path[0] != '/') {
        error = "rest.path обязателен и должен начинаться с '/'";
        return false;
    }
    const Json::Value &q = rest["query"];
    if (q.isObject()) {
        for (auto it = q.begin(); it != q.end(); ++it) out.query[it.name()] = jsonScalar(*it);
    }
    out.dedupe = rest.get("dedupe", false).asBool();
    out.method = rest.get("method", "GET").asString();
    if (out.method != "GET" && out.method != "POST") {
        error = "rest.method: допустимо GET или POST";
        return false;
    }
    const Json::Value &hdrs = rest["headers"];
    if (!hdrs.isNull()) {
        if (!hdrs.isObject()) {
            error = "rest.headers: нужен объект имя → значение";
            return false;
        }
        for (auto it = hdrs.begin(); it != hdrs.end(); ++it) {
            if (!it->isString()) {
                error = "rest.headers: значения — строки (можно с $набор.колонка)";
                return false;
            }
            out.headers[it.name()] = it->asString();
        }
    }
    out.body = rest["body"]; // шаблон с плейсхолдерами $набор.колонка (ADR-117)
    if (rest["body"].isNull() && out.method == "POST") {
        error = "rest.body: для POST нужен шаблон тела";
        return false;
    }
    if (!rest["body"].isNull() && !rest["body"].isObject() && !rest["body"].isArray()) {
        error = "rest.body: ожидается объект или массив";
        return false;
    }
    const Json::Value &deps = rest["dependsOn"];
    if (!deps.isNull()) {
        if (!deps.isArray()) {
            error = "rest.dependsOn: нужен массив ключей наборов";
            return false;
        }
        for (const auto &d : deps) {
            if (!d.isString() || d.asString().empty()) {
                error = "rest.dependsOn: элементы — строки с ключами наборов";
                return false;
            }
            out.dependsOn.push_back(d.asString());
        }
    }
    out.rowsPath = rest.get("rowsPath", "").asString();
    const Json::Value &page = rest["page"];
    if (page.isObject()) {
        out.page.mode = page.get("mode", "page").asString();
        if (out.page.mode != "page" && out.page.mode != "offset") {
            error = "rest.page.mode: допустимо page или offset";
            return false;
        }
        out.page.param = page.get("param", "page").asString();
        out.page.sizeParam = page.get("sizeParam", "limit").asString();
        if (page.isMember("size")) out.page.size = page["size"].asInt();
        if (page.isMember("maxPages")) out.page.maxPages = page["maxPages"].asInt();
        if (page.isMember("start")) out.page.start = page["start"].asInt();
        if (out.page.size <= 0 || out.page.size > 50000) {
            error = "rest.page.size: 1…50000";
            return false;
        }
        if (out.page.maxPages <= 0 || out.page.maxPages > 1000) {
            error = "rest.page.maxPages: 1…1000";
            return false;
        }
    }
    const Json::Value &cols = rest["columns"];
    if (!cols.isArray() || cols.empty()) {
        error = "rest.columns: нужен непустой массив колонок (типы из JSON неоднозначны)";
        return false;
    }
    for (const auto &c : cols) {
        if (!c.isObject()) {
            error = "rest.columns: колонка должна быть объектом";
            return false;
        }
        RestColumn col;
        col.field = c.get("field", "").asString();
        col.path = c.get("path", "").asString();
        if (col.field.empty()) {
            error = "rest.columns: у колонки нет field";
            return false;
        }
        col.type = c.get("type", "text").asString();
        static const std::vector<std::string> types = {"text", "int", "float", "date", "datetime", "bool"};
        if (std::find(types.begin(), types.end(), col.type) == types.end()) {
            error = "rest.columns." + col.field + ": неизвестный тип '" + col.type + "'";
            return false;
        }
        col.title = c.get("title", "").asString();
        col.as = c.get("as", "").asString();
        out.columns.push_back(col);
    }
    return true;
}

std::vector<std::string> parseAllowHosts(const std::string &value) {
    std::vector<std::string> out;
    std::string cur;
    for (char ch : value) {
        if (ch == ',' || ch == ';') {
            const std::string t = trim(cur);
            if (!t.empty()) out.push_back(t);
            cur.clear();
            continue;
        }
        cur += ch;
    }
    const std::string t = trim(cur);
    if (!t.empty()) out.push_back(t);
    return out;
}

bool restHostAllowed(const std::string &baseUrl, const std::vector<std::string> &allowed,
                     std::string &host, std::string &error) {
    if (!splitHost(baseUrl, host, error)) return false;
    if (allowed.empty()) {
        error = "REST-источники запрещены: задайте REP_REST_ALLOW_HOSTS (список хостов через запятую)";
        return false;
    }
    std::string hostOnly = host;
    const auto colon = hostOnly.rfind(':');
    if (colon != std::string::npos && hostOnly.find(']') == std::string::npos) {
        hostOnly = hostOnly.substr(0, colon);
    }
    for (const auto &a : allowed) {
        if (a == host || a == hostOnly) return true;
    }
    error = "источник REST: хост '" + host + "' не входит в REP_REST_ALLOW_HOSTS";
    return false;
}

bool parseRestRows(const std::string &body, const RestSpec &spec, DatasetRows &out, std::string &error) {
    out = DatasetRows{};
    Json::CharReaderBuilder b;
    Json::Value root;
    std::string errs;
    std::istringstream in(body);
    if (!Json::parseFromStream(b, in, &root, &errs)) {
        error = "ответ REST не разбирается как JSON";
        return false;
    }
    const Json::Value *node = &root;
    if (!spec.rowsPath.empty()) {
        std::string seg;
        std::istringstream path(spec.rowsPath);
        while (std::getline(path, seg, '.')) {
            if (seg.empty()) continue;
            if (node->isObject() && node->isMember(seg)) {
                node = &(*node)[seg];
            } else if (node->isArray() && !seg.empty() &&
                       std::all_of(seg.begin(), seg.end(), [](unsigned char c) { return std::isdigit(c); })) {
                const auto idx = static_cast<Json::ArrayIndex>(std::stoul(seg));
                if (idx >= node->size()) {
                    error = "rest.rowsPath: в массиве нет индекса " + seg;
                    return false;
                }
                node = &(*node)[idx];
            } else {
                error = "rest.rowsPath: в ответе нет '" + seg + "'";
                return false;
            }
        }
    }
    if (!node->isArray()) {
        error = "rest.rowsPath: ожидался массив строк";
        return false;
    }
    for (const auto &c : spec.columns) {
        RowColumn col;
        col.name = c.as.empty() ? c.field : c.as;
        col.type = c.type;
        col.title = c.title;
        out.columns.push_back(col);
    }
    out.rows.reserve(node->size());
    for (const auto &item : *node) {
        std::vector<std::string> row;
        row.reserve(spec.columns.size());
        for (const auto &c : spec.columns) {
            std::string raw;
            if (item.isObject()) {
                const Json::Value *value = jsonPath(item, c.path.empty() ? c.field : c.path);
                if (value) raw = jsonScalar(*value);
            }
            row.push_back(coerce(raw, c.type));
        }
        out.rows.push_back(std::move(row));
    }
    return true;
}

RestCache::RestCache(size_t maxEntries, int defaultTtlSeconds)
    : maxEntries_(maxEntries), defaultTtl_(defaultTtlSeconds) {}

bool RestCache::get(const std::string &key, std::string &body) {
    std::lock_guard<std::mutex> lock(mutex_);
    const auto it = entries_.find(key);
    if (it == entries_.end()) return false;
    if (std::chrono::steady_clock::now() >= it->second.expires) {
        entries_.erase(it);
        return false;
    }
    body = it->second.body;
    return true;
}

void RestCache::put(const std::string &key, const std::string &body, int ttlSeconds) {
    const int ttl = ttlSeconds > 0 ? ttlSeconds : defaultTtl_;
    if (ttl <= 0) return; // кеш выключен
    std::lock_guard<std::mutex> lock(mutex_);
    if (entries_.size() >= maxEntries_ && entries_.find(key) == entries_.end()) {
        // простая эвикция: самая старая по сроку
        auto oldest = entries_.begin();
        for (auto it = entries_.begin(); it != entries_.end(); ++it) {
            if (it->second.expires < oldest->second.expires) oldest = it;
        }
        if (oldest != entries_.end()) entries_.erase(oldest);
    }
    entries_[key] = {body, std::chrono::steady_clock::now() + std::chrono::seconds(ttl)};
}

size_t RestCache::size() {
    std::lock_guard<std::mutex> lock(mutex_);
    return entries_.size();
}

namespace {

// "$набор.колонка" (ADR-117). Возвращает false, если строка — не плейсхолдер.
bool parsePlaceholder(const std::string &s, std::string &dataset, std::string &column) {
    if (s.size() < 4 || s[0] != '$') return false;
    const auto dot = s.find('.', 1);
    if (dot == std::string::npos || dot == 1 || dot + 1 >= s.size()) return false;
    dataset = s.substr(1, dot - 1);
    column = s.substr(dot + 1);
    if (dataset.find('.') != std::string::npos) return false;
    return true;
}

bool isPlaceholder(const Json::Value &v) {
    if (!v.isString()) return false;
    std::string d, c;
    return parsePlaceholder(v.asString(), d, c);
}

// Есть ли в значении хотя бы один плейсхолдер (нужно для правила разворота массива).
bool hasPlaceholders(const Json::Value &v) {
    if (isPlaceholder(v)) return true;
    if (v.isArray()) {
        for (const auto &e : v) {
            if (hasPlaceholders(e)) return true;
        }
    } else if (v.isObject()) {
        for (auto it = v.begin(); it != v.end(); ++it) {
            if (hasPlaceholders(*it)) return true;
        }
    }
    return false;
}

// Набор, из которого берутся значения в шаблоне; все плейсхолдеры обязаны ссылаться на него,
// иначе разворот по строкам неоднозначен.
bool templateDataset(const Json::Value &v, std::string &dataset, std::string &error) {
    if (isPlaceholder(v)) {
        std::string d, c;
        parsePlaceholder(v.asString(), d, c);
        if (dataset.empty()) dataset = d;
        if (dataset != d) {
            error = "разворот массива: плейсхолдеры из разных наборов (" + dataset + ", " + d +
                    ") — неоднозначно";
            return false;
        }
        return true;
    }
    if (v.isArray()) {
        for (const auto &e : v) {
            if (!templateDataset(e, dataset, error)) return false;
        }
    } else if (v.isObject()) {
        for (auto it = v.begin(); it != v.end(); ++it) {
            if (!templateDataset(*it, dataset, error)) return false;
        }
    }
    return true;
}

const DatasetRows *findSource(const std::map<std::string, DatasetRows> &sources,
                              const std::string &name) {
    const auto it = sources.find(name);
    return it == sources.end() ? nullptr : &it->second;
}

// Значение ячейки без потери типа: int/float → число, bool → bool, пусто → null.
Json::Value cellValue(const DatasetRows &rows, size_t rowIdx, size_t colIdx) {
    if (rowIdx >= rows.rows.size() || colIdx >= rows.rows[rowIdx].size()) return Json::Value();
    const std::string &value = rows.rows[rowIdx][colIdx];
    if (value.empty()) return Json::Value();
    const std::string &type = rows.columns[colIdx].type;
    if (type == "int") {
        try {
            return Json::Value(static_cast<Json::Int64>(std::stoll(value)));
        } catch (...) {
            return Json::Value(value);
        }
    }
    if (type == "float") {
        try {
            return Json::Value(std::stod(value));
        } catch (...) {
            return Json::Value(value);
        }
    }
    if (type == "bool") return Json::Value(value == "true" || value == "1");
    return Json::Value(value);
}

bool renderValue(const Json::Value &tpl, const std::map<std::string, DatasetRows> &sources,
                 size_t rowIdx, bool dedupe, Json::Value &out, std::string &error);

// Массив из одного элемента с плейсхолдерами — разворот по строкам набора-источника.
bool renderArray(const Json::Value &tpl, const std::map<std::string, DatasetRows> &sources,
                 size_t rowIdx, bool dedupe, Json::Value &out, std::string &error) {
    if (tpl.size() == 1 && hasPlaceholders(tpl[0])) {
        std::string dataset;
        if (!templateDataset(tpl[0], dataset, error)) return false;
        const DatasetRows *src = findSource(sources, dataset);
        if (src == nullptr) {
            error = "набор-источник «" + dataset + "» не найден";
            return false;
        }
        out = Json::Value(Json::arrayValue);
        if (src->rows.empty()) {
            // пустой источник: массив остаётся пустым, решение «не звать REST» принимает вызывающий
            return true;
        }
        std::set<std::string> seen;
        for (size_t r = 0; r < src->rows.size(); ++r) {
            Json::Value item;
            if (!renderValue(tpl[0], sources, r, dedupe, item, error)) return false;
            if (dedupe) {
                // опциональная дедупликация: source-датасет часто содержит ключ несколько раз
                // (несколько строк левой таблицы), а REST нужен один запрос на значение
                Json::StreamWriterBuilder wb;
                wb["indentation"] = "";
                const std::string key = Json::writeString(wb, item);
                if (!seen.insert(key).second) continue;
            }
            out.append(item);
        }
        return true;
    }
    out = Json::Value(Json::arrayValue);
    for (const auto &e : tpl) {
        Json::Value item;
        if (!renderValue(e, sources, rowIdx, dedupe, item, error)) return false;
        out.append(item);
    }
    return true;
}

bool renderValue(const Json::Value &tpl, const std::map<std::string, DatasetRows> &sources,
                 size_t rowIdx, bool dedupe, Json::Value &out, std::string &error) {
    if (isPlaceholder(tpl)) {
        std::string dataset, column;
        parsePlaceholder(tpl.asString(), dataset, column);
        const DatasetRows *src = findSource(sources, dataset);
        if (src == nullptr) {
            error = "набор-источник «" + dataset + "» не найден в dependsOn";
            return false;
        }
        size_t colIdx = src->columns.size();
        for (size_t i = 0; i < src->columns.size(); ++i) {
            if (src->columns[i].name == column) colIdx = i;
        }
        if (colIdx == src->columns.size()) {
            error = "в наборе «" + dataset + "» нет колонки «" + column + "»";
            return false;
        }
        out = cellValue(*src, rowIdx, colIdx);
        return true;
    }
    if (tpl.isArray()) return renderArray(tpl, sources, rowIdx, dedupe, out, error);
    if (tpl.isObject()) {
        out = Json::Value(Json::objectValue);
        for (auto it = tpl.begin(); it != tpl.end(); ++it) {
            Json::Value item;
            if (!renderValue(*it, sources, rowIdx, dedupe, item, error)) return false;
            out[it.name()] = item;
        }
        return true;
    }
    out = tpl; // скаляры и null переносятся как есть
    return true;
}


// Подстановка $набор.колонка внутри строки (path, headers): ADR-118. Значение — первая строка
// набора, для path — urlencode.
std::string replaceInline(const std::string &text, const std::map<std::string, DatasetRows> &sources,
                          bool urlencodeValues, std::string &error) {
    std::string out;
    size_t pos = 0;
    while (pos < text.size()) {
        const size_t dollar = text.find('$', pos);
        if (dollar == std::string::npos) {
            out += text.substr(pos);
            break;
        }
        out += text.substr(pos, dollar - pos);
        size_t i = dollar + 1;
        const size_t nameStart = i;
        while (i < text.size() &&
               (std::isalnum(static_cast<unsigned char>(text[i])) || text[i] == '_' || text[i] == '-')) {
            i += 1;
        }
        const std::string dep = text.substr(nameStart, i - nameStart);
        if (dep.empty() || i >= text.size() || text[i] != '.') {
            out += '$';
            pos = dollar + 1;
            continue;
        }
        i += 1;
        const size_t colStart = i;
        while (i < text.size() &&
               (std::isalnum(static_cast<unsigned char>(text[i])) || text[i] == '_' || text[i] == '.' ||
                text[i] == '-')) {
            i += 1;
        }
        const std::string col = text.substr(colStart, i - colStart);
        const DatasetRows *src = findSource(sources, dep);
        if (src == nullptr) {
            error = "набор-источник «" + dep + "» не найден в dependsOn";
            return {};
        }
        size_t colIdx = src->columns.size();
        for (size_t c = 0; c < src->columns.size(); ++c) {
            if (src->columns[c].name == col) colIdx = c;
        }
        if (colIdx == src->columns.size()) {
            error = "в наборе «" + dep + "» нет колонки «" + col + "»";
            return {};
        }
        const Json::Value value = cellValue(*src, 0, colIdx);
        const std::string text2 = value.isString() ? value.asString() : jsonScalar(value);
        out += urlencodeValues ? urlEncode(text2) : text2;
        pos = i;
    }
    return out;
}

} // namespace

bool renderRestSpec(const RestSpec &spec, const std::map<std::string, DatasetRows> &sources,
                    RestSpec &out, std::string &error) {
    out = spec;
    // path: плейсхолдеры внутри строки, значение первой строки, urlencode (ADR-118)
    if (spec.path.find('$') != std::string::npos) {
        out.path = replaceInline(spec.path, sources, true, error);
        if (!error.empty()) return false;
    }
    out.headers = spec.headers;
    for (auto &kv : out.headers) {
        if (kv.second.find('$') == std::string::npos) continue;
        kv.second = replaceInline(kv.second, sources, false, error);
        if (!error.empty()) return false;
    }
    out.query.clear();
    for (const auto &kv : spec.query) {
        Json::Value tpl(kv.second);
        if (!hasPlaceholders(tpl)) {
            out.query[kv.first] = kv.second;
            continue;
        }
        Json::Value value;
        if (!renderValue(tpl, sources, 0, spec.dedupe, value, error)) return false;
        out.query[kv.first] = value.isString() ? value.asString() : jsonScalar(value);
    }
    if (spec.body.isObject() || spec.body.isArray()) {
        if (!renderValue(spec.body, sources, 0, spec.dedupe, out.body, error)) return false;
    } else {
        out.body = spec.body;
    }
    return true;
}

void restFetch(const ConnSpec &conn, const RestSpec &spec, RestCache &cache,
               std::function<void(const DatasetRows &)> onOk,
               std::function<void(const std::string &, const std::string &)> onErr) {
    std::string error;
    const std::string baseUrl = expandEnvValue(conn.baseUrl, conn.key, error);
    if (!error.empty()) {
        onErr("REST_ERROR", "источник " + conn.key + ": " + error);
        return;
    }
    const std::vector<std::string> allowed = parseAllowHosts(envOr("REP_REST_ALLOW_HOSTS", ""));
    std::string host;
    if (!restHostAllowed(baseUrl, allowed, host, error)) {
        onErr("REST_FORBIDDEN", "источник " + conn.key + ": " + error);
        return;
    }
    std::map<std::string, std::string> headers;
    size_t headersHash = 0;
    std::shared_ptr<rep::NegotiateClient> pendingNegotiate;
    std::string pendingToken;
    // заголовки набора (ADR-118) перекрывают заголовки источника
    for (const auto &kv : spec.headers) {
        headers[kv.first] = kv.second;
        headersHash ^= std::hash<std::string>{}(kv.first + ":" + kv.second) + 0x9e3779b97f4a7c15ULL;
    }
    // BASIC-аутентификация (ADR-121): логин и пароль — только из окружения, в шаблон не попадают.
    // Значения не пишутся ни в логи, ни в сообщения об ошибках.
    if (conn.authType == "basic") {
        const std::string user = envOr(conn.authUserEnv, "");
        const std::string password = envOr(conn.authPassEnv, "");
        if (user.empty() || password.empty()) {
            onErr("REST_AUTH", "источник " + conn.key + ": не заданы переменные окружения " +
                                   (user.empty() ? conn.authUserEnv : conn.authPassEnv));
            return;
        }
        headers["Authorization"] = "Basic " + base64Encode(user + ":" + password);
    } else if (conn.authType == "kerberos") {
        if (!rep::negotiateAvailable()) {
            onErr("REST_AUTH", "источник " + conn.key +
                                   ": сервер собран без GSSAPI — Kerberos недоступен");
            return;
        }
        const std::string spn = conn.authSpn.empty() ? ("HTTP@" + host) : conn.authSpn;
        auto negotiate = std::make_shared<rep::NegotiateClient>();
        std::string token;
        std::string kerbErr;
        if (!negotiate->start(spn, conn.authCcache, conn.authKrb5Config, token, kerbErr)) {
            onErr("REST_AUTH", "источник " + conn.key + ": " + kerbErr);
            return;
        }
        headers["Authorization"] = "Negotiate " + base64Encode(token);
        pendingNegotiate = negotiate;
        pendingToken = headers["Authorization"];
    } else if (!conn.authType.empty()) {
        onErr("REST_AUTH", "источник " + conn.key + ": неизвестный auth.type «" + conn.authType +
                               "» (поддерживается basic и kerberos)");
        return;
    }
    for (const auto &kv : conn.headers) {
        const std::string value = expandEnvValue(kv.second, conn.key, error);
        if (!error.empty()) {
            onErr("REST_ERROR", "источник " + conn.key + ": " + error);
            return;
        }
        headers[kv.first] = value;
        headersHash ^= std::hash<std::string>{}(kv.first + ":" + value) + 0x9e3779b97f4a7c15ULL;
    }
    const size_t maxBytes = static_cast<size_t>(std::stoul(envOr("REP_REST_MAX_BYTES", "5242880")));
    const auto client = drogon::HttpClient::newHttpClient(baseUrl);

    // Состояние пагинации: живёт в shared_ptr, потому что колбэки асинхронные.
    struct Ctx {
        std::string baseUrl, host, key;
        std::map<std::string, std::string> headers;
        size_t headersHash = 0;
        size_t maxBytes = 0;
        int timeoutMs = 5000;
        int cacheSeconds = 0;
        RestSpec spec;
        RestCache *cache = nullptr;
        DatasetRows acc;
        int donePages = 0; // сколько страниц уже собрано (0 — первая)
        std::function<void(int)> step;
        // Kerberos (ADR-122): один контекст на набор, токены — между запросами
        std::shared_ptr<rep::NegotiateClient> negotiate;
        std::string authToken;   // base64 текущего токена Negotiate
        int authRounds = 0;      // защита от бесконечного рукопожатия

        std::function<void(const DatasetRows &)> onOk;
        std::function<void(const std::string &, const std::string &)> onErr;
    };
    auto ctx = std::make_shared<Ctx>();
    ctx->baseUrl = baseUrl;
    ctx->host = host;
    ctx->key = conn.key;
    ctx->headers = headers;
    ctx->headersHash = headersHash;
    ctx->maxBytes = maxBytes;
    ctx->timeoutMs = conn.timeoutMs;
    ctx->cacheSeconds = conn.cacheSeconds;
    ctx->spec = spec;
    ctx->cache = &cache;
    ctx->negotiate = pendingNegotiate;
    ctx->authToken = pendingToken;
    ctx->onOk = onOk;
    ctx->onErr = onErr;

    ctx->step = [ctx, client](int pageIndex) {
        std::string pathWithQuery = ctx->spec.path;
        bool first = pathWithQuery.find('?') == std::string::npos;
        for (const auto &kv : ctx->spec.query) {
            pathWithQuery += first ? '?' : '&';
            first = false;
            pathWithQuery += urlEncode(kv.first) + "=" + urlEncode(kv.second);
        }
        if (ctx->spec.page.enabled()) {
            pathWithQuery += first ? '?' : '&';
            first = false;
            const int pageValue = ctx->spec.page.mode == "offset"
                                      ? ctx->spec.page.start + pageIndex * ctx->spec.page.size
                                      : ctx->spec.page.start + pageIndex;
            pathWithQuery += urlEncode(ctx->spec.page.param) + "=" + std::to_string(pageValue);
            if (!ctx->spec.page.sizeParam.empty()) {
                pathWithQuery += "&" + urlEncode(ctx->spec.page.sizeParam) + "=" +
                                 std::to_string(ctx->spec.page.size);
            }
        }
        // тело POST участвует в ключе кеша: один path с разными фильтрами — разные ответы
        std::string bodyText;
        if (ctx->spec.method == "POST" && !ctx->spec.body.isNull()) {
            Json::StreamWriterBuilder wb;
            wb["indentation"] = "";
            bodyText = Json::writeString(wb, ctx->spec.body);
        }
        const std::string cacheKey = ctx->baseUrl + "|" + pathWithQuery + "|" +
                                     std::to_string(ctx->headersHash) + "|" +
                                     std::to_string(std::hash<std::string>{}(bodyText));

        auto append = [ctx, pathWithQuery](const DatasetRows &rows, bool fromCache) {
            if (ctx->acc.columns.empty()) {
                ctx->acc.columns = rows.columns;
            }
            ctx->acc.rows.insert(ctx->acc.rows.end(), rows.rows.begin(), rows.rows.end());
            std::fprintf(stderr, "rest: %s%s — %s, строк %zu\n", ctx->host.c_str(),
                         pathWithQuery.c_str(), fromCache ? "кеш (hit)" : "ответ ok",
                         rows.rows.size());
            const bool lastPage =
                !ctx->spec.page.enabled() || rows.rows.size() < static_cast<size_t>(ctx->spec.page.size);
            if (lastPage) {
                ctx->onOk(ctx->acc);
                return;
            }
            // следующая страница
            if (ctx->donePages + 1 >= ctx->spec.page.maxPages) {
                ctx->onOk(ctx->acc);
                return;
            }
            ctx->donePages += 1;
            ctx->step(ctx->donePages);
        };

        std::string cached;
        if (ctx->cache->get(cacheKey, cached)) {
            DatasetRows rows;
            std::string err;
            if (parseRestRows(cached, ctx->spec, rows, err)) {
                append(rows, true);
                return;
            }
        }

        auto req = drogon::HttpRequest::newHttpRequest();
        if (ctx->spec.method == "POST") {
            req->setMethod(drogon::Post);
            req->setPath(pathWithQuery);
            req->setContentTypeCode(drogon::CT_APPLICATION_JSON);
            req->setBody(bodyText);
        } else {
            req->setMethod(drogon::Get);
            req->setPath(pathWithQuery);
        }
        for (const auto &kv : ctx->headers) req->addHeader(kv.first, kv.second);

        const auto started = std::chrono::steady_clock::now();
        std::fprintf(stderr, "rest: %s%s — запрос (miss)\n", ctx->host.c_str(), pathWithQuery.c_str());
        const double timeoutSec = std::max(1, ctx->timeoutMs) / 1000.0;
        client->sendRequest(
            req,
            [ctx, cacheKey, started, pathWithQuery](drogon::ReqResult result, const drogon::HttpResponsePtr &resp) {
                const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                                    std::chrono::steady_clock::now() - started)
                                    .count();
                if (result != drogon::ReqResult::Ok || !resp) {
                    std::fprintf(stderr, "rest: %s%s — ответа нет: %s\n", ctx->host.c_str(),
                                 pathWithQuery.c_str(),
                                 result == drogon::ReqResult::Timeout ? "таймаут" : "ошибка транспорта");
                    if (result == drogon::ReqResult::Timeout) {
                        ctx->onErr("REST_TIMEOUT", "источник " + ctx->key + ": превышен таймаут " +
                                                       std::to_string(ctx->timeoutMs) + " мс");
                    } else {
                        ctx->onErr("REST_ERROR", "источник " + ctx->key + ": нет ответа от сервера");
                    }
                    return;
                }
                const auto status = resp->statusCode();
                const std::string body = std::string(resp->body());
                // Ответ пишем для любого статуса: иначе при 4xx/5xx в логе остаётся только запрос.
                std::fprintf(stderr, "rest: %s%s — ответ %d, %lld мс, %zu байт\n", ctx->host.c_str(),
                             pathWithQuery.c_str(), static_cast<int>(status), static_cast<long long>(ms),
                             body.size());
                if (status < 200 || status >= 300) {
                    const std::string preview = bodyPreview(body);
                    if (!preview.empty()) {
                        std::fprintf(stderr, "rest: %s%s — тело ответа: %s\n", ctx->host.c_str(),
                                     pathWithQuery.c_str(), preview.c_str());
                    }
                }
                if (status >= 300 && status < 400) {
                    ctx->onErr("REST_INVALID", "источник " + ctx->key + ": редирект " +
                                                   std::to_string(status) + " запрещён");
                    return;
                }
                if (status == 401 && ctx->negotiate && ctx->authRounds < 3) {
                    // Kerberos (ADR-122): второй и третий раунд рукопожатия
                    const std::string www = resp->getHeader("www-authenticate");
                    if (www.rfind("Negotiate", 0) == 0) {
                        const std::string challenge = www.size() > 10 ? www.substr(10) : "";
                        std::string token;
                        bool complete = false;
                        std::string kerbErr;
                        if (!ctx->negotiate->step(rep::base64Decode(challenge), token, complete,
                                                  kerbErr)) {
                            ctx->onErr("REST_AUTH", "источник " + ctx->key + ": " + kerbErr);
                            return;
                        }
                        ctx->authRounds += 1;
                        if (!token.empty()) {
                            ctx->headers["Authorization"] = "Negotiate " + base64Encode(token);
                        }
                        std::fprintf(stderr, "rest: %s — Kerberos, раунд %d\n", ctx->host.c_str(),
                                     ctx->authRounds + 1);
                        ctx->step(ctx->donePages);
                        return;
                    }
                }
                if (status < 200 || status >= 300) {
                    ctx->onErr("REST_ERROR", "источник " + ctx->key + ": сервер ответил " +
                                                 std::to_string(status));
                    return;
                }
                if (body.size() > ctx->maxBytes) {
                    ctx->onErr("REST_TOO_LARGE", "источник " + ctx->key + ": ответ " +
                                                     std::to_string(body.size()) + " байт больше лимита " +
                                                     std::to_string(ctx->maxBytes));
                    return;
                }
                DatasetRows rows;
                std::string err;
                if (!parseRestRows(body, ctx->spec, rows, err)) {
                    ctx->onErr("REST_INVALID", "источник " + ctx->key + ": " + err);
                    return;
                }
                ctx->cache->put(cacheKey, body, ctx->cacheSeconds);
                const bool lastPage =
                    !ctx->spec.page.enabled() || rows.rows.size() < static_cast<size_t>(ctx->spec.page.size);
                if (ctx->acc.columns.empty()) ctx->acc.columns = rows.columns;
                ctx->acc.rows.insert(ctx->acc.rows.end(), rows.rows.begin(), rows.rows.end());
                std::fprintf(stderr, "rest: %s — строк %zu (страница %d)\n", ctx->host.c_str(),
                             rows.rows.size(), ctx->donePages + 1);
                if (lastPage || ctx->donePages + 1 >= ctx->spec.page.maxPages) {
                    ctx->onOk(ctx->acc);
                    return;
                }
                ctx->donePages += 1;
                ctx->step(ctx->donePages);
            },
            timeoutSec);
    };
    ctx->step(0);
}

} // namespace rep
