"""IGNITE: the admin "Data" page: every submitted batch as a table of students, in the master sheet's order,
with filters, a strip of numbers, and downloads in the master's columns. All names here are made up."""
import csv
import io

import pytest

from .conftest import ADMIN, TEACHER, make_app
from .test_api import make_state, make_test, upload
from .test_ignite import DETAILS, patch_sheet, teacher  # noqa: F401  (teacher is a fixture)

BASE = "/api/ignite/submitted"


@pytest.fixture()
def app(tmp_path):
    return make_app(tmp_path, IGNITE_ENABLED=True)


def submit(client, test, state, name, students, headers=ADMIN, **details):
    """A batch with one checked sheet for each (name, gender) in students, submitted. Details are the
    session's: district, block, school, grade, assessed_on."""
    b = client.post("/api/batches", headers=headers,
                    json={"test_id": test["id"], "state_id": state["id"], "name": name, **{**DETAILS, **details}}).json
    sheets = []
    for student, gender in students:
        s = upload(client, b["id"], "filled_sheet.jpg", headers=headers)[0]
        sheets.append(patch_sheet(client, s, headers=headers, confirm=True,
                                  fields={"Name": student, "gender": gender}).json)
    came = {"students_reached": len(students), "girls_reached": sum(1 for _, g in students if g == "Female")}
    assert client.patch(f"/api/batches/{b['id']}", json=came, headers=headers).status_code == 200
    r = client.post(f"/api/batches/{b['id']}/submit", headers=headers)
    assert r.status_code == 200, r.json
    return b, sheets


@pytest.fixture()
def data(client, teacher):
    """Three sessions. Ramnagar 7 (Admin): two students. Yeola 6 (the teacher): one student. Ramnagar again, a
    day later: a student with the name, school and grade of the first one."""
    t = make_test(client)
    client.put(f"/api/tests/{t['id']}/ignite", headers=ADMIN,
               json={"skill_map": {"q1": "Scientific Reasoning & Application", "q2": "Engineering Design & Innovation",
                                   "q3": "Scientific Reasoning & Application", "q4": "Made Up Skill"}})
    state = make_state(client)
    one = submit(client, t, state, "Ramnagar 7", [("Asha Kale", "Female"), ("Ravi More", "Male")],
                 school="ZP Ramnagar", grade="7", assessed_on="2026-11-02", block="Dindori")
    two = submit(client, t, state, "Yeola 6", [("Asha Kale", "Female")], headers=TEACHER,
                 school="ZP Kesarwadi", grade="6", assessed_on="2026-11-03", block="Yeola")
    three = submit(client, t, state, "Ramnagar 7 again", [("Asha Kale", "Female")],
                   school="ZP Ramnagar", grade="7", assessed_on="2026-11-04", block="Dindori")
    return {"test": t, "state": state, "one": one, "two": two, "three": three}


def students(client, query="", headers=ADMIN):
    r = client.get(f"{BASE}/students{query}", headers=headers)
    assert r.status_code == 200, r.json
    return r.json


# ---- who may -------------------------------------------------------------------------------------

def test_switched_off_the_addresses_are_not_there(tmp_path):
    client = make_app(tmp_path).test_client()
    for path in ("sessions", "students", "students.csv", "students.xlsx"):
        assert client.get(f"{BASE}/{path}", headers=ADMIN).status_code == 404


def test_only_admins_see_the_table(client, teacher):
    for path in ("sessions", "students", "students.csv", "students.xlsx"):
        assert client.get(f"{BASE}/{path}").status_code == 401
        assert client.get(f"{BASE}/{path}", headers=TEACHER).status_code == 403
    assert client.get(f"{BASE}/students", headers=ADMIN).status_code == 200


# ---- the table -----------------------------------------------------------------------------------

