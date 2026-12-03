#include "number_format.h"

#include <charconv>
#include <cmath>
#include <cstdlib>
#include <string>

namespace rep {
namespace {

// Кратчайшее десятичное представление double (round-trip): 1.005 → "1.005",
// 1e-7 → "1e-07". Дальше работаем со строкой цифр, а не с двоичным значением.
std::string shortest(double value) {
    char buf[64];
    const auto res = std::to_chars(buf, buf + sizeof(buf), value);
    return std::string(buf, res.ptr);
}

struct Decimal {
    bool negative = false;
    std::string digits; // только значащие цифры, без ведущих нулей
    int point = 0;      // позиция точки: digits[0..point) — целая часть
};

// Разобрать "123.45", "1e-07", "-2.5" в цифры и позицию точки.
Decimal parse(const std::string &text) {
    Decimal d;
    std::size_t i = 0;
    if (i < text.size() && (text[i] == '-' || text[i] == '+')) {
        d.negative = text[i] == '-';
        ++i;
    }
    std::string mantissa;
    int exponent = 0;
    for (; i < text.size(); ++i) {
        const char c = text[i];
        if (c == 'e' || c == 'E') {
            exponent = std::atoi(text.c_str() + i + 1);
            break;
        }
        if (c == '.') {
            d.point = static_cast<int>(mantissa.size());
            continue;
        }
        mantissa += c;
    }
    if (d.point == 0) d.point = static_cast<int>(mantissa.size());
    d.point += exponent;
    d.digits = mantissa;
    std::size_t lead = 0;
    while (lead + 1 < d.digits.size() && d.digits[lead] == '0') ++lead;
    d.point -= static_cast<int>(lead);
    d.digits.erase(0, lead);
    return d;
}

// Прибавить единицу к строке цифр (перенос по девяткам). Возвращает true, если
// появился новый старший разряд — тогда позиция точки сдвигается.
bool increment(std::string &digits) {
    for (int idx = static_cast<int>(digits.size()) - 1; idx >= 0; --idx) {
        auto &ch = digits[static_cast<std::size_t>(idx)];
        if (ch == '9') {
            ch = '0';
            continue;
        }
        ch = static_cast<char>(ch + 1);
        return false;
    }
    digits.insert(digits.begin(), '1');
    return true;
}

} // namespace

std::string roundDecimal(double value, int decimals) {
    if (decimals < 0) decimals = 0;
    if (!std::isfinite(value)) return shortest(value);

    const bool negative = value < 0;
    Decimal d = parse(shortest(std::fabs(value)));

    // value × 10^decimals = digits × 10^(point - len(digits) + decimals).
    // Отрицательный сдвиг означает, что цифры придётся отрезать с округлением.
    const int shift = d.point - static_cast<int>(d.digits.size()) + decimals;
    std::string scaled;
    if (shift >= 0) {
        scaled = d.digits + std::string(static_cast<std::size_t>(shift), '0');
    } else {
        const int drop = -shift;
        const auto size = static_cast<int>(d.digits.size());
        const int keepLen = size - drop; // цифры слева от отрезаемых
        const bool up = keepLen >= 0 && keepLen < size && d.digits[static_cast<std::size_t>(keepLen)] >= '5';
        scaled = keepLen > 0 ? d.digits.substr(0, static_cast<std::size_t>(keepLen)) : std::string();
        if (up) {
            if (scaled.empty()) scaled = "0";
            increment(scaled);
        }
    }

    // Убрать ведущие нули: "000123" → "123"
    std::size_t lead = 0;
    while (lead + 1 < scaled.size() && scaled[lead] == '0') ++lead;
    scaled.erase(0, lead);
    if (scaled.empty()) scaled = "0";

    // Разложить по точке: справа ровно decimals цифр
    std::string intPart = scaled;
    std::string fracPart;
    if (decimals > 0) {
        if (static_cast<int>(scaled.size()) <= decimals) {
            intPart = "0";
            fracPart = std::string(static_cast<std::size_t>(decimals - scaled.size()), '0') + scaled;
        } else {
            intPart = scaled.substr(0, scaled.size() - static_cast<std::size_t>(decimals));
            fracPart = scaled.substr(scaled.size() - static_cast<std::size_t>(decimals));
        }
    }

    std::string out = intPart;
    if (decimals > 0) out += "." + fracPart;
    // Минус у нуля не печатаем: -0.004 при двух знаках — это 0.00
    if (negative && out.find_first_of("123456789") != std::string::npos) out.insert(out.begin(), '-');
    return out;
}

std::string formatNumberRu(double value, const NumberStyle &style) {
    const int decimals = style.decimals < 0 ? (style.percent ? 1 : 0) : style.decimals;
    const double scaled = style.percent ? value * 100.0 : value;
    std::string plain = roundDecimal(scaled, decimals);

    bool negative = !plain.empty() && plain[0] == '-';
    if (negative) plain.erase(0, 1);

    std::string intPart = plain;
    std::string fracPart;
    const auto dot = plain.find('.');
    if (dot != std::string::npos) {
        intPart = plain.substr(0, dot);
        fracPart = plain.substr(dot + 1);
    }

    std::string grouped;
    for (std::size_t i = 0; i < intPart.size(); ++i) {
        if (i > 0 && (intPart.size() - i) % 3 == 0) grouped += style.group;
        grouped += intPart[i];
    }

    std::string body = grouped;
    if (!fracPart.empty()) body += style.decimal + fracPart;
    const bool isZero = body.find_first_of("123456789") == std::string::npos;
    if (negative && isZero) negative = false;

    std::string text = style.prefix + body;
    if (style.percent) text += " %";
    if (!style.suffix.empty()) text += style.suffix;
    if (negative) text = style.parentheses ? "(" + text + ")" : "-" + text;
    return text;
}

bool parseNumber(const std::string &text, double &out) {
    if (text.empty()) return false;
    char *end = nullptr;
    const double value = std::strtod(text.c_str(), &end);
    if (end == text.c_str() || (end && *end != '\0')) return false;
    out = value;
    return true;
}

} // namespace rep
