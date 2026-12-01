"""IGNITE: the old master sheet (the students up to 3 November) loaded into the admin Data page. The workbooks
here are made up, with the quirks of the team's real sheet: two date columns, day and month swapped, a wrong
year, text dates, "Make" for a gender, an activity score of "No", answers like "A, B" and BLANK, a short row,
spellings of a state and a block, a student on both tabs under another grade, and Marathi names."""
import csv
import io
from datetime import date, datetime

import pytest

from server.ignite_old import (OldSheetError, answer_of, gender_of, prefers_swapped, read_day, read_master,
                               spellings)
from server.ignite_submitted import SKILLS

from .conftest import ADMIN, TEACHER, make_app
from .test_ignite import teacher  # noqa: F401  (a fixture)
from .test_ignite_submitted import BASE, data, students  # noqa: F401  (data is a fixture)

LIST_HEADER = ["Sr No.", "Data Source", "State", "District", "Block", "Fellow Name", "School Name", "Student Name", "Gender",
               "Grade", "Hand-on Activity Score", "Assessment Score", "Assessment score Manual", *SKILLS,
               "Assessment Percent", "Performance band", "Top 5% Category", "Top 1 % Category", "Remark"]
ANSWER_HEADER = ["Sr  No", "State", "District", "Block", "Cluster (if get)", "Date of assessment (if available)",
                 "Fellow Name", "School Name", "Student Name", "Gender", "Grade", "Hand-on Activity Score",
                 "Assessment Score", *[f"q{i}" for i in range(1, 26)], "Total Score", "Percentage", "Source_File", "gi",
                 "Cluster", "Date of assessment", *[f"A{i}" for i in range(1, 26)], "OMR Assessment Score"]
EARLY, LATER = "18 Sept to 2 Nov", "Upto 17 Sept"


@pytest.fixture()
def app(tmp_path):
    return make_app(tmp_path, IGNITE_ENABLED=True)


def lrow(source, state, district, block, fellow, school, student, gender, grade, hands, saved, manual, skills=None, cut=None):
    """A row of the list tab (the 1,264-row tab of the real sheet). cut keeps only that many cells: a short row."""
    row = [None, source, state, district, block, fellow, school, student, gender, grade, hands, saved, manual,
           *(skills or [0.5] * 6), None, None, None, None, None]
    return row[:cut] if cut else row


def arow(student, school, grade, answers=(), *, state="Maharashtra", district="Nashik", block="Dindori", fellow="Teacher",
         gender="Female", hands=None, saved=None, date1=None, date2=None, cluster1=None, cluster2=None, scan=None):
    """A row of the answers tab (the real "Combined"): 70 columns, the two date columns and the two cluster columns."""
    cells = [None] * 70
    cells[1:4] = [state, district, block]
    cells[4], cells[5], cells[6], cells[7], cells[8] = cluster1, date1, fellow, school, student
    cells[9], cells[10], cells[11], cells[12] = gender, grade, hands, saved
    cells[13:38] = (list(answers) + [""] * 25)[:25]
    cells[40], cells[42], cells[43] = scan, cluster2, date2
    return cells


def the_answers():
    mostly_b = ["B"] * 25
    return [
        # Meena: "7th" on this tab, 7.0 on the list. Her day is a date cell with day and month swapped (7 October).
        arow("MEENA JADHAV", "ZP Ramnagar", "7th", ["A", "B,C", "", "BLANK", "NA", "c"] + mostly_b[6:], saved=17,
             date2=datetime(2026, 7, 10), cluster2="Kalwadi", scan="Teacher_7_ZP Ramnagar_Dindori.pdf"),
        # Sneha: a text day with a drag-down year (2031).
        arow("Sneha Pawar", "ZP Kesarwadi", "6", ["A, B", "B0B", "BLANK"] + ["C"] * 22, date1="17/10/2031", cluster1="Ajang",
             block="Nandgaon", fellow="Rohan Gaikwad"),
        arow("Asha Kale", "ZP Ramnagar", 7, ["D"] * 25, date1="9th Sept"),
        # A day nobody can place: a date cell in January.
        arow("आशा पाटील", "जि.प. शाळा रामनगर", "8", ["A"] * 25, date2=datetime(2026, 1, 13), fellow="Admin"),
        arow("Twin Student", "ZP Yeola", None, ["E"] * 25, block="Yeola", fellow="Rohan Gaikwad", gender="Male"),
        # On the list with no grade: found again by name and school.
        arow("Late Grade", "ZP Ramnagar", "7", ["B", "A"] + [""] * 23, gender="Male"),
        # Not on the list at all.
        arow("Extra Student", "ZP Extra", "6", ["C"] * 25, saved=19, scan="extra.pdf", date1=datetime(2026, 10, 21), gender="Female"),
    ]