def test_the_table_has_a_row_for_each_student_in_the_masters_order(client, data):
    got = students(client)
    assert got["total"] == 4 and got["questions"] == 50
    rows = got["rows"]
    assert [r["n"] for r in rows] == [1, 2, 3, 4]
    # By day of the test, then the order they were checked in.
    assert [(r["assessed_on"], r["student"]) for r in rows] == [
        ("2026-11-02", "Asha Kale"), ("2026-11-02", "Ravi More"), ("2026-11-03", "Asha Kale"), ("2026-11-04", "Asha Kale")]
    first = rows[0]
    assert (first["state"], first["district"], first["block"], first["school"], first["grade"], first["gender"],
            first["fellow"], first["session"]) == ("Maharashtra", "Nashik", "Dindori", "ZP Ramnagar", "7", "Female",
                                                   "Admin", "Ramnagar 7")
    assert rows[2]["fellow"] == "Teacher" and rows[2]["school"] == "ZP Kesarwadi" and rows[2]["grade"] == "6"
    # The master's Percentage: the marks over the most marks, with no activity score in it.
    assert first["max_score"] == 50 and first["percent"] == pytest.approx(first["score"] / 50)
    assert len(first["answers"]) == 50 and len(first["marks"]) == 50 and sum(first["marks"]) == first["score"]
    assert set(first["skills"]) <= {"Scientific Reasoning & Application", "Engineering Design & Innovation", "Made Up Skill"}
    # Nothing used only for filtering is sent.
    assert not [k for k in first if k.startswith("_")]


def test_a_correction_after_the_scan_is_shown_with_what_the_scan_read(client, data):
    asha, ravi = students(client)["rows"][:2]
    # Both names were typed over what the scan read; Ravi's gender was changed as well.
    assert asha["changed"] == ["Name"] and asha["was"] == {"student": "ASHA PATIL"}
    assert ravi["changed"] == ["Name", "gender"] and ravi["was"] == {"student": "ASHA PATIL", "gender": "Female"}
    assert students(client, "?flag=changed")["total"] == 4
    # An activity score filled in for the first time is typing, not a correction (the key takes one from now).
    client.put(f"/api/tests/{data['test']['id']}/ignite", headers=ADMIN, json={"hands_on_max": 5})
    sheet = data["one"][1][0]
    assert patch_sheet(client, sheet, hands_on_score=4).status_code == 200
    got = students(client)["rows"][0]
    assert got["hands_on"] == 4 and got["changed"] == ["Name"]
    # Replacing it is.
    patch_sheet(client, sheet, hands_on_score=3)
    got = students(client)["rows"][0]
    assert got["changed"] == ["Name", "Hands-on score"] and got["was"]["hands_on"] == 4


def test_the_same_name_school_and_grade_is_marked_as_a_possible_duplicate(client, data):
    rows = students(client)["rows"]
    # Asha Kale of Ramnagar 7 is there twice. The one at Yeola is another school and grade.
    assert [(r["school"], r["duplicate"]) for r in rows if r["student"] == "Asha Kale"] == [
        ("ZP Ramnagar", 1), ("ZP Kesarwadi", 0), ("ZP Ramnagar", 1)]
    got = students(client, "?flag=duplicate")
    assert got["total"] == 2 and {r["session"] for r in got["rows"]} == {"Ramnagar 7", "Ramnagar 7 again"}


def test_filters_narrow_the_table(client, data):
    assert students(client, "?district=NASHIK")["total"] == 4
    assert students(client, "?block=yeola")["total"] == 1
    assert students(client, "?fellow=teacher@example.org")["total"] == 1
    assert students(client, "?grade=7")["total"] == 3
    assert students(client, "?grade=6th")["total"] == 1                     # 6th is grade 6, as everywhere
    assert students(client, "?school=zp%20ramnagar")["total"] == 3
    assert students(client, "?q=ravi")["total"] == 1
    assert students(client, "?from=2026-11-03")["total"] == 2
    assert students(client, "?to=2026-11-02")["total"] == 2
    assert students(client, "?from=2026-11-03&to=2026-11-03&grade=6")["total"] == 1
    assert students(client, f"?session={data['two'][0]['id']}")["total"] == 1
    assert students(client, "?block=nowhere")["total"] == 0
    # One page at a time, numbered from the first row of the whole list.
    page = students(client, "?limit=2&offset=1")
    assert page["total"] == 4 and [r["n"] for r in page["rows"]] == [2, 3]


def test_only_submitted_batches_are_in_the_table(client, data):
    b = client.post("/api/batches", headers=ADMIN, json={"test_id": data["test"]["id"], "state_id": data["state"]["id"],
                                                         "name": "Still with the teacher", **DETAILS}).json
    upload(client, b["id"], "filled_sheet.jpg")
    assert students(client)["total"] == 4
    # An admin who opens a batch again takes it off the table until it is submitted again.
    client.post(f"/api/batches/{data['two'][0]['id']}/reopen", headers=ADMIN)
    assert students(client)["total"] == 3


