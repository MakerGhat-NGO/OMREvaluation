"""IGNITE: what the dashboard needs that a plain batch of sheets does not have. A batch says where
and when the test was taken, a reading can be corrected (the first reading is kept), a checked
batch is submitted to the admin, and an answer key says which skill each question tests.

This module holds the parts with no routes in them; the routes are in ignite_api.py. IGNITE is always
on: there is no setting to switch it off."""
from __future__ import annotations

import json
import re
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional
from urllib.parse import urlsplit

from flask import abort, current_app, has_app_context, request

from omr import is_right

INDIA = timezone(timedelta(hours=5, minutes=30))
# The school details of a batch and the most letters each may have. The schools are a list.
DETAILS = {"district": 200, "block": 200, "grade": 50, "division": 50}
MOST_SCHOOLS = 200                  # schools on one batch


def school_key(name) -> str:
    """A school's name for comparing: "Z.P.P.S. Sunderpur" and "zpps sunderpur" are one school.
    Letters (with their vowel signs) of any script are kept, so Marathi names compare too."""
    return "".join(ch for ch in str(name or "").lower() if ch.isalnum() or unicodedata.category(ch).startswith("M"))


def clean_schools(names, limit: int = MOST_SCHOOLS) -> List[str]:
    """Typed school names, tidied, each school once (the first spelling is kept)."""
    if isinstance(names, str):
        names = [names]
    if not isinstance(names, (list, tuple)):
        abort(400, "schools must be a list of school names")
    out, seen = [], set()
    for name in names:
        name = clean_text(name, 200)
        k = school_key(name)
        if k and k not in seen:
            seen.add(k)
            out.append(name)
    if len(out) > limit:
        abort(400, f"a batch can have at most {limit} schools")
    return out


def school_from_file(name) -> str:
    """The school in the name of a scan the team named "Name_Grade_School_Block.pdf"; else ""."""
    parts = [" ".join(p.split()) for p in re.sub(r"\.[A-Za-z0-9]+$", "", str(name or "")).split("_")]
    return parts[2] if len(parts) == 4 and all(parts) else ""


def default_school(sheet, batch) -> str:
    """The school of a paper when none was typed for the student: the batch's school when it has one.
    With many, the school in the scan's name when it is one of the batch's; else "" (a list of schools
    is never put on one student)."""
    names = batch.schools
    if len(names) == 1:
        return names[0]
    found = school_key(school_from_file(sheet.source_name))
    return next((name for name in names if found and school_key(name) == found), "")


def school_of(sheet, batch) -> str:
    """The school of one paper: the one typed for this student when there is one, else the default."""
    return getattr(sheet, "school", None) or default_school(sheet, batch)


def student_school(sheet, batch) -> str:
    """The school of one student, as the master sheet's "School Name" has it."""
    return school_of(sheet, batch) if batch is not None else (getattr(sheet, "school", None) or "")


def student_grade(sheet, batch) -> str:
    """The grade of one student: the one typed for them, else the session's, else the answer key's."""
    if getattr(sheet, "grade", None):
        return sheet.grade
    if batch is None:
        return ""
    test = getattr(batch, "test", None)
    return batch.grade or (getattr(test, "grade", None) if test is not None else None) or ""


def student_division(sheet, batch) -> str:
    """The division of one student: the one typed for them, else the session's. "" when none."""
    if getattr(sheet, "division", None):
        return sheet.division
    return (getattr(batch, "division", None) or "") if batch is not None else ""


def dup_key(sheet, batch) -> str:
    """What two papers of one session must share to be the same student twice: the name (capitals, spaces
    and dots do not count), the grade and the division (two divisions are two students). The school is
    the session's. "" when the paper has no name. With no division the key is as it was before divisions,
    so a "they are different students" said then still holds."""
    name = school_key((sheet.fields.get("Name") or ""))
    if not name:
        return ""
    division = student_division(sheet, batch)
    return f"{name}|{student_grade(sheet, batch)}" + (f"|{division}" if division else "")


def duplicates_in(batch) -> Dict[str, List[str]]:
    """The papers of a session that may be one student twice, each with the others like it: read, not
    left out, the same dup_key. A group the fellow said is of different students (every paper of it has
    dup_ok equal to its key) is not one. The fellow keeps one paper and leaves the others out."""
    groups: Dict[str, list] = {}
    for s in batch.sheets:
        if s.status == "ok" and not s.left_out and (k := dup_key(s, batch)):
            groups.setdefault(k, []).append(s)
    out: Dict[str, List[str]] = {}
    for k, group in groups.items():
        if len(group) > 1 and not all(s.dup_ok == k for s in group):
            for s in group:
                out[s.id] = [o.id for o in group if o is not s]
    return out


_GRADE = re.compile(r"^(?:grade|class|std\.?|standard|g)?\s*(\d{1,2})\s*(?:st|nd|rd|th)?(?:\.0+)?$", re.I)


