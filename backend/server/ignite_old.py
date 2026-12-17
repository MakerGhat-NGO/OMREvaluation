"""IGNITE: the team's old master sheet (the students up to 3 November), loaded once so the admin Data page
shows every student in one place: these old rows and, from now on, the ones the fellows submit.

An admin chooses the sheet's Excel file on the Data page. Its tab "Combined_data_upto_2Nov" lists every student
(school, scores, the six skills); for most of them the tab "Combined" has the 25 answers, the scan file, the
cluster and the day of the test. The two are joined by name, school and grade. Nothing is invented: a day that
cannot be placed stays empty (and is counted), and where the sheet's text was tidied the sheet's own text is
kept in the row. The rows are read-only, only admins see them, and the dashboard's numbers never use them.
The file itself is not kept."""
from __future__ import annotations

import json
import re
from collections import Counter, deque
from datetime import date, datetime
from typing import Dict, Iterable, List, Optional, Tuple

from .ignite import clean_grade, clean_text, school_key
from .ignite_feed import block_name, hands_on_max, key
from .ignite_import import OLD_TEST_MARKS, Tab, loose, num, share
from .ignite_submitted import SKILLS
from .models import IgniteOldImport, IgniteOldRow, iso

# The days the sheet's tests fell on: the first sessions were in the second week of September and the master
# was cut on 3 November. A day outside this is never guessed: it stays empty and is counted.
FIRST_DAY, LAST_DAY = date(2026, 9, 1), date(2026, 11, 3)
YEAR = FIRST_DAY.year
DEFAULT_HANDS_ON_MAX = 5.0          # the activity is out of 5 (the Config tab of the dashboard's sheet)
NO_ANSWER = {"", "BLANK", "NA", "N/A", "NONE", "NIL", "-", "--"}
# The sheet's spellings of a state that are plain typos; every other way of writing a place is
# made one by case and spaces alone.
STATE_NAMES = {"maharastra": "Maharashtra", "maharashtra": "Maharashtra"}
MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
DMY = re.compile(r"^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$")
ISO = re.compile(r"^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$")
NAMED = re.compile(r"^(\d{1,2})\s*(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?(?:\s+(\d{4}))?$")


class OldSheetError(ValueError):
    """The file is not the master sheet: the message says what is missing."""


# ---- days ----------------------------------------------------------------------------------------------

def _make(year: int, month: int, day: int) -> Optional[date]:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _fits(day: Optional[date]) -> bool:
    return day is not None and FIRST_DAY <= day <= LAST_DAY


def _cell_date(value) -> Optional[date]:
    """A day the sheet holds as a date (a date cell, or text written 2026-10-07), else None."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    found = ISO.match(str(value or "").strip())
    return _make(int(found[1]), int(found[2]), int(found[3])) if found else None


def _swapped(day: date) -> Optional[date]:
    return _make(day.year, day.day, day.month)


def prefers_swapped(values: Iterable) -> bool:
    """Do the date cells of this sheet have day and month the wrong way round? The team typed 7/10/2026 for 7
    October and Excel, set to month first, saved 10 July: so every date cell that could be read both ways has
    its day and month swapped. Only a cell whose day is 12 or less can say (above 12 it can be read one way
    only), and it says so when exactly one of its two readings falls inside the sheet's days. The sheet is
    "swapped" when more cells say so than say the opposite."""
    swapped_only = as_is_only = 0
    for value in values:
        day = _cell_date(value)
        other = _swapped(day) if day else None
        if other is None:
            continue
        fits_as_is, fits_swapped = _fits(day), _fits(other)
        swapped_only += fits_swapped and not fits_as_is
        as_is_only += fits_as_is and not fits_swapped
    return swapped_only > as_is_only


def read_day(value, swap_first: bool) -> Tuple[Optional[date], str]:
    """The day a cell means, and how it was read: "" (as it is), "swapped" (day and month the other way round),
    "year" (the year put right: a drag-down gave 2027, 2028 ...), "swapped+year", or "unplaced" when no
    reading falls inside the sheet's days (the day is then None). An empty cell gives (None, "")."""
    if value in (None, ""):
        return None, ""
    cell = _cell_date(value)
    if cell is not None:
        as_is = [cell, _make(YEAR, cell.month, cell.day)]
        swapped = [_swapped(cell), _make(YEAR, cell.day, cell.month)]
        for day in (swapped + as_is) if swap_first else (as_is + swapped):
            if _fits(day):
                flags = []
                if (day.month, day.day) != (cell.month, cell.day):
                    flags.append("swapped")
                if day.year != cell.year:
                    flags.append("year")
                return day, "+".join(flags)
        return None, "unplaced"
    text = str(value).strip()
    typed, year = None, None
    if found := DMY.match(text):                       # 17/10/2026: written day first, so it is read that way
        year = int(found[3]) + (2000 if len(found[3]) == 2 else 0)
        typed = (int(found[1]), int(found[2]))
    elif found := NAMED.match(text):                   # 9th Sept
        month = MONTHS.get(found[2][:3].lower())
        year = int(found[3]) if found[3] else YEAR
        typed = (int(found[1]), month) if month else None
    if typed:
        for tried in (year, YEAR):
            day = _make(tried, typed[1], typed[0])
            if _fits(day):
                return day, "year" if tried != year else ""
    return None, "unplaced"