def the_list():
    return [
        lrow(EARLY, "Maharastra", "NASHIK", "NANDGAON", "Teacher", "ZP Ramnagar", "meena jadhav", "Make", 7.0, 4, 17, 18,
             skills=[0.75, 0.5, 0.5, 0.5, 0.5, 0.5]),
        lrow(EARLY, "Maharashtra", "Nashik", "Nandgaon", "Rohan Gaikwad", "ZP Kesarwadi", "SNEHA PAWAR", "F", "6th", "No", None, 20),
        lrow(LATER, "MAHARASHTRA", "Nashik", "Devla", "Rohan Gaikwad", "ZP Kesarwadi", "Sneha Pawar", "", None, None, 15, 15),
        lrow(LATER, "Maharashtra", "Nashik", "Yeola", "Rohan Gaikwad", "ZP Yeola", "Kiran Shinde", "Male", None, None, None, 12),
        lrow(EARLY, "Maharashtra", "Nashik", "Yeola", "Rohan Gaikwad", "ZP Yeola", "Short Row", None, None, None, None, None, cut=8),
        lrow(EARLY, "Maharashtra", "Nashik", "Dindori", "Teacher", "ZP Ramnagar", "Asha Kale", "Female", "7th", 5, 16, 16),
        lrow(EARLY, "Maharashtra", "Nashik", "Dindori", "Admin", "जि.प. शाळा रामनगर", "आशा पाटील", "Female", 8, 3, 21, 22),
        lrow(LATER, "Maharashtra", "Nashik", "Yeola", "Rohan Gaikwad", "ZP Yeola", "Twin Student", "Male", None, None, None, 14),
        lrow(LATER, "Maharashtra", "Nashik", "Yeola", "Rohan Gaikwad", "ZP Yeola", "Twin Student", "Male", None, None, None, 14),
        lrow(EARLY, "Maharashtra", "Nashik", "Dindori", "Teacher", "ZP Ramnagar", "Late Grade", "Male", None, 2, 10, 10),
    ]


def workbook(list_rows=None, answer_rows=None, tabs=("list", "answers", "top", "later"), answers_title="Combined"):
    """The made-up master as the bytes of an .xlsx. Besides the two tabs it has two the importer must leave alone:
    "Top 33" (copies of the first answers) and "Data_16th Nov" (more students than "Combined", all later)."""
    from openpyxl import Workbook
    wb = Workbook()
    wb.remove(wb.active)
    list_rows = the_list() if list_rows is None else list_rows
    answer_rows = the_answers() if answer_rows is None else answer_rows
    if "top" in tabs:
        ws = wb.create_sheet("Top 33")
        ws.append(ANSWER_HEADER)
        for row in answer_rows[:2]:
            ws.append(row)
    if "later" in tabs:
        ws = wb.create_sheet("Data_16th Nov")
        ws.append(ANSWER_HEADER)
        for i in range(12):
            ws.append(arow(f"Later Student {i}", "ZP Later", "7", ["A"] * 25))
    if "answers" in tabs:
        ws = wb.create_sheet(answers_title)
        ws.append(ANSWER_HEADER)
        for row in answer_rows:
            ws.append(row)
    if "list" in tabs:
        ws = wb.create_sheet("Combined_data_upto_2Nov")
        ws.append(LIST_HEADER)
        for row in list_rows:
            ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def load(client, content=None, headers=ADMIN, name="master.xlsx"):
    return client.post(f"{BASE}/old", headers=headers, content_type="multipart/form-data",
                       data={"file": (io.BytesIO(workbook() if content is None else content), name)})


def old_rows(client, query=""):
    return students(client, f"?source=old&limit=500{query}")["rows"]


def by_student(rows, name):
    return next(r for r in rows if r["student"] == name)


# ---- reading a day -------------------------------------------------------------------------------------