def test_a_sheet_left_out_is_hidden_unless_asked_for(client, data):
    sheet = data["one"][1][1]
    assert patch_sheet(client, sheet, left_out=True).status_code == 200
    assert students(client)["total"] == 3
    left = students(client, "?flag=left_out")
    assert left["total"] == 1 and left["rows"][0]["student"] == "Ravi More" and left["rows"][0]["left_out"]
    # A student left out is not counted in a duplicate pair.
    patch_sheet(client, data["three"][1][0], left_out=True)
    assert students(client, "?flag=duplicate")["total"] == 0


def test_a_student_without_a_gender_is_not_missing_something(client, data):
    """A gender on each paper is optional since the call on 1 December: an empty one is shown, not flagged."""
    sheet = data["two"][1][0]
    assert patch_sheet(client, sheet, fields={"gender": ""}).status_code == 200
    assert students(client, "?flag=missing")["total"] == 0
    row = next(r for r in students(client)["rows"] if r["sheet_id"] == sheet["id"])
    assert row["gender"] == "" and row["missing"] == []


# ---- the sessions and the strip of numbers -----------------------------------------------------------

def test_the_sessions_and_the_strip_of_numbers(client, data):
    client.patch(f"/api/batches/{data['one'][0]['id']}", headers=ADMIN, json={"students_reached": 30, "girls_reached": 12})
    r = client.get(f"{BASE}/sessions", headers=ADMIN)
    assert r.status_code == 200
    sessions, totals, options = r.json["sessions"], r.json["totals"], r.json["options"]
    # The latest submission first.
    assert [(s["name"], s["papers"]) for s in sessions] == [("Ramnagar 7 again", 1), ("Yeola 6", 1), ("Ramnagar 7", 2)]
    one = sessions[2]
    # Every paper has a gender, so the girls who completed the assessment are counted, whatever was typed.
    assert (one["girls_on_papers"], one["boys_on_papers"], one["students_reached"], one["girls_reached"]) == (1, 1, 30, 1)
    assert one["changed"] == 2 and one["duplicates"] == 1 and one["missing"] == 0 and one["fellow"] == "Admin"
    assert totals["sessions"] == 3 and totals["students"] == 4 and totals["came"] == 32
    # Girls % (the call on 1 December): the girls who completed the assessment over the papers.
    assert totals["girls_percent"] == pytest.approx(3 / 4)
    assert totals["girls_on_papers"] == 3 and totals["boys_on_papers"] == 1 and totals["duplicates"] == 2
    assert options["districts"] == ["Nashik"] and options["grades"] == ["6", "7"]
    assert [b["block"] for b in options["blocks"]] == ["Dindori", "Yeola"]
    assert options["schools"] == ["ZP Kesarwadi", "ZP Ramnagar"]
    assert [f["name"] for f in options["fellows"]] == ["Admin", "Teacher"]
    assert sum(f["students"] for f in options["fellows"]) == 4   # how many students each one assessed
    assert options["days"] == {"first": "2026-11-02", "last": "2026-11-04"}
    # The filters apply to the sessions too, but the boxes keep offering everything.
    r = client.get(f"{BASE}/sessions?block=Yeola", headers=ADMIN).json
    assert [s["name"] for s in r["sessions"]] == ["Yeola 6"] and r["totals"]["students"] == 1
    assert len(r["options"]["blocks"]) == 2


# ---- the download ----------------------------------------------------------------------------------

MASTER = ["Sr No", "State", "District", "Block", "Cluster (if get)", "Date of assessment (if available)", "Fellow Name",
          "School Name", "Student Name", "Gender", "Grade", "Hand-on Activity Score", "Assessment Score"]


def test_the_csv_has_the_masters_columns(client, data):
    r = client.get(f"{BASE}/students.csv", headers=ADMIN)
    assert r.status_code == 200 and "attachment" in r.headers["Content-Disposition"]
    rows = list(csv.reader(io.StringIO(r.data.decode("utf-8-sig"))))
    header = rows[0]
    assert header[:13] == MASTER
    assert header[13:63] == [f"q{i}" for i in range(1, 51)]
    # The master's Total Score and Percentage, then the skills it has, then what the app adds.
    assert header[63:65] == ["Total Score", "Percentage"]
    assert header[65:68] == ["Scientific Reasoning & Application", "Engineering Design & Innovation", "Made Up Skill"]
    assert header[68:] == ["Percentage with activity", "Changed after the scan", "Possible duplicate", "Session", "Scan file",
                           "Where from", "Saved score in the old sheet"]
    assert len(rows) == 5
    row = dict(zip(header, rows[1]))
    assert row["Sr No"] == "1" and row["Student Name"] == "Asha Kale" and row["Date of assessment (if available)"] == "2026-11-02"
    assert row["Percentage"].endswith("%") and row["Possible duplicate"] == "yes" and row["Changed after the scan"] == "Name"
    assert row["Where from"] == "App" and row["Saved score in the old sheet"] == ""
    # The filters apply to the download.
    only = list(csv.reader(io.StringIO(client.get(f"{BASE}/students.csv?block=Yeola", headers=ADMIN).data.decode("utf-8-sig"))))
    assert len(only) == 2 and only[1][header.index("Fellow Name")] == "Teacher" and only[1][0] == "1"


