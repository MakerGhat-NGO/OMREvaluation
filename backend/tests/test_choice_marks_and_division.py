"""The call on 17 December: questions with marks for each choice ("how sure are you": A 4, B 3, C 2, D 1),
and a division next to every grade."""
import csv
import io

import pytest

from omr import is_right, most_marks, question_marks, score_answers

from .conftest import ADMIN, make_app
from .test_api import make_test, upload
from .test_ignite import checked_sheet, patch_sheet, session, submit_error

SURE = {"A": 4, "B": 3, "C": 2, "D": 1}


@pytest.fixture()
def app(tmp_path):
    return make_app(tmp_path)


def plain_marks(answers, key, but=()):
    """Right answers of a 1-mark key, leaving out some questions."""
    return sum(1 for q, a in key.items() if q not in but and is_right(answers.get(q) or "", a))


# ---- marking --------------------------------------------------------------------------------

def test_one_bubble_earns_its_choices_marks_and_blank_or_two_earn_nothing():
    assert question_marks("B", "A", SURE) == 3
    assert question_marks("A", "A", SURE) == 4
    assert question_marks("E", "A", SURE) == 0           # a choice with no marks
    assert question_marks("", "A", SURE, marks_unmarked=1) == 0
    assert question_marks("AB", "A", SURE, marks_incorrect=-1) == 0
    assert question_marks("", "A", None, marks_unmarked=0.5) == 0.5
    key = {"q1": "B", "q2": "A"}
    assert score_answers({"q1": "B", "q2": "C"}, key, choice_marks={"q2": SURE}) == 1 + 2
    assert most_marks(key, 1, {"q2": SURE}) == 1 + 4
    assert most_marks(key, 2) == 4


def test_a_key_keeps_the_marks_of_each_choice_and_its_best_choice_as_the_answer(client):
    plain = make_test(client)
    t = make_test(client, choice_marks={"q50": {"a": 1, "B": 3, "C": "2", "D": 4}})
    assert t["choice_marks"] == {"q50": {"A": 1, "B": 3, "C": 2, "D": 4, "E": 0}}
    assert t["answer_key"]["q50"] == "D"                    # the best choice
    # Read with that key: q50 earns its choice's marks, every other question as before.
    s = upload(client, session(client, t)["id"], "filled_sheet.jpg")[0]
    marked = s["answers"]["q50"]
    expected = plain_marks(s["answers"], plain["answer_key"], but=("q50",)) + t["choice_marks"]["q50"].get(marked, 0)
    assert s["score"] == expected
    batch = client.get(f"/api/batches/{s['batch_id']}", headers=ADMIN).json
    assert batch["max_score"] == 49 + 4
    # Kept when the key is saved again without them, and taken off when sent empty.
    r = client.put(f"/api/tests/{t['id']}", json={"name": "Endline Oct 2"}, headers=ADMIN)
    assert r.json["choice_marks"]["q50"]["D"] == 4
    r = client.put(f"/api/tests/{t['id']}", json={"choice_marks": {}}, headers=ADMIN)
    assert r.json["choice_marks"] == {}


@pytest.mark.parametrize("marks, problem", [
    ({"q3": {"F": 2}}, "the choices of q3 must be among ABCDE"),
    ({"q3": {"A": "lots"}}, "the marks for A in q3 must be a number"),
    ({"q3": {"A": 500}}, "the marks for A in q3 must be between -100 and 100"),
    ({"q3": {}}, "give the marks for each choice of q3"),
])
def test_choice_marks_are_checked(client, marks, problem):
    r = client.post("/api/tests", json={"name": "Sure", "question_count": 10, "options": "ABCDE",
                                        "answer_key": {f"q{i}": "A" for i in range(1, 11)}, "choice_marks": marks},
                    headers=ADMIN)
    assert r.status_code == 400 and r.json["error"] == problem


def test_a_question_past_the_last_one_loses_its_choice_marks(client):
    r = client.post("/api/tests", json={"name": "Sure", "question_count": 10, "options": "ABCD",
                                        "answer_key": {f"q{i}": "A" for i in range(1, 11)},
                                        "choice_marks": {"q12": SURE, "q10": SURE}}, headers=ADMIN)
    assert r.status_code == 201 and list(r.json["choice_marks"]) == ["q10"]


