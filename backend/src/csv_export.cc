#include "csv_export.h"

#include <cstdio>

#include "number_format.h"

namespace rep {
namespace {

std::string quote(const std::string &value) {
    const bool needQuotes = value.find(';') != std::string::npos || value.find('"') != std::string::npos ||
                            value.find('\n') != std::string::npos || value.find('\r') != std::string::npos;
    if (!needQuotes) return value;
    std::string out = "\"";
    for (char c : value) {
        if (c == '"') out += "\"\"";
        else out += c;
    }
    out += '"';
    return out;
}

} // namespace

std::string toCsv(const ExportSheet &sheet) {
    std::string out = "\xEF\xBB\xBF"; // BOM: Excel распознаёт UTF-8

    for (size_t i = 0; i < sheet.columns.size(); ++i) {
        if (i) out += ';';
        out += quote(sheet.columns[i].title);
    }
    out += "\r\n";

    for (const auto &row : sheet.rows) {
        for (size_t i = 0; i < sheet.columns.size(); ++i) {
            if (i) out += ';';
            std::string value = i < row.size() ? row[i] : std::string();
            // Точность колонки соблюдается и в CSV (ADR-201): иначе в файле оставалось
            // сырое двоичное «1.005», а на экране «1,01». Округление — десятичное.
            const auto &col = sheet.columns[i];
            double number = 0;
            if (col.numeric && col.decimals >= 0 && rep::parseNumber(value, number)) {
                rep::NumberStyle style;
                style.decimals = col.decimals;
                style.percent = col.percent;
                value = rep::formatNumberRu(number, style);
            }
            out += quote(value);
        }
        out += "\r\n";
    }
    return out;
}

} // namespace rep