def test_a_name_that_looks_like_a_formula_stays_text(client, data):
    patch_sheet(client, data["two"][1][0], fields={"Name": "=1+1"})
    csv_text = client.get(f"{BASE}/students.csv", headers=ADMIN).data.decode("utf-8-sig")
    assert "'=1+1" in csv_text and ",=1+1," not in csv_text
    from openpyxl import load_workbook
    ws = load_workbook(io.BytesIO(client.get(f"{BASE}/students.xlsx", headers=ADMIN).data)).active
    cell = next(c for c in ws["I"] if c.value == "=1+1")
    assert cell.data_type == "s"


def test_the_workbook_keeps_dates_percentages_and_the_header(client, data):
    from datetime import datetime
    from openpyxl import load_workbook
    r = client.get(f"{BASE}/students.xlsx", headers=ADMIN)
    assert r.status_code == 200 and r.mimetype.endswith("spreadsheetml.sheet")
    ws = load_workbook(io.BytesIO(r.data)).active
    header = [c.value for c in ws[1]]
    assert header[:13] == MASTER and ws.freeze_panes == "A2" and ws.max_row == 5
    assert ws["A1"].font.bold
    day = ws.cell(row=2, column=header.index("Date of assessment (if available)") + 1)
    assert isinstance(day.value, datetime) and day.value.date().isoformat() == "2026-11-02"
    percent = ws.cell(row=2, column=header.index("Percentage") + 1)
    assert percent.number_format == "0.0%" and 0 <= percent.value <= 1


# ---- approval and the students reached (the call on 1 December) -------------------------------------

def test_the_sessions_say_whether_the_admin_approved_them(client, data):
    one = data["one"][0]["id"]
    assert client.post(f"/api/batches/{one}/approve", headers=ADMIN).status_code == 200
    r = client.get(f"{BASE}/sessions", headers=ADMIN).json
    assert r["totals"]["approved"] == 1 and r["totals"]["waiting"] == 2
    assert [s["approved_by"] for s in r["sessions"] if s["id"] == one] == ["admin@example.org"]
    assert students(client, "?status=approved")["total"] == 2
    assert students(client, "?status=waiting")["total"] == 2


def test_the_admin_types_the_students_reached_in_each_block(client, data, teacher):
    """A box for the total reached in a block; the students assessed are counted from the papers."""
    blocks = {b["block"]: b for b in client.get(f"{BASE}/reach", headers=ADMIN).json["blocks"]}
    assert set(blocks) == {"Dindori", "Yeola"}
    assert (blocks["Dindori"]["assessed"], blocks["Dindori"]["came"], blocks["Dindori"]["students_reached"]) == (3, 3, None)
    body = {"district": DETAILS["district"], "block": "dindori ", "students_reached": 273}
    assert client.put(f"{BASE}/reach", json=body, headers=teacher).status_code == 403
    assert client.put(f"{BASE}/reach", json={**body, "students_reached": 2.5}, headers=ADMIN).status_code == 400
    assert client.put(f"{BASE}/reach", json=body, headers=ADMIN).status_code == 200
    blocks = {b["block"]: b for b in client.get(f"{BASE}/reach", headers=ADMIN).json["blocks"]}
    assert blocks["Dindori"]["students_reached"] == 273 and len(blocks) == 2
    # A block with no papers yet can be typed too; empty clears it.
    client.put(f"{BASE}/reach", json={"district": "Nashik", "block": "Satana", "students_reached": 40}, headers=ADMIN)
    assert {b["block"] for b in client.get(f"{BASE}/reach", headers=ADMIN).json["blocks"]} == {"Dindori", "Yeola", "Satana"}
    client.put(f"{BASE}/reach", json={**body, "students_reached": ""}, headers=ADMIN)
    blocks = {b["block"]: b for b in client.get(f"{BASE}/reach", headers=ADMIN).json["blocks"]}
    assert blocks["Dindori"]["students_reached"] is None