def test_new_choice_marks_mark_open_sessions_again_but_not_approved_ones(client):
    t = make_test(client)
    open_one = session(client, t, name="Hill School")
    done = session(client, t, name="Lotus Primary School")
    a = checked_sheet(client, open_one, Name="Asha Kale")
    b = checked_sheet(client, done, Name="Ravi More")
    assert submit_error(client, done) == 200
    assert client.post(f"/api/batches/{done['id']}/approve", json={}, headers=ADMIN).status_code == 200
    before = a["score"]
    assert b["score"] == before

    marked = a["answers"]["q50"]
    marks = {letter: 10 if letter == marked else 0 for letter in "ABCDE"}
    r = client.put(f"/api/tests/{t['id']}", json={"choice_marks": {"q50": marks}}, headers=ADMIN)
    assert r.status_code == 200
    now = {x["id"]: x["score"] for x in client.get(f"/api/batches/{open_one['id']}/sheets", headers=ADMIN).json}
    was_right = is_right(marked, t["answer_key"]["q50"])
    assert now[a["id"]] == before - was_right + 10
    kept = client.get(f"/api/batches/{done['id']}/sheets", headers=ADMIN).json
    assert kept[0]["score"] == before                     # approved: as it was


def test_a_question_with_choice_marks_counts_for_no_skill(client):
    t = make_test(client, choice_marks={"q50": SURE})
    client.put(f"/api/tests/{t['id']}/ignite", json={"skill_map": {"q49": "Logic", "q50": "Logic"}}, headers=ADMIN)
    s = upload(client, session(client, t)["id"], "filled_sheet.jpg")[0]
    sheets = client.get(f"/api/batches/{s['batch_id']}/sheets", headers=ADMIN).json
    assert sheets[0]["skills"][0]["total"] == 1
    assert client.get(f"/api/tests/{t['id']}", headers=ADMIN).json["skill_map"] == {"q49": "Logic", "q50": "Logic"}


# ---- division ---------------------------------------------------------------------------------

@pytest.mark.parametrize("typed, kept", [("a", "A"), ("Div A", "A"), ("Division-B", "B"), ("section c", "C"),
                                         (" 7 A ", "7 A"), ("Rose", "Rose"), ("b", "B"), ("Yellow house", "Yellow house")])
def test_a_division_is_kept_in_one_spelling(client, typed, kept):
    assert session(client, make_test(client), division=typed)["division"] == kept


def test_the_division_of_each_student_is_the_sessions_unless_typed(client):
    b = session(client, make_test(client), division="A")
    s = checked_sheet(client, b, Name="Asha Kale")
    assert s["division"] == "A"
    r = patch_sheet(client, s, division="div b")
    assert r.status_code == 200 and r.json["division"] == "B"
    assert {"what": "Division", "from": "A", "to": "B"} in r.json["changes"][-1]["changes"]
    # The session's own division again puts the student back with the session.
    assert patch_sheet(client, s, division="A").json["division"] == "A"
    client.patch(f"/api/batches/{b['id']}", json={"division": "C"}, headers=ADMIN)
    assert client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json[0]["division"] == "C"
    row = next(csv.DictReader(io.StringIO(
        client.get(f"/api/batches/{b['id']}/results.csv", headers=ADMIN).data.decode("utf-8-sig"))))
    assert row["Grade"] == "7" and row["Division"] == "C"
    assert client.get("/api/places", headers=ADMIN).json["divisions"] == ["C"]


def test_two_divisions_are_two_students(client):
    b = session(client, make_test(client))
    first = checked_sheet(client, b, Name="Asha Kale")
    second = checked_sheet(client, b, Name="Asha Kale")
    assert submit_error(client, b).startswith("2 papers look like")
    patch_sheet(client, first, division="A")
    patch_sheet(client, second, division="B")
    assert submit_error(client, b) == 200
    listed = client.get("/api/ignite/submitted/students?status=waiting", headers=ADMIN).json["rows"]
    assert sorted(r["division"] for r in listed) == ["A", "B"] and all(not r["duplicate"] for r in listed)


def test_without_a_division_a_paper_needs_none(client):
    b = session(client, make_test(client))
    checked_sheet(client, b, Name="Asha Kale")
    assert submit_error(client, b) == 200