# ---- spellings -----------------------------------------------------------------------------------------

def spellings(values: Iterable[str], fixes: Optional[dict] = None) -> Dict[str, str]:
    """For each way a place is written (compared as key()), the one spelling to show: the commonest one that is
    not all capitals or all small letters, else Capitalised Words. fixes maps a plain typo to its right
    spelling, by key, and is applied first."""
    groups: Dict[str, Counter] = {}
    for value in values:
        text = clean_text(value)
        if not text:
            continue
        text = fixes(text) if callable(fixes) else (fixes or {}).get(key(text), text)
        groups.setdefault(key(text), Counter())[text] += 1
    out = {}
    for k, counter in groups.items():
        mixed = [(n, t) for t, n in counter.items() if t != t.upper() and t != t.lower()]
        out[k] = max(mixed)[1] if mixed else max(counter, key=lambda t: counter[t]).title()
    return out


def gender_of(value) -> str:
    """"Male" or "Female" from M, F, male, female and the typo "Make"; anything else is ""."""
    text = re.sub(r"[^a-z]", "", str(value or "").lower())
    return "Male" if text in ("m", "male", "make", "boy") else "Female" if text in ("f", "female", "girl") else ""


def answer_of(value) -> str:
    """One answer cell as letters: "A", "BD" for two bubbles ("A, B" and "A/D" too); "" for BLANK, NA and empty.
    Anything else odd (a digit in it) is kept as the sheet wrote it, in capitals."""
    text = " ".join(str(value or "").upper().split())
    return "" if text in NO_ANSWER else re.sub(r"[\s,/&+;]+", "", text)[:8]


# ---- the workbook --------------------------------------------------------------------------------------

def _columns(tab: Tab) -> dict:
    c = tab.col
    return {
        "source": c("datasource"), "state": c("state"), "district": c("district"), "block": c("block"),
        "fellow": c("fellowname", "fellow"), "school": c("schoolname", "school"), "student": c("studentname", "student"),
        "gender": c("gender"), "grade": c("grade"), "hands_on": c("handonactivityscore", "handsonactivityscore"),
        "saved": c("assessmentscore"), "manual": c("assessmentscoremanual"), "scan": c("sourcefile"),
        "skills": {skill: c(loose(skill)) for skill in SKILLS},
        "questions": sorted((int(h[1:]), i) for i, h in enumerate(tab.names) if re.fullmatch(r"q\d{1,3}", h)),
        "clusters": [i for i, h in enumerate(tab.names) if h.startswith("cluster")],
        "dates": [i for i, h in enumerate(tab.names) if h.startswith("dateofassessment")],
    }


