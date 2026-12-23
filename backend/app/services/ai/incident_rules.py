"""Voice note to incident without an LLM: keywords for the type, simple patterns for place and minutes."""

import re
from typing import Any

# First match wins, so the more specific types come first ("accident, so heavy traffic" is an accident).
TYPE_WORDS: list[tuple[str, str]] = [
    ("accident", r"accident|crash(?:ed)?|collision|collided"),
    ("vehicle_issue", r"puncture[d]?|flat tyre|flat tire|breakdown|broke down|engine|battery|out of (?:petrol|fuel)"),
    ("road_closed", r"road (?:is )?(?:closed|blocked)|roadblock|blocked|diversion|barricade[sd]?|closed"),
    ("weather", r"rain(?:ing|s)?|flood(?:ed|ing|s)?|water ?logg(?:ed|ing)|storm|cyclone"),
    ("customer", r"customer|not answering|not picking up|wrong address|nobody (?:is )?home"),
    ("traffic", r"traffic|jam|jammed|congestion|slow moving|signal"),
]
USUAL_DELAY_MIN = {
    "accident": 30, "vehicle_issue": 30, "road_closed": 20, "weather": 15, "customer": 10, "traffic": 15, "other": 10,
}
MAX_DELAY_MIN = 240
NUMBER_WORDS = {
    "five": 5, "ten": 10, "fifteen": 15, "twenty": 20, "twenty five": 25, "thirty": 30, "forty": 40,
    "forty five": 45, "fifty": 50, "sixty": 60, "one": 1, "two": 2, "three": 3,
}

HALF_HOUR = re.compile(r"\bhalf an? hour\b", re.IGNORECASE)
AN_HOUR = re.compile(r"\ban hour\b", re.IGNORECASE)
HOURS = re.compile(
    r"\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b(?:\s+(?:and\s+)?(\d+)\s*(?:minutes?|mins?)\b)?", re.IGNORECASE
)
NO_DELAY = re.compile(r"\bno delay\b", re.IGNORECASE)
# "10 to 15 minutes" counts as 15: a dispatcher is better served by the careful number.
MINUTES = re.compile(r"\b(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b(?!\s*(?:ago|back))", re.IGNORECASE)
# The place is only looked at, not consumed, so "in heavy traffic near Guindy" also gets a try at "near".
PLACE = re.compile(r"\b(?:near|at|on|opposite|outside|under|in)\s+(?:the\s+)?(?=([^,.;!?\n]+))", re.IGNORECASE)
PLACE_ENDS = re.compile(
    r"\s+(?:about|for|so|and|but|will|because|due|expect\w*|around|there|is|it|i|we|my|with|from|delay\w*|\d+)\b.*",
    re.IGNORECASE,
)
NOT_A_PLACE = re.compile(r"(?:time|least|most|my|a|an|this|that|it|heavy|slow|bad|traffic|rain|hurry|\d+)\b", re.IGNORECASE)


def incident_by_rule(note: str) -> dict[str, Any]:
    kind = _type_of(note)
    delay = _delay_in(note)
    return {
        "type": kind,
        "location_text": _place_in(note),
        "expected_delay_min": float(USUAL_DELAY_MIN[kind] if delay is None else min(delay, MAX_DELAY_MIN)),
    }


def _type_of(note: str) -> str:
    return next((kind for kind, words in TYPE_WORDS if re.search(rf"\b(?:{words})\b", note, re.IGNORECASE)), "other")


def _delay_in(note: str) -> float | None:
    if NO_DELAY.search(note):
        return 0
    text = AN_HOUR.sub("1 hour", HALF_HOUR.sub("30 minutes", note))
    # Longest first, so "twenty five" is not read as "twenty".
    for word in sorted(NUMBER_WORDS, key=len, reverse=True):
        text = re.sub(rf"\b{word.replace(' ', '[ -]')}\b", str(NUMBER_WORDS[word]), text, flags=re.IGNORECASE)
    text = HOURS.sub(lambda m: f"{float(m[1]) * 60 + float(m[2] or 0):g} minutes", text)
    return max((float(m[1]) for m in MINUTES.finditer(text)), default=None)


def _place_in(note: str) -> str | None:
    for match in PLACE.finditer(note):
        place = PLACE_ENDS.sub("", match[1]).strip()
        if place and not NOT_A_PLACE.match(place):
            return " ".join(place.split()[:6])[:200]
    return None
