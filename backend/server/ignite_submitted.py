"""IGNITE: every submitted batch as one table of students, in the order of the team's master sheet.

The admin page "Data" and its exports read these rows. A student's name and answers live in the sheet's
JSON, so the rows are built here in Python from every submitted batch, then filtered, counted and paged:
the volume is a few thousand students. The routes are in ignite_submitted_api.py. Nothing here changes
anything."""
from __future__ import annotations

import re
from datetime import date
from typing import Dict, List, Optional

from omr import is_right, question_marks

from .ignite import clean_grade, school_key, skill_scores, student_division, student_grade, student_school
from .ignite_feed import key, most_marks, percent_of, place_key

# The master sheet's columns up to the assessment score, in its words (the tab "Combined").
MASTER_HEADER = ["Sr No", "State", "District", "Block", "Cluster (if get)", "Date of assessment (if available)",
                 "Fellow Name", "School Name", "Student Name", "Gender", "Grade", "Division", "Hand-on Activity Score",
                 "Assessment Score"]
# After the questions: the master's Total Score (the sum of the marks) and Percentage (that, over the
# most marks, with no activity score in it), then the skills, then what the app adds.
AFTER_QUESTIONS = ["Total Score", "Percentage"]
# The six skills of the master, in the order of its columns.
SKILLS = ["Logical & Computational Thinking", "Programming & Debugging", "Scientific Reasoning & Application",
          "Mechanical & Spatial Reasoning", "Data & Experimental Reasoning", "Engineering Design & Innovation"]
EXTRA_HEADER = ["Percentage with activity", "Changed after the scan", "Possible duplicate", "Session", "Scan file",
                "Where from", "Saved score in the old sheet"]

# What a person types after the scan, not something the scan read: filling an empty box is not a
# correction, replacing a value is.
_TYPED = {"Hands-on score", "School", "Grade", "Division"}
_NOT_VALUES = {"Checked", "Typed in by hand", "First reading put back", "Left out", "Not the same student"}
FLAGS = ("changed", "duplicate", "missing", "hand", "left_out")
FIELD_OF = {"Name": "student", "gender": "gender", "Hands-on score": "hands_on", "School": "school", "Grade": "grade",
            "Division": "division"}


def scan_label(sheet) -> str:
    """"class7.pdf, page 3", or the photo's name (as the app shows it)."""
    if sheet.source_name.lower().endswith(".pdf") or sheet.page_no > 1:
        return f"{sheet.source_name}, page {sheet.page_no}"
    return sheet.source_name


def _corrections(sheet):
    """What was corrected after the scan, as (the fields in the order first changed, what each was
    first). A box a person filled in for the first time (an activity score, a school, a grade) is not
    a correction."""
    was: Dict[str, object] = {}
    changed: List[str] = []
    for entry in sheet.changes:
        for c in entry.get("changes", []):
            what = c.get("what") or ""
            if what in _NOT_VALUES:
                continue
            before = c.get("from")
            if what in _TYPED and before in (None, ""):
                continue
            if what not in was:
                was[what] = before
                changed.append(what)
    return changed, was