@pytest.mark.parametrize("value, swap_first, expected", [
    (datetime(2026, 7, 10), True, (date(2026, 10, 7), "swapped")),         # typed 7/10/2026, saved as 10 July
    (datetime(2026, 10, 7), False, (date(2026, 10, 7), "")),
    (datetime(2026, 10, 7), True, (date(2026, 10, 7), "")),                # July 10 is no day of the sheet
    (datetime(2026, 9, 9), True, (date(2026, 9, 9), "")),                  # 9/9 reads the same both ways
    (datetime(2026, 9, 10), True, (date(2026, 10, 9), "swapped")),         # both readings are in the days: the sheet's way wins
    (datetime(2026, 9, 10), False, (date(2026, 9, 10), "")),
    (datetime(2027, 10, 7), False, (date(2026, 10, 7), "year")),
    (datetime(2026, 1, 13), True, (None, "unplaced")),
    (datetime(2026, 12, 1), True, (None, "unplaced")),                    # neither 1 December nor 12 January is a day of the sheet
    ("17/10/2026", True, (date(2026, 10, 17), "")),
    ("17/10/2031", True, (date(2026, 10, 17), "year")),
    ("9th Sept", True, (date(2026, 9, 9), "")),
    ("10 Oct", False, (date(2026, 10, 10), "")),
    ("2026-07-10", True, (date(2026, 10, 7), "swapped")),                 # text written like a date cell
    ("5/11/2026", True, (None, "unplaced")),                              # 5 November is after the sheet's days
    ("31/09/2026", True, (None, "unplaced")),
    ("sometime", True, (None, "unplaced")),
    ("", True, (None, "")),
    (None, True, (None, "")),
])
def test_a_day_is_read_the_way_the_sheet_meant_it(value, swap_first, expected):
    assert read_day(value, swap_first) == expected


def test_a_sheet_whose_date_cells_are_swapped_is_told_apart():
    assert prefers_swapped([datetime(2026, 7, 10), datetime(2026, 8, 10), datetime(2026, 10, 9)])
    assert not prefers_swapped([datetime(2026, 10, 7), datetime(2026, 10, 8), datetime(2026, 7, 10)])
    # Cells that read both ways, or neither way, decide nothing; text never does. A day above 12 can be read one way
    # only, so a cell like 21 October says nothing about the sheet.
    assert not prefers_swapped([datetime(2026, 9, 10), datetime(2026, 1, 13), "17/10/2026", None])
    assert prefers_swapped([datetime(2026, 7, 10), datetime(2026, 10, 21), datetime(2026, 10, 22)])
    assert not prefers_swapped([])


def test_the_small_cleaning_functions():
    assert [gender_of(v) for v in ("M", "male", "Make", "F", "Female", "", None, "x")] == [
        "Male", "Male", "Male", "Female", "Female", "", "", ""]
    assert [answer_of(v) for v in ("a", "B,C", "A, B", "A/D", "BLANK", "NA", "", None, "B0B", "ABCD")] == [
        "A", "BC", "AB", "AD", "", "", "", "", "B0B", "ABCD"]
    # A place is written one way: the commonest spelling that is not all capitals; a typo is put right by its key.
    assert spellings(["NASHIK", "Nashik", "nashik ", "Nashik"]) == {"nashik": "Nashik"}
    assert spellings(["PUNE", "pune"]) == {"pune": "Pune"}
    assert spellings(["Maharastra", "MAHARASHTRA"], {"maharastra": "Maharashtra", "maharashtra": "Maharashtra"}) == {
        "maharashtra": "Maharashtra"}


# ---- reading the workbook ------------------------------------------------------------------------------

def test_the_workbook_is_read_into_students_with_what_was_found():
    parsed = read_master(io.BytesIO(workbook()))
    summary, rows = parsed["summary"], parsed["rows"]
    # Ten on the list, one only on the answers tab; the other tabs are left alone.
    assert summary["students"] == 11 and len(rows) == 11
    assert summary["sources"] == {EARLY: 6, LATER: 4, "Combined": 1}
    assert summary["tabs"] == {"list": "Combined_data_upto_2Nov", "answers": "Combined"}
    assert summary["from_answers_tab"] == 1 and summary["with_answers"] == 7 and summary["with_skills"] == 9
    assert summary["swapped_sheet"] is True
    assert summary["dates"] == {"given": 5, "placed": 4, "swapped": 1, "year_fixed": 1, "unplaced": 1, "none": 6}
    # Differ: Meena and the Marathi student. Only manual: Sneha, Kiran and both twins. Only saved: the extra student.
    assert summary["scores"] == {"differ": 2, "only_manual": 4, "only_saved": 1, "none": 1}
    assert (summary["no_grade"], summary["no_gender"], summary["no_school"]) == (6, 2, 0)
    assert [r["position"] for r in rows] == list(range(11))


