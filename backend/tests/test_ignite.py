"""IGNITE: school details on a batch, correcting a sheet, Submit, skills and hands-on scores."""
import csv
import io

import pytest

from server.ignite import skill_scores

from .conftest import ADMIN, TEACHER, make_app
from .test_api import make_batch, make_state, make_test, upload

# The students who came and the girls among them: needed by Submit for every session.
CAME = {"students_reached": 50, "girls_reached": 1}
DETAILS = {"district": "Nashik", "block": "Dindori", "school": "ZP School Chandanpur", "grade": "7",
           "assessed_on": "2026-11-02"}


@pytest.fixture()
def app(tmp_path):
    return make_app(tmp_path, IGNITE_ENABLED=True)


@pytest.fixture()
def teacher(client):
    """A teacher an admin has approved."""
    client.get("/api/me", headers=TEACHER)
    user = next(u for u in client.get("/api/users", headers=ADMIN).json if u["email"] == "teacher@example.org")
    client.patch(f"/api/users/{user['id']}", json={"status": "approved"}, headers=ADMIN)
    return TEACHER


def patch_sheet(client, sheet, headers=ADMIN, **body):
    return client.patch(f"/api/sheets/{sheet['id']}", json=body, headers=headers)


def blank_page():
    import cv2
    import numpy as np
    return io.BytesIO(cv2.imencode(".jpg", np.full((800, 600), 255, np.uint8))[1].tobytes())


def upload_unreadable(client, batch_id):
    r = client.post(f"/api/batches/{batch_id}/sheets", headers=ADMIN, content_type="multipart/form-data",
                    data={"file": (blank_page(), "blank.jpg"), "source_name": "blank.jpg"})
    assert r.status_code == 201 and r.json[0]["status"] == "error"
    return r.json[0]


# ---- the switch --------------------------------------------------------------------------

def test_switched_off_nothing_new_answers(tmp_path):
    """Without IGNITE_ENABLED the new routes are not there and a batch takes no school details."""
    client = make_app(tmp_path).test_client()
    assert client.get("/api/me", headers=ADMIN).json["features"] == {"ignite": False}
    t = make_test(client)
    state = make_state(client)
    r = client.post("/api/batches", headers=ADMIN,
                    json={"test_id": t["id"], "state_id": state["id"], "name": "Class 7A", **DETAILS})
    assert r.status_code == 201 and r.json["district"] == "" and r.json["assessed_on"] is None
    s = upload(client, r.json["id"], "filled_sheet.jpg")[0]
    assert client.patch(f"/api/sheets/{s['id']}", json={"confirm": True}, headers=ADMIN).status_code == 404
    assert client.patch(f"/api/batches/{r.json['id']}", json=DETAILS, headers=ADMIN).status_code == 404
    assert client.post(f"/api/batches/{r.json['id']}/submit", headers=ADMIN).status_code == 404
    assert client.post(f"/api/batches/{r.json['id']}/reopen", headers=ADMIN).status_code == 404
    assert client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_max": 5}, headers=ADMIN).status_code == 404
    assert client.get("/api/places", headers=ADMIN).status_code == 404


def test_new_routes_need_sign_in(client):
    assert client.patch("/api/sheets/x", json={}).status_code == 401
    assert client.post("/api/batches/x/submit").status_code == 401
    assert client.get("/api/places").status_code == 401


# ---- school details ----------------------------------------------------------------------

def test_a_batch_carries_its_school_details(client):
    assert client.get("/api/me", headers=ADMIN).json["features"] == {"ignite": True}
    t = make_test(client)
    state = make_state(client)
    body = {"test_id": t["id"], "state_id": state["id"], "name": "Ramnagar 7", **DETAILS,
            "school": "  ZP  School Chandanpur "}
    b = client.post("/api/batches", json=body, headers=ADMIN).json
    assert {k: b[k] for k in DETAILS} == DETAILS            # spaces tidied
    # More sheets for the same batch, with the block left empty and a grade typed: nothing is wiped.
    again = client.post("/api/batches", json={**body, "block": "", "grade": "8"}, headers=ADMIN)
    assert again.status_code == 200 and again.json["block"] == "Dindori" and again.json["grade"] == "8"

    r = client.patch(f"/api/batches/{b['id']}", json={"school": "ZP School Chandanpur No. 2", "block": ""}, headers=ADMIN)
    assert r.status_code == 200 and r.json["school"] == "ZP School Chandanpur No. 2" and r.json["block"] == ""
    assert client.patch(f"/api/batches/{b['id']}", json={"assessed_on": "2 Nov"}, headers=ADMIN).status_code == 400
    assert client.patch(f"/api/batches/{b['id']}", json={"assessed_on": "2999-01-01"}, headers=ADMIN).status_code == 400

    places = client.get("/api/places", headers=ADMIN).json
    assert places["places"] == [{"state_id": state["id"], "district": "Nashik", "block": "",
                                 "school": "ZP School Chandanpur No. 2", "status": ""}]
    assert places["grades"] == ["8"]
    assert places["block_names"] == {"devla": "Deola"}


def test_the_teacher_types_the_students_who_came(client, teacher):
    """Since the call on 1 December every session asks for the students who came, so the teacher types it."""
    b = make_batch(client, make_test(client)["id"])
    r = client.patch(f"/api/batches/{b['id']}", json={"students_reached": 60}, headers=teacher)
    assert r.status_code == 200 and r.json["students_reached"] == 60
    r = client.patch(f"/api/batches/{b['id']}", json={"students_reached": 60}, headers=ADMIN)
    assert r.status_code == 200 and r.json["students_reached"] == 60
    assert client.patch(f"/api/batches/{b['id']}", json={"students_reached": 2.5}, headers=ADMIN).status_code == 400


