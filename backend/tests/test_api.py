import csv
import io
from datetime import datetime, timezone

from server.api import INDIA

from .conftest import ADMIN, FIXTURES, TEACHER, key_dict, principal_header


def make_test(client, headers=ADMIN, **over):
    body = {"name": "Endline Oct", "question_count": 50, "options": "ABCDE", "answer_key": key_dict(), **over}
    r = client.post("/api/tests", json=body, headers=headers)
    assert r.status_code == 201, r.json
    return r.json


def make_state(client, name="Maharashtra", headers=ADMIN):
    r = client.post("/api/states", json={"name": name}, headers=headers)
    assert r.status_code in (200, 201), r.json
    return r.json


def make_batch(client, test_id, headers=ADMIN, name="Class 7A", state_id=None):
    state_id = state_id or make_state(client, headers=headers)["id"]
    r = client.post("/api/batches", json={"test_id": test_id, "state_id": state_id, "name": name}, headers=headers)
    assert r.status_code == 201, r.json
    return r.json


def upload(client, batch_id, name, headers=ADMIN, **form):
    data = {"file": (open(FIXTURES / name, "rb"), name), "source_name": name, **form}
    r = client.post(f"/api/batches/{batch_id}/sheets", data=data, headers=headers, content_type="multipart/form-data")
    assert r.status_code == 201, r.json
    return r.json


def test_requires_sign_in(client):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/tests").status_code == 401


def test_admin_from_settings_is_approved(client):
    r = client.get("/api/me", headers=ADMIN)
    assert r.status_code == 200
    assert r.json["user"]["role"] == "admin" and r.json["user"]["status"] == "approved"
    assert r.json["sheet"]["question_count"] == 50


def test_new_user_waits_for_approval_then_admin_approves(client):
    r = client.get("/api/me", headers=TEACHER)
    assert r.json["user"]["status"] == "pending"
    assert client.get("/api/tests", headers=TEACHER).status_code == 403

    users = client.get("/api/users", headers=ADMIN).json
    teacher = next(u for u in users if u["email"] == "teacher@example.org")
    r = client.patch(f"/api/users/{teacher['id']}", json={"status": "approved"}, headers=ADMIN)
    assert r.status_code == 200 and r.json["approved_by"] == "admin@example.org"
    assert client.get("/api/tests", headers=TEACHER).status_code == 200
    # teachers cannot manage users
    assert client.get("/api/users", headers=TEACHER).status_code == 403


def test_a_placeholder_name_from_sign_in_is_not_shown(client):
    from server.models import User

    # Entra External ID sends "unknown" when the sign-up asked for no name.
    me = client.get("/api/me", headers=principal_header("new.teacher@example.org", "unknown")).get_json()
    assert me["user"]["name"] == ""
    # A real name sent at a later sign-in is kept.
    me = client.get("/api/me", headers=principal_header("new.teacher@example.org", "Priya Sharma")).get_json()
    assert me["user"]["name"] == "Priya Sharma"
    # People saved before this change with the placeholder show no name either.
    assert User(email="old@example.org", name="Unknown").to_dict()["name"] == ""


def test_answer_key_validation(client):
    r = client.post("/api/tests", json={"name": "x", "answer_key": {"q1": "Z"}}, headers=ADMIN)
    assert r.status_code == 400 and "q1" in r.json["error"]
    r = client.post("/api/tests", json={"name": "", "answer_key": {}}, headers=ADMIN)
    assert r.status_code == 400


def test_reads_a_filled_sheet(client):
    t = make_test(client)
    b = make_batch(client, t["id"])
    sheets = upload(client, b["id"], "filled_sheet.jpg")
    assert len(sheets) == 1
    s = sheets[0]
    assert s["status"] == "ok"
    assert s["fields"] == {"Mobile Number": "9876500011", "Name": "ASHA PATIL", "Roll Number": "2301", "gender": "Female"}
    assert s["score"] == 44
    assert s["needs_review"] is False
    assert s["answers"]["q1"] == "A" and s["answers"]["q4"] == "A"   # q4 was answered wrongly on purpose
    img = client.get(f"/api/sheets/{s['id']}/image", headers=ADMIN)
    assert img.status_code == 200 and img.mimetype == "image/jpeg" and len(img.data) > 10000
    orig = client.get(f"/api/sheets/{s['id']}/image?kind=input", headers=ADMIN)
    assert orig.status_code == 200 and orig.mimetype == "image/jpeg"


