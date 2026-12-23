"""The copilot's guard: every ID, number, time and name in an answer must come from this turn's tool results.

One general rule instead of a list of tricks: whatever is left after the known facts are taken out is a problem.
A true answer that gets refused is better than an invented one that is shown.
"""

import re
import unicodedata
from dataclasses import dataclass

from app.services.ai.facts import Facts

# Letters that look like D or O. The LLM has no reason to use them, but they would hide an ID from the check.
LOOKALIKES = str.maketrans({"О": "O", "о": "o", "Ο": "O", "ο": "o", "Ꭰ": "D"})
DASHES = "\\-\u2010-\u2015\u2212"

# D0007, d0007, D-7, D 7, "O #12"
LETTER_ID = re.compile(rf"(?<![A-Za-z])([DO])([ \t_#{DASHES}]{{0,3}})(\d+)", re.IGNORECASE)
# "driver 7", "order no. 12", "drivers 7, 9 and 12", but not "order 12 min late"
WORD_ID = re.compile(
    rf"\b(driver|van|vehicle|truck|bike|rider|courier|order)(s?)((?:[ \t{DASHES}]|#|:|\bid\b|\bno\b\.?|\bnumber\b)+)"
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

UNITS = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen"
         " seventeen eighteen nineteen").split()
TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
NUMBER_WORD = re.compile(
    rf"\b(?:({'|'.join(TENS)})(?:[ -]({'|'.join(UNITS[1:10])}))?|({'|'.join(UNITS)}))\b", re.IGNORECASE
)
# What a count may stand in front of. "9 and 12 are free" is not a count: those are drivers.
COUNTED = (
    r"(?:drivers?|orders?|zones?|incidents?|free|busy|offered|offline|online|available|idle|created|waiting|open"
    r"|active|assigned|picked|delivered|late|at risk|in total|more|others?)\b"
)
COUNT_AFTER = re.compile(rf" (?:of\b|{COUNTED})", re.IGNORECASE)
COUNT_BEFORE = re.compile(rf"(?:\bof|\b{COUNTED}:) $", re.IGNORECASE)  # "25 of 40", "Free drivers: 5"
COUNT_END = re.compile(r"[.;)!?]|$|,(?! *(?:and |or )?\d)")
MINUTES_AFTER = re.compile(r"[ -]?min(?:ute)?s?\b", re.IGNORECASE)
# "one" is a number only here; in "no one" or "that one" it is an ordinary word.
ONE_BEFORE = re.compile(r"\b(?:driver|van|vehicle|truck|bike|rider|courier|order|number) $", re.IGNORECASE)
ONE_AFTER = re.compile(rf"[ -](?:{COUNTED}|min)", re.IGNORECASE)

ANY_ID = re.compile(r"[DO]\d{4,}|\bI\d{5}\b")
TIME = re.compile(r"\b(\d{1,2}:\d{2})(?: ?([ap])\.?m\b\.?)?(?!:?\d)", re.IGNORECASE)
NUMBER = re.compile(r"(?<![\w#/.:,_-])(?!0\d)\d+(?:\.\d+)?")
# No tool returns a rank or a dozen, so these can only be a disguised ID or a guess.
OTHER_NUMBER = re.compile(
    r"\b(?:(?:first|second|third) (?:driver|van|order)|[\w-]*(?:fourth|fifth|sixth|seventh|eighth|ninth|tenth"
    r"|eleventh|twelfth|teenth|tieth)|hundreds?|thousands?|dozens?)\b", re.IGNORECASE
)

SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")
WORD = re.compile(r"[^\W\d_][\w'\u2019-]*")
# Capitalised words that are not a person, wherever they stand.
NOT_NAMES = set(
    "i id ids eta etas gps ist am pm chennai there it this that these those they nobody none everyone all both each"
    " neither one no he she his her him their them its we our you your the a an driver drivers order orders zone zones incident incidents deadline deadlines delivery"
    " traffic free busy offered offline online waiting active it's that's there's".split()
)
VERB = re.compile(r"(?:is|are|was|were|has|have|had|will|would|can|could|may|might|should|seems?|looks?|reported)\b")

# A sentence with one of these words needs a tool that returned that kind of data.
TOPIC_WORDS = {
    "driver": re.compile(r"\b(?:free|busy|offline|online|available|idle)\b", re.IGNORECASE),
    "order": re.compile(r"\borders?\b", re.IGNORECASE),
    "late": re.compile(r"\b(?:late|later|delayed|on time|in time|deadlines?|eta|miss|missed|at risk)\b", re.IGNORECASE),
}
# "Nobody will be late", "no orders in North Zone are at risk", "all orders are on time".
NOBODY_LATE = re.compile(
    r"\b(?:no|none|nobody|no one|0 (?:orders?|drivers?)|not any|isn't any|aren't any)\b.*\b(?:late|miss|delayed|at risk)\b"
    r"|\b(?:all|every|everyone|everything|each)\b.*\b(?:on time|in time)\b", re.IGNORECASE)