def test_with_an_activity_score_submit_waits_for_the_scores_and_the_students(client, teacher):
    """The team's answers 1 and 10: everyone does the hands-on challenge, only those who pass it
    write the test. So every paper has an activity score, and the teacher types how many students
    did the challenge, from the attendance: never fewer than the papers."""
    t = make_test(client)
    client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_max": 5}, headers=ADMIN)
    b = make_batch(client, t["id"])
    client.patch(f"/api/batches/{b['id']}", json=DETAILS, headers=ADMIN)
    s = upload(client, b["id"], "filled_sheet.jpg")[0]
    patch_sheet(client, s, confirm=True, fields={"gender": ""})     # no gender: the girls are typed

    r = client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert r.status_code == 400 and r.json["error"] == "1 paper has no activity score yet. Type it first."
    patch_sheet(client, s, hands_on_score=4)
    r = client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert r.status_code == 400 and r.json["error"] == "type the total students at the session first"

    # Here the teacher types it, not only an admin; fewer than the papers is refused.
    r = client.patch(f"/api/batches/{b['id']}", json={"students_reached": 0}, headers=teacher)
    assert r.status_code == 400 and "fewer than the papers (1)" in r.json["error"]
    r = client.patch(f"/api/batches/{b['id']}", json={"students_reached": 3}, headers=teacher)
    assert r.status_code == 200 and r.json["students_reached"] == 3

    # A second paper arrives after the count was typed: still at least as many as the papers.
    s2 = upload(client, b["id"], "filled_sheet.jpg")[0]
    patch_sheet(client, s2, confirm=True, hands_on_score=2, fields={"Name": "Second Student", "gender": ""})
    assert client.patch(f"/api/batches/{b['id']}", json={"students_reached": 1}, headers=ADMIN).status_code == 400

    # The master sheet's "girls who came": typed with the students, and never more than them.
    r = client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert r.status_code == 400 and "how many girls completed the assessment" in r.json["error"]
    r = client.patch(f"/api/batches/{b['id']}", json={"girls_reached": 4}, headers=teacher)
    assert r.status_code == 400 and "cannot be more than the total students at the session (3)" in r.json["error"]
    assert client.patch(f"/api/batches/{b['id']}", json={"girls_reached": 2.5}, headers=teacher).status_code == 400
    r = client.patch(f"/api/batches/{b['id']}", json={"girls_reached": 2}, headers=teacher)
    assert r.status_code == 200 and r.json["girls_reached"] == 2
    r = client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert r.status_code == 200 and r.json["submitted_at"]


def test_without_an_activity_score_submit_still_asks_for_the_students_and_the_girls(client):
    """The call on 1 December: every session needs the total students at the session and the girls who
    completed the assessment (typed here: the paper has no gender)."""
    b = make_batch(client, make_test(client)["id"])
    client.patch(f"/api/batches/{b['id']}", json=DETAILS, headers=ADMIN)
    patch_sheet(client, upload(client, b["id"], "filled_sheet.jpg")[0], confirm=True, fields={"gender": ""})
    r = client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert r.status_code == 400 and r.json["error"] == "type the total students at the session first"
    client.patch(f"/api/batches/{b['id']}", json={"students_reached": 30}, headers=ADMIN)
    r = client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert r.status_code == 400 and r.json["error"] == ("type how many girls completed the assessment first, "
                                                        "or mark the gender on each sheet")
    # The girls who completed the assessment: never more than the papers.
    client.patch(f"/api/batches/{b['id']}", json={"girls_reached": 12}, headers=ADMIN)
    r = client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert r.status_code == 400 and r.json["error"] == ("the girls who completed the assessment (12) cannot be more "
                                                        "than the papers (1)")
    client.patch(f"/api/batches/{b['id']}", json={"girls_reached": 1}, headers=ADMIN)
    assert client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN).status_code == 200


def test_with_a_gender_on_every_paper_the_girls_are_counted(client):
    """The call on 1 December: the girls who completed the assessment are counted from the papers when each
    has a gender; only otherwise does the teacher type the number."""
    t = make_test(client)
    b = session(client, t)
    client.patch(f"/api/batches/{b['id']}", json={"girls_reached": None}, headers=ADMIN)
    checked_sheet(client, b, gender="Female", Name="Asha Kale")
    checked_sheet(client, b, gender="Male", Name="Ravi More")
    third = checked_sheet(client, b, gender="", Name="Third Student")
    r = client.get(f"/api/batches/{b['id']}", headers=ADMIN)
    assert r.json["girls_counted"] is None                      # one paper has no gender: typed instead
    assert submit_error(client, b).startswith("type how many girls completed the assessment")
    patch_sheet(client, third, fields={"gender": "female"})
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["girls_counted"] == 2
    assert submit_error(client, b) == 200
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["girls_reached"] == 2


# ---- correcting a sheet ------------------------------------------------------------------

def test_correcting_an_answer_rescores_and_keeps_the_first_reading(client, teacher):
    t = make_test(client)
    b = make_batch(client, t["id"])
    s = upload(client, b["id"], "double_marked.jpg")[0]
    assert s["answers"]["q15"] == "CD" and s["score"] == 38 and s["needs_review"] is True

    right = t["answer_key"]["q15"]
    r = patch_sheet(client, s, teacher, answers={"q15": right}, fields={"Name": "  asha   patil "}, confirm=True)
    assert r.status_code == 200, r.json
    fixed = r.json
    assert fixed["answers"]["q15"] == right and fixed["score"] == 39
    assert fixed["fields"]["Name"] == "asha patil"
    assert fixed["needs_review"] is False and fixed["review_reason"] == ""
    assert fixed["confirmed_by"] == "teacher@example.org"
    # The first reading is kept as it was, and the change says who made it.
    assert fixed["original"]["answers"]["q15"] == "CD" and fixed["original"]["score"] == 38
    assert fixed["original"]["needs_review"] is True and "q15" in fixed["original"]["review_reason"]
    entry = fixed["changes"][-1]
    assert entry["by"] == "teacher@example.org"
    assert {"what": "q15", "from": "CD", "to": right} in entry["changes"]
    assert any(c["what"] == "Checked" for c in entry["changes"])
    # The batch no longer has a sheet to check, and the list gives the corrected sheet.
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["review_count"] == 0
    assert client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json[0]["score"] == 39

    # A second correction keeps the very first reading, not the one before it.
    again = patch_sheet(client, s, answers={"q15": ""}).json
    assert again["score"] == 38 and again["original"]["answers"]["q15"] == "CD" and len(again["changes"]) == 2
    # Putting the first reading back brings the flag back too.
    back = patch_sheet(client, s, restore=True).json
    assert back["answers"]["q15"] == "CD" and back["score"] == 38 and back["needs_review"] is True
    assert "original" not in back and back["confirmed_by"] == ""
    assert patch_sheet(client, s, restore=True).status_code == 400


