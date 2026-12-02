"""Spoken English normalization for forced alignment; each result maps back to one source token."""

import re

from num2words import num2words


def tokens(text):
    return re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)*", text.lower().replace("’", "'"))


def number(n, year=False):
    value = num2words(n, to="year" if year else "cardinal").replace(" and ", " ")
    return re.findall(r"[a-z]+(?:'[a-z]+)*", value)


def spoken(word):
    word = word.lower().replace("’", "'")
    # Pixel resolutions conventionally group hundreds: 1080p -> ten eighty p.
    resolution = re.fullmatch(r"(\d{3,4})([pi])", word)
    if resolution:
        n = int(resolution[1])
        return (
            number(n // 100)
            + (number(n % 100) if n % 100 else ["hundred"])
            + [resolution[2]]
        )
    if word.isdigit():
        n = int(word)
        return number(n, year=len(word) == 4 and 1900 <= n <= 2099)
    if any(c.isdigit() for c in word):
        result = []
        for part in re.findall(r"[a-z]+|\d+", word):
            result.extend(number(int(part)) if part.isdigit() else list(part))
        return result
    if word in {
        "amd",
        "cpu",
        "gpu",
        "ps",
        "gddr",
        "ddr",
        "hdmi",
        "usb",
        "pc",
        "gb",
        "ssd",
        "fps",
        "ltt",
    }:
        return list(word)
    return re.findall(r"[a-z]+(?:'[a-z]+)*", word)