IS_STATE = re.compile(r"\b(D\d{4,5})(?: \([^)]*\))? is (?:currently |now |still )?(free|busy|offered|offline)\b", re.IGNORECASE)
# What a sentence says about the ID in front of it. "Delayed" is left out: a delayed order can still be on time.
ON_TIME = re.compile(r"\b(?:on|in) time\b", re.IGNORECASE)
LATE = re.compile(r"\b(?:late|miss(?:es|ed)?|at risk)\b", re.IGNORECASE)
NOT = re.compile(r"\b(?:not|never|cannot|no longer|unlikely)\b|n't\b", re.IGNORECASE)
IS_DONE = re.compile(r"^(?: \([^)]*\))? (?:is|are|was|were|has been|have been) (?:already |now |both )?(delivered|picked up)\b", re.IGNORECASE)
ONLY_JOINS = re.compile(r"^(?: \([^)]*\)|[ ,&]|and|or|both|orders?|drivers?)*$", re.IGNORECASE)
CLAIM_END = re.compile(r";|\bbut\b|\bwhile\b|\bwhereas\b", re.IGNORECASE)
IN_BRACKETS = r"(?: \((?![^)]*[DO]\d{4})[^)]*\))?"
DRIVER_HAS_ORDER = re.compile(
    rf"\b(D\d{{4,5}}){IN_BRACKETS} (?:\(|(?:has|carries|is (?:carrying|delivering|assigned to|on)) )(?:order )?(O\d{{5}})", re.IGNORECASE)
ORDER_OF_DRIVER = re.compile(
    rf"\b(O\d{{5}}){IN_BRACKETS} (?:\(|(?:(?:is|was) )?(?:assigned to|with|carried by|delivered by|picked up by) |belongs to )(?:driver )?(D\d{{4,5}})",
    re.IGNORECASE)
# All that can be said when a lookup found nothing, or when only the list of zones was read.
NOT_FOUND_WORDS = set("""that this the driver order was is not found i could couldn't cannot can't find it no such
 exists exist does doesn't in live data sorry there with id""".split())
ZONE_LIST_WORDS = set("there are is the zones zone we have and in chennai delivery these our 0 1 2 3 4 5 6 7 8 9".split())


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
    problems += [f"{m[1]} is not {m[2].lower()}" for m in IS_STATE.finditer(text) if facts.states.get(m[1], m[2].lower()) != m[2].lower()]
    without_roads = text
    for place in sorted(facts.places, key=len, reverse=True):  # "100 Feet Road" is neither a number nor a person
        without_roads = without_roads.replace(place, "")
    for sentence in SENTENCE_END.split(without_roads):
        problems += _false_all_clear(sentence, facts) + _false_claims(sentence, facts)
        problems += _unknown_numbers(sentence, facts) + _unknown_people(sentence, facts) + _no_data(sentence, facts)
    zones = zone_ids | {zone_id for zone_id, name in facts.zones.items() if name.lower() in text.lower()}
    return CheckedAnswer(
        text=text,
        drivers=sorted(i for i in found if i.startswith("D")),
        orders=sorted(i for i in found if i.startswith("O")),
        zones=sorted(zones),
        problems=problems,
    )


def _unknown_numbers(sentence: str, facts: Facts) -> list[str]:
    """Known IDs and times are taken out first. Each number left must be a known count or number of minutes."""
    named = set(ANY_ID.findall(sentence))
    # "Two drivers are free: D0003 and D0005" counts what it lists.
    counts = facts.counts | {sum(i.startswith(letter) for i in named) for letter in "DO"}

    def drop_known_time(match: re.Match[str]) -> str:
        half = f"{match[2].lower()}m" if match[2] else ""
        return "then" if match[1] + half in facts.times else match[0]

    rest = TIME.sub(drop_known_time, ANY_ID.sub("ID", sentence))

    def drop_known_number(match: re.Match[str]) -> str:
        value, before, after = float(match[0]), rest[: match.start()], match.end()
        if MINUTES_AFTER.match(rest, after):
            return "" if value in facts.minutes else match[0]
        is_count = COUNT_AFTER.match(rest, after) or (COUNT_BEFORE.search(before) and COUNT_END.match(rest, after))
        return "" if is_count and value in counts else match[0]

    left = NUMBER.sub(drop_known_number, rest)
    numerals = [c for c in left if c.isnumeric() and not c.isdigit()]
    return re.findall(r"\d[\d.:]*", left) + numerals + OTHER_NUMBER.findall(left)