def clean_grade(value) -> str:
    """A grade as the team's sheet should have it: "7" for "7", "7th", "7.0", "Class 7" and "G7"
    (the master has them all, and the grade of 493 rows empty). Anything else is kept as typed."""
    text = clean_text(value, DETAILS["grade"])
    found = _GRADE.match(text)
    return found.group(1) if found else text


_DIVISION = re.compile(r"^(?:div(?:ision)?|sec(?:tion)?)\s*[.:-]?\s*", re.I)


def clean_division(value) -> str:
    """A division as one spelling: "a", "Div A", "Division-A" and "Section A" are all "A"."""
    text = _DIVISION.sub("", clean_text(value, DETAILS["division"])).strip()
    return text.upper() if len(text) <= 3 else text


def set_schools(batch, names: List[str]) -> None:
    batch.schools_json = json.dumps(names) if names else None   # ASCII: the column is not Unicode on SQL Server
    batch.school = ", ".join(names)[:200] or None


def ignite_on() -> bool:
    """Always true since 16 December 2026, when IGNITE went live for everyone."""
    return True


# A batch name that says nothing about a school: "Batch 1", "Testing", "Dummy 2", "Class 7A". The whole
# name must be that; "Test School No. 3" is a school.
_NOT_A_SCHOOL = re.compile(
    r"^(?:(?:new\s+)?batch(?:es)?|test(?:ing)?|trial|demo|dummy|sample|untitled|class|grade|std\.?|standard)"
    r"\b[\s.#_-]*\d{0,4}\s*[a-z]?$", re.I)


def name_as_school(name) -> List[str]:
    """IGNITE: a batch is one school's, so a batch with no school typed uses its own name as its school
    (the fellows named their batches after the school). Nothing is written: a school typed later wins. A name that says no school
    ("Batch 1") gives none, so Submit still asks for one."""
    if not (has_app_context() and ignite_on()):
        return []
    text = clean_text(name)
    return [text] if school_key(text) and not _NOT_A_SCHOOL.match(text) else []


def is_school_of(batch, name) -> bool:
    """Is this the batch for that school? Its name, or its one school, is that school, spelt any way."""
    k = school_key(name)
    return bool(k) and (k == school_key(batch.name) or [school_key(s) for s in batch.schools] == [k])


def same_place(batch, body: dict) -> bool:
    """Is the batch at the place the body names? A district or block left empty on either side does not
    count against it (an older batch has none), but two that differ do: a school of the same name in
    another block is another school."""
    from .ignite_feed import place_key   # late: ignite_feed imports this module
    for field in ("district", "block"):
        have, typed = place_key(getattr(batch, field, None)), place_key(body.get(field))
        if have and typed and have != typed:
            return False
    return True


LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


def _local_origin(url) -> str:
    """"http://localhost:8790/x" becomes "http://localhost:8790"; an address that is not on this
    machine becomes ""."""
    parts = urlsplit(str(url or ""))
    if parts.scheme not in ("http", "https") or parts.hostname not in LOCAL_HOSTS:
        return ""
    return f"{parts.scheme}://{parts.netloc}"


def drive_setup() -> Optional[dict]:
    """What the Check page needs to offer "Get from Google Drive", or None when it is not set up.
    The client id is public (it is in every Google sign-in page); the page does the sign-in and the
    reading, so nothing secret is kept or sent from here. Needs IGNITE on, like the rest."""
    if not ignite_on():
        return None
    cfg = current_app.extensions["settings"]
    client_id = str(getattr(cfg, "GOOGLE_CLIENT_ID", "") or "").strip()
    # The stand-in is for a page that is on this machine too: a setting left on a real server (where the
    # page is at another address) would otherwise show a Drive button that cannot work.
    on_this_machine = (urlsplit("//" + (request.host or "")).hostname or "") in LOCAL_HOSTS
    stand_in = _local_origin(getattr(cfg, "GOOGLE_FAKE_URL", "")) if on_this_machine else ""
    if stand_in:
        # Local trying only: the page loads its Google script and talks to "Drive" on this machine.
        return {"client_id": client_id or "stand-in", "script_url": f"{stand_in}/gsi/client",
                "api_url": f"{stand_in}/drive/v3"}
    return {"client_id": client_id} if client_id else None


def clean_text(value, limit: int = 200) -> str:
    """Typed text with its spaces tidied, cut to the length its column holds."""
    return " ".join(str(value or "").split())[:limit]


def number(value, what: str) -> float:
    """A typed number, or a 400 that names what was meant."""
    try:
        return float(value)
    except (TypeError, ValueError):
        abort(400, f"{what} must be a number")


# What an answer key says for the dashboard. Whoever edits the key, a teacher or an admin, sends these with
# the key itself (POST and PUT /api/tests, one Save on the Answer keys screen) or alone (PUT
# /api/tests/<id>/ignite).
TEST_IGNITE_FIELDS = ("skill_map", "hands_on_max", "hands_on_pass", "roll_optional", "grade")