def _first(row: tuple, indexes: List[int]):
    """The first cell of these columns that holds something (the sheet has two columns for the day and two for
    the cluster, each filled for different students)."""
    for i in indexes:
        value = Tab.at(row, i)
        if value not in (None, ""):
            return value
    return None


def _person(row: tuple, cols: dict) -> dict:
    """What one row of a tab says about its student, as the sheet wrote it. A short row gives None for what it lacks."""
    def cell(name):
        return Tab.at(row, cols[name])

    return {
        "source": clean_text(cell("source"), 100), "state": clean_text(cell("state")), "district": clean_text(cell("district")),
        "block": clean_text(cell("block")), "fellow": clean_text(cell("fellow")), "school": clean_text(cell("school"), 300),
        "student": " ".join(str(cell("student") or "").split()).title()[:200],
        "gender": cell("gender"), "grade": cell("grade"), "hands_on": cell("hands_on"),
        "saved": num(cell("saved")), "manual": num(cell("manual")),
        "skills": {skill: share(Tab.at(row, i)) for skill, i in cols["skills"].items() if share(Tab.at(row, i)) is not None},
        "scan": clean_text(cell("scan"), 300), "cluster": clean_text(_first(row, cols["clusters"]), 200),
        "date": _first(row, cols["dates"]),
        "answers": [answer_of(Tab.at(row, i)) for _, i in cols["questions"]] if cols["questions"] else None,
    }


def _identity(person: dict) -> Tuple[str, str, str]:
    return school_key(person["student"]), school_key(person["school"]), clean_grade(person["grade"])


def _usable(person: dict) -> bool:
    return bool(person["student"] or person["school"] or person["saved"] is not None or person["manual"] is not None)


def _pick_tabs(tabs: List[Tab]) -> Tuple[Tab, Optional[Tab]]:
    """The list of students and the tab with their answers. The list is the tab that has the manual score
    ("Combined_data_upto_2Nov"); the answers are in the tab called Combined, or else the one whose students
    are most on the list. A sheet with only the answers tab is its own list."""
    has = lambda t, *names: all(t.col(n) >= 0 for n in names)                  # noqa: E731
    lists = [t for t in tabs if has(t, "studentname", "schoolname", "assessmentscoremanual")]
    answers = [t for t in tabs if has(t, "studentname") and len(_columns(t)["questions"]) >= 10]
    if not lists and not answers:
        raise OldSheetError("no tab with the students was found. The master sheet has a tab with the columns "
                            "Student Name, School Name and Assessment score Manual, and a tab Combined with q1, q2, ... for the answers")
    the_list = max(lists, key=lambda t: len(t.rows)) if lists else None
    if not answers:
        return the_list, None
    named = [t for t in answers if loose(t.title) == "combined"]
    if named:
        the_answers = named[0]
    elif the_list is not None:
        known = {_identity(_person(r, _columns(the_list))) for r in the_list.rows}
        the_answers = max(answers, key=lambda t: sum(1 for r in t.rows if _identity(_person(r, _columns(t))) in known))
    else:
        the_answers = max(answers, key=lambda t: len(t.rows))
    return (the_list or the_answers), the_answers