def test_a_sheet_with_only_the_answers_tab_is_its_own_list():
    parsed = read_master(io.BytesIO(workbook(tabs=("answers",))))
    assert parsed["summary"]["students"] == 7 and parsed["summary"]["tabs"] == {"list": "Combined", "answers": ""}
    assert parsed["summary"]["with_answers"] == 7 and parsed["summary"]["from_answers_tab"] == 0


def test_the_answers_tab_need_not_be_called_combined():
    # Without the name the tab most of the list's students are on is the one.
    parsed = read_master(io.BytesIO(workbook(answers_title="Answers")))
    assert parsed["summary"]["tabs"]["answers"] == "Answers" and parsed["summary"]["with_answers"] == 7


def _only_notes():
    from openpyxl import Workbook
    wb = Workbook()
    wb.active.title = "Notes"
    wb.active.append(["Hello", "world"])
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def test_a_file_without_the_students_is_refused():
    with pytest.raises(OldSheetError, match="no tab with the students"):
        read_master(io.BytesIO(_only_notes()))


# ---- who may, and what a bad file does -----------------------------------------------------------------

def test_switched_off_the_addresses_are_not_there(tmp_path):
    client = make_app(tmp_path).test_client()
    assert load(client).status_code == 404
    assert client.delete(f"{BASE}/old", headers=ADMIN).status_code == 404


def test_only_admins_load_or_remove_the_old_sheet(client, teacher):
    assert client.post(f"{BASE}/old").status_code == 401
    assert client.delete(f"{BASE}/old").status_code == 401
    assert load(client, headers=TEACHER).status_code == 403
    assert client.delete(f"{BASE}/old", headers=TEACHER).status_code == 403
    assert client.get(f"{BASE}/sessions", headers=ADMIN).json["old"] is None


def test_a_file_that_is_not_the_master_is_refused_and_nothing_is_kept(client):
    said = client.post(f"{BASE}/old", headers=ADMIN, data={}).json["error"]
    assert "choose" in said
    assert "could not be read" in load(client, b"this is not a workbook", name="x.xlsx").json["error"]
    assert "no tab with the students" in load(client, _only_notes()).json["error"]
    assert "no students" in load(client, workbook(list_rows=[], answer_rows=[], tabs=("list", "answers"))).json["error"]
    assert client.get(f"{BASE}/sessions", headers=ADMIN).json["old"] is None


# ---- the table -----------------------------------------------------------------------------------------

def test_loading_the_sheet_says_what_was_found(client):
    r = load(client)
    assert r.status_code == 200, r.json
    found = r.json
    assert found["file"] == "master.xlsx" and found["by"] == "admin@example.org" and found["at"]
    assert found["students"] == 11 and found["sources"] == {EARLY: 6, LATER: 4, "Combined": 1}
    assert found["dates"]["unplaced"] == 1
    # The same is sent with the sessions, for the page.
    assert client.get(f"{BASE}/sessions", headers=ADMIN).json["old"] == found


