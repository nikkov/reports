#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <fstream>
#include <set>
#include <sstream>
#include <string>

#include <json/json.h>

#include "validate.h"

namespace {

Json::Value parse(const std::string &raw) {
    Json::CharReaderBuilder rb;
    Json::Value root;
    std::string err;
    std::istringstream in(raw);
    Json::parseFromStream(rb, in, &root, &err);
    return root;
}

std::set<std::string> errorPaths(const rep::ValidationResult &result) {
    std::set<std::string> paths;
    for (const auto &e : result.errors) paths.insert(e.path);
    return paths;
}

Json::Value minimal() {
    return parse(R"json({"version":1,"id":"t","title":"T","params":[],
        "datasets":{"sales":{"sql":"SELECT 1 AS x"}},
        "blocks":[{"type":"table","dataKey":"sales","columns":[{"field":"x","title":"X"}]}]})json");
}

} // namespace

TEST_CASE("валидатор: фикстуры совпадают с клиентскими ожиданиями") {
    std::ifstream file(std::string(REP_SOURCE_DIR) + "/docs/fixtures/validation-cases.json");
    REQUIRE(file.good());
    std::stringstream buffer;
    buffer << file.rdbuf();
    const Json::Value fixtures = parse(buffer.str());
    REQUIRE(fixtures["cases"].isArray());

    for (const auto &item : fixtures["cases"]) {
        const std::string name = item["name"].asString();
        const auto result = rep::validateTemplateJson(item["template"], "");
        std::set<std::string> expected;
        for (const auto &path : item["errors"]) expected.insert(path.asString());
        INFO("кейс: " << name);
        const auto actual = errorPaths(result);
        REQUIRE(actual == expected);
    }
}

TEST_CASE("валидатор: id проверяется по шаблону и совпадает с URL") {
    auto tpl = minimal();
    tpl["id"] = "Bad Id";
    REQUIRE(errorPaths(rep::validateTemplateJson(tpl, "")).count("id") == 1);

    tpl["id"] = "good_id";
    REQUIRE(errorPaths(rep::validateTemplateJson(tpl, "other")).count("id") == 1);
    REQUIRE(rep::validateTemplateJson(tpl, "good_id").ok());

    tpl["id"] = "";
    REQUIRE(errorPaths(rep::validateTemplateJson(tpl, "")).count("id") == 1);
}

TEST_CASE("валидатор: SQL наборов данных только на чтение") {
    auto tpl = minimal();
    tpl["datasets"]["sales"]["sql"] = "DELETE FROM sales";
    REQUIRE(errorPaths(rep::validateTemplateJson(tpl, "")).count("datasets.sales") == 1);

    tpl["datasets"]["sales"]["sql"] = "SELECT 1; DROP TABLE sales";
    REQUIRE(!rep::validateTemplateJson(tpl, "").ok());

    tpl["datasets"]["sales"]["sql"] = "WITH t AS (SELECT 1 AS x) SELECT * FROM t";
    REQUIRE(rep::validateTemplateJson(tpl, "").ok());
}

TEST_CASE("валидатор: SQL справочника проверяется тем же гардом") {
    auto tpl = minimal();
    tpl["params"] = parse(R"json([{"name":"region","type":"select","label":"R",
        "source":{"kind":"lookup","sql":"truncate table regions"}}])json");
    REQUIRE(errorPaths(rep::validateTemplateJson(tpl, "")).count("params.0.source") == 1);
}

TEST_CASE("валидатор: имена параметров уникальны и по шаблону") {
    auto tpl = minimal();
    tpl["params"] = parse(R"json([{"name":"from","type":"date","label":"a"},
                              {"name":"from","type":"date","label":"b"},
                              {"name":"From","type":"date","label":"c"}])json");
    const auto paths = errorPaths(rep::validateTemplateJson(tpl, ""));
    REQUIRE(paths.count("params.1.name") == 1);
    REQUIRE(paths.count("params.2.name") == 1);
}

TEST_CASE("валидатор: каскад требует объявленного выше не множественного родителя") {
    auto tpl = minimal();
    tpl["params"] = parse(R"json([{"name":"city","type":"select","label":"C",
                               "source":{"kind":"lookup","sql":"SELECT 1","dependsOn":"region"}},
                              {"name":"region","type":"select","label":"R","multiple":true,
                               "source":{"kind":"lookup","sql":"SELECT 1"}}])json");
    REQUIRE(errorPaths(rep::validateTemplateJson(tpl, "")).count("params.0.source.dependsOn") == 1);
}

TEST_CASE("валидатор: групповая колонка идёт до обычных, подытог только у группы") {
    auto tpl = minimal();
    tpl["blocks"][0]["columns"] = parse(R"json([
        {"field":"x","title":"X"},
        {"field":"y","title":"Y","group":true,"subtotal":true},
        {"field":"z","title":"Z","subtotal":true}])json");
    const auto paths = errorPaths(rep::validateTemplateJson(tpl, ""));
    REQUIRE(paths.count("blocks.0.columns.1") == 1);
    REQUIRE(paths.count("blocks.0.columns.2") == 1);
}