def _unknown_people(sentence: str, facts: Facts) -> list[str]:
    """A capitalised word inside a sentence, or one that starts it as its subject, must be a known name."""
    allowed = {w.lower() for name in [*facts.names.values(), *facts.zones.values()] for w in name.split()} | NOT_NAMES
    sentence = ZONE_ID.sub("", ANY_ID.sub("", sentence))
    unknown = []
    for position, match in enumerate(WORD.finditer(sentence)):
        word = match[0].replace("\u2019", "'")
        starts = position == 0 and not sentence[: match.start()].strip(" \"'")
        is_subject = word.endswith("'s") or VERB.match(sentence, match.end() + 1)
        if word[0].isupper() and word.lower().removesuffix("'s") not in allowed and word.lower() not in allowed:
            if not starts or is_subject:
                unknown.append(word)
    return unknown


def _false_all_clear(sentence: str, facts: Facts) -> list[str]:
    """ "Nobody will be late" has no ID and no number to check, so compare it with what the tools said."""
    if ANY_ID.search(sentence) or not NOBODY_LATE.search(sentence):
        return []
    named = {i for i, name in facts.zones.items() if i in sentence or name.lower() in sentence.lower()}
    if (named or facts.zones.keys()) & facts.late_zones:
        return ["there are late orders"]
    return ["late orders of that zone were not read"] if named - facts.late_checked else []


def _false_claims(sentence: str, facts: Facts) -> list[str]:
    """A real ID in a false sentence: "O00012 will be on time", "O00012 is delivered", "D0009 has O00012"."""
    pairs = [(m[2], m[1]) for m in DRIVER_HAS_ORDER.finditer(sentence)] + ORDER_OF_DRIVER.findall(sentence)
    problems = [f"{order} is not with {driver}" for order, driver in pairs if facts.order_driver.get(order, driver) != driver]
    found = list(ANY_ID.finditer(sentence))
    ends = [match.start() for match in found[1:]] + [len(sentence)]
    claim = ""
    for match, end in reversed(list(zip(found, ends))):
        own = CLAIM_END.split(sentence[match.end() : end])[0]
        claim = claim if ONLY_JOINS.match(own) else own  # "O00012 and O00015 will be late" speaks about both
        if _is_false(match[0], claim, facts):
            problems.append(f"not true for {match[0]}: {claim.strip()}")
    return problems


def _is_false(some_id: str, claim: str, facts: Facts) -> bool:
    done, status = IS_DONE.match(claim), facts.order_status.get(some_id)
    if done and status and status not in {"delivered", done[1].lower().replace(" ", "_")}:
        return True
    says_on_time, says_late = bool(ON_TIME.search(claim)), bool(LATE.search(claim))
    if some_id not in facts.late or says_on_time == says_late:
        return False
    return (says_late != bool(NOT.search(claim))) != facts.late[some_id]


def _no_data(sentence: str, facts: Facts) -> list[str]:
    """ "Nobody will be late" needs a tool that read orders; a list of zones can't tell."""
    words = {w.lower() for w in re.findall(r"[\w'\u2019]+", sentence)}
    if words & {"found", "find", "such", "exist", "exists"} and words <= NOT_FOUND_WORDS:
        return []
    if not facts.topics:
        zone_words = {w.lower() for item in facts.zones.items() for w in re.findall(r"\w+", " ".join(item))}
        return [] if words <= ZONE_LIST_WORDS | zone_words else ["no data for this answer"]
    return [
        f"no {topic} data"
        for topic, pattern in TOPIC_WORDS.items()
        if pattern.search(sentence) and topic not in facts.topics
    ]


def normalise_ids(text: str) -> tuple[str, set[str]]:
    """Rewrite every way of writing an ID to the normal one ("driver 7" to "driver D0007") and collect them."""
    found: set[str] = set()

    def from_letter(match: re.Match[str]) -> str:
        found.add(new := _normal_id(match[1].upper(), match[3], exact=not match[2]))
        return new

    def from_word(match: re.Match[str]) -> str:
        if match[2] and ":" in match[3]:
            return match[0]  # "free drivers: 5" is a count
        letter = "O" if match[1].lower() == "order" else "D"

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
    return NUMBER_WORD.sub(_as_digits, re.sub(r"[*`]", "", text)).strip()


def _as_digits(match: re.Match[str]) -> str:
    """ "forty-four" to "44", so words are checked like digits."""
    tens, unit, single = match.groups()
    if single and single.lower() == "one":
        before, after = match.string[: match.start()], match.end()
        is_number = ONE_BEFORE.search(before) or ONE_AFTER.match(match.string, after)
        if not is_number or before.lower().endswith("no "):
            return match[0]
    if single:
        return str(UNITS.index(single.lower()))
    return str(20 + 10 * TENS.index(tens.lower()) + (UNITS.index(unit.lower()) if unit else 0))


def _wrong_names(text: str, names: dict[str, str]) -> list[str]:
    known = set(names.values())
    wrong = {name for name in NAME_ONLY.findall(text) if name not in known}
    pairs = [(m[2], m[1]) for m in NAME_THEN_ID.finditer(text)] + [(m[1], m[2]) for m in ID_THEN_NAME.finditer(text)]
    wrong |= {f"{name} is not {driver_id}" for driver_id, name in pairs if names.get(driver_id, name) != name}
    return sorted(wrong)