def test_marks_scheme_is_used_when_rescoring(client):
    t = make_test(client, marks_correct=4, marks_incorrect=-1)
    s = upload(client, make_batch(client, t["id"])["id"], "filled_sheet.jpg")[0]
    assert s["score"] == 44 * 4 - 6
    wrong = next(q for q, a in s["answers"].items() if a and a != t["answer_key"][q])
    assert patch_sheet(client, s, answers={wrong: t["answer_key"][wrong]}).json["score"] == 45 * 4 - 5


def test_what_is_typed_on_a_sheet_is_checked(client):
    t = make_test(client)
    s = upload(client, make_batch(client, t["id"])["id"], "filled_sheet.jpg")[0]
    assert patch_sheet(client, s, answers={"q1": "Z"}).status_code == 400
    assert patch_sheet(client, s, answers={"q1": "AB"}).status_code == 400
    assert patch_sheet(client, s, answers={"q99": "A"}).status_code == 400
    assert patch_sheet(client, s, fields={"School": "x"}).status_code == 400
    assert patch_sheet(client, s, fields={"gender": "other"}).status_code == 400
    assert patch_sheet(client, s, fields={"Mobile Number": "98765abc"}).status_code == 400
    assert patch_sheet(client, s, hands_on_score=3).status_code == 400      # this key takes none
    r = patch_sheet(client, s, fields={"gender": "male", "Mobile Number": "98765 00011"}, answers={"q1": "b"})
    assert r.status_code == 200
    assert r.json["fields"]["gender"] == "Male" and r.json["fields"]["Mobile Number"] == "9876500011"
    assert r.json["answers"]["q1"] == "B"
    # Nothing changed, nothing recorded.
    same = patch_sheet(client, s, fields={"gender": "Male"}).json
    assert len(same["changes"]) == 1


def test_an_unreadable_sheet_is_typed_in_by_hand_or_left_out(client):
    t = make_test(client)
    b = make_batch(client, t["id"])
    s = upload_unreadable(client, b["id"])
    assert patch_sheet(client, s, confirm=True).status_code == 400

    key = t["answer_key"]
    typed = {q: key[q] for q in list(key)[:30]}
    r = patch_sheet(client, s, fields={"Name": "RAVI KALE", "Roll Number": "07", "gender": "Male"}, answers=typed)
    assert r.status_code == 200, r.json
    done = r.json
    assert done["status"] == "ok" and done["entered_by_hand"] is True and done["score"] == 30
    assert done["needs_review"] is False and done["error_reason"] == ""
    assert done["fields"] == {"Mobile Number": "", "Name": "RAVI KALE", "Roll Number": "07", "gender": "Male"}
    assert done["answers"]["q50"] == "" and len(done["answers"]) == 50
    assert done["original"]["status"] == "error" and "corner targets" in done["original"]["error_reason"]
    counts = client.get(f"/api/batches/{b['id']}", headers=ADMIN).json
    assert (counts["sheet_count"], counts["read_count"], counts["error_count"]) == (1, 1, 0)

    other = upload_unreadable(client, b["id"])
    assert patch_sheet(client, other, left_out=True).json["left_out"] is True
    counts = client.get(f"/api/batches/{b['id']}", headers=ADMIN).json
    assert (counts["sheet_count"], counts["error_count"], counts["left_out_count"]) == (1, 0, 1)


# ---- skills and hands-on ------------------------------------------------------------------

def test_skill_scores_follow_the_map():
    key = {"q1": "A", "q2": "B", "q3": "C", "q4": "D"}
    skills = {"q1": "Logic", "q2": "Data", "q3": "Logic"}           # q4 has no skill
    answers = {"q1": "A", "q2": "C", "q3": "", "q4": "D"}
    assert skill_scores(answers, key, skills) == [{"skill": "Logic", "correct": 1, "total": 2},
                                                  {"skill": "Data", "correct": 0, "total": 1}]
    assert skill_scores(answers, key, {}) == []
    # A question that needs two bubbles, and one where either of two is right.
    assert skill_scores({"q1": "BC", "q2": "C"}, {"q1": "BC", "q2": "B/C"}, {"q1": "Logic", "q2": "Logic"}) == [
        {"skill": "Logic", "correct": 2, "total": 2}]


def test_a_teacher_types_two_letters_only_where_the_key_asks_for_two(client):
    from .conftest import key_dict
    t = make_test(client, answer_key={**key_dict(), "q2": "BC"})
    s = upload(client, make_batch(client, t["id"])["id"], "filled_sheet.jpg")[0]
    assert patch_sheet(client, s, answers={"q1": "AB"}).status_code == 400     # question 1 has one answer
    assert patch_sheet(client, s, answers={"q2": "BB"}).status_code == 400
    assert s["score"] == 43                    # one filled bubble is not enough for question 2 (44 with the usual key)
    r = patch_sheet(client, s, answers={"q2": "CB"})
    assert r.status_code == 200 and r.json["answers"]["q2"] == "BC" and r.json["score"] == 44