def build_rows(batches, names: Dict[str, str], old_rows=()) -> List[dict]:
    """One row for each student (each sheet that was read) of the batches, in the order of the master:
    by day, district, block and batch. A sheet left out is there too, marked, so a filter can show it.
    old_rows are the students of the old master sheet (ignite_old.build_old_rows): they come first, in the
    sheet's own order, and are checked for duplicates together with the rest.
    Keys that start with an underscore are for filtering and are not sent to the page."""
    rows: List[dict] = []
    for b in batches:
        test = b.test
        most = most_marks(test)
        answer_key = test.answer_key
        labels = sorted(answer_key, key=lambda q: int(q[1:]))
        skill_map = test.skills_counted
        choice = test.choice_marks
        state = b.state.name if b.state else ""
        for s in b.sheets:
            if s.status != "ok":
                continue   # nothing was read, so there is nothing to show
            email = s.created_by or b.created_by or ""
            who = names.get(email) or email.split("@")[0]
            fields, answers = s.fields, s.answers
            changed, was = _corrections(s)
            name = " ".join((fields.get("Name") or "").split()).title()
            school, grade = student_school(s, b), student_grade(s, b)
            gender = (fields.get("gender") or "").strip().title()
            if gender not in ("Male", "Female"):
                gender = ""
            percent = s.score / most if most and s.score is not None else None
            skills = {r["skill"]: r["correct"] / r["total"] for r in skill_scores(answers, answer_key, skill_map)
                      if r["total"]}
            rows.append({
                "sheet_id": s.id, "batch_id": b.id, "session": b.name, "test": test.name,
                "state": state, "district": b.district or "", "block": b.block or "", "cluster": b.cluster or "",
                "assessed_on": b.assessed_on.isoformat() if b.assessed_on else None,
                "fellow": who, "fellow_email": email,
                "school": school, "student": name, "gender": gender, "grade": grade,
                "division": student_division(s, b),
                "hands_on": s.hands_on_score, "hands_on_max": test.hands_on_max,
                "score": s.score, "max_score": most, "percent": percent,
                "combined": percent_of(s, test) if s.score is not None else None,
                "answers": [(answers.get(q) or "").strip() for q in labels],
                # 1 right, 0 wrong; a question with marks for each choice gives the marks it earned.
                "marks": [question_marks(answers.get(q) or "", answer_key[q], choice[q]) if q in choice
                          else 1 if is_right(answers.get(q) or "", answer_key[q]) else 0 for q in labels],
                "skills": skills,
                "scan": scan_label(s),
                "left_out": bool(s.left_out), "by_hand": bool(s.entered_by_hand), "checked": bool(s.confirmed_by),
                "changed": changed, "was": {FIELD_OF.get(w, w): v for w, v in was.items()},
                # A gender is optional on a paper since the call on 1 December: only the school and grade are needed.
                "missing": [what for what, value in (("school", school), ("grade", grade)) if not value],
                "approved": bool(b.approved_at), "duplicate": 0, "old": False, "source": "", "saved_score": None, "said": {},
                "_order": ("1", b.assessed_on.isoformat() if b.assessed_on else "9999", key(b.district), key(b.block),
                           b.created_at.isoformat() if b.created_at else "", b.id, s.source_name, s.page_no,
                           s.created_at.isoformat() if s.created_at else "", s.id),
                # two photos with one file name keep upload order: SQL Server returns rows in no set order
                "_dup": (school_key(name), school_key(school)) if name else None,
            })
    rows.extend(old_rows)
    rows.sort(key=lambda r: r["_order"])
    mark_duplicates(rows)
    return rows


def mark_duplicates(rows: List[dict]) -> None:
    """Gives each student who may be on the list twice (the same name and school, in any session, and the
    same grade: a grade nobody filled in could be any) the number of other rows like theirs, as "duplicate".
    Sheets left out do not count."""
    groups: Dict[tuple, List[dict]] = {}
    for r in rows:
        r["duplicate"] = 0
        if r["_dup"] and not r["left_out"]:
            groups.setdefault(r["_dup"], []).append(r)
    for group in groups.values():
        for r in group:
            r["duplicate"] = sum(1 for other in group if other is not r
                                 and (not r["grade"] or not other["grade"] or r["grade"] == other["grade"])
                                 and (not r.get("division") or not other.get("division")
                                      or r["division"] == other["division"]))


def _day(value: Optional[str]) -> Optional[str]:
    try:
        return date.fromisoformat(str(value)[:10]).isoformat() if value else None
    except ValueError:
        return None


def filter_rows(rows: List[dict], args) -> List[dict]:
    """The rows that match what is asked for. args is the query string. A sheet that was left out is
    shown only when flag=left_out is asked for. flag may list several, comma between: a row must have
    every one. source=app or source=old keeps only the rows from the app's batches or from the old master
    sheet. fellow is an email, or for a fellow only the old sheet names, the name."""
    flags = {f for f in (args.get("flag") or "").split(",") if f in FLAGS}
    session = (args.get("session") or "").strip()
    district, block = key(args.get("district")), place_key(args.get("block")) if args.get("block") else ""
    fellow = key(args.get("fellow"))
    source = args.get("source") if args.get("source") in ("app", "old") else ""
    # status=waiting: submitted sessions the admin has not approved yet; status=approved: approved ones.
    status = args.get("status") if args.get("status") in ("waiting", "approved") else ""
    grade = clean_grade(args.get("grade")) if args.get("grade") else ""
    school = school_key(args.get("school")) if args.get("school") else ""
    since, until = _day(args.get("from")), _day(args.get("to"))
    q = " ".join((args.get("q") or "").split()).lower()
    out = []
    for r in rows:
        if r["left_out"] != ("left_out" in flags):
            continue
        if session and r["batch_id"] != session:
            continue
        if district and key(r["district"]) != district:
            continue
        if block and place_key(r["block"]) != block:
            continue
        if fellow and fellow not in (r["fellow_email"].lower(), key(r["fellow"])):
            continue
        if source and r["old"] != (source == "old"):
            continue
        if status and (r["old"] or bool(r.get("approved")) != (status == "approved")):
            continue
        if grade and r["grade"] != grade:
            continue
        if school and school_key(r["school"]) != school:
            continue
        if since and (not r["assessed_on"] or r["assessed_on"] < since):
            continue
        if until and (not r["assessed_on"] or r["assessed_on"] > until):
            continue
        if q and q not in " ".join((r["student"], r["school"], r["session"])).lower():
            continue
        if "changed" in flags and not r["changed"]:
            continue
        if "duplicate" in flags and not r["duplicate"]:
            continue
        if "missing" in flags and not r["missing"]:
            continue
        if "hand" in flags and not r["by_hand"]:
            continue
        out.append(r)
    return out