def apply_test_ignite(t, body: dict) -> None:
    """Puts the dashboard settings found in `body` on the answer key `t`, without saving it.
    skill_map says which skill each question tests ({"q1": "Scientific Reasoning", ...});
    hands_on_max is the most a student can score in the hands-on activity, or null when this
    answer key has no hands-on score; hands_on_pass is the least score that lets a student write
    the test (3 of 5), or null for none; roll_optional says the sheets of this test have no roll
    number, so a blank one is not a reason to check a sheet (the team's Shakti sheets have none).
    A bad value answers 400 before anything is saved. grade is the grade a new session with this key
    takes as its own ("7"; empty for none)."""
    if "grade" in body:
        t.grade = clean_grade(body["grade"]) or None
    if "roll_optional" in body:
        t.roll_optional = bool(body["roll_optional"])
    if "skill_map" in body:
        raw = body["skill_map"] or {}
        if not isinstance(raw, dict):
            abort(400, "skill_map must give a skill for each question")
        clean = {}
        for i in range(1, t.question_count + 1):
            if skill := clean_text(raw.get(f"q{i}"), 80):
                clean[f"q{i}"] = skill
        t.skill_map_json = json.dumps(clean) if clean else None
    if "hands_on_max" in body:
        if body["hands_on_max"] in (None, ""):
            t.hands_on_max = None
        else:
            most = number(body["hands_on_max"], "the hands-on maximum")
            if not 0 < most <= 1000:
                abort(400, "the hands-on maximum must be more than 0 and at most 1000")
            t.hands_on_max = most
    if "hands_on_pass" in body:
        if body["hands_on_pass"] in (None, ""):
            t.hands_on_pass = None
        else:
            least = number(body["hands_on_pass"], "the pass mark")
            if t.hands_on_max is None:
                abort(400, "set the hands-on maximum before the pass mark")
            if not 0 < least <= t.hands_on_max:
                abort(400, f"the pass mark must be more than 0 and at most {t.hands_on_max:g}")
            t.hands_on_pass = least
    if t.hands_on_max is None or (t.hands_on_pass is not None and t.hands_on_pass > t.hands_on_max):
        t.hands_on_pass = None   # no hands-on score, or a new maximum below the old pass mark


def parse_day(value) -> Optional[date]:
    """"2026-11-10" as a date; nothing typed as no date."""
    if value in (None, ""):
        return None
    try:
        day = date.fromisoformat(str(value)[:10])
    except ValueError:
        abort(400, "the date of the assessment must look like 2026-11-10")
    if day > datetime.now(INDIA).date():
        abort(400, "the date of the assessment cannot be after today")
    return day


def set_details(batch, body: dict, only_filled: bool = False) -> None:
    """Writes the school details that body has onto the batch. With only_filled, a detail that body
    leaves empty is left as it is: sheets added later to a batch do not wipe what was typed before."""
    for key, limit in DETAILS.items():
        if key in body:
            value = (clean_grade(body[key]) if key == "grade" else clean_division(body[key]) if key == "division"
                     else clean_text(body[key], limit))
            if value or not only_filled:
                setattr(batch, key, value or None)
    # "schools" is the list; "school" alone (from an older screen) is a list of one. With
    # only_filled, sheets added later from other schools add those schools to the list.
    if "schools" in body or "school" in body:
        names = clean_schools(body["schools"] if "schools" in body else body["school"])
        if only_filled:
            names = clean_schools(batch.schools + names)
        if names or not only_filled:
            set_schools(batch, names)
    if "assessed_on" in body:
        day = parse_day(body["assessed_on"])
        if day or not only_filled:
            batch.assessed_on = day
    if "cluster" in body:
        value = clean_text(body["cluster"], 200)
        if value or not only_filled:
            batch.cluster = value or None


def skill_scores(answers: Dict[str, str], answer_key: Dict[str, str], skill_map: Dict[str, str]) -> List[dict]:
    """How many of each skill's questions were answered right, as [{"skill", "correct", "total"}],
    the skills in the order of their first question. A question with no skill, or with no answer
    in the key, is in none of them."""
    out: Dict[str, dict] = {}
    for q in sorted(answer_key, key=lambda q: int(q[1:])):
        skill = skill_map.get(q)
        if not skill:
            continue
        row = out.setdefault(skill, {"skill": skill, "correct": 0, "total": 0})
        row["total"] += 1
        if is_right(answers.get(q) or "", answer_key[q]):
            row["correct"] += 1
    return list(out.values())


def sheet_dict(sheet, answer_key: Dict[str, str], skill_map: Dict[str, str]) -> dict:
    """A sheet for the page, with its skill scores when the answer key has skills."""
    d = sheet.to_dict()
    if skill_map and sheet.status == "ok":
        d["skills"] = skill_scores(sheet.answers, answer_key, skill_map)
    return d