def test_a_teacher_or_an_admin_sets_skills_and_hands_on_for_an_answer_key(client, teacher):
    t = make_test(client)
    skills = {f"q{i}": "Logic" if i <= 25 else "  Data &  Experiments " for i in range(1, 51)}
    # The teacher who works with the key says what the dashboard needs from it; nobody signed out can.
    assert client.put(f"/api/tests/{t['id']}/ignite", json={"skill_map": skills}).status_code == 401
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"skill_map": skills, "hands_on_max": 4}, headers=teacher)
    assert r.status_code == 200 and r.json["hands_on_max"] == 4 and r.json["skill_map"]["q50"] == "Data & Experiments"
    assert client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_max": 0}, headers=teacher).status_code == 400
    assert client.get(f"/api/tests/{t['id']}", headers=teacher).json["hands_on_max"] == 4
    # An admin may as well, and what the admin says replaces what the teacher said.
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"skill_map": skills, "hands_on_max": 5}, headers=ADMIN)
    assert r.status_code == 200 and r.json["hands_on_max"] == 5
    assert r.json["skill_map"]["q1"] == "Logic" and r.json["skill_map"]["q50"] == "Data & Experiments"
    assert client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_max": 0}, headers=ADMIN).status_code == 400
    # Saving the answer key again leaves the skills as they are.
    r = client.put(f"/api/tests/{t['id']}", json={"name": "Endline Nov"}, headers=ADMIN)
    assert r.status_code == 200 and r.json["skill_map"]["q1"] == "Logic" and r.json["hands_on_max"] == 5
    # The pass mark of the hands-on challenge: 3 of 5 (the call on 25 November).
    assert r.json["hands_on_pass"] is None
    for wrong in (0, 6, "lots"):
        assert client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_pass": wrong}, headers=ADMIN).status_code == 400
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_pass": 3}, headers=ADMIN)
    assert r.status_code == 200 and r.json["hands_on_pass"] == 3 and r.json["hands_on_max"] == 5
    # A new maximum below the pass mark takes the pass mark away; both can be set at once.
    assert client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_max": 2}, headers=ADMIN).json["hands_on_pass"] is None
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_max": 15, "hands_on_pass": 9}, headers=ADMIN)
    assert r.json["hands_on_max"] == 15 and r.json["hands_on_pass"] == 9
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_max": 5, "hands_on_pass": 3}, headers=ADMIN)
    assert r.json["hands_on_max"] == 5 and r.json["hands_on_pass"] == 3

    b = make_batch(client, t["id"])
    s = upload(client, b["id"], "filled_sheet.jpg")[0]
    listed = client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json[0]
    by_skill = {row["skill"]: row for row in listed["skills"]}
    assert set(by_skill) == {"Logic", "Data & Experiments"}
    assert by_skill["Logic"]["total"] == 25 and by_skill["Data & Experiments"]["total"] == 25
    assert by_skill["Logic"]["correct"] + by_skill["Data & Experiments"]["correct"] == 44

    assert patch_sheet(client, s, teacher, hands_on_score=6).status_code == 400
    assert patch_sheet(client, s, teacher, hands_on_score="lots").status_code == 400
    r = patch_sheet(client, s, teacher, hands_on_score=4.5)
    assert r.status_code == 200 and r.json["hands_on_score"] == 4.5
    assert "original" not in r.json            # the reading itself did not change
    assert r.json["changes"][-1]["changes"] == [{"what": "Hands-on score", "from": None, "to": 4.5}]
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["hands_on_count"] == 1
    assert patch_sheet(client, s, teacher, hands_on_score=None).json["hands_on_score"] is None
    # No hands-on for this key any more, and no skills.
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"skill_map": {}, "hands_on_max": None}, headers=ADMIN)
    assert r.json["skill_map"] == {} and r.json["hands_on_max"] is None and r.json["hands_on_pass"] is None
    assert client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_pass": 3}, headers=ADMIN).status_code == 400