def test_the_old_students_come_first_in_the_sheets_order_and_tidied(client, data):
    assert load(client).status_code == 200
    got = students(client, "?limit=500")
    assert got["total"] == 15 and got["questions"] == 50
    rows = got["rows"]
    assert [r["n"] for r in rows] == list(range(1, 16))
    # The old sheet first (as the sheet had them), then what the fellows submitted.
    assert [r["student"] for r in rows[:11]] == ["Meena Jadhav", "Sneha Pawar", "Sneha Pawar", "Kiran Shinde", "Short Row",
                                                 "Asha Kale", "आशा पाटील", "Twin Student", "Twin Student", "Late Grade",
                                                 "Extra Student"]
    assert [r["old"] for r in rows] == [True] * 11 + [False] * 4
    meena = rows[0]
    assert (meena["state"], meena["district"], meena["block"], meena["cluster"], meena["gender"], meena["grade"]) == (
        "Maharashtra", "Nashik", "Nandgaon", "Kalwadi", "Male", "7")
    assert meena["assessed_on"] == "2026-10-07" and meena["scan"] == "Teacher_7_ZP Ramnagar_Dindori.pdf"
    assert meena["source"] == EARLY and meena["session"] == EARLY and meena["batch_id"] == "" and meena["sheet_id"]
    # The manual score is the score; the saved one is kept; the percent is over 25 and the activity is out of 5.
    assert (meena["score"], meena["saved_score"], meena["max_score"], meena["hands_on"], meena["hands_on_max"]) == (18, 17, 25, 4, 5)
    assert meena["percent"] == pytest.approx(18 / 25) and meena["combined"] == pytest.approx(22 / 30)
    assert meena["skills"]["Logical & Computational Thinking"] == 0.75 and len(meena["skills"]) == 6
    # Answers are letters (two bubbles stay two letters), BLANK and NA are empty; nothing is marked right or wrong.
    assert meena["answers"][:7] == ["A", "BC", "", "", "", "C", "B"] and len(meena["answers"]) == 25 and meena["marks"] == []
    assert meena["said"] == {"date": "2026-07-10", "gender": "Make", "state": "Maharastra"}
    sneha = rows[1]
    assert sneha["assessed_on"] == "2026-10-17" and sneha["cluster"] == "Ajang" and sneha["hands_on"] is None
    assert sneha["said"] == {"date": "17/10/2031", "hands_on": "No"} and sneha["answers"][:4] == ["AB", "B0B", "", "C"]
    older = rows[2]
    assert older["block"] == "Deola" and older["said"] == {"block": "Devla"} and older["answers"] == []
    assert older["assessed_on"] is None and older["missing"] == ["gender", "grade"] and older["score"] == 15
    # The student on the answers tab only is there, from that tab.
    extra = rows[10]
    assert extra["source"] == "Combined" and extra["score"] == 19 and extra["saved_score"] == 19 and extra["assessed_on"] == "2026-10-21"
    # A student on both tabs under another grade is joined by name and school; the sheet's grade stays what the list says.
    late = rows[9]
    assert late["answers"][:2] == ["B", "A"] and late["grade"] == "" and late["missing"] == ["grade"]
    # A day nobody can place is empty, and the sheet's own text is kept.
    marathi = rows[6]
    assert marathi["assessed_on"] is None and marathi["said"] == {"date": "2026-01-13"} and marathi["school"] == "जि.प. शाळा रामनगर"
    # A short row has what it has.
    short = rows[4]
    assert short["score"] is None and short["percent"] is None and short["gender"] == "" and short["answers"] == []
    assert short["missing"] == ["gender", "grade"]
    # The students from the app are as they were.
    assert rows[11]["old"] is False and rows[11]["source"] == "" and rows[11]["saved_score"] is None and rows[11]["said"] == {}
    assert len(rows[11]["marks"]) == 50


def test_the_hands_on_maximum_is_the_programmes_when_it_is_set(client, data):
    load(client)
    assert client.put("/api/ignite/settings", json={"hands_on_max": 10}, headers=ADMIN).status_code == 200
    meena = by_student(old_rows(client), "Meena Jadhav")
    assert meena["hands_on_max"] == 10 and meena["combined"] == pytest.approx(22 / 35)


def test_where_from_keeps_the_old_students_or_the_apps(client, data):
    load(client)
    assert students(client, "")["total"] == 15
    assert students(client, "?source=old")["total"] == 11
    assert students(client, "?source=app")["total"] == 4
    assert students(client, "?source=nonsense")["total"] == 15
    assert students(client, "?source=old&grade=7")["total"] == 2          # Meena and Asha; the others have no grade
    assert students(client, "?grade=7")["total"] == 5
    assert students(client, "?source=old&from=2026-10-08&to=2026-10-31")["total"] == 2     # Sneha (17 Oct) and the extra student (21 Oct)
    assert students(client, "?q=sneha&source=old")["total"] == 2
    # Opening a session leaves out the old ones, which have none.
    assert students(client, f"?session={data['two'][0]['id']}")["total"] == 1