def public(row: dict, number: int) -> dict:
    """A row for the page: without the keys for filtering, and with its place in the list."""
    return {"n": number, **{k: v for k, v in row.items() if not k.startswith("_")}}


def _mean(values) -> Optional[float]:
    values = [v for v in values if v is not None]
    return sum(values) / len(values) if values else None


def sessions_of(rows: List[dict], batches) -> List[dict]:
    """One row for each submitted batch that has a student in rows, with its numbers worked out from
    those students and the figures the fellow typed for the whole session."""
    by_batch: Dict[str, List[dict]] = {}
    for r in rows:
        by_batch.setdefault(r["batch_id"], []).append(r)
    out = []
    for b in batches:
        mine = by_batch.get(b.id)
        if not mine:
            continue
        first = mine[0]
        out.append({
            "id": b.id, "name": b.name, "test": first["test"], "state": first["state"], "district": first["district"],
            "block": first["block"], "cluster": first["cluster"], "schools": b.schools, "grade": b.grade or "",
            "division": b.division or "",
            "assessed_on": first["assessed_on"], "fellow": first["fellow"], "fellow_email": first["fellow_email"],
            "submitted_at": b.submitted_at.isoformat() if b.submitted_at else None, "submitted_by": b.submitted_by or "",
            # The girls who completed the assessment: counted from the papers while each has a gender (a
            # gender corrected after Submit counts), else as the teacher typed it.
            "papers": len(mine), "students_reached": b.students_reached,
            "girls_reached": (sum(1 for r in mine if r["gender"] == "Female") if all(r["gender"] for r in mine)
                              else b.girls_reached),
            "girls_on_papers": sum(1 for r in mine if r["gender"] == "Female"),
            "boys_on_papers": sum(1 for r in mine if r["gender"] == "Male"),
            "hands_on_count": sum(1 for r in mine if r["hands_on"] is not None),
            "average_percent": _mean(r["percent"] for r in mine), "average_combined": _mean(r["combined"] for r in mine),
            "changed": sum(1 for r in mine if r["changed"]), "duplicates": sum(1 for r in mine if r["duplicate"]),
            "missing": sum(1 for r in mine if r["missing"]), "by_hand": sum(1 for r in mine if r["by_hand"]),
            "dashboard_left_out": bool(b.dashboard_left_out),
            "approved_at": b.approved_at.isoformat() if b.approved_at else None, "approved_by": b.approved_by or "",
        })
    # The latest submission first: what an admin wants to know is what is new.
    out.sort(key=lambda s: s["submitted_at"] or "", reverse=True)
    return out


def totals_of(rows: List[dict], sessions: List[dict]) -> dict:
    """The strip of numbers over the page: what the filtered sessions and students add up to. Girls %
    (the call on 1 December): the girls who completed the assessment over the papers, for the sessions
    where the girls are known."""
    both = [s for s in sessions if s["papers"] and s["girls_reached"] is not None]
    came = sum(s["papers"] for s in both)
    girls = sum(s["girls_reached"] for s in both)
    return {"sessions": len(sessions), "students": len(rows),
            "came": sum(s["students_reached"] or 0 for s in sessions),
            "girls_percent": girls / came if came else None,
            "girls_on_papers": sum(1 for r in rows if r["gender"] == "Female"),
            "boys_on_papers": sum(1 for r in rows if r["gender"] == "Male"),
            "with_activity": sum(1 for r in rows if r["hands_on"] is not None),
            "average_percent": _mean(r["percent"] for r in rows), "average_combined": _mean(r["combined"] for r in rows),
            "changed": sum(1 for r in rows if r["changed"]), "duplicates": sum(1 for r in rows if r["duplicate"]),
            "missing": sum(1 for r in rows if r["missing"]),
            "from_app": sum(1 for r in rows if not r["old"]), "from_old": sum(1 for r in rows if r["old"]),
            "waiting": sum(1 for s in sessions if not s["approved_at"]),
            "approved": sum(1 for s in sessions if s["approved_at"])}


