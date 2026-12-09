#include "group_rows.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <iomanip>
#include <sstream>

namespace rep {
namespace {

std::string cellValue(const std::vector<std::string> &row, std::size_t col) {
    return col < row.size() ? row[col] : std::string();
}

std::string levelValue(const std::vector<std::string> &row, const GroupLayout &layout, int level,
                       std::size_t position, const std::string &nullLabel) {
    const std::size_t col = layout.groupLevels[static_cast<std::size_t>(level)][position];
    const std::string value = cellValue(row, col);
    return value.empty() ? nullLabel : value;
}

// Ключ уровня: значения всех колонок уровня. У пары (groupTogether) это region+category,
// поэтому комбинация образует одну группу (ADR-212).
std::string levelKey(const std::vector<std::string> &row, const GroupLayout &layout, int level,
                     const std::string &nullLabel) {
    std::string out;
    const auto &cols = layout.groupLevels[static_cast<std::size_t>(level)];
    for (std::size_t i = 0; i < cols.size(); ++i) {
        if (i > 0) out.push_back('\x1e');
        const std::string value = cellValue(row, cols[i]);
        out += value.empty() ? nullLabel : value;
    }
    return out;
}

// Ключ группы: значения ведущих уровней; пусто — общая подпись (пусто).
std::string groupKey(const std::vector<std::string> &row, const GroupLayout &layout, int level,
                     const std::string &nullLabel) {
    std::string out;
    for (int i = 0; i <= level; ++i) {
        if (i > 0) out.push_back('\x1f');
        out += levelKey(row, layout, i, nullLabel);
    }
    return out;
}

std::vector<std::string> levelValues(const std::vector<std::string> &row, const GroupLayout &layout, int level,
                                     const std::string &nullLabel) {
    std::vector<std::string> out;
    const auto &cols = layout.groupLevels[static_cast<std::size_t>(level)];
    out.reserve(cols.size());
    for (std::size_t i = 0; i < cols.size(); ++i) out.push_back(levelValue(row, layout, level, i, nullLabel));
    return out;
}

// Сумма хранится в строке; целые печатаем без дробной части, иначе — с разумной точностью.
std::string formatSum(long double value) {
    const long double rounded = std::round(value);
    if (std::fabs(value - rounded) < 1e-9L && std::fabs(value) < 1e18L) {
        return std::to_string(static_cast<long long>(rounded));
    }
    std::ostringstream os;
    os << std::setprecision(10) << static_cast<double>(value);
    return os.str();
}

bool isDetail(const ExportSheet &sheet, std::size_t row) {
    return sheet.rowKind.empty() || sheet.rowKind[row] == static_cast<unsigned char>(RowKind::Detail);
}

unsigned char kindAt(const ExportSheet &sheet, std::size_t row) {
    return sheet.rowKind.empty() ? static_cast<unsigned char>(RowKind::Detail) : sheet.rowKind[row];
}

// Первая видимая колонка: в неё уходит подпись итога, если колонка группировки скрыта (ADR-191)
std::size_t firstVisibleColumn(const ExportSheet &sheet) {
    for (std::size_t c = 0; c < sheet.columns.size(); ++c) {
        if (!sheet.columns[c].hidden) return c;
    }
    return 0;
}

std::vector<std::string> summaryRow(const ExportSheet &sheet, const GroupLayout &layout, int level,
                                    const std::vector<std::string> &anchor, const std::string &label) {
    std::vector<std::string> out(sheet.columns.size());
    const std::size_t visible = firstVisibleColumn(sheet);
    const auto labelColumn = [&](std::size_t col) {
        return col < sheet.columns.size() && sheet.columns[col].hidden ? visible : col;
    };
    if (level < 0) {
        // общий итог: подпись в первой групповой колонке, а в плоской таблице — в первой (ADR-95)
        if (layout.groupLevels.empty()) {
            if (!out.empty()) out[0] = label;
        } else if (!layout.groupLevels[0].empty() && layout.groupLevels[0][0] < out.size()) {
            out[labelColumn(layout.groupLevels[0][0])] = label;
        }
        return out;
    }

    // предки сохраняют значения своих колонок — строка итога «висит» в своей группе
    for (int i = 0; i < level; ++i) {
        const auto values = levelValues(anchor, layout, i, layout.nullLabel);
        const auto &cols = layout.groupLevels[static_cast<std::size_t>(i)];
        for (std::size_t pos = 0; pos < cols.size(); ++pos) {
            if (cols[pos] < out.size()) out[cols[pos]] = values[pos];
        }
    }
    // свой уровень: значения всех колонок пары, подпись — в первой видимой колонке уровня
    const auto own = levelValues(anchor, layout, level, layout.nullLabel);
    const auto &cols = layout.groupLevels[static_cast<std::size_t>(level)];
    std::size_t ownLabel = cols[0];
    bool ownLabelFound = false;
    for (std::size_t pos = 0; pos < cols.size(); ++pos) {
        const std::size_t col = cols[pos];
        if (col < out.size() && !(col < sheet.columns.size() && sheet.columns[col].hidden)) out[col] = own[pos];
        if (!ownLabelFound && col < sheet.columns.size() && !sheet.columns[col].hidden) {
            ownLabel = col;
            ownLabelFound = true;
        }
    }
    if (ownLabel < out.size()) out[labelColumn(ownLabel)] = label;
    return out;
}

// Колонки с aggregateText: в строках итогов вместо суммы пишется текст (ADR-190).
// {value} заменяется ключом группы; в общем итоге ключа нет.
void writeAggregateTexts(std::vector<std::string> &row, const GroupLayout &layout, const std::string &groupKey) {
    for (const auto &kv : layout.aggregateTexts) {
        if (kv.first >= row.size()) continue;
        std::string text = kv.second;
        const std::size_t at = text.find("{value}");
        if (at != std::string::npos) {
            // {value} привязан к группе: в общем итоге ключа нет — ячейка остаётся пустой
            text = groupKey.empty() ? std::string() : text.replace(at, 7, groupKey);
        }
        row[kv.first] = text;
    }
}

void accumulateRow(const std::vector<std::string> &row, const GroupLayout &layout, std::vector<long double> &sums) {
    for (std::size_t i = 0; i < layout.measureColumns.size(); ++i) {
        const std::size_t col = layout.measureColumns[i];
        const std::string value = cellValue(row, col);
        if (value.empty()) continue;
        char *end = nullptr;
        const double parsed = std::strtod(value.c_str(), &end);
        if (end && *end == '\0') sums[i] += static_cast<long double>(parsed);
    }
}

void writeSums(std::vector<std::string> &row, const GroupLayout &layout, const std::vector<long double> &sums) {
    for (std::size_t i = 0; i < layout.measureColumns.size(); ++i) {
        const std::size_t col = layout.measureColumns[i];
        if (col < row.size()) row[col] = formatSum(sums[i]);
    }
}

// Объединения и уровни по правилу экрана: строка итога уровня L входит в объединения
// колонок-предков (col < L), но не в объединение своей колонки — иначе подпись «Итого …»
// прячется под общей ячейкой группы.
void rebuildMergesAndLevels(ExportSheet &sheet, const GroupLayout &layout) {
    sheet.merges.clear();
    sheet.rowLevels.assign(sheet.rows.size(), 0);
    if (layout.groupLevels.empty()) return;

    const int depth = static_cast<int>(layout.groupLevels.size());
    // Уровень строки нужен дважды: для структуры книги (outline) и для объединений групп.
    // collapsible: false убирает только структуру — объединения и подытоги остаются (ADR-94).
    std::vector<int> levels(sheet.rows.size(), 0);
    for (std::size_t r = 0; r < sheet.rows.size(); ++r) {
        const unsigned char kind = kindAt(sheet, r);
        int level = 0;
        if (kind == static_cast<unsigned char>(RowKind::Detail)) {
            level = depth;
        } else if (kind != static_cast<unsigned char>(RowKind::Grand)) {
            // подытог: уровень самой группы; в объединениях участвует только как предок
            const int own = r < sheet.rowSubtotalLevel.size() ? sheet.rowSubtotalLevel[r] : -1;
            level = own < 0 ? 0 : own;
        }
        levels[r] = level;
        sheet.rowLevels[r] = layout.collapsible ? level : 0;
    }

    for (std::size_t g = 0; g < layout.groupLevels.size(); ++g) {
        std::size_t start = 0;
        bool haveStart = false;
        std::string currentKey;
        for (std::size_t r = 0; r <= sheet.rows.size(); ++r) {
            bool member = false;
            std::string key;
            if (r < sheet.rows.size()) {
                const unsigned char kind = kindAt(sheet, r);
                if (kind == static_cast<unsigned char>(RowKind::Detail) ||
                    (kind == static_cast<unsigned char>(RowKind::Subtotal) && levels[r] > static_cast<int>(g))) {
                    member = true;
                    key = groupKey(sheet.rows[r], layout, static_cast<int>(g), layout.nullLabel);
                }
            }
            if (member && (!haveStart || key == currentKey)) {
                if (!haveStart) {
                    start = r;
                    currentKey = key;
                    haveStart = true;
                }
                continue;
            }
            if (haveStart && r > 0) {
                const std::size_t last = r - 1;
                if (last > start) {
                    // у пары объединяются все колонки уровня одним интервалом (ADR-212)
                    for (const std::size_t col : layout.groupLevels[g]) {
                        sheet.merges.push_back({static_cast<int>(col), static_cast<int>(start), static_cast<int>(last)});
                    }
                }
            }
            haveStart = member;
            if (member) {
                start = r;
                currentKey = key;
            }
        }
    }
}

} // namespace

void buildGroupedSheet(ExportSheet &sheet, const GroupLayout &layout) {
    sheet.rowKind.assign(sheet.rows.size(), static_cast<unsigned char>(RowKind::Detail));
    sheet.rowSubtotalLevel.assign(sheet.rows.size(), -1);

    const int depth = static_cast<int>(layout.groupLevels.size());
    // Подытоги вставляем от самого глубокого уровня к верхнему: так вставки глубже
    // не сдвигают уже посчитанные границы верхних групп.
    for (int level = depth - 1; level >= 0; --level) {
        if (std::find(layout.subtotalLevels.begin(), layout.subtotalLevels.end(), level) ==
            layout.subtotalLevels.end()) {
            continue;
        }
        std::vector<std::vector<std::string>> rows;
        std::vector<unsigned char> kinds;
        std::vector<int> subtotalLevels;
        rows.reserve(sheet.rows.size() + sheet.rows.size() / 4);
        kinds.reserve(rows.capacity());
        subtotalLevels.reserve(rows.capacity());

        std::size_t i = 0;
        while (i < sheet.rows.size()) {
            if (!isDetail(sheet, i)) {
                rows.push_back(sheet.rows[i]);
                kinds.push_back(sheet.rowKind[i]);
                subtotalLevels.push_back(i < sheet.rowSubtotalLevel.size() ? sheet.rowSubtotalLevel[i] : -1);
                ++i;
                continue;
            }
            const std::string key = groupKey(sheet.rows[i], layout, level, layout.nullLabel);
            std::vector<long double> sums(layout.measureColumns.size(), 0);
            std::size_t j = i;
            while (j < sheet.rows.size()) {
                if (isDetail(sheet, j)) {
                    if (groupKey(sheet.rows[j], layout, level, layout.nullLabel) != key) break;
                    accumulateRow(sheet.rows[j], layout, sums);
                }
                rows.push_back(sheet.rows[j]);
                kinds.push_back(sheet.rowKind[j]);
                subtotalLevels.push_back(j < sheet.rowSubtotalLevel.size() ? sheet.rowSubtotalLevel[j] : -1);
                ++j;
            }
            // подпись подытога из шаблона: «Итого {value}» → «Итого Север» (ADR-188)
            const std::string groupText = levelValue(sheet.rows[i], layout, level, 0, layout.nullLabel);
            std::string label = layout.subtotalLabel;
            const std::size_t at = label.find("{value}");
            if (at == std::string::npos) {
                label += " " + groupText;
            } else {
                label.replace(at, 7, groupText);
            }
            auto summary = summaryRow(sheet, layout, level, sheet.rows[i], label);
            writeSums(summary, layout, sums);
            writeAggregateTexts(summary, layout, groupText);
            rows.push_back(summary);
            kinds.push_back(static_cast<unsigned char>(RowKind::Subtotal));
            subtotalLevels.push_back(level);
            i = j;
        }
        sheet.rows = std::move(rows);
        sheet.rowKind = std::move(kinds);
        sheet.rowSubtotalLevel = std::move(subtotalLevels);
    }

    if (layout.grandTotal && !sheet.rows.empty()) {
        std::vector<long double> sums(layout.measureColumns.size(), 0);
        for (std::size_t r = 0; r < sheet.rows.size(); ++r) {
            if (isDetail(sheet, r)) accumulateRow(sheet.rows[r], layout, sums);
        }
        auto total = summaryRow(sheet, layout, -1, {}, layout.grandLabel);
        writeSums(total, layout, sums);
        writeAggregateTexts(total, layout, "");
        sheet.rows.push_back(total);
        sheet.rowKind.push_back(static_cast<unsigned char>(RowKind::Grand));
        sheet.rowSubtotalLevel.push_back(-1);
    }

    rebuildMergesAndLevels(sheet, layout);
}

void dropSummaryRows(ExportSheet &sheet) {
    if (sheet.rowKind.empty()) return;
    std::vector<std::vector<std::string>> rows;
    rows.reserve(sheet.rows.size());
    for (std::size_t r = 0; r < sheet.rows.size(); ++r) {
        if (sheet.rowKind[r] != static_cast<unsigned char>(RowKind::Detail)) continue;
        rows.push_back(sheet.rows[r]);
    }
    sheet.rows = std::move(rows);
    sheet.rowKind.clear();
    sheet.rowSubtotalLevel.clear();
    sheet.rowLevels.clear();
    sheet.merges.clear();
}

} // namespace rep