def read_master(stream) -> dict:
    """What the master sheet says: {"rows": [the fields of each IgniteOldRow, in the sheet's order], "summary": {...}}.
    Raises OldSheetError when the file has no tab of students."""
    from openpyxl import load_workbook

    wb = load_workbook(stream, data_only=True, read_only=True)
    try:
        tabs = [Tab(ws.title, list(ws.iter_rows(values_only=True))) for ws in wb.worksheets]
    finally:
        wb.close()
    the_list, answers = _pick_tabs(tabs)
    list_cols = _columns(the_list)
    people = [p for p in (_person(r, list_cols) for r in the_list.rows) if _usable(p)]
    joined = answers is not None and answers is not the_list
    from_answers = 0
    if joined:
        answer_cols = _columns(answers)
        waiting = [p for p in (_person(r, answer_cols) for r in answers.rows) if _usable(p)]
        by_identity: Dict[tuple, deque] = {}
        by_place: Dict[tuple, List[dict]] = {}
        for p in waiting:
            by_identity.setdefault(_identity(p), deque()).append(p)
            by_place.setdefault(_identity(p)[:2], []).append(p)
        taken = set()

        def attach(person: dict, other: dict) -> None:
            taken.add(id(other))
            for field in ("answers", "scan", "cluster", "date"):
                person[field] = other[field]

        left = []
        for person in people:                                  # the same name, school and grade
            queue = by_identity.get(_identity(person))
            if queue:
                attach(person, queue.popleft())
            else:
                left.append(person)
        for person in left:                                    # a grade one tab lacks: the same name and school
            grade = clean_grade(person["grade"])
            other = next((o for o in by_place.get(_identity(person)[:2], [])
                          if id(o) not in taken and (not grade or not clean_grade(o["grade"]) or clean_grade(o["grade"]) == grade)), None)
            if other is not None:
                attach(person, other)
        extra = [p for p in waiting if id(p) not in taken]
        for p in extra:
            p["source"] = p["source"] or answers.title
        from_answers = len(extra)
        people += extra

    states = spellings((p["state"] for p in people), STATE_NAMES)
    districts = spellings(p["district"] for p in people)
    blocks = spellings((p["block"] for p in people), lambda text: block_name(text))
    swap_first = prefers_swapped(p["date"] for p in people)
    summary = {"students": len(people), "sources": dict(Counter(p["source"] or "(none)" for p in people)),
               "with_answers": 0, "with_skills": 0, "from_answers_tab": from_answers, "swapped_sheet": swap_first,
               "dates": {"given": 0, "placed": 0, "swapped": 0, "year_fixed": 0, "unplaced": 0, "none": 0},
               "scores": {"differ": 0, "only_manual": 0, "only_saved": 0, "none": 0},
               "no_grade": 0, "no_gender": 0, "no_school": 0,
               "tabs": {"list": the_list.title, "answers": answers.title if joined else ""}}
    rows = []
    for position, p in enumerate(people):
        said: Dict[str, str] = {}
        day, how = read_day(p["date"], swap_first)
        d = summary["dates"]
        if p["date"] in (None, ""):
            d["none"] += 1
        else:
            d["given"] += 1
            if day is None:
                d["unplaced"] += 1
            else:
                d["placed"] += 1
                d["swapped"] += "swapped" in how
                d["year_fixed"] += "year" in how
            if how:
                cell = _cell_date(p["date"])
                said["date"] = (cell.isoformat() if cell else str(p["date"]).strip())[:40]
        gender = gender_of(p["gender"])
        if str(p["gender"] or "").strip().lower() not in ("", "m", "f", "male", "female"):
            said["gender"] = clean_text(p["gender"], 40)
        hands_on = num(p["hands_on"])
        if hands_on is None and clean_text(p["hands_on"]):
            said["hands_on"] = clean_text(p["hands_on"], 40)
        state = states.get(key(STATE_NAMES.get(key(p["state"]), p["state"])), p["state"])
        if p["state"] and key(state) != key(p["state"]):
            said["state"] = p["state"]
        block = blocks.get(key(block_name(p["block"])), p["block"])
        if p["block"] and key(block) != key(p["block"]):
            said["block"] = p["block"]
        saved, manual = p["saved"], p["manual"]
        score = manual if manual is not None else saved
        s = summary["scores"]
        if saved is not None and manual is not None:
            s["differ"] += abs(saved - manual) > 1e-9
        elif manual is not None:
            s["only_manual"] += 1
        elif saved is not None:
            s["only_saved"] += 1
        else:
            s["none"] += 1
        grade = clean_grade(p["grade"])
        summary["no_grade"] += not grade
        summary["no_gender"] += not gender
        summary["no_school"] += not p["school"]
        summary["with_answers"] += any(p["answers"] or [])
        summary["with_skills"] += bool(p["skills"])
        rows.append({
            "position": position, "source": p["source"], "state": state,
            "district": districts.get(key(p["district"]), p["district"]), "block": block, "cluster": p["cluster"],
            "fellow": p["fellow"], "school": p["school"], "student": p["student"], "gender": gender, "grade": grade,
            "assessed_on": day, "hands_on": hands_on, "score": score, "saved_score": saved,
            "answers_json": json.dumps(p["answers"]) if p["answers"] is not None else None,
            "skills_json": json.dumps(p["skills"]) if p["skills"] else None,
            "scan": p["scan"], "said_json": json.dumps(said) if said else None,
        })
    return {"rows": rows, "summary": summary}


