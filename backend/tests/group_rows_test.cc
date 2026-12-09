#include <catch2/catch_test_macros.hpp>
#include <cstdio>

#include <algorithm>
#include <string>
#include <vector>

#include "group_rows.h"
#include "xlsx_export.h"

namespace {

// Колонки: регион (группа), категория (группа), сумма (мера), штук (мера)
rep::ExportSheet sheetWithRows(const std::vector<std::vector<std::string>> &rows) {
    rep::ExportSheet sheet;
    sheet.title = "T";
    sheet.columns = {{"Регион", "", false},
                     {"Категория", "", false},
                     {"Сумма", "# ##0", true},
                     {"Штук", "# ##0", true}};
    sheet.rows = rows;
    return sheet;
}

rep::GroupLayout twoLevels(bool grand = true) {
    rep::GroupLayout layout;
    layout.groupLevels = {{0}, {1}};
    layout.subtotalLevels = {0, 1};
    layout.measureColumns = {2, 3};
    layout.grandTotal = grand;
    return layout;
}

std::vector<std::string> kinds(const rep::ExportSheet &sheet) {
    std::vector<std::string> out;
    for (unsigned char k : sheet.rowKind) {
        out.push_back(k == 1 ? "subtotal" : k == 2 ? "grand" : "detail");
    }
    return out;
}

} // namespace

TEST_CASE("buildGroupedSheet: подытог на каждом уровне и общий итог") {
    auto sheet = sheetWithRows({
        {"Восток", "Одежда", "10", "1"},
        {"Восток", "Одежда", "12", "2"},
        {"Восток", "Обувь", "15", "3"},
        {"Юг", "Обувь", "30", "4"},
    });
    rep::buildGroupedSheet(sheet, twoLevels());

    const auto k = kinds(sheet);
    // подытог категории и подытог региона идут подряд — как на экране
    REQUIRE(k == std::vector<std::string>{"detail", "detail", "subtotal", "detail", "subtotal", "subtotal",
                                          "detail", "subtotal", "subtotal", "grand"});

    // порядок строк сохранён, порядок вложенности — как на экране
    REQUIRE(sheet.rows[0][1] == "Одежда");
    REQUIRE(sheet.rows[2][0] == "Восток");   // предок держит своё значение
    REQUIRE(sheet.rows[2][1] == "Итого Одежда");
    REQUIRE(sheet.rows[2][2] == "22");
    REQUIRE(sheet.rows[2][3] == "3");
    REQUIRE(sheet.rows[5][0] == "Итого Восток"); // подпись региона — в его колонке
    REQUIRE(sheet.rows[5][2] == "37");
    REQUIRE(sheet.rows[6][0] == "Юг");
    REQUIRE(sheet.rows[9][0] == "ИТОГО");
    REQUIRE(sheet.rows[9][2] == "67");
    REQUIRE(sheet.rows[9][3] == "10");
}

TEST_CASE("buildGroupedSheet: строка итога своего уровня не входит в объединение своей колонки") {
    auto sheet = sheetWithRows({
        {"Восток", "Одежда", "10", "1"},
        {"Восток", "Одежда", "12", "2"},
        {"Восток", "Обувь", "15", "3"},
    });
    rep::buildGroupedSheet(sheet, twoLevels());

    // объединение региона покрывает детали и подытоги категорий, но не свой подытог и не ИТОГО
    bool regionSpan = false;
    for (const auto &m : sheet.merges) {
        if (m.col == 0 && m.firstRow == 0) {
            REQUIRE(m.lastRow == 4); // 3 детали + 2 подытога категорий
            regionSpan = true;
        }
        REQUIRE((m.col != 0 || m.lastRow < 5)); // ИТОГО в объединение не попадает
    }
    REQUIRE(regionSpan);

    // объединения категории «Одежда» — только её две детальные строки
    bool clothesSpan = false;
    for (const auto &m : sheet.merges) {
        if (m.col == 1 && m.firstRow == 0 && m.lastRow == 1) clothesSpan = true;
    }
    REQUIRE(clothesSpan);
}