def test_every_page_of_a_pdf_is_read(client):
    t = make_test(client)
    b = make_batch(client, t["id"])
    sheets = upload(client, b["id"], "two_sheets.pdf")
    assert [s["page_no"] for s in sheets] == [1, 2]
    assert [s["fields"]["Name"] for s in sheets] == ["VIKRAM RAO", "MEERA IYER"]
    assert [s["score"] for s in sheets] == [47, 40]


def test_double_marked_sheet_is_flagged(client):
    t = make_test(client)
    b = make_batch(client, t["id"])
    s = upload(client, b["id"], "double_marked.jpg")[0]
    assert s["status"] == "ok" and s["needs_review"] is True
    assert "q15" in s["review_reason"]
    assert s["answers"]["q15"] == "CD" and s["score"] == 38


def test_a_key_can_ask_for_two_bubbles_or_accept_either_one(client):
    # On this sheet question 15 has C and D filled.
    both = make_test(client, name="Both", answer_key={**key_dict(), "q15": "DC"})
    assert both["answer_key"]["q15"] == "CD"            # kept in the order of the sheet
    s = upload(client, make_batch(client, both["id"], name="Both 7A")["id"], "double_marked.jpg")[0]
    assert "q15" not in s["review_reason"] and s["score"] == 39   # the two marks are the answer

    either = make_test(client, name="Either", answer_key={**key_dict(), "q15": "D/C"})
    assert either["answer_key"]["q15"] == "C/D"
    s = upload(client, make_batch(client, either["id"], name="Either 7A")["id"], "double_marked.jpg")[0]
    assert "q15" in s["review_reason"] and s["score"] == 38       # there, two marks are still wrong

    for bad in ("CC", "C/", "CD/E", "C/Z", "/"):
        r = client.post("/api/tests", json={"name": "x", "answer_key": {"q1": bad}}, headers=ADMIN)
        assert r.status_code == 400 and "q1" in r.json["error"], bad


def test_unreadable_image_is_reported_not_crashed(client):
    import numpy as np, cv2
    t = make_test(client)
    b = make_batch(client, t["id"])
    blank = cv2.imencode(".jpg", np.full((800, 600), 255, np.uint8))[1].tobytes()
    r = client.post(f"/api/batches/{b['id']}/sheets", headers=ADMIN, content_type="multipart/form-data",
                    data={"file": (io.BytesIO(blank), "blank.jpg"), "source_name": "blank.jpg"})
    assert r.status_code == 201
    assert r.json[0]["status"] == "error" and "corner targets" in r.json[0]["error_reason"]
    r = client.post(f"/api/batches/{b['id']}/sheets", headers=ADMIN, content_type="multipart/form-data",
                    data={"file": (io.BytesIO(b"not an image"), "x.txt")})
    assert r.status_code == 400