def test_the_dashboard_settings_are_saved_with_the_key_itself(client, teacher):
    """One Save on the Answer keys screen: the key and its skills, hands-on marks and roll-number
    setting are stored together, or (when a value is bad) not at all."""
    skills = {f"q{i}": "Logic" if i <= 25 else "Data" for i in range(1, 51)}
    settings = {"skill_map": skills, "hands_on_max": 5, "hands_on_pass": 3, "roll_optional": True}
    # A new key with its settings.
    r = client.post("/api/tests", headers=ADMIN, json={"name": "Shakti", "question_count": 50, "options": "ABCDE",
                                                       "answer_key": {"q1": "A"}, **settings})
    assert r.status_code == 201
    assert r.json["hands_on_max"] == 5 and r.json["hands_on_pass"] == 3 and r.json["roll_optional"] is True
    assert r.json["skill_map"]["q1"] == "Logic" and r.json["skill_map"]["q50"] == "Data"
    t = r.json
    # Fewer questions: the skills of the questions that are gone go with them, in the same Save.
    r = client.put(f"/api/tests/{t['id']}", headers=ADMIN,
                   json={"question_count": 30, "answer_key": {"q1": "A"}, "skill_map": {"q1": "Logic", "q40": "Data"},
                         "hands_on_max": 10, "hands_on_pass": 4, "roll_optional": False})
    assert r.status_code == 200 and r.json["question_count"] == 30
    assert r.json["skill_map"] == {"q1": "Logic"} and r.json["hands_on_max"] == 10 and r.json["hands_on_pass"] == 4
    assert r.json["roll_optional"] is False
    # Saving only the key's own fields leaves the settings as they are.
    r = client.put(f"/api/tests/{t['id']}", headers=ADMIN, json={"name": "Shakti Nov"})
    assert r.json["name"] == "Shakti Nov" and r.json["hands_on_max"] == 10 and r.json["skill_map"] == {"q1": "Logic"}

    # A bad value stops the whole Save: the key is not changed and a new key is not made.
    bad = client.put(f"/api/tests/{t['id']}", headers=ADMIN, json={"name": "Never saved", "hands_on_max": 5, "hands_on_pass": 9})
    assert bad.status_code == 400 and "pass mark" in bad.json["error"]
    stored = client.get(f"/api/tests/{t['id']}", headers=ADMIN).json
    assert stored["name"] == "Shakti Nov" and stored["hands_on_max"] == 10 and stored["hands_on_pass"] == 4
    before = len(client.get("/api/tests", headers=ADMIN).json)
    assert client.post("/api/tests", headers=ADMIN, json={"name": "Also never saved", "hands_on_max": -1}).status_code == 400
    assert len(client.get("/api/tests", headers=ADMIN).json) == before

    # A teacher sets them as well as an admin does: whoever edits the key, in the same one Save.
    by_teacher = client.put(f"/api/tests/{t['id']}", headers=teacher,
                            json={"name": "By a teacher", "hands_on_max": 7, "hands_on_pass": 2})
    assert by_teacher.status_code == 200 and by_teacher.json["name"] == "By a teacher"
    assert by_teacher.json["hands_on_max"] == 7 and by_teacher.json["hands_on_pass"] == 2
    made = client.post("/api/tests", headers=teacher, json={"name": "Teacher's key", "question_count": 5,
                                                            "answer_key": {"q1": "A"}, "skill_map": {"q1": "Logic"},
                                                            "hands_on_max": 4, "roll_optional": True})
    assert made.status_code == 201 and made.json["skill_map"] == {"q1": "Logic"}
    assert made.json["hands_on_max"] == 4 and made.json["roll_optional"] is True
    # A teacher's bad value stops the whole Save, as an admin's does.
    bad = client.put(f"/api/tests/{t['id']}", headers=teacher, json={"name": "Never saved by a teacher", "hands_on_pass": 99})
    assert bad.status_code == 400
    assert client.get(f"/api/tests/{t['id']}", headers=ADMIN).json["name"] == "By a teacher"
    # A save with no settings in it leaves them as they are.
    ok = client.put(f"/api/tests/{t['id']}", headers=teacher, json={"name": "By a teacher again"})
    assert ok.status_code == 200 and ok.json["hands_on_max"] == 7 and ok.json["hands_on_pass"] == 2


def test_switched_off_a_key_takes_no_dashboard_settings(tmp_path):
    client = make_app(tmp_path).test_client()
    r = client.post("/api/tests", headers=ADMIN, json={"name": "Plain", "question_count": 5, "answer_key": {"q1": "A"},
                                                       "hands_on_max": 5, "skill_map": {"q1": "Logic"}})
    assert r.status_code == 201 and r.json["hands_on_max"] is None and r.json["skill_map"] == {}


# ---- submit ------------------------------------------------------------------------------

def test_a_batch_is_submitted_only_when_every_sheet_is_settled(client, teacher):
    t = make_test(client)
    state = make_state(client)
    # "Batch 1" says no school (a name like "Ramnagar 7" would count as the school, see name_as_school).
    b = client.post("/api/batches", headers=teacher,
                    json={"test_id": t["id"], "state_id": state["id"], "name": "Batch 1"}).json
    submit = lambda who=teacher: client.post(f"/api/batches/{b['id']}/submit", headers=who)   # noqa: E731
    assert "no sheets" in submit().json["error"]

    upload(client, b["id"], "filled_sheet.jpg", headers=teacher)
    flagged = upload(client, b["id"], "double_marked.jpg", headers=teacher)[0]
    unread = upload_unreadable(client, b["id"])
    r = submit()
    assert r.status_code == 400
    assert "1 sheet still needs a check and 1 sheet could not be read" in r.json["error"]

    patch_sheet(client, flagged, teacher, confirm=True)
    patch_sheet(client, unread, teacher, left_out=True)
    r = submit()
    assert r.status_code == 400 and "district and the block and the school" in r.json["error"]
    # The fellows type the school (the call on 25 November): Submit waits for it too.
    client.patch(f"/api/batches/{b['id']}", json={**DETAILS, "school": ""}, headers=teacher)
    r = submit()
    assert r.status_code == 400 and r.json["error"] == "add the school of this batch first"
    client.patch(f"/api/batches/{b['id']}", json=DETAILS, headers=teacher)
    client.patch(f"/api/batches/{b['id']}", json=CAME, headers=teacher)

    r = submit()
    assert r.status_code == 200 and r.json["submitted_by"] == "teacher@example.org" and r.json["submitted_at"]
    assert submit().json["submitted_at"] == r.json["submitted_at"]          # a second press changes nothing

    # Submitted: the teacher can change nothing more, and no sheet is added.
    assert patch_sheet(client, flagged, teacher, answers={"q1": "A"}).status_code == 403
    assert client.patch(f"/api/batches/{b['id']}", json={"school": "x"}, headers=teacher).status_code == 403
    r = client.post(f"/api/batches/{b['id']}/sheets", headers=teacher, content_type="multipart/form-data",
                    data={"file": (blank_page(), "late.jpg")})
    assert r.status_code == 400 and "submitted" in r.json["error"]
    # The fellow can still download the results after submitting: the Excel and the CSV stay open to them.
    xlsx = client.get(f"/api/batches/{b['id']}/results.xlsx", headers=teacher)
    assert xlsx.status_code == 200 and xlsx.mimetype.endswith("spreadsheetml.sheet")
    assert client.get(f"/api/batches/{b['id']}/results.csv", headers=teacher).status_code == 200
    # The admin still can, and can send it back.
    assert patch_sheet(client, flagged, ADMIN, answers={"q1": "A"}).status_code == 200
    assert client.post(f"/api/batches/{b['id']}/reopen", headers=teacher).status_code == 403
    r = client.post(f"/api/batches/{b['id']}/reopen", headers=ADMIN)
    assert r.status_code == 200 and r.json["submitted_at"] is None and r.json["submitted_by"] == ""
    assert patch_sheet(client, flagged, teacher, answers={"q1": "B"}).status_code == 200


