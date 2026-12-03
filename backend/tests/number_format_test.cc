// Округление и форматирование чисел на сервере (ADR-201).
#include "number_format.h"

#include <catch2/catch_test_macros.hpp>

using rep::formatNumberRu;
using rep::NumberStyle;
using rep::roundDecimal;

TEST_CASE("roundDecimal округляет по десятичным цифрам, а не по двоичному значению") {
    // Классические ловушки: 1.005 и 2.675 в double лежат ниже половины,
    // printf("%.2f") и toFixed дают 1.00 и 2.67.
    REQUIRE(roundDecimal(1.005, 2) == "1.01");
    REQUIRE(roundDecimal(2.675, 2) == "2.68");
    REQUIRE(roundDecimal(0.005, 2) == "0.01");
    REQUIRE(roundDecimal(0.1 + 0.2, 2) == "0.30");
    REQUIRE(roundDecimal(1.0 / 3.0, 6) == "0.333333");
    REQUIRE(roundDecimal(2.6666666666666665, 2) == "2.67");
}

TEST_CASE("roundDecimal: границы, перенос разряда и отрицательные") {
    REQUIRE(roundDecimal(2.5, 0) == "3");    // half away from zero
    REQUIRE(roundDecimal(-2.5, 0) == "-3");
    REQUIRE(roundDecimal(9.995, 2) == "10.00");
    REQUIRE(roundDecimal(999999999999.995, 2) == "1000000000000.00");
    REQUIRE(roundDecimal(1e-7, 2) == "0.00");
    REQUIRE(roundDecimal(0.0, 3) == "0.000");
    REQUIRE(roundDecimal(-0.004, 2) == "0.00"); // минус у нуля не остаётся
    REQUIRE(roundDecimal(1234567.891, 2) == "1234567.89");
    REQUIRE(roundDecimal(1e21, 0) == "1000000000000000000000");
}

TEST_CASE("formatNumberRu: группировка, запятая и знак") {
    NumberStyle style;
    style.decimals = 2;
    REQUIRE(formatNumberRu(1234567.891, style) == "1\u00a0234\u00a0567,89");
    REQUIRE(formatNumberRu(-1234.5678, style) == "-1\u00a0234,57");
    REQUIRE(formatNumberRu(1.005, style) == "1,01");

    style.parentheses = true;
    REQUIRE(formatNumberRu(-1234.5678, style) == "(1\u00a0234,57)");
}

TEST_CASE("formatNumberRu: проценты и ноль без минуса") {
    NumberStyle pct;
    pct.percent = true;
    pct.decimals = 1;
    REQUIRE(formatNumberRu(0.2054, pct) == "20,5 %");
    REQUIRE(formatNumberRu(-1e-7, pct) == "0,0 %"); // не «-0,0 %»
    REQUIRE(formatNumberRu(1.234, pct) == "123,4 %");

    NumberStyle money;
    money.decimals = 2;
    money.suffix = "\u00a0₽";
    REQUIRE(formatNumberRu(0.3, money) == "0,30\u00a0₽");
}

TEST_CASE("parseNumber отличает число от текста") {
    double v = 0;
    REQUIRE(rep::parseNumber("1.005", v));
    REQUIRE(v == 1.005);
    REQUIRE_FALSE(rep::parseNumber("Аксессуары", v));
    REQUIRE_FALSE(rep::parseNumber("", v));
}