TEST_CASE("валидатор: агрегат требует поля, expression и field несовместимы") {
    auto tpl = minimal();
    tpl["blocks"][0]["columns"] = parse(R"json([
        {"title":"A","aggregate":"sum"},
        {"field":"x","expression":"sum(x)","title":"B"}])json");
    const auto paths = errorPaths(rep::validateTemplateJson(tpl, ""));
    REQUIRE(paths.count("blocks.0.columns.0") == 1);
    REQUIRE(paths.count("blocks.0.columns.1") == 1);
}

TEST_CASE("валидатор: aggregate у expression допустим (ADR-225)") {
    auto tpl = minimal();
    tpl["blocks"][0]["columns"] = parse(R"json([
        {"title":"A","expression":"sum(x) / sum(y)","aggregate":"sum"}])json");
    REQUIRE(rep::validateTemplateJson(tpl, "").ok());
}

TEST_CASE("валидатор: колонка-заголовок не группируется и не содержит полей") {
    auto tpl = minimal();
    tpl["blocks"][0]["columns"] = parse(R"json([
        {"title":"G","field":"x","children":[{"field":"x","title":"X"}]}])json");
    REQUIRE(!rep::validateTemplateJson(tpl, "").ok());
}

TEST_CASE("валидатор: набор данных блока должен существовать") {
    auto tpl = minimal();
    tpl["blocks"][0]["dataKey"] = "missing_set";
    REQUIRE(errorPaths(rep::validateTemplateJson(tpl, "")).count("blocks.0.dataKey") == 1);
}

TEST_CASE("валидатор: диаграмма требует известный chartType и поля") {
    auto tpl = minimal();
    tpl["blocks"] = parse(R"json([{"type":"chart","dataKey":"sales","chartType":"radar",
        "xField":"","yField":"x"}])json");
    const auto paths = errorPaths(rep::validateTemplateJson(tpl, ""));
    REQUIRE(paths.count("blocks.0.chartType") == 1);
    REQUIRE(paths.count("blocks.0.xField") == 1);
}

TEST_CASE("валидатор: live и folder проверяются по типу") {
    auto tpl = minimal();
    tpl["live"] = "yes";
    tpl["folder"] = 42;
    tpl["tags"] = Json::Value("not array");
    const auto paths = errorPaths(rep::validateTemplateJson(tpl, ""));
    REQUIRE(paths.count("live") == 1);
    REQUIRE(paths.count("folder") == 1);
    REQUIRE(paths.count("tags") == 1);
}

TEST_CASE("валидатор: стиль для несуществующей колонки — ошибка") {
    auto tpl = minimal();
    tpl["blocks"][0]["styles"] = parse(R"json({"columns":{"nope":{"colors":{"text":"#ffffff"}},
        "x":{"minWidth":200,"maxWidth":100}}})json");
    const auto paths = errorPaths(rep::validateTemplateJson(tpl, ""));
    REQUIRE(paths.count("blocks.0.styles.columns.nope") == 1);
    REQUIRE(paths.count("blocks.0.styles.columns.x") == 1);
}

TEST_CASE("валидатор: правила ссылаются на колонки таблицы") {
    auto tpl = minimal();
    tpl["blocks"][0]["rules"] = parse(R"json([{"when":{"column":"nope","op":"gt","value":1},
        "target":"x","apply":{"colors":{"text":"#ff0000"}}},
        {"when":{"column":"x","op":"between","value":[1]},"target":"x"}])json");
    const auto paths = errorPaths(rep::validateTemplateJson(tpl, ""));
    REQUIRE(paths.count("blocks.0.rules.0.when.column") == 1);
    REQUIRE(paths.count("blocks.0.rules.1.when.value") == 1);
}

TEST_CASE("валидатор: предупреждение о частом автообновлении") {
    auto tpl = minimal();
    tpl["refreshSeconds"] = 2;
    const auto result = rep::validateTemplateJson(tpl, "");
    REQUIRE(result.ok());
    REQUIRE(!result.warnings.empty());
    REQUIRE(result.warnings.front().path == "refreshSeconds");
}

// ADR-155: SQL-гард разбирает слова, а не ищет подстроки
TEST_CASE("isReadOnlySql: is_delete не считается операцией DELETE") {
    std::string err;
    CHECK(rep::isReadOnlySql("SELECT * FROM reports.report_templates WHERE is_delete = false", err));
    CHECK(rep::isReadOnlySql("SELECT is_deleted, delete_flag, created_at FROM t", err));
    CHECK(rep::isReadOnlySql("SELECT 'delete from t' AS s", err));
    CHECK(rep::isReadOnlySql("SELECT $$delete from t$$ AS s", err));
    CHECK(rep::isReadOnlySql("SELECT x AS \"delete\" FROM t", err));
}