# ---- the Excel download -------------------------------------------------------------------

def test_download_carries_the_details_and_skips_sheets_left_out(client):
    t = make_test(client)
    client.put(f"/api/tests/{t['id']}/ignite", json={"hands_on_max": 5}, headers=ADMIN)
    state = make_state(client)
    b = client.post("/api/batches", headers=ADMIN,
                    json={"test_id": t["id"], "state_id": state["id"], "name": "Ramnagar 7", **DETAILS}).json
    kept = upload(client, b["id"], "filled_sheet.jpg")[0]
    patch_sheet(client, kept, hands_on_score=4)
    patch_sheet(client, upload_unreadable(client, b["id"]), left_out=True)

    text = client.get(f"/api/batches/{b['id']}/results.csv", headers=ADMIN).data.decode("utf-8-sig")
    rows = list(csv.DictReader(io.StringIO(text)))
    assert len(rows) == 1
    row = rows[0]
    assert (row["District"], row["Block"], row["School Name"], row["Grade"]) == ("Nashik", "Dindori", "ZP School Chandanpur", "7")
    assert row["Date of assessment"] == "2026-11-02" and row["Hand-on Activity Score"] == "4"
    assert client.get(f"/api/batches/{b['id']}/results.xlsx", headers=ADMIN).status_code == 200


# ---- what the master sheet has on every row: gender, school and grade ------------------------------------

def checked_sheet(client, batch, **fields):
    """A sheet of the batch, settled, with these details typed over what the scan read."""
    s = upload(client, batch["id"], "filled_sheet.jpg")[0]
    return patch_sheet(client, s, confirm=True, fields=fields).json


def session(client, test, name="Ramnagar 7", **details):
    """A session with its place, and the students who came and the girls among them typed."""
    state = make_state(client)
    b = client.post("/api/batches", headers=ADMIN,
                    json={"test_id": test["id"], "state_id": state["id"], "name": name, **{**DETAILS, **details}}).json
    assert client.patch(f"/api/batches/{b['id']}", json=CAME, headers=ADMIN).status_code == 200
    return b


def submit_error(client, batch):
    r = client.post(f"/api/batches/{batch['id']}/submit", headers=ADMIN)
    return r.json.get("error") if r.status_code == 400 else r.status_code


def test_a_gender_on_each_paper_is_optional(client):
    """The call on 1 December: a fellow may add each student's gender, but Submit does not wait for it."""
    b = session(client, make_test(client))
    checked_sheet(client, b, gender="", Name="Asha Kale")
    checked_sheet(client, b, gender="", Name="Ravi More")
    assert submit_error(client, b) == 200


def test_with_roll_numbers_used_every_paper_needs_one(client):
    """The answer key uses roll numbers unless "These sheets have no roll number" is ticked: then every paper
    needs one before Submit (marking the sheet as checked is not enough)."""
    t = make_test(client)
    b = session(client, t)
    s = checked_sheet(client, b, **{"Roll Number": ""})
    assert submit_error(client, b) == ('1 paper has no roll number yet. Type it on each sheet first, or tick '
                                       '"These sheets have no roll number" on the answer key.')
    patch_sheet(client, s, fields={"Roll Number": "17"})
    assert submit_error(client, b) == 200
    # Ticked on the key: a blank roll number holds nothing back.
    t2 = make_test(client)
    client.put(f"/api/tests/{t2['id']}/ignite", json={"roll_optional": True}, headers=ADMIN)
    b2 = session(client, t2, name="Hill School")
    checked_sheet(client, b2, **{"Roll Number": ""})
    assert submit_error(client, b2) == 200


def test_the_same_student_twice_is_settled_before_submit(client):
    """The same name and grade twice in one session: the fellow leaves out the extra paper, or says the two
    are different students. A later change of the name asks again."""
    b = session(client, make_test(client))
    first = checked_sheet(client, b, Name="Asha Kale")
    second = checked_sheet(client, b, Name="asha  kale")
    third = checked_sheet(client, b, Name="Ravi More")
    listed = {x["id"]: x["duplicate_of"] for x in client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json}
    assert listed == {first["id"]: [second["id"]], second["id"]: [first["id"]], third["id"]: []}
    assert submit_error(client, b) == ("2 papers look like the same student twice (same name and grade). Leave out "
                                       "the extra paper, or say they are different students.")
    # Another grade for one of them: two students.
    patch_sheet(client, second, grade="8")
    assert submit_error(client, b) == 200
    client.post(f"/api/batches/{b['id']}/reopen", headers=ADMIN)
    patch_sheet(client, second, grade="7")
    assert submit_error(client, b).startswith("2 papers look like")
    # "They are different students": settled, and no correction is counted on the Data page.
    r = patch_sheet(client, first, not_duplicate=True)
    assert r.status_code == 200
    assert all(not x["duplicate_of"] for x in client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json)
    # The third paper renamed to the same name: asked again (it was not part of the answer).
    patch_sheet(client, third, fields={"Name": "Asha Kale"})
    assert submit_error(client, b).startswith("3 papers look like")
    # Leaving out the extra papers settles it too.
    patch_sheet(client, third, left_out=True)
    assert submit_error(client, b) == 200