def reach_of(rows: List[dict], sessions: List[dict], typed) -> List[dict]:
    """One row for each block of the data: the students reached an admin typed for it (typed: the
    IgniteReach rows), the students who came as the fellows typed them on their sessions, and the students
    assessed, counted from the papers (the old master sheet's and every submitted session's, left out ones
    not counted). A block typed for that has no papers yet is there too."""
    blocks: Dict[str, dict] = {}

    def block(district, name):
        k = f"{key(district)}|{place_key(name)}"
        return blocks.setdefault(k, {"place": k, "district": district or "", "block": name or "",
                                     "students_reached": None, "came": None, "assessed": 0})
    for r in rows:
        if not r["left_out"]:
            block(r["district"], r["block"])["assessed"] += 1
    for x in sessions:
        if x["students_reached"] is not None:
            b = block(x["district"], x["block"])
            b["came"] = (b["came"] or 0) + x["students_reached"]
    for t in typed:
        b = blocks.get(t.place) or block(t.district, t.block)
        b["students_reached"] = t.students_reached
    return sorted(blocks.values(), key=lambda b: (b["district"].lower(), b["block"].lower()))


def _grade_order(grade: str):
    return (0, int(grade), "") if grade.isdigit() else (1, 0, grade.lower())


def options_of(rows: List[dict]) -> dict:
    """What each filter box can offer: every value in the data, each place and school spelt once (the
    first spelling), the way the filters compare them."""
    districts, blocks, schools, fellows, grades = {}, {}, {}, {}, set()
    days = [r["assessed_on"] for r in rows if r["assessed_on"]]
    for r in rows:
        if r["district"]:
            districts.setdefault(key(r["district"]), r["district"])
        if r["block"]:
            blocks.setdefault((key(r["district"]), place_key(r["block"])), {"district": r["district"], "block": r["block"]})
        if r["school"]:
            schools.setdefault(school_key(r["school"]), r["school"])
        if r["fellow_email"] or r["fellow"]:
            # An account is chosen by its email; a fellow only the old sheet names, by the name.
            # With the students each one assessed (papers left out not counted), so the admin sees who did how many.
            f = fellows.setdefault(r["fellow_email"].lower() or key(r["fellow"]),
                                   {"email": r["fellow_email"] or r["fellow"], "name": r["fellow"], "students": 0})
            if not r["left_out"]:
                f["students"] += 1
        if r["grade"]:
            grades.add(r["grade"])
    return {"districts": sorted(districts.values(), key=str.lower),
            "blocks": sorted(blocks.values(), key=lambda b: (b["district"].lower(), b["block"].lower())),
            "schools": sorted(schools.values(), key=str.lower),
            "fellows": sorted(fellows.values(), key=lambda f: f["name"].lower()),
            "grades": sorted(grades, key=_grade_order),
            "days": {"first": min(days), "last": max(days)} if days else None}


# ---- the export: the master's columns, then what the app adds ----------------------------------------

def _plain_text(value) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def export_table(rows: List[dict]):
    """The header and the rows, as values, in the master's order. Dates are dates and percentages are
    fractions (the sheet shows them as percent), so a workbook opens as the master does. The skills of the
    master come first, in its order; any other skill an answer key names follows. A student from the old
    master sheet has the score the page shows (the manual one) in "Assessment Score"; the sheet's own
    saved score, which can differ, is in its own last column."""
    questions = max((len(r["answers"]) for r in rows), default=0)
    skills = [s for s in SKILLS if any(s in r["skills"] for r in rows)]
    skills += sorted({s for r in rows for s in r["skills"]} - set(skills), key=str.lower)
    header = MASTER_HEADER + [f"q{i}" for i in range(1, questions + 1)] + AFTER_QUESTIONS + skills + EXTRA_HEADER
    table = []
    for n, r in enumerate(rows, start=1):
        answers = r["answers"] + [""] * (questions - len(r["answers"]))
        changed = ", ".join(r["changed"])
        table.append([
            n, r["state"], r["district"], r["block"], r["cluster"],
            date.fromisoformat(r["assessed_on"]) if r["assessed_on"] else "",
            r["fellow"], r["school"], r["student"], r["gender"], r["grade"], r.get("division", ""),
            "" if r["hands_on"] is None else r["hands_on"],
            "" if r["score"] is None else r["score"],
            *answers,
            "" if r["score"] is None else r["score"],
            "" if r["percent"] is None else r["percent"],
            *[r["skills"].get(s, "") for s in skills],
            "" if r["combined"] is None else r["combined"],
            changed, "yes" if r["duplicate"] else "", _plain_text(r["session"]), r["scan"],
            "Old sheet" if r["old"] else "App", "" if r["saved_score"] is None else r["saved_score"],
        ])
    return header, table, {"percent_columns": ["Percentage", *skills, "Percentage with activity"]}