def test_the_sessions_and_the_strip_count_every_student_but_the_sessions_stay_the_apps(client, data):
    load(client)
    got = client.get(f"{BASE}/sessions", headers=ADMIN).json
    assert [s["name"] for s in got["sessions"]] == ["Ramnagar 7 again", "Yeola 6", "Ramnagar 7"]
    totals = got["totals"]
    assert (totals["sessions"], totals["students"], totals["from_app"], totals["from_old"]) == (3, 15, 4, 11)
    # The flags count over every student too; with where-from set they follow it.
    assert totals["missing"] == 6 and totals["duplicates"] == 7 and totals["changed"] == 4
    only_app = client.get(f"{BASE}/sessions?source=app", headers=ADMIN).json["totals"]
    assert (only_app["students"], only_app["from_old"], only_app["missing"], only_app["duplicates"]) == (4, 0, 0, 2)
    only_old = client.get(f"{BASE}/sessions?source=old", headers=ADMIN).json
    assert only_old["sessions"] == [] and only_old["totals"]["sessions"] == 0 and only_old["totals"]["students"] == 11
    # An average is over the students who have a score: the short row has none.
    assert only_old["totals"]["average_percent"] == pytest.approx((18 + 20 + 15 + 12 + 16 + 22 + 14 + 14 + 10 + 19) / 10 / 25)


def test_the_filter_boxes_offer_the_old_places_schools_and_fellows(client, data):
    load(client)
    options = client.get(f"{BASE}/sessions", headers=ADMIN).json["options"]
    assert options["districts"] == ["Nashik"]
    assert [b["block"] for b in options["blocks"]] == ["Deola", "Dindori", "Nandgaon", "Yeola"]
    assert "ZP Extra" in options["schools"] and "जि.प. शाळा रामनगर" in options["schools"]
    # A fellow with an account is one choice, by email, however the sheet spells their name; one without is by name.
    # With how many students each one assessed.
    assert options["fellows"] == [{"email": "admin@example.org", "name": "Admin", "students": 4},
                                  {"email": "Rohan Gaikwad", "name": "Rohan Gaikwad", "students": 6},
                                  {"email": "teacher@example.org", "name": "Teacher", "students": 5}]
    assert students(client, "?fellow=Rohan%20Gaikwad")["total"] == 6
    assert students(client, "?fellow=rohan%20%20gaikwad")["total"] == 6
    assert students(client, "?fellow=teacher@example.org")["total"] == 5      # four old students and the app's Yeola session
    assert students(client, "?fellow=admin@example.org&source=old")["total"] == 1
    assert options["grades"] == ["6", "7", "8"]


def test_a_student_on_the_old_sheet_and_in_the_app_is_a_possible_duplicate(client, data):
    load(client)
    got = students(client, "?flag=duplicate&limit=500")
    # Sneha and the twins (each pair), and the old Asha with the Asha of the app's two sessions at the same school and
    # grade (each has two others). The Asha of another school and grade is not one.
    assert sorted((r["student"], r["old"], r["duplicate"]) for r in got["rows"]) == sorted([
        ("Sneha Pawar", True, 1), ("Sneha Pawar", True, 1), ("Twin Student", True, 1), ("Twin Student", True, 1),
        ("Asha Kale", True, 2), ("Asha Kale", False, 2), ("Asha Kale", False, 2)])
    # A grade nobody filled in could be any: the old Sneha without one matches the Sneha of grade 6.
    assert got["total"] == 7


def test_the_flags_follow_the_old_sheet_where_it_has_them(client, data):
    load(client)
    assert students(client, "?flag=changed&source=old")["total"] == 0
    assert students(client, "?flag=hand&source=old")["total"] == 0
    assert students(client, "?flag=left_out")["total"] == 0
    missing = students(client, "?flag=missing&source=old&limit=500")
    assert missing["total"] == 6 and all(r["old"] for r in missing["rows"])
    assert students(client, "?flag=missing&source=app")["total"] == 0


def test_loading_the_sheet_changes_nothing_the_dashboard_counts(client, data):
    before = client.get("/api/ignite/overview", headers=ADMIN).json
    load(client)
    assert client.get("/api/ignite/overview", headers=ADMIN).json == before


def test_loading_again_replaces_the_earlier_load_and_remove_takes_it_out(client, data):
    load(client)
    smaller = workbook(list_rows=the_list()[:2], answer_rows=the_answers()[:2], tabs=("list", "answers"))
    again = load(client, smaller, name="second.xlsx")
    assert again.status_code == 200 and again.json["students"] == 2 and again.json["file"] == "second.xlsx"
    assert students(client, "?source=old")["total"] == 2 and students(client)["total"] == 6
    assert client.delete(f"{BASE}/old", headers=ADMIN).status_code == 204
    assert students(client)["total"] == 4
    got = client.get(f"{BASE}/sessions", headers=ADMIN).json
    assert got["old"] is None and got["totals"]["from_old"] == 0
    # Removing when nothing is loaded is not an error.
    assert client.delete(f"{BASE}/old", headers=ADMIN).status_code == 204