def test_the_admin_approves_or_sends_back_with_a_note(client, teacher):
    """The call on 1 December: the admin's approval is the final submit. The admin can send a session back with a note
    (the fellow sees it until the next Submit), and the admin can still correct it."""
    t = make_test(client)
    state = make_state(client)
    b = client.post("/api/batches", headers=teacher,
                    json={"test_id": t["id"], "state_id": state["id"], "name": "Lotus Primary School", **DETAILS}).json
    s = upload(client, b["id"], "filled_sheet.jpg", headers=teacher)[0]
    patch_sheet(client, s, teacher, confirm=True)
    client.patch(f"/api/batches/{b['id']}", json=CAME, headers=teacher)
    approve = lambda body=None, who=ADMIN: client.post(f"/api/batches/{b['id']}/approve", json=body or {}, headers=who)  # noqa: E731
    assert approve().status_code == 400                                     # not submitted yet
    assert client.post(f"/api/batches/{b['id']}/submit", headers=teacher).status_code == 200
    assert approve(who=teacher).status_code == 403
    # Sent back, with a note.
    assert client.post(f"/api/batches/{b['id']}/reopen", json={"note": "Roll 12 is   Asha"}, headers=teacher).status_code == 403
    r = client.post(f"/api/batches/{b['id']}/reopen", json={"note": "Roll 12 is   Asha"}, headers=ADMIN)
    assert r.status_code == 200 and r.json["submitted_at"] is None
    assert r.json["returned_note"] == "Roll 12 is Asha" and r.json["returned_by"] == "admin@example.org"
    assert patch_sheet(client, s, teacher, fields={"Name": "Asha Kale"}).status_code == 200
    r = client.post(f"/api/batches/{b['id']}/submit", headers=teacher)
    assert r.status_code == 200 and r.json["returned_note"] == "" and r.json["approved_at"] is None
    # Approved: final. The admin can still correct it; the approval can be taken back.
    r = approve()
    assert r.status_code == 200 and r.json["approved_at"] and r.json["approved_by"] == "admin@example.org"
    assert patch_sheet(client, s, teacher, fields={"Name": "Asha K"}).status_code == 403
    assert patch_sheet(client, s, ADMIN, fields={"Name": "Asha Kale"}).status_code == 200
    r = approve({"undo": True})
    assert r.status_code == 200 and r.json["approved_at"] is None and r.json["submitted_at"]


def test_the_answer_keys_grade_is_a_new_sessions_grade(client):
    """The call on 1 December: the grade is set on the answer key; a session takes it unless one is typed,
    and a student of another class gets their own."""
    t = make_test(client)
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"grade": "7th"}, headers=ADMIN)
    assert r.status_code == 200 and r.json["grade"] == "7"
    b = session(client, t, grade="")
    assert b["grade"] == "7"
    s = checked_sheet(client, b)
    assert s["grade"] == "7"
    assert patch_sheet(client, s, grade="6").json["grade"] == "6"
    assert submit_error(client, b) == 200
    assert session(client, t, name="Hill School", grade="8")["grade"] == "8"


def test_a_session_with_many_schools_needs_the_school_of_each_student(client):
    b = session(client, make_test(client), schools=["ZP School Chandanpur", "Hidden High"])
    s = checked_sheet(client, b)
    assert s["school"] == ""                                    # a list of schools is never put on one student
    assert submit_error(client, b) == "1 paper has no school yet. Pick the school of each student first."
    # Only a school of the batch's own list, and spelt as the batch spells it.
    r = patch_sheet(client, s, school="Another School")
    assert r.status_code == 400 and "not on this batch's list" in r.json["error"]
    r = patch_sheet(client, s, school=" hidden  high ")
    assert r.status_code == 200 and r.json["school"] == "Hidden High"
    assert r.json["changes"][-1]["changes"] == [{"what": "School", "from": "", "to": "Hidden High"}]
    assert submit_error(client, b) == 200
    # The download follows the student's own school.
    row = next(csv.DictReader(io.StringIO(client.get(f"/api/batches/{b['id']}/results.csv", headers=ADMIN).data.decode("utf-8-sig"))))
    assert row["School Name"] == "Hidden High"


def test_the_school_of_a_session_with_one_school_follows_the_batch(client):
    b = session(client, make_test(client))
    s = checked_sheet(client, b)
    assert s["school"] == "ZP School Chandanpur"
    # Saying the session's own school again keeps nothing on the student and records no change.
    r = patch_sheet(client, s, school="ZP School Chandanpur")
    assert r.status_code == 200 and r.json["school"] == "ZP School Chandanpur" and "changes" not in r.json
    client.patch(f"/api/batches/{b['id']}", json={"school": "ZP School Chandanpur No. 2"}, headers=ADMIN)
    assert client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json[0]["school"] == "ZP School Chandanpur No. 2"


def test_the_grade_of_each_student_is_the_sessions_unless_typed(client):
    b = session(client, make_test(client), grade="")
    s = checked_sheet(client, b)
    assert s["grade"] == "" and submit_error(client, b) == "1 paper has no grade yet. Type the grade of the session, or of each student."
    # A grade is kept as a plain number: 7th, 7.0 and Class 7 are grade 7.
    r = patch_sheet(client, s, grade="7th")
    assert r.status_code == 200 and r.json["grade"] == "7"
    assert submit_error(client, b) == 200
    client.post(f"/api/batches/{b['id']}/reopen", headers=ADMIN)
    # With the session's own grade typed, a student of another class keeps their own.
    client.patch(f"/api/batches/{b['id']}", json={"grade": "Class 8"}, headers=ADMIN)
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["grade"] == "8"
    assert client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json[0]["grade"] == "7"
    # Saying the session's own grade again puts the student back with the session.
    r = patch_sheet(client, s, grade="8")
    assert r.json["grade"] == "8"
    client.patch(f"/api/batches/{b['id']}", json={"grade": "6"}, headers=ADMIN)
    assert client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json[0]["grade"] == "6"
    row = next(csv.DictReader(io.StringIO(client.get(f"/api/batches/{b['id']}/results.csv", headers=ADMIN).data.decode("utf-8-sig"))))
    assert row["Grade"] == "6"


@pytest.mark.parametrize("typed, kept", [("7", "7"), ("7th", "7"), ("7.0", "7"), (" Class 7 ", "7"), ("G7", "7"),
                                         ("grade 10", "10"), ("7A", "7A"), ("6 to 8", "6 to 8")])