TEST_CASE("buildGroupedSheet: пустой ключ идёт в группу (пусто), суммы считаются") {
    auto sheet = sheetWithRows({
        {"", "Одежда", "5", "1"},
        {"", "Одежда", "7", "1"},
    });
    rep::buildGroupedSheet(sheet, twoLevels());
    REQUIRE(sheet.rows[2][0] == "(пусто)");
    REQUIRE(sheet.rows[2][1] == "Итого Одежда");
    REQUIRE(sheet.rows[2][2] == "12");
    REQUIRE(sheet.rows[3][0] == "Итого (пусто)");
    REQUIRE(sheet.rows[4][0] == "ИТОГО");
    REQUIRE(sheet.rows[4][2] == "12");
}

TEST_CASE("buildGroupedSheet: без флага subtotal остаётся только ИТОГО") {
    auto sheet = sheetWithRows({{"Восток", "Одежда", "10", "1"}, {"Юг", "Обувь", "30", "4"}});
    rep::GroupLayout layout = twoLevels();
    layout.subtotalLevels = {};
    rep::buildGroupedSheet(sheet, layout);

    REQUIRE(kinds(sheet) == std::vector<std::string>{"detail", "detail", "grand"});
    REQUIRE(sheet.rows[2][0] == "ИТОГО");
    REQUIRE(sheet.rows[2][2] == "40");
}

TEST_CASE("buildGroupedSheet: без общего итога строка ИТОГО не добавляется") {
    auto sheet = sheetWithRows({{"Восток", "Одежда", "10", "1"}});
    rep::GroupLayout layout = twoLevels(false);
    rep::buildGroupedSheet(sheet, layout);
    for (unsigned char k : sheet.rowKind) REQUIRE(k != 2);
}

TEST_CASE("buildGroupedSheet: пустой лист не падает") {
    auto sheet = sheetWithRows({});
    rep::buildGroupedSheet(sheet, twoLevels());
    REQUIRE(sheet.rows.empty());
    REQUIRE(sheet.merges.empty());
}

TEST_CASE("dropSummaryRows: CSV остаётся детальным") {
    auto sheet = sheetWithRows({{"Восток", "Одежда", "10", "1"}, {"Восток", "Обувь", "15", "3"}});
    rep::buildGroupedSheet(sheet, twoLevels());
    REQUIRE(sheet.rows.size() == 6); // 2 детали + 2 подытога категорий + подытог региона + ИТОГО
    rep::dropSummaryRows(sheet);
    REQUIRE(sheet.rows.size() == 2);
    REQUIRE(sheet.rowKind.empty());
    REQUIRE(sheet.merges.empty());
}

TEST_CASE("buildGroupedSheet: collapsible: false оставляет строки без outline-уровней (ADR-94)") {
    auto sheet = sheetWithRows({
        {"Восток", "Одежда", "10", "1"},
        {"Восток", "Обувь", "15", "2"},
        {"Юг", "Одежда", "30", "3"},
    });
    auto layout = twoLevels();
    layout.collapsible = false;

    rep::buildGroupedSheet(sheet, layout);

    // подытоги и ИТОГО на месте
    const auto kindsAfter = kinds(sheet);
    REQUIRE(std::find(kindsAfter.begin(), kindsAfter.end(), "subtotal") != kindsAfter.end());
    REQUIRE(kindsAfter.back() == "grand");
    REQUIRE(sheet.merges.size() > 0);
    // но структуры в книге нет: все строки нулевого уровня
    REQUIRE(sheet.rowLevels.size() == sheet.rows.size());
    for (int level : sheet.rowLevels) REQUIRE(level == 0);
}

TEST_CASE("buildGroupedSheet: collapsible по умолчанию даёт outline-уровни") {
    auto sheet = sheetWithRows({
        {"Восток", "Одежда", "10", "1"},
        {"Восток", "Обувь", "15", "2"},
    });
    auto layout = twoLevels();
    rep::buildGroupedSheet(sheet, layout);
    bool hasLevel = false;
    for (int level : sheet.rowLevels) {
        if (level > 0) hasLevel = true;
    }
    REQUIRE(hasLevel);
}