# ---- the database --------------------------------------------------------------------------------------

def replace_old_rows(session, parsed: dict, file_name: str, by: str) -> dict:
    """Takes the place of any earlier import: its rows and its record go, these come. Does not commit."""
    session.query(IgniteOldRow).delete()
    session.query(IgniteOldImport).delete()
    session.add_all(IgniteOldRow(**fields) for fields in parsed["rows"])
    session.add(IgniteOldImport(imported_by=by, file_name=clean_text(file_name, 255), summary_json=json.dumps(parsed["summary"])))
    session.flush()
    return old_summary(session)


def remove_old_rows(session) -> None:
    session.query(IgniteOldRow).delete()
    session.query(IgniteOldImport).delete()


def old_summary(session) -> Optional[dict]:
    """What was loaded and what the import found, for the Data page; None when nothing is loaded."""
    record = session.query(IgniteOldImport).order_by(IgniteOldImport.imported_at.desc()).first()
    if record is None:
        return None
    return {"file": record.file_name, "at": iso(record.imported_at), "by": record.imported_by,
            **json.loads(record.summary_json or "{}")}


def build_old_rows(session, names: Dict[str, str]) -> List[dict]:
    """The old rows as rows of the Data page (the shape ignite_submitted.build_rows makes), in the sheet's order and
    before every row from a scan. names maps an email to a person's name: a fellow the sheet names the way an
    account is named gets that account's email, so one fellow is one choice in the filter."""
    stored = session.query(IgniteOldRow).order_by(IgniteOldRow.position).all()
    if not stored:
        return []
    most_hands_on = hands_on_max(session) or DEFAULT_HANDS_ON_MAX
    people: Dict[str, set] = {}
    for email, name in names.items():
        if key(name):
            people.setdefault(key(name), set()).add(email)
    rows = []
    for r in stored:
        emails = people.get(key(r.fellow), set())
        email = next(iter(emails)) if len(emails) == 1 else ""
        percent = r.score / OLD_TEST_MARKS if r.score is not None else None
        combined = ((r.score + r.hands_on) / (OLD_TEST_MARKS + most_hands_on)
                    if percent is not None and r.hands_on is not None else percent)
        answers = r.answers
        rows.append({
            "sheet_id": r.id, "batch_id": "", "session": r.source, "test": "",
            "state": r.state, "district": r.district, "block": r.block, "cluster": r.cluster,
            "assessed_on": r.assessed_on.isoformat() if r.assessed_on else None,
            "fellow": names.get(email) or r.fellow, "fellow_email": email,
            "school": r.school, "student": r.student, "gender": r.gender, "grade": r.grade, "division": "",
            "hands_on": r.hands_on, "hands_on_max": most_hands_on if r.hands_on is not None else None,
            "score": r.score, "max_score": OLD_TEST_MARKS, "percent": percent, "combined": combined,
            "answers": answers, "marks": [], "skills": r.skills, "scan": r.scan,
            "left_out": False, "by_hand": False, "checked": False, "changed": [], "was": {},
            "missing": [what for what, value in (("gender", r.gender), ("school", r.school), ("grade", r.grade)) if not value],
            "duplicate": 0, "old": True, "source": r.source, "saved_score": r.saved_score, "said": r.said,
            "_order": ("0", f"{r.position:08d}"),
            "_dup": (school_key(r.student), school_key(r.school)) if r.student else None,
        })
    return rows