def test_batch_counts_csv_and_marks_scheme(client):
    t = make_test(client, marks_incorrect=-0.25)
    b = make_batch(client, t["id"])
    upload(client, b["id"], "filled_sheet.jpg")
    upload(client, b["id"], "double_marked.jpg")
    batch = client.get(f"/api/batches/{b['id']}", headers=ADMIN).json
    assert (batch["sheet_count"], batch["read_count"], batch["review_count"], batch["error_count"]) == (2, 2, 1, 0)
    # Asha: 44 right, 6 wrong -> 44 - 1.5
    sheets = client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json
    asha = next(s for s in sheets if s["fields"]["Name"] == "ASHA PATIL")
    assert asha["score"] == 42.5
    # The results list shows each batch's average out of the most a sheet can score.
    assert batch["average_score"] == round(sum(s["score"] for s in sheets) / 2, 1)
    assert batch["max_score"] == 50

    # The CSV is in the field team's own format: their headings, one row per student, UTF-8 with a
    # byte-order mark so Excel reads Marathi names right.
    r = client.get(f"/api/batches/{b['id']}/results.csv", headers=ADMIN)
    assert r.status_code == 200 and r.mimetype == "text/csv"
    assert r.data.startswith("\ufeff".encode("utf-8"))
    rows = list(csv.reader(io.StringIO(r.data.decode("utf-8-sig"))))
    assert rows[0][:10] == ["Sr No", "State", "District", "Block", "Cluster (if get)", "Date of assessment",
                            "Date of data entry", "Fellow/Team Member Name", "School Name", "Student Name"]
    assert rows[0][10:17] == ["Roll number", "Mobile Number", "Gender", "Grade", "Division", "Hand-on Activity Score",
                             "Assessment Score"]
    assert rows[0][17:67] == [f"q{i}" for i in range(1, 51)]
    assert rows[0][67:] == ["Needs a check", "Reason", "Scan file"]
    assert len(rows) == 3
    # Rows follow the scans' names: double_marked.jpg (Rahul) comes before filled_sheet.jpg (Asha).
    asha_row = next(r for r in rows[1:] if r[9] == "Asha Patil")
    assert asha_row[:2] == ["2", "Maharashtra"] and asha_row[2:6] == ["", "", "", ""]
    assert asha_row[6] == datetime.now(INDIA).date().isoformat()   # entered today
    assert asha_row[7] == "Admin" and asha_row[10:13] == ["2301", "9876500011", "Female"]
    assert asha_row[16] == "42.5" and asha_row[17] == "A" and asha_row[67:] == ["", "", "filled_sheet.jpg"]
    rahul_row = next(r for r in rows[1:] if r[9] == "Rahul Desai")
    assert rahul_row[67] == "yes" and "q15" in rahul_row[68]

    # A batch is never closed to more sheets: finishing records the end of a run, and the next run
    # opens it again.
    r = client.post(f"/api/batches/{b['id']}/finish", headers=ADMIN)
    assert r.json["status"] == "finished" and r.json["finished_at"]
    r = client.post(f"/api/batches/{b['id']}/sheets", headers=ADMIN, content_type="multipart/form-data",
                    data={"file": (open(FIXTURES / "filled_sheet.jpg", "rb"), "a.jpg")})
    assert r.status_code == 201 and r.json[0]["created_by"] == "admin@example.org"
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["status"] == "open"


def test_results_workbook_for_google_sheets(client):
    from openpyxl import load_workbook

    t = make_test(client)
    b = make_batch(client, t["id"], name="ZP Mahalpatane 7")
    upload(client, b["id"], "filled_sheet.jpg")
    upload(client, b["id"], "two_sheets.pdf")
    r = client.get(f"/api/batches/{b['id']}/results.xlsx", headers=ADMIN)
    assert r.status_code == 200
    assert r.mimetype == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    assert r.headers["Content-Disposition"].endswith('filename="Maharashtra_ZP_Mahalpatane_7_Endline_Oct_'
                                                     + f'{datetime.now(timezone.utc):%Y-%m-%d}.xlsx"')
    ws = load_workbook(io.BytesIO(r.data)).active
    rows = list(ws.iter_rows(values_only=True))
    assert rows[0][:3] == ("Sr No", "State", "District") and rows[0][9] == "Student Name" and rows[0][-1] == "Scan file"
    assert ws["A1"].font.bold and ws.freeze_panes == "A2"
    assert len(rows) == 4
    assert [r[9] for r in rows[1:]] == ["Asha Patil", "Vikram Rao", "Meera Iyer"]
    assert [r[0] for r in rows[1:]] == [1, 2, 3]
    # The roll number stays text (a leading zero would survive), the score is a number, the date a date.
    assert rows[1][10] == "2301" and isinstance(rows[1][16], (int, float)) and rows[1][16] == 44
    assert hasattr(rows[1][6], "year") and rows[1][5] is None
    assert [r[-1] for r in rows[1:]] == ["filled_sheet.jpg", "two_sheets.pdf, page 1", "two_sheets.pdf, page 2"]