TEST_CASE("buildGroupedSheet: плоская таблица без группировки — ИТОГО с подписью (ADR-95)") {
    auto sheet = sheetWithRows({
        {"Восток", "Одежда", "10", "1"},
        {"Юг", "Обувь", "30", "3"},
    });
    rep::GroupLayout layout;
    layout.measureColumns = {2, 3};
    layout.grandTotal = true;

    rep::buildGroupedSheet(sheet, layout);

    REQUIRE(sheet.rows.size() == 3);
    // детали не переставлены и не потеряны
    REQUIRE(sheet.rows[0][2] == "10");
    REQUIRE(sheet.rows[1][2] == "30");
    // итог: подпись в первой колонке, суммы по мерам
    REQUIRE(sheet.rowKind.back() == static_cast<unsigned char>(rep::RowKind::Grand));
    REQUIRE(sheet.rows.back()[0] == "ИТОГО");
    REQUIRE(sheet.rows.back()[2] == "40");
    REQUIRE(sheet.rows.back()[3] == "4");
    // структуры нет: групп не объявляли
    for (int level : sheet.rowLevels) REQUIRE(level == 0);
}

TEST_CASE("buildGroupedSheet: без групп структуры книги нет (дефект sales-drill)") {
    auto sheet = sheetWithRows({
        {"Восток", "Одежда", "10", "1"},
        {"Юг", "Обувь", "30", "4"},
    });
    rep::GroupLayout layout; // групповых колонок нет: плоская таблица
    layout.measureColumns = {2, 3};
    layout.grandTotal = true;
    rep::buildGroupedSheet(sheet, layout);

    // уровни структуры не выставляются вовсе — иначе Excel показывает сворачивание строк
    for (int lvl : sheet.rowLevels) REQUIRE(lvl == 0);
}

TEST_CASE("buildGroupedSheet: свои названия строк итогов (ADR-188)") {
    auto sheet = sheetWithRows({{"Восток", "Мебель", "10", "1"}, {"Восток", "Свет", "20", "2"}, {"Запад", "Свет", "5", "1"}});
    auto layout = twoLevels();
    layout.subtotalLabel = "Всего по региону {value}";
    layout.grandLabel = "Итого за квартал";
    rep::buildGroupedSheet(sheet, layout);

    std::vector<std::string> labels;
    for (const auto &r : sheet.rows) labels.push_back(r[0]);
    REQUIRE(std::find(labels.begin(), labels.end(), "Всего по региону Восток") != labels.end());
    REQUIRE(std::find(labels.begin(), labels.end(), "Всего по региону Запад") != labels.end());
    REQUIRE(labels.back() == "Итого за квартал");

    // сумма подытога не зависит от подписи
    for (std::size_t i = 0; i < sheet.rows.size(); ++i) {
        if (sheet.rows[i][0] == "Всего по региону Восток") REQUIRE(sheet.rows[i][2] == "30");
    }
}

TEST_CASE("buildGroupedSheet: подпись без {value} — значение группы в конце (ADR-188)") {
    auto sheet = sheetWithRows({{"Восток", "Мебель", "10", "1"}});
    auto layout = twoLevels(false);
    layout.subtotalLabel = "Подытог";
    rep::buildGroupedSheet(sheet, layout);
    std::vector<std::string> labels;
    for (const auto &r : sheet.rows) labels.push_back(r[0]);
    REQUIRE(std::find(labels.begin(), labels.end(), "Подытог Восток") != labels.end());
}

TEST_CASE("buildGroupedSheet: текст в колонке вместо суммы (ADR-190)") {
    rep::ExportSheet sheet;
    sheet.title = "T";
    sheet.columns = {{"Регион", "", false},
                     {"Сумма", "# ##0", true},
                     {"Средний чек", "", false},
                     {"Комментарий", "", false}};
    sheet.rows = {{"Восток", "10", "5", ""}, {"Восток", "20", "10", ""}, {"Запад", "5", "5", ""}};

    rep::GroupLayout layout;
    layout.groupLevels = {{0}};
    layout.subtotalLevels = {0};
    layout.measureColumns = {1};
    layout.grandTotal = true;
    layout.subtotalLabel = "Итого {value}";
    layout.grandLabel = "Всего";
    layout.aggregateTexts[2] = "—";
    layout.aggregateTexts[3] = "Итого по {value}";

    rep::buildGroupedSheet(sheet, layout);

    bool sawSub = false;
    bool sawGrand = false;
    for (std::size_t i = 0; i < sheet.rows.size(); ++i) {
        if (sheet.rowKind[i] == 1) { // подытог
            sawSub = true;
            const bool east = sheet.rows[i][0] == "Итого Восток";
            REQUIRE(sheet.rows[i][1] == (east ? "30" : "5"));
            REQUIRE(sheet.rows[i][2] == "—");
            REQUIRE(sheet.rows[i][3] == (east ? "Итого по Восток" : "Итого по Запад"));
        }
        if (sheet.rowKind[i] == 2) { // общий итог
            sawGrand = true;
            REQUIRE(sheet.rows[i][1] == "35");
            REQUIRE(sheet.rows[i][2] == "—");
            REQUIRE(sheet.rows[i][3].empty()); // {value} без группы — пусто
        }
    }
    REQUIRE(sawSub);
    REQUIRE(sawGrand);
}

