"""The IGNITE routes: school details of a batch, correcting a sheet, Submit, and the skills and
hands-on settings of an answer key."""
from __future__ import annotations

import json
from functools import wraps

from flask import abort, g, jsonify, request
from sqlalchemy.orm import selectinload

from omr import load_pages, needs_all, score_answers
from .api import _BATCH_COUNTS, api, db, engine, now, storage
from .auth import require_admin, require_user
from .ignite import (apply_test_ignite, clean_division, clean_grade, clean_text, default_school, dup_key, duplicates_in, ignite_on,
                     name_as_school, number, school_key, set_details, sheet_dict, student_division, student_grade,
                     student_school)
from .ignite_feed import BLOCK_NAMES, key, place_key
from .models import Batch, IgniteBlock, IgniteDistrict, Sheet, State, Test, girls_on_papers, iso

# What may be typed for each detail on a sheet.
FIELD_LIMITS = {"Name": 60, "Roll Number": 20, "Mobile Number": 15}
GENDERS = {"male": "Male", "female": "Female"}   # the two bubbles on the sheet


def ignite_only(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        if not ignite_on():
            abort(404)
        return fn(*a, **kw)
    return wrapper


def _open_for_changes(b: Batch) -> None:
    """A submitted batch is with the admin: only an admin changes it."""
    if b.submitted_at and g.user.role != "admin":
        abort(403, "this batch was submitted. An admin can open it again.")


# ---- an answer key's skills and hands-on score ---------------------------------------

@api.put("/tests/<test_id>/ignite")
@require_user
@ignite_only
def set_test_ignite(test_id):
    """The skills and hands-on settings of an answer key on their own (see apply_test_ignite). Any
    signed-in teacher or admin may send them, as they may edit the key itself. The Answer keys screen
    sends them with the key itself; this route stays for anything that only changes them."""
    t = db().get(Test, test_id) or abort(404)
    apply_test_ignite(t, request.get_json(force=True) or {})
    db().commit()
    return jsonify(t.to_dict())


# ---- the school details of a batch -------------------------------------------------------

@api.patch("/batches/<batch_id>")
@require_user
@ignite_only
def update_batch_details(batch_id):
    b = db().get(Batch, batch_id, options=_BATCH_COUNTS) or abort(404)
    _open_for_changes(b)
    body = request.get_json(force=True) or {}
    set_details(b, body)
    if "students_reached" in body:
        # The teacher types how many students came, from the attendance (with an activity score on the
        # key: everyone does the hands-on challenge, and only those who pass it write the test, answers 1
        # and 10). Asked for every session since the call on 1 December, with the girls among them.
        if body["students_reached"] in (None, ""):
            b.students_reached = None
        else:
            reached = number(body["students_reached"], "students reached")
            if reached < 0 or reached != int(reached) or reached > 100000:
                abort(400, "the number of students must be a whole number")
            papers = sum(1 for s in b.sheets if not s.left_out)
            if reached < papers:
                abort(400, f"the total students at the session cannot be fewer than the papers ({papers})")
            b.students_reached = int(reached)
    if "girls_reached" in body:
        # The girls who completed the assessment (the papers): typed by the teacher when a paper has no
        # gender; with a gender on every paper it is counted instead (the call on 1 December).
        if body["girls_reached"] in (None, ""):
            b.girls_reached = None
        else:
            girls = number(body["girls_reached"], "the number of girls")
            if girls < 0 or girls != int(girls) or girls > 100000:
                abort(400, "the number of girls must be a whole number")
            b.girls_reached = int(girls)
    # More papers may still come, so the papers are compared at Submit; the students at the session already.
    if b.girls_reached is not None and b.students_reached is not None and b.girls_reached > b.students_reached:
        abort(400, f"the girls ({b.girls_reached}) cannot be more than the total students at the session ({b.students_reached})")
    db().commit()
    return jsonify(b.to_dict())


@api.get("/places")
@require_user
@ignite_only
def list_places():
    """The districts, blocks, schools and grades typed on earlier batches, to suggest while a
    teacher types: the same school should be spelt the same way every time."""
    rows = (db().query(Batch.state_id, Batch.district, Batch.block, Batch.school, Batch.schools_json, Batch.grade,
                       Batch.name, Batch.division)
            .filter(Batch.district.isnot(None)).distinct().all())
    found = set()
    for r in rows:
        # A batch with no school typed has its name as its school (see name_as_school).
        names = (json.loads(r.schools_json) if r.schools_json else [r.school] if r.school
                 else name_as_school(r.name)) or [""]
        found |= {(r.state_id or "", r.district or "", r.block or "", name) for name in names}
    # The districts and blocks of the programme too, spelt as the dashboard has them, with the
    # status an admin gave each block (the form warns when a batch is for a Completed block), and
    # the schools the team had already counted in each block.
    states = {key(s.name): s.id for s in db().query(State).all()}
    status = {}
    for d in (db().query(IgniteDistrict)
              .options(selectinload(IgniteDistrict.blocks).selectinload(IgniteBlock.schools)).all()):
        for b in d.blocks:
            state_id = states.get(key(d.state), "")
            found.add((state_id, d.name, b.name, ""))
            found |= {(state_id, d.name, b.name, s.name) for s in b.schools}
            status[(key(d.name), place_key(b.name))] = b.status or ""
    places = sorted(found)
    return jsonify({"places": [{"state_id": s, "district": d, "block": b, "school": sc,
                                "status": status.get((key(d), place_key(b)), "") if not sc else ""}
                               for s, d, b, sc in places],
                    "grades": sorted({r.grade for r in rows if r.grade}),
                    "divisions": sorted({r.division for r in rows if r.division}),
                    # The other spellings of a block ("devla" is "Deola"), so the Check page lists a school
                    # under its block whichever way the block was typed, as the server compares them.
                    "block_names": dict(BLOCK_NAMES)})


# ---- correcting a sheet --------------------------------------------------------------------

def _reading(s: Sheet) -> dict:
    return {"status": s.status, "error_reason": s.error_reason, "fields": s.fields, "answers": s.answers,
            "score": s.score, "needs_review": bool(s.needs_review), "review_reason": s.review_reason}


def _typed_field(label: str, value) -> str:
    if label == "gender":
        text = clean_text(value, 10)
        if text and text.lower() not in GENDERS:
            abort(400, "gender must be Male or Female, or left empty")
        return GENDERS.get(text.lower(), "")
    if label == "Mobile Number":
        text = "".join(str(value or "").split())
        if text and not text.isdigit():
            abort(400, "the mobile number must be digits only")
        return text[:FIELD_LIMITS[label]]
    return clean_text(value, FIELD_LIMITS.get(label, 100))


@api.patch("/sheets/<sheet_id>")
@require_user
@ignite_only
def correct_sheet(sheet_id):
    """Corrects what was read from a sheet, or types in a sheet that could not be read. The body
    may have: fields ({"Name": ...}), answers ({"q7": "B"}; "" for no answer), hands_on_score,
    left_out, confirm (the sheet is right now: it no longer needs a check) and restore (put the
    first reading back). The score is worked out again; the first reading and who changed what
    are kept on the sheet."""
    s = db().get(Sheet, sheet_id) or abort(404)
    b = s.batch
    test = b.test
    _open_for_changes(b)
    body = request.get_json(force=True) or {}
    before = _reading(s)
    fields, answers = s.fields, s.answers
    changed = []

    def change(what, old, new):
        changed.append({"what": what, "from": old, "to": new})

    if body.get("restore"):
        first = s.original or abort(400, "this sheet's reading was never changed")
        s.status, s.error_reason = first["status"], first["error_reason"]
        fields, answers = first["fields"], first["answers"]
        s.score, s.needs_review, s.review_reason = first["score"], first["needs_review"], first["review_reason"]
        s.confirmed_by = s.confirmed_at = s.entered_by_hand = s.original_json = None
        change("First reading put back", "", "")
    else:
        typed = "fields" in body or "answers" in body
        if s.status == "error" and typed:
            # Typed in by hand from the paper: every detail and question starts empty.
            fields = {k: "" for k in engine().field_labels}
            answers = {k: "" for k in engine().question_labels}
        for label, value in (body.get("fields") or {}).items():
            if label not in engine().field_labels:
                abort(400, f"there is no {label} on the sheet")
            value = _typed_field(label, value)
            if value != (fields.get(label) or ""):
                change(label, fields.get(label) or "", value)
                fields[label] = value
        for q, value in (body.get("answers") or {}).items():
            if q not in engine().question_labels:
                abort(400, f"there is no {q} on the sheet")
            value = str(value or "").strip().upper()
            # More than one letter only where the key asks for several bubbles to be filled.
            several = needs_all(test.answer_key.get(q, ""))
            if (any(ch not in test.options for ch in value) or len(set(value)) != len(value)
                    or (len(value) > 1 and not several)):
                abort(400, f"the answer for {q} must be one of {test.options}, or empty")
            value = "".join(sorted(value, key=test.options.index))
            if value != (answers.get(q) or ""):
                change(q, answers.get(q) or "", value)
                answers[q] = value
        if s.status == "error" and typed:
            s.status, s.error_reason, s.entered_by_hand = "ok", "", True
            s.needs_review, s.review_reason = False, ""
            s.confirmed_by, s.confirmed_at = g.user.email, now()
            change("Typed in by hand", before["error_reason"], "")
        if s.status == "ok":
            s.score = score_answers(answers, test.answer_key, test.marks_correct, test.marks_incorrect,
                                    test.marks_unmarked, test.choice_marks)
        if body.get("confirm"):
            if s.status != "ok":
                abort(400, "type in what is on this sheet first, or leave it out")
            if s.needs_review:
                s.needs_review, s.review_reason = False, ""
                s.confirmed_by, s.confirmed_at = g.user.email, now()
                change("Checked", before["review_reason"], "")

    if "hands_on_score" in body:
        marks = None if body["hands_on_score"] in (None, "") else number(body["hands_on_score"], "the hands-on score")
        if marks is not None:
            if test.hands_on_max is None:
                abort(400, "this answer key takes no hands-on score")
            if not 0 <= marks <= test.hands_on_max:
                abort(400, f"the hands-on score must be between 0 and {test.hands_on_max:g}")
        if marks != s.hands_on_score:
            change("Hands-on score", s.hands_on_score, marks)
            s.hands_on_score = marks
    if "school" in body:
        # The school of this student, for a session with students from many schools. It must be one of
        # the batch's own (typed on the batch first), so one school is spelt one way. A school that is
        # the batch's default for this paper is not kept on the student: it follows the batch.
        name = clean_text(body["school"], 200)
        if name:
            name = next((n for n in b.schools if school_key(n) == school_key(name)), None) \
                or abort(400, "that school is not on this batch's list. Add it to the batch first")
        before_school = student_school(s, b)
        s.school = (name if name != default_school(s, b) else "") or None
        if student_school(s, b) != before_school:
            change("School", before_school, student_school(s, b))
    if "grade" in body:
        value = clean_grade(body["grade"])
        before_grade = student_grade(s, b)
        s.grade = (value if value != (b.grade or "") else "") or None
        if student_grade(s, b) != before_grade:
            change("Grade", before_grade, student_grade(s, b))
    if "division" in body:
        value = clean_division(body["division"])
        before_division = student_division(s, b)
        s.division = (value if value != (b.division or "") else "") or None
        if student_division(s, b) != before_division:
            change("Division", before_division, student_division(s, b))
    if body.get("not_duplicate"):
        # The fellow says the papers of the same name and grade are different students: every paper
        # of that name and grade in the session keeps it, until its name or grade changes.
        k = dup_key(s, b) or abort(400, "this paper has no name")
        for other in b.sheets:
            if dup_key(other, b) == k and other.dup_ok != k:
                other.dup_ok = k
        change("Not the same student", "", "")
    if "left_out" in body and bool(body["left_out"]) != bool(s.left_out):
        change("Left out", bool(s.left_out), bool(body["left_out"]))
        s.left_out = bool(body["left_out"])

    if changed:
        after = {**_reading(s), "fields": fields, "answers": answers}
        if s.original_json is None and after != before and not body.get("restore"):
            s.original_json = json.dumps(before)
        s.fields_json, s.answers_json = json.dumps(fields), json.dumps(answers)
        s.changes_json = json.dumps(s.changes + [{"by": g.user.email, "at": iso(now()), "changes": changed}])
        db().commit()
    return jsonify(sheet_dict(s, test.answer_key, test.skills_counted))


@api.post("/sheets/<sheet_id>/read-again")
@require_admin
@ignite_only
def read_sheet_again(sheet_id):
    """Reads one sheet again from its stored scan, with the reader as it is now: for a sheet the
    reader got wrong before it was improved (26 Dec 2026: faded circles and light marks). Only a
    reading nobody has touched is replaced: a sheet a person checked, corrected or typed in, and every
    sheet of a submitted or approved session, keep what they have. The old reading is kept as the first reading,
    so "put the first reading back" undoes this."""
    s = db().get(Sheet, sheet_id) or abort(404)
    b = s.batch
    test = b.test
    if b.approved_at:
        abort(400, "this session is approved: its sheets are not read again")
    if b.submitted_at:
        abort(400, "this session was submitted, so its sheets were checked. Send it back first to read one again")
    if s.original_json or s.confirmed_by or s.entered_by_hand:
        abort(409, "a person has checked or changed this sheet, so it is not read again. Correct it by hand if it is still wrong")
    if not s.input_path:
        abort(400, "this sheet has no stored scan to read")
    pages = load_pages(storage().get(s.input_path), s.input_path)
    r = engine().evaluate(pages[0], test.answer_key, name=f"{b.id}-{s.page_no}",
                          marks_correct=test.marks_correct, marks_incorrect=test.marks_incorrect,
                          marks_unmarked=test.marks_unmarked, roll_optional=bool(test.roll_optional),
                          choice_marks=test.choice_marks)
    before = _reading(s)
    s.status, s.error_reason = ("ok" if r.ok else "error"), r.error_reason
    s.score, s.needs_review, s.review_reason = r.score, r.needs_review, r.review_reason
    s.fields_json, s.answers_json = json.dumps(r.fields), json.dumps(r.answers)
    after = _reading(s)
    changed = [{"what": "Read again", "from": "", "to": ""}]
    for part in ("fields", "answers"):
        for k, v in after[part].items():
            if v != (before[part].get(k) or ""):
                changed.append({"what": k, "from": before[part].get(k) or "", "to": v})
    s.original_json = json.dumps(before)
    s.changes_json = json.dumps(s.changes + [{"by": g.user.email, "at": iso(now()), "changes": changed}])
    prefix = f"batches/{b.id}/{s.id}"
    if r.checked_image_jpeg:
        s.checked_path = s.checked_path or f"{prefix}/checked.jpg"
        storage().put(s.checked_path, r.checked_image_jpeg, "image/jpeg")
        if r.layout:
            storage().put(f"{prefix}/layout.json", json.dumps({"boxes": r.layout}).encode(), "application/json")
    db().commit()
    return jsonify(sheet_dict(s, test.answer_key, test.skills_counted))


# ---- sending a checked batch to the admin ------------------------------------------------

def _count(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


@api.post("/batches/<batch_id>/submit")
@require_user
@ignite_only
def submit_batch(batch_id):
    """The teacher says this batch is checked and complete. Refused while a sheet still needs a
    check or could not be read (each is corrected, typed in or left out first), and while the
    batch does not say which district, block and school it is from (the fellows type the schools:
    the call on 25 November). With an activity score on the answer
    key, also while a paper has no activity score (answers 1 and 10). The master sheet has a school
    and a grade on every row, so Submit also waits until each student has both (the session's school
    and grade count when a student has none of their own). From the call on 1 December: a gender on
    each paper is optional; the students who came (at least as many as the papers) and the girls among
    them are needed for every session; with roll numbers used by the key, every paper needs one; and
    papers that look like one student twice are settled first (one left out, or said to be two
    students). After Submit the admin approves it or sends it back."""
    # Whole sheets, not only the columns the counts need: the checks below read each one's details.
    b = db().get(Batch, batch_id, options=(selectinload(Batch.sheets), selectinload(Batch.test), selectinload(Batch.state))) \
        or abort(404)
    if b.submitted_at:
        return jsonify(b.to_dict())
    sheets = [s for s in b.sheets if not s.left_out]
    if not sheets:
        abort(400, "this batch has no sheets yet")
    to_check = sum(1 for s in sheets if s.status == "ok" and s.needs_review)
    unread = sum(1 for s in sheets if s.status == "error")
    if to_check or unread:
        parts = ([_count(to_check, "sheet still needs a check", "sheets still need a check")] if to_check else []) \
            + ([_count(unread, "sheet could not be read", "sheets could not be read")] if unread else [])
        abort(400, " and ".join(parts) + ". Correct them, type them in or leave them out first.")
    if not b.test.roll_optional:
        # The answer key uses roll numbers: every paper needs one (the call on 1 December). Ticking "These
        # sheets have no roll number" on the key turns this off.
        no_roll = sum(1 for s in sheets if s.status == "ok" and not str(s.fields.get("Roll Number") or "").strip())
        if no_roll:
            abort(400, _count(no_roll, "paper has", "papers have") + " no roll number yet. Type it on each sheet "
                  "first, or tick \"These sheets have no roll number\" on the answer key.")
    twins = duplicates_in(b)
    if twins:
        abort(400, _count(len(twins), "paper looks like", "papers look like") + " the same student twice (same name "
              "and grade). Leave out the extra paper, or say they are different students.")
    if b.test.hands_on_max:
        no_score = sum(1 for s in sheets if s.hands_on_score is None)
        if no_score:
            abort(400, _count(no_score, "paper has", "papers have") + " no activity score yet. Type "
                  + ("it" if no_score == 1 else "them") + " first.")
    missing = [what for what, value in (("state", b.state_id), ("district", b.district), ("block", b.block),
                                        ("school", b.schools)) if not value]
    if missing:
        abort(400, "add the " + " and the ".join(missing) + " of this batch first")
    no_school = sum(1 for s in sheets if not student_school(s, b))
    if no_school:
        abort(400, _count(no_school, "paper has", "papers have") + " no school yet. Pick the school of each student first.")
    no_grade = sum(1 for s in sheets if not student_grade(s, b))
    if no_grade:
        abort(400, _count(no_grade, "paper has", "papers have")
              + " no grade yet. Type the grade of the session, or of each student.")
    # The total students at the session (everyone who came, also those who did not pass the hands-on) and
    # the girls who completed the assessment, for every session (the call on 1 December). With a gender on
    # every paper the girls are counted from the papers; else the teacher types them.
    if b.students_reached is None:
        abort(400, "type the total students at the session first")
    if b.students_reached < len(sheets):
        abort(400, f"the total students at the session ({b.students_reached}) cannot be fewer than the papers ({len(sheets)})")
    counted = girls_on_papers(sheets)
    if counted is not None:
        b.girls_reached = counted
    if b.girls_reached is None:
        abort(400, "type how many girls completed the assessment first, or mark the gender on each sheet")
    if b.girls_reached > len(sheets):
        abort(400, f"the girls who completed the assessment ({b.girls_reached}) cannot be more than the papers ({len(sheets)})")
    b.submitted_at, b.submitted_by = now(), g.user.email
    # A Submit after the admin sent the batch back answers that note; the admin approves again.
    b.returned_at = b.returned_by = b.returned_note = None
    b.approved_at = b.approved_by = None
    db().commit()
    return jsonify(b.to_dict())


@api.post("/batches/<batch_id>/reopen")
@require_admin
@ignite_only
def reopen_batch(batch_id):
    """An admin sends a submitted batch back, so the teacher can change it and submit it again. An optional
    note ({"note": "..."}) says what to fix; the teacher sees it on the batch until the next Submit."""
    b = db().get(Batch, batch_id, options=_BATCH_COUNTS) or abort(404)
    note = clean_text((request.get_json(silent=True) or {}).get("note"), 1000)
    if b.submitted_at:
        b.returned_at, b.returned_by, b.returned_note = now(), g.user.email, note or None
    b.submitted_at = b.submitted_by = None
    b.approved_at = b.approved_by = None
    db().commit()
    return jsonify(b.to_dict())


@api.post("/batches/<batch_id>/approve")
@require_admin
@ignite_only
def approve_batch(batch_id):
    """The admin checked a submitted batch: approved is the final submit (the call on 1 December). An
    admin can still correct it on its page; {"undo": true} takes the approval back."""
    b = db().get(Batch, batch_id, options=_BATCH_COUNTS) or abort(404)
    if not b.submitted_at:
        abort(400, "this batch is not submitted yet")
    if (request.get_json(silent=True) or {}).get("undo"):
        b.approved_at = b.approved_by = None
    elif not b.approved_at:
        b.approved_at, b.approved_by = now(), g.user.email
    db().commit()
    return jsonify(b.to_dict())