def test_states_and_batches_are_filed_and_reused(client):
    t = make_test(client)
    assert client.get("/api/states", headers=ADMIN).json == []
    assert client.post("/api/states", json={"name": "  "}, headers=ADMIN).status_code == 400
    r = client.post("/api/states", json={"name": "  Maharashtra  "}, headers=ADMIN)
    assert r.status_code == 201 and r.json["name"] == "Maharashtra"
    mh = r.json
    # The same state again, in other capitals, is the same state.
    r = client.post("/api/states", json={"name": "maharashtra"}, headers=TEACHER_APPROVED(client))
    assert r.status_code == 200 and r.json["id"] == mh["id"]
    guj = make_state(client, "Gujarat")
    assert [s["name"] for s in client.get("/api/states", headers=ADMIN).json] == ["Gujarat", "Maharashtra"]

    # A batch needs a name and goes under its state; the same name again is the same batch.
    assert client.post("/api/batches", json={"test_id": t["id"], "state_id": mh["id"]}, headers=ADMIN).status_code == 400
    assert client.post("/api/batches", json={"test_id": t["id"], "state_id": "nope", "name": "x"}, headers=ADMIN).status_code == 400
    b1 = make_batch(client, t["id"], name="ZP School Mahalpatane, Grade 7", state_id=mh["id"])
    assert b1["state_id"] == mh["id"] and b1["state_name"] == "Maharashtra"
    r = client.post("/api/batches", json={"test_id": t["id"], "state_id": mh["id"], "name": "zp school mahalpatane, grade 7"},
                    headers=ADMIN)
    assert r.status_code == 200 and r.json["id"] == b1["id"]
    b2 = make_batch(client, t["id"], name="ZP School Mahalpatane, Grade 7", state_id=guj["id"])
    assert b2["id"] != b1["id"]
    listed = client.get(f"/api/batches?test_id={t['id']}&state_id={mh['id']}", headers=ADMIN).json
    assert [b["id"] for b in listed] == [b1["id"]]
    assert len(client.get(f"/api/batches?test_id={t['id']}", headers=ADMIN).json) == 2


def TEACHER_APPROVED(client):
    """The teacher's sign-in header, with the account approved by the admin."""
    client.get("/api/me", headers=TEACHER)
    users = client.get("/api/users", headers=ADMIN).json
    teacher = next(u for u in users if u["email"] == "teacher@example.org")
    client.patch(f"/api/users/{teacher['id']}", json={"status": "approved"}, headers=ADMIN)
    return TEACHER


def test_columns_added_later_are_added_to_an_older_database(tmp_path):
    """A database made by an earlier version has no states table, no batches.state_id and no
    sheets.created_by. Starting the app adds them."""
    from sqlalchemy import Column, MetaData, Table, create_engine, inspect
    from server.models import Base, add_missing_columns, create_tables

    # The tables as the earlier version made them: the same columns, less the new ones.
    left_out = {("batches", "state_id"), ("sheets", "created_by")}
    older = MetaData()
    for table in Base.metadata.sorted_tables:
        if table.name != "states":
            Table(table.name, older, *[Column(c.name, c.type, primary_key=c.primary_key, nullable=c.nullable)
                                       for c in table.columns if (table.name, c.name) not in left_out])
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    older.create_all(engine)
    assert not inspect(engine).has_table("states")
    assert "state_id" not in {c["name"] for c in inspect(engine).get_columns("batches")}
    assert "created_by" not in {c["name"] for c in inspect(engine).get_columns("sheets")}

    create_tables(engine)        # the states table
    add_missing_columns(engine)  # the columns
    add_missing_columns(engine)  # again: nothing to do, no error
    assert inspect(engine).has_table("states")
    assert "state_id" in {c["name"] for c in inspect(engine).get_columns("batches")}
    assert "created_by" in {c["name"] for c in inspect(engine).get_columns("sheets")}


def test_delete_batch_removes_rows_and_files(client, app):
    t = make_test(client)
    b = make_batch(client, t["id"])
    s = upload(client, b["id"], "filled_sheet.jpg")[0]
    root = app.extensions["storage"].root
    assert any(root.rglob("checked.jpg"))
    assert client.delete(f"/api/batches/{b['id']}", headers=ADMIN).status_code == 204
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).status_code == 404
    assert not any(root.rglob("checked.jpg"))
    assert client.get(f"/api/sheets/{s['id']}/image", headers=ADMIN).status_code == 404


def test_table_creation_survives_a_concurrent_start(tmp_path):
    """Two workers booting on a fresh database must not crash on 'table already exists'."""
    import threading
    from sqlalchemy import create_engine
    from server.models import create_tables

    url = f"sqlite:///{tmp_path / 'race.db'}"
    errors = []

    def boot():
        try:
            create_tables(create_engine(url))
        except Exception as exc:  # pragma: no cover - the assertion below reports it
            errors.append(exc)

    threads = [threading.Thread(target=boot) for _ in range(6)]
    for t in threads: t.start()
    for t in threads: t.join()
    assert errors == []


