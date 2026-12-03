// Серверный экспорт в .xlsx (ADR-38): нужен для рассылки и для отчётов, которые
// не помещаются в браузерный экспорт. Клиентский WYSIWYG-экспорт (ADR-28) остаётся.
#pragma once

#include <string>
#include <utility>
#include <vector>

namespace rep {

struct ExportColumn {
    std::string title;
    std::string numFmt; // формат Excel ("# ##0", "0.00%"); пусто — текст
    bool numeric = false;
    // скрытая колонка группировки (ADR-191): в файл не пишется, но по её значениям
    // уже построены группы и подытоги — сжимается перед записью (dropHiddenColumns)
    bool hidden = false;
    // колонка с переносом текста (ADR-199): в книге включаем wrap, иначе ячейка обрежется
    bool wrap = false;
    // точность колонки (ADR-201): CSV форматирует число так же, как экран; -1 — как есть
    int decimals = -1;
    bool percent = false;
};

// Объединение ячеек по вертикали: колонка и диапазон строк данных (0 — первая строка после шапки).
struct ExportMerge {
    int col = 0;
    int firstRow = 0;
    int lastRow = 0;
};

// Вид строки: деталь, подытог группы, общий итог. Нужен и стилю книги, и CSV,
// которому строки итогов мешают (машинный формат).
enum class RowKind : unsigned char { Detail = 0, Subtotal = 1, Grand = 2 };

// Рисунок в книге (ADR-169): логотип из шаблона. data — готовые байты PNG/JPEG,
// col — колонка, scale — доля от натурального размера.
struct ExportImage {
    std::string data;
    int col = 0;
    double scale = 1.0;
};

struct ExportSheet {
    std::string title;
    std::vector<ExportColumn> columns;
    std::vector<std::vector<std::string>> rows;                 // значения «как есть», строками
    std::vector<std::pair<std::string, std::string>> params;    // лист «Параметры»
    std::vector<int> rowLevels;                                 // outline-уровень строки (0 — без группы)
    std::vector<ExportMerge> merges;                            // объединения групповых колонок
    std::vector<unsigned char> rowKind;                         // RowKind по строке; пусто — все детальные
    std::vector<int> rowSubtotalLevel;                          // для подытога — уровень группы, иначе -1
    std::vector<ExportImage> images;                            // рисунки над таблицей (ADR-169)
    int imageRows = 0;                                          // сколько строк сверху занять рисунками
};

// Убирает скрытые колонки из листа: значения, заголовки и объединения сдвигаются на видимые.
// Вызывается последней, после группировки и подытогов (ADR-191).
void dropHiddenColumns(ExportSheet &sheet);

// Раскладывает строки по группам: устойчивая сортировка по групповым колонкам, объединения
// одинаковых значений по вертикали и outline-уровни (заголовок группы — уровень d, детали — глубже).
void applyGrouping(ExportSheet &sheet, const std::vector<std::size_t> &groupColumns);

// Записать книгу в path. false + текст ошибки при сбое.
bool writeXlsx(const std::string &path, const ExportSheet &sheet, std::string &err);

// Excel запрещает в имени листа * ? : \ / [ ] и ограничивает 31 символом.
std::string sheetName(const std::string &title);

} // namespace rep