def test_marathi_names_survive_the_database_and_the_downloads(client):
    load(client)
    row = by_student(old_rows(client), "आशा पाटील")
    assert row["school"] == "जि.प. शाळा रामनगर" and row["fellow"] == "Admin"
    csv_text = client.get(f"{BASE}/students.csv", headers=ADMIN).data.decode("utf-8-sig")
    assert "आशा पाटील" in csv_text and "जि.प. शाळा रामनगर" in csv_text


def test_no_text_is_longer_than_its_column(app, tmp_path):
    """SQLite takes any length, Azure SQL refuses the save: so every text of the sheet (and the file's name) is cut
    to the length of its column. A sheet whose cells are all far too long loads, and nothing stored is too long."""
    import sqlite3
    from server.models import IgniteOldImport, IgniteOldRow

    long = "x" * 600
    listed = [lrow(long, long, long, long, long, long, long, "Female", "7", 3, 10, 12)]
    answered = [arow(long, long, "7", ["A"] * 25, state=long, district=long, block=long, fellow=long, cluster1=long, scan=long)]
    r = load(app.test_client(), workbook(list_rows=listed, answer_rows=answered), name=long + ".xlsx")
    assert r.status_code == 200 and r.json["students"] == 1
    db = sqlite3.connect(str(tmp_path / "test.db"))
    checked = 0
    for table in (IgniteOldRow, IgniteOldImport):
        for column in table.__table__.columns:
            length = getattr(column.type, "length", None)
            if length:
                longest = db.execute(f"select max(length({column.name})) from {table.__tablename__}").fetchone()[0] or 0
                assert longest <= length, (table.__tablename__, column.name, longest, length)
                checked += 1
    assert checked >= 12                                                  # the text columns of both tables were looked at


# ---- the download --------------------------------------------------------------------------------------

def test_the_download_has_the_old_students_with_where_they_came_from(client, data):
    load(client)
    r = client.get(f"{BASE}/students.csv", headers=ADMIN)
    rows = list(csv.reader(io.StringIO(r.data.decode("utf-8-sig"))))
    header = rows[0]
    assert header[:13] == ["Sr No", "State", "District", "Block", "Cluster (if get)", "Date of assessment (if available)",
                           "Fellow Name", "School Name", "Student Name", "Gender", "Grade", "Hand-on Activity Score", "Assessment Score"]
    assert header[-7:] == ["Percentage with activity", "Changed after the scan", "Possible duplicate", "Session", "Scan file",
                           "Where from", "Saved score in the old sheet"]
    assert len(rows) == 16
    meena = dict(zip(header, rows[1]))
    assert meena["Student Name"] == "Meena Jadhav" and meena["Where from"] == "Old sheet" and meena["Session"] == EARLY
    assert meena["Assessment Score"] == "18" and meena["Saved score in the old sheet"] == "17" and meena["Percentage"] == "72.0%"
    assert meena["Date of assessment (if available)"] == "2026-10-07" and meena["q2"] == "BC" and meena["q26"] == ""
    assert meena["Scan file"] == "Teacher_7_ZP Ramnagar_Dindori.pdf" and meena["Possible duplicate"] == ""
    assert meena["Logical & Computational Thinking"] == "75.0%" and meena["Percentage with activity"] == "73.3%"
    app_row = dict(zip(header, rows[12]))
    assert app_row["Where from"] == "App" and app_row["Saved score in the old sheet"] == "" and app_row["Student Name"] == "Asha Kale"
    # The filters apply to the download; the workbook has the same rows.
    only = list(csv.reader(io.StringIO(client.get(f"{BASE}/students.csv?source=old&block=deola", headers=ADMIN).data.decode("utf-8-sig"))))
    assert len(only) == 2 and only[1][header.index("Block")] == "Deola"
    from openpyxl import load_workbook
    ws = load_workbook(io.BytesIO(client.get(f"{BASE}/students.xlsx?source=old", headers=ADMIN).data)).active
    assert ws.max_row == 12 and [c.value for c in ws[1]][-2:] == ["Where from", "Saved score in the old sheet"]
    day = ws.cell(row=2, column=header.index("Date of assessment (if available)") + 1)
    assert day.value.date().isoformat() == "2026-10-07"