def test_sheet_layout_boxes_every_question_on_the_checked_picture(client, app):
    t = make_test(client)
    b = make_batch(client, t["id"])
    s = upload(client, b["id"], "double_marked.jpg")[0]
    r = client.get(f"/api/sheets/{s['id']}/layout", headers=ADMIN)
    assert r.status_code == 200 and r.mimetype == "application/json"
    boxes = r.json["boxes"]
    assert {f"q{i}" for i in range(1, 51)} <= set(boxes)
    assert {"Name", "Roll Number", "Mobile Number", "gender"} <= set(boxes)
    for left, top, right, bottom in boxes.values():
        assert 0 <= left < right <= 1 and 0 <= top < bottom <= 1
    # Answers sit under the name grid, down the page in columns of ten.
    assert boxes["q1"][1] > boxes["Name"][3]
    assert boxes["q2"][1] > boxes["q1"][3]
    assert boxes["q11"][0] > boxes["q1"][2]
    assert boxes["q15"][0] > boxes["q1"][2] and boxes["q15"][2] < boxes["q21"][0]

    # A sheet that could not be read has no checked picture, so no layout either.
    import numpy as np, cv2
    blank = cv2.imencode(".jpg", np.full((800, 600), 255, np.uint8))[1].tobytes()
    bad = client.post(f"/api/batches/{b['id']}/sheets", headers=ADMIN, content_type="multipart/form-data",
                      data={"file": (io.BytesIO(blank), "blank.jpg"), "source_name": "blank.jpg"}).json[0]
    assert client.get(f"/api/sheets/{bad['id']}/layout", headers=ADMIN).status_code == 404

    # Sheets checked before positions were recorded answer 404, not a server error.
    root = app.extensions["storage"].root
    for f in root.rglob("layout.json"):
        f.unlink()
    r = client.get(f"/api/sheets/{s['id']}/layout", headers=ADMIN)
    assert r.status_code == 404 and "error" in r.json


def test_a_page_sent_again_is_answered_with_the_sheet_already_saved(client, app, monkeypatch):
    """The browser sends retry=1 when it sends a page again because the reply was lost on the way.
    The server then answers with the sheet it saved the first time, without reading or saving it again."""
    t = make_test(client)
    b = make_batch(client, t["id"])
    first = upload(client, b["id"], "filled_sheet.jpg", page_no="3")[0]
    engine = app.extensions["omr_engine"]
    read = engine.evaluate
    pages_read = []

    def counted(*args, **kwargs):
        pages_read.append(kwargs["name"])
        return read(*args, **kwargs)

    monkeypatch.setattr(engine, "evaluate", counted)
    again = upload(client, b["id"], "filled_sheet.jpg", page_no="3", retry="1")
    assert [s["id"] for s in again] == [first["id"]]
    assert again[0]["score"] == first["score"] and again[0]["fields"] == first["fields"]
    assert pages_read == []
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["sheet_count"] == 1

    # A resend of a page that was never saved (the first try did not get through) is read and saved.
    upload(client, b["id"], "filled_sheet.jpg", page_no="4", retry="1")
    assert len(pages_read) == 1
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["sheet_count"] == 2


def test_first_tries_with_the_same_name_are_all_saved(client):
    """A first try never looks for a saved sheet: a tab still running an older version of the app
    sends no retry=1, and it can send two different photos that are both called image.jpg."""
    t = make_test(client)
    b = make_batch(client, t["id"])
    one = upload(client, b["id"], "filled_sheet.jpg", page_no="3")
    two = upload(client, b["id"], "filled_sheet.jpg", page_no="3")
    assert one[0]["id"] != two[0]["id"]
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["sheet_count"] == 2


def test_a_resend_that_overtakes_the_first_try_is_not_saved_twice(client, app, monkeypatch):
    """The first try can still be running when the browser sends the page again. When the first try
    saves its sheet while the resend is reading the page, the resend answers with that sheet and saves
    nothing."""
    from server.models import Sheet

    t = make_test(client)
    b = make_batch(client, t["id"])
    engine = app.extensions["omr_engine"]
    read = engine.evaluate
    other_worker = app.extensions["db_session"].session_factory
    saved_by_first_try = []

    def read_while_the_first_try_finishes(*args, **kwargs):
        result = read(*args, **kwargs)
        with other_worker() as session:
            sheet = Sheet(batch_id=b["id"], source_name="filled_sheet.jpg", page_no=5, status="ok", score=44.0)
            session.add(sheet)
            session.commit()
            saved_by_first_try.append(sheet.id)
        return result

    monkeypatch.setattr(engine, "evaluate", read_while_the_first_try_finishes)
    again = upload(client, b["id"], "filled_sheet.jpg", page_no="5", retry="1")
    assert [s["id"] for s in again] == saved_by_first_try
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["sheet_count"] == 1
    assert not any(app.extensions["storage"].root.rglob("*.jpg"))