TEST_CASE("buildGroupedSheet: скрытая колонка группировки (ADR-191)") {
    rep::ExportSheet sheet;
    sheet.title = "T";
    sheet.columns = {{"Категория", "", false, true}, // hidden
                     {"Регион", "", false, false},
                     {"Сумма", "# ##0", true, false}};
    sheet.rows = {{"Аксессуары", "Запад", "10"}, {"Аксессуары", "Восток", "20"}, {"Мебель", "Юг", "5"}};

    rep::GroupLayout layout;
    layout.groupLevels = {{0}};
    layout.subtotalLevels = {0};
    layout.measureColumns = {2};
    layout.grandTotal = true;
    layout.subtotalLabel = "Итого по категории: {value}";
    layout.grandLabel = "Всего";

    rep::buildGroupedSheet(sheet, layout);

    int subtotals = 0;
    for (std::size_t i = 0; i < sheet.rows.size(); ++i) {
        if (sheet.rowKind[i] == 1) {
            ++subtotals;
            // подпись уходит в первую видимую колонку: скрытая колонка 0 остаётся пустой
            REQUIRE(sheet.rows[i][0].empty());
            REQUIRE(sheet.rows[i][1].rfind("Итого по категории: ", 0) == 0);
        }
        if (sheet.rowKind[i] == 2) {
            REQUIRE(sheet.rows[i][1] == "Всего");
        }
    }
    REQUIRE(subtotals == 2);

    // после сжатия скрытая колонка исчезает, подпись остаётся первой
    rep::dropHiddenColumns(sheet);
    REQUIRE(sheet.columns.size() == 2);
    REQUIRE(sheet.columns[0].title == "Регион");
    for (std::size_t i = 0; i < sheet.rows.size(); ++i) {
        if (sheet.rowKind[i] == 1) REQUIRE(sheet.rows[i][0].rfind("Итого по категории: ", 0) == 0);
    }
}

TEST_CASE("buildGroupedSheet: пара колонок — одна группа (groupTogether, ADR-212)") {
    auto sheet = sheetWithRows({
        {"Восток", "Одежда", "10", "1"},
        {"Восток", "Одежда", "12", "2"},
        {"Восток", "Обувь", "15", "3"},
        {"Юг", "Обувь", "30", "4"},
    });
    rep::GroupLayout layout;
    layout.groupLevels = {{0, 1}};
    layout.subtotalLevels = {0};
    layout.measureColumns = {2, 3};
    layout.grandTotal = true;

    rep::buildGroupedSheet(sheet, layout);

    const auto k = kinds(sheet);
    REQUIRE(k == std::vector<std::string>{"detail", "detail", "subtotal", "detail", "subtotal", "detail",
                                          "subtotal", "grand"});
    // подытог один на пару: значения пары в своих колонках, подпись — в первой
    REQUIRE(sheet.rows[2][0] == "Итого Восток");
    REQUIRE(sheet.rows[2][1] == "Одежда");
    REQUIRE(sheet.rows[2][2] == "22");
    REQUIRE(sheet.rows[4][0] == "Итого Восток");
    REQUIRE(sheet.rows[4][1] == "Обувь");
    REQUIRE(sheet.rows[6][0] == "Итого Юг");
    REQUIRE(sheet.rows[6][1] == "Обувь");
    REQUIRE(sheet.rows[7][0] == "ИТОГО");
    REQUIRE(sheet.rows[7][2] == "67");

    // объединение покрывает только свою пару: регион не тянется на соседнюю категорию
    const auto hasMerge = [&](int col, int row, int last) {
        return std::any_of(sheet.merges.begin(), sheet.merges.end(), [&](const rep::ExportMerge &m) {
            return m.col == col && m.firstRow == row && m.lastRow == last;
        });
    };
    REQUIRE(hasMerge(0, 0, 1));
    REQUIRE(hasMerge(1, 0, 1));
    REQUIRE(!hasMerge(0, 0, 2)); // подытог пары не входит в объединение её колонок
}
