"""The copilot's ID guard: an answer may only name drivers and orders that this turn's tools returned."""

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any

ID_KEYS = {"id", "driver_id", "order_id", "current_order_id"}
# Letters that look like D or O. The LLM has no reason to use them, but they would hide an ID from the check.
LOOKALIKES = str.maketrans({"О": "O", "о": "o", "Ο": "O", "ο": "o", "Ꭰ": "D"})
DASHES = "\\-\u2010-\u2015\u2212"

# D0007, d0007, D-7, D 7, "O #12"
LETTER_ID = re.compile(rf"(?<![A-Za-z])([DO])([ \t_#{DASHES}]{{0,3}})(\d+)", re.IGNORECASE)
# "driver 7", "order no. 12", "drivers 7, 9 and 12", but not "order 12 min late"
WORD_ID = re.compile(
    rf"\b(driver|order)(s?)((?:[ \t{DASHES}]|#|:|\bid\b|\bno\b\.?|\bnumber\b)+)"
    r"(\d+(?:[ \t]*(?:,|&|\band\b|\bor\b)[ \t]*(?:and[ \t]+)?#?\d+)*)\b"
    r"(?![ \t]*(?:%|(?:min|minutes?|hours?|hrs?|km|m|sec|seconds?)\b))",
    re.IGNORECASE,
)
INCIDENT_ID = re.compile(r"\bI\d{5}\b")
ZONE_ID = re.compile(r"\bZ-[A-Z]+\b")
# Our driver names look like "Arun K". "I" is left out because of "Sorry I ...".
NAME = r"\b[A-Z][a-z]{2,} [A-HJ-Z]\b"
NAME_ONLY = re.compile(NAME)
NAME_THEN_ID = re.compile(rf"({NAME})[ (]+(D\d{{4,5}})\b")
ID_THEN_NAME = re.compile(rf"\b(D\d{{4,5}})[ (]+({NAME})")


@dataclass
class Facts:
    """Everything this turn's tools returned that an answer is allowed to name."""

    zones: dict[str, str]  # every real zone, ID to name
    ids: set[str] = field(default_factory=set)
    names: dict[str, str] = field(default_factory=dict)  # driver ID to name

    def add(self, data: Any) -> None:
        """Take IDs from the ID fields only. Free text and tool arguments never make an ID real."""
        if isinstance(data, list):
            for item in data:
                self.add(item)
        if not isinstance(data, dict):
            return
        self.ids |= {value for key, value in data.items() if key in ID_KEYS and isinstance(value, str)}
        if "name" in data and "id" in data:
            self.names[data["id"]] = data["name"]
        for value in data.values():
            self.add(value)


@dataclass(frozen=True)
class CheckedAnswer:
    text: str  # with every ID written the normal way, so the page can turn it into a link
    drivers: list[str]
    orders: list[str]
    zones: list[str]
    problems: list[str]  # empty: safe to show

    @property
    def ids(self) -> dict[str, list[str]]:
        return {"drivers": self.drivers, "orders": self.orders, "zones": self.zones}


def check_answer(answer: str, facts: Facts) -> CheckedAnswer:
    text, found = normalise_ids(answer)
    zone_ids = set(ZONE_ID.findall(text))
    unknown = (found | set(INCIDENT_ID.findall(text))) - facts.ids
    unknown |= zone_ids - facts.zones.keys()
    problems = sorted(unknown) + _wrong_names(text, facts.names)
    zones = zone_ids | {zone_id for zone_id, name in facts.zones.items() if name.lower() in text.lower()}
    return CheckedAnswer(
        text=text,
        drivers=sorted(i for i in found if i.startswith("D")),
        orders=sorted(i for i in found if i.startswith("O")),
        zones=sorted(zones),
        problems=problems,
    )


def normalise_ids(text: str) -> tuple[str, set[str]]:
    """Rewrite every way of writing an ID to the normal one ("driver 7" to "driver D0007") and collect them."""
    found: set[str] = set()

    def from_letter(match: re.Match[str]) -> str:
        found.add(new := _normal_id(match[1].upper(), match[3], exact=not match[2]))
        return new

    def from_word(match: re.Match[str]) -> str:
        if match[2] and ":" in match[3]:
            return match[0]  # "free drivers: 5" is a count
        letter = match[1][0].upper()

        def one(number: re.Match[str]) -> str:
            found.add(new := _normal_id(letter, number[1], exact=False))
            return new

        return f"{match[1]}{match[2]} " + re.sub(r"#?(\d+)", one, match[4])

    text = LETTER_ID.sub(from_letter, _plain(text))
    return WORD_ID.sub(from_word, text), found


def _normal_id(letter: str, digits: str, exact: bool) -> str:
    shortest, longest = (4, 5) if letter == "D" else (5, 5)
    if exact and shortest <= len(digits) <= longest:
        return letter + digits
    return letter + (digits.lstrip("0") or "0").zfill(shortest)


def _plain(text: str) -> str:
    """Undo tricks that hide an ID: odd Unicode digits, invisible characters, look-alike letters, **bold**."""
    text = unicodedata.normalize("NFKC", text).translate(LOOKALIKES)
    text = "".join(
        str(unicodedata.digit(c)) if c.isdigit() else c for c in text if unicodedata.category(c) != "Cf"
    )
    return re.sub(r"[*`]", "", text).strip()


def _wrong_names(text: str, names: dict[str, str]) -> list[str]:
    known = set(names.values())
    wrong = {name for name in NAME_ONLY.findall(text) if name not in known}
    pairs = [(m[2], m[1]) for m in NAME_THEN_ID.finditer(text)] + [(m[1], m[2]) for m in ID_THEN_NAME.finditer(text)]
    wrong |= {f"{name} is not {driver_id}" for driver_id, name in pairs if names.get(driver_id, name) != name}
    return sorted(wrong)