def test_batch_list_counts_sheets_without_a_query_per_batch(client, app):
    """GET /api/batches loads the sheets of all listed batches in one query, and only the columns the
    counts need: the number of queries does not grow with the batches, and the long text is not read."""
    from sqlalchemy import event
    from server.models import Batch, Sheet

    t = make_test(client)
    new_session = app.extensions["db_session"].session_factory
    engine = new_session.kw["bind"]

    def add_batches(count):
        with new_session() as session:
            for n in range(count):
                b = Batch(test_id=t["id"], name=f"Class {n}", created_by="admin@example.org")
                session.add(b)
                session.flush()
                same_file = dict(batch_id=b.id, source_name="class.pdf")
                session.add_all([Sheet(**same_file, page_no=1, status="ok", score=40.0),
                                 Sheet(**same_file, page_no=2, status="ok", score=45.0, needs_review=True),
                                 Sheet(**same_file, page_no=3, status="error", error_reason="blurred")])
            session.commit()

    def list_batches():
        statements = []

        def record(_conn, _cursor, statement, *_rest):
            statements.append(statement)

        event.listen(engine, "before_cursor_execute", record)
        try:
            r = client.get("/api/batches", headers=ADMIN)
        finally:
            event.remove(engine, "before_cursor_execute", record)
        assert r.status_code == 200
        return r.json, statements

    add_batches(2)
    _, few = list_batches()
    add_batches(6)
    batches, many = list_batches()
    assert len(batches) == 8
    assert len(many) == len(few)
    # The short details (name, roll number, gender) are read, in the same query, to count the girls when every
    # paper has a gender; the answers and the long reasons are not.
    assert not any(col in s for s in many for col in ("answers_json", "error_reason", "review_reason"))
    for b in batches:
        assert (b["sheet_count"], b["read_count"], b["review_count"], b["error_count"]) == (3, 2, 1, 1)
        assert (b["test_name"], b["average_score"], b["max_score"]) == ("Endline Oct", 42.5, 50)
    # One batch on its own gives the same counts.
    assert client.get(f"/api/batches/{batches[0]['id']}", headers=ADMIN).json == batches[0]


def test_typed_names_are_nvarchar_on_sql_server():
    """SQL Server's VARCHAR keeps only Western European letters, so a batch named in Marathi was saved
    as question marks. SQLite keeps any text, so only the SQL Server table definitions show it."""
    from sqlalchemy.dialects import mssql
    from sqlalchemy.schema import CreateTable
    from server.models import Batch, Sheet, Test, User

    def column(model, name):
        ddl = str(CreateTable(model.__table__).compile(dialect=mssql.dialect()))
        return next(line.strip().rstrip(",").strip() for line in ddl.splitlines()
                    if line.strip().startswith(f"{name} "))

    assert column(User, "name") == "name NVARCHAR(200) NOT NULL"
    assert column(Test, "name") == "name NVARCHAR(200) NOT NULL"
    assert column(Batch, "name") == "name NVARCHAR(200) NOT NULL"
    assert column(Sheet, "source_name") == "source_name NVARCHAR(300) NOT NULL"


def test_names_in_marathi_come_back_as_typed(client):
    test_name = "गणित चाचणी"
    batch_name = "जि. प. शाळा महालपाटणे, इयत्ता ७"
    t = make_test(client, name=test_name)
    r = client.post("/api/batches", json={"test_id": t["id"], "name": batch_name}, headers=ADMIN)
    assert r.status_code == 201
    listed = client.get("/api/batches", headers=ADMIN).json[0]
    assert (listed["name"], listed["test_name"]) == (batch_name, test_name)


def test_a_picture_that_is_no_longer_kept_answers_404(client, app):
    """Storage deletes old pictures (docs/AZURE_SETUP.md) while the sheet stays in its batch. The
    picture then answers 404 with a plain reason, not a server error with the storage's own text."""
    t = make_test(client)
    b = make_batch(client, t["id"])
    s = upload(client, b["id"], "filled_sheet.jpg")[0]
    for f in app.extensions["storage"].root.rglob("*.jpg"):
        f.unlink()
    for kind in ("checked", "input"):
        r = client.get(f"/api/sheets/{s['id']}/image?kind={kind}", headers=ADMIN)
        assert r.status_code == 404
        assert r.json == {"error": "this picture is no longer kept"}