def test_a_grade_is_kept_as_the_team_writes_it(client, typed, kept):
    b = session(client, make_test(client), grade=typed)
    assert b["grade"] == kept


def test_the_cluster_is_typed_with_the_session(client):
    b = session(client, make_test(client), cluster="  North   Cluster ")
    assert b["cluster"] == "North Cluster"
    r = client.patch(f"/api/batches/{b['id']}", json={"cluster": ""}, headers=ADMIN)
    assert r.status_code == 200 and r.json["cluster"] == ""


def test_a_blank_roll_number_is_no_reason_to_check_a_test_without_roll_numbers(client, teacher, monkeypatch):
    """The Shakti sheets have no roll number, so every scan came back "to check" for that alone. Whoever
    edits the key, a teacher or an admin, says a test has none: a blank roll number then flags nothing.
    Other tests read as before."""
    import omr.engine as engine_module

    real = engine_module.get_concatenated_response

    def without_roll(raw, template):
        return {**real(raw, template), "Roll Number": ""}

    monkeypatch.setattr(engine_module, "get_concatenated_response", without_roll)
    t = make_test(client)
    b = make_batch(client, t["id"])
    flagged = upload(client, b["id"], "filled_sheet.jpg")[0]
    assert flagged["needs_review"] is True and flagged["review_reason"] == "roll number is blank"
    assert t.get("roll_optional") in (None, False)

    # The teacher says it (an admin could as well).
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"roll_optional": True}, headers=teacher)
    assert r.status_code == 200 and r.json["roll_optional"] is True
    fine = upload(client, b["id"], "filled_sheet.jpg")[0]
    assert fine["needs_review"] is False and fine["review_reason"] == ""

    # Another test is not changed by it, and the switch can be turned off again.
    other = upload(client, make_batch(client, make_test(client, name="Another key")["id"], name="Other")["id"], "filled_sheet.jpg")[0]
    assert other["review_reason"] == "roll number is blank"
    r = client.put(f"/api/tests/{t['id']}/ignite", json={"roll_optional": False}, headers=ADMIN)
    assert r.json["roll_optional"] is False
    assert upload(client, b["id"], "filled_sheet.jpg")[0]["review_reason"] == "roll number is blank"


# ---- Get from Google Drive: the page is told only when Google is set up ----------------------------

def features_of(tmp_path, headers=ADMIN, **settings):
    return make_app(tmp_path, **settings).test_client().get("/api/me", headers=headers).json["features"]


def test_the_drive_button_needs_ignite_and_a_google_client_id(tmp_path):
    # Until Google is set up the page hears nothing about Drive, so nothing changes for anyone.
    assert features_of(tmp_path, IGNITE_ENABLED=True) == {"ignite": True}
    assert features_of(tmp_path, IGNITE_ENABLED=True, GOOGLE_CLIENT_ID="   ") == {"ignite": True}
    # The id is public: the page signs in to Google with it, and reads Drive itself. No secret is kept here.
    on = {"ignite": True, "drive": {"client_id": "123-abc.apps.googleusercontent.com"}}
    assert features_of(tmp_path, IGNITE_ENABLED=True, GOOGLE_CLIENT_ID=" 123-abc.apps.googleusercontent.com ") == on
    # Teachers use the button, not only admins.
    assert features_of(tmp_path, TEACHER, IGNITE_ENABLED=True, GOOGLE_CLIENT_ID="123-abc.apps.googleusercontent.com") == on
    # With IGNITE off it is as if Drive did not exist.
    assert features_of(tmp_path, GOOGLE_CLIENT_ID="123-abc.apps.googleusercontent.com") == {"ignite": False}


def test_a_stand_in_for_google_is_used_only_when_it_is_on_this_machine(tmp_path):
    stand_in = features_of(tmp_path, IGNITE_ENABLED=True, GOOGLE_FAKE_URL="http://localhost:8790/")["drive"]
    assert stand_in == {"client_id": "stand-in", "script_url": "http://localhost:8790/gsi/client",
                        "api_url": "http://localhost:8790/drive/v3"}
    both = features_of(tmp_path, IGNITE_ENABLED=True, GOOGLE_CLIENT_ID="abc", GOOGLE_FAKE_URL="http://127.0.0.1:8790")
    assert both["drive"]["client_id"] == "abc" and both["drive"]["script_url"] == "http://127.0.0.1:8790/gsi/client"
    # An address anywhere else would load that site's script into the page: it is ignored.
    assert features_of(tmp_path, IGNITE_ENABLED=True, GOOGLE_FAKE_URL="https://example.com") == {"ignite": True}
    elsewhere = features_of(tmp_path, IGNITE_ENABLED=True, GOOGLE_CLIENT_ID="abc", GOOGLE_FAKE_URL="http://localhost.example.com")
    assert elsewhere == {"ignite": True, "drive": {"client_id": "abc"}}
    assert features_of(tmp_path, GOOGLE_FAKE_URL="http://localhost:8790") == {"ignite": False}


def test_a_stand_in_left_on_a_real_server_does_not_switch_drive_on(tmp_path):
    """The page there is at another address than localhost, so the stand-in cannot work: it is left out."""
    def features_at(address, **settings):
        client = make_app(tmp_path, IGNITE_ENABLED=True, **settings).test_client()
        return client.get("/api/me", headers=ADMIN, base_url=address).json["features"]

    assert features_at("https://omr.example.org", GOOGLE_FAKE_URL="http://localhost:8790") == {"ignite": True}
    assert features_at("https://omr.example.org", GOOGLE_FAKE_URL="http://localhost:8790", GOOGLE_CLIENT_ID="abc") == {
        "ignite": True, "drive": {"client_id": "abc"}}
    # On this machine, by any of its names, it is used.
    for address in ("http://localhost:8000", "http://127.0.0.1:8000", "http://[::1]:8000"):
        assert "script_url" in features_at(address, GOOGLE_FAKE_URL="http://localhost:8790")["drive"]