TEST_CASE("isReadOnlySql: настоящие операции по-прежнему запрещены") {
    std::string err;
    CHECK_FALSE(rep::isReadOnlySql("DELETE FROM t", err));
    CHECK_FALSE(err.empty());
    err.clear();
    CHECK_FALSE(rep::isReadOnlySql("SELECT 1 FOR UPDATE", err));   // раньше проскакивало
    CHECK_FALSE(rep::isReadOnlySql("SELECT * FROM t FOR UPDATE NOWAIT", err));
    CHECK_FALSE(rep::isReadOnlySql("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d", err));
    CHECK_FALSE(rep::isReadOnlySql("INSERT INTO t VALUES (1)", err));
    CHECK_FALSE(rep::isReadOnlySql("SELECT 1; DROP TABLE t", err));
}

TEST_CASE("isReadOnlySql: литералы и кавычки не дают ложных срабатываний") {
    std::string err;
    CHECK(rep::isReadOnlySql("SELECT 'a--b; drop' AS s", err));    // внутри литерала
    CHECK(rep::isReadOnlySql("SELECT \"drop\" FROM t", err));
    CHECK_FALSE(rep::isReadOnlySql("SELECT 'unterminated", err));
    CHECK_FALSE(rep::isReadOnlySql("SELECT 1 -- comment", err));
}

TEST_CASE("валидатор: длина подписей итогов считается в символах, а не в байтах (ADR-203)") {
    auto tpl = minimal();
    tpl["blocks"][0]["subtotalLabel"] = "Итого по категории: {value} — подпись в две строки для проверки вертикали";
    tpl["blocks"][0]["grandTotalLabel"] = "Всего за период — тоже в две строки для проверки";
    // 73 и 48 символов: в байтах это 146 и 90 — раньше валидатор считал их превышением
    const auto ok = rep::validateTemplateJson(tpl, "");
    REQUIRE(ok.errors.empty());

    // 73 и 48 символов — не длинные: ни ошибок, ни предупреждений
    REQUIRE(ok.warnings.empty());

    // длинная подпись (120 символов) — предупреждение, но не ошибка
    std::string warnLabel;
    for (int i = 0; i < 110; ++i) warnLabel += "я";
    tpl["blocks"][0]["subtotalLabel"] = warnLabel + "{value}";
    const auto warned = rep::validateTemplateJson(tpl, "");
    REQUIRE(warned.errors.empty());
    REQUIRE(!warned.warnings.empty());
    tpl["blocks"][0]["subtotalLabel"] = "Итого по категории: {value} — подпись в две строки для проверки вертикали";

    // настоящий предел — 200 символов
    std::string longLabel;
    for (int i = 0; i < 201; ++i) longLabel += "я";
    tpl["blocks"][0]["subtotalLabel"] = longLabel;
    const auto bad = rep::validateTemplateJson(tpl, "");
    REQUIRE(!bad.ok());
    REQUIRE(errorPaths(bad).count("blocks.0.subtotalLabel") == 1);

    // 197 символов (190 «я» + "{value}") — ещё можно
    std::string edge;
    for (int i = 0; i < 190; ++i) edge += "я";
    tpl["blocks"][0]["subtotalLabel"] = edge + "{value}";
    REQUIRE(rep::validateTemplateJson(tpl, "").errors.empty());
}

TEST_CASE("валидатор: формат даты в тексте ({{param | date}}) — ADR-204") {
    auto tpl = minimal();
    tpl["params"] = Json::Value(Json::arrayValue);
    tpl["blocks"][0] = parse(R"json({"type":"text","text":"Период: {{from | date}} — {{to | date:DD.MM.YY}}, начало {{from | long}}"})json");
    // параметры не объявлены — валидатор должен ругаться именно на них, а не на фильтр
    tpl["params"].append(parse(R"json({"name":"from","type":"date","label":"с","source":{"kind":"date"}})json"));
    tpl["params"].append(parse(R"json({"name":"to","type":"date","label":"по","source":{"kind":"date"}})json"));

    const auto ok = rep::validateTemplateJson(tpl, "");
    REQUIRE(ok.errors.empty());

    // неизвестный формат — ошибка
    tpl["blocks"][0]["text"] = "Период: {{from | week}}";
    const auto bad = rep::validateTemplateJson(tpl, "");
    REQUIRE(!bad.ok());
    REQUIRE(errorPaths(bad).count("blocks.0.text") == 1);

    // {{data.<колонка> | date}} не требует объявленного параметра
    tpl["blocks"][0]["text"] = "День: {{data.day | long}}";
    tpl["blocks"][0]["dataKey"] = "sales";
    const auto dataRef = rep::validateTemplateJson(tpl, "");
    REQUIRE(dataRef.errors.empty());
}
