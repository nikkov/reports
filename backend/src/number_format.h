// Десятичное округление и форматирование чисел на сервере (ADR-201).
// Клиент показывает числа через Intl с roundingMode: 'halfExpand' — округление идёт по
// кратчайшему десятичному представлению double («1.005» → 1,01, а не 1,00). В CSV и в
// тексте книги нужно то же самое, поэтому сервер берёт shortest round-trip через to_chars,
// округляет по десятичным цифрам и только потом группирует. toFixed/printf("%.2f") так
// нельзя: они видят двоичное значение (1.00499999999999989) и дают 1,00.
#pragma once

#include <string>

namespace rep {

// Знаков после запятой по формату колонки: -1 — не задано (формат как есть).
struct NumberStyle {
    int decimals = -1;          // 0…6
    bool percent = false;       // значение × 100 и суффикс « %»
    std::string group = "\u00a0"; // разделитель тысяч
    std::string decimal = ",";  // десятичный разделитель
    std::string prefix;
    std::string suffix;
    bool parentheses = false;   // отрицательные в скобках
};

// Округлить значение до decimals знаков (half away from zero) и вернуть без разделителей:
// {"1.005", 2} → "1.01", {"2.675", 2} → "2.68", {"-2.5", 0} → "-3".
std::string roundDecimal(double value, int decimals);

// Полное форматирование: округление, группировка, разделитель, знак, %, скобки.
std::string formatNumberRu(double value, const NumberStyle &style);

// Число ли это (для решения, форматировать ли значение из ExportSheet).
bool parseNumber(const std::string &text, double &out);

} // namespace rep
