"""The activity log (docs/ACTIVITY_LOG.md): what is written, what never is, the page's own events, and the
admin's list and downloads. Made-up people and data only."""
import csv
import io
import json
import re
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, inspect

from server import activity
from server.models import ActivityEvent, Base, User

from .conftest import ADMIN, BACKEND, FIXTURES, TEACHER, make_app, principal_header
from .test_api import make_state, make_test, upload
from .test_ignite import CAME, DETAILS, patch_sheet
from .test_ignite_data import import_sheet
from .test_ignite_old import load as load_old_master

UTC = timezone.utc
HEX = "9f3a1c5d" * 4                                  # 32 hex letters, like an id
SECRETS = ("Quillfeather", "RN-90210-ZX", "Plumtree", "98765-43210")   # made up; none may ever reach the log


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


# ---- reading and writing the log directly ------------------------------------------------------------

def rows(app, **where):
    """The rows of the log, oldest first, as dicts of every column that match `where`."""
    with app.app_context():
        found = app.extensions["db_session"].query(ActivityEvent).order_by(ActivityEvent.id).all()
        out = [{c: getattr(r, c) for c in activity.COLUMNS} for r in found]
    return [r for r in out if all(r[k] == v for k, v in where.items())]


def put(app, **fields):
    """Writes one row straight into the table and returns its id."""
    row = ActivityEvent(**{"user_email": "teacher@example.org", "event_type": "click", **fields})
    with app.app_context():
        session = app.extensions["db_session"]
        session.add(row)
        session.commit()
        return row.id


def wipe(app):
    with app.app_context():
        session = app.extensions["db_session"]
        session.query(ActivityEvent).delete()
        session.commit()


def set_time(app, row_id, when):
    with app.app_context():
        session = app.extensions["db_session"]
        session.query(ActivityEvent).filter(ActivityEvent.id == row_id).update({"occurred_at": when})
        session.commit()


def seen(app, client, headers, method, url, **kw):
    """Makes a request, and returns the answer and the rows it added to the log."""
    before = len(rows(app))
    answer = getattr(client, method)(url, headers=headers, **kw)
    return answer, rows(app)[before:]


def made_up_batch(client, headers=ADMIN, **over):
    t = make_test(client, headers=headers)
    state = make_state(client, headers=headers)
    return client.post("/api/batches", headers=headers,
                       json={"test_id": t["id"], "state_id": state["id"], "name": "Lotus Primary School",
                             **DETAILS, **over}).json


def post_events(client, events, headers=TEACHER, **body):
    return client.post("/api/activity", json={"session_id": "k3j2h1", "events": events, **body}, headers=headers)


def aged(minutes):
    return datetime.now(UTC) - timedelta(minutes=minutes)


# ---- the table ---------------------------------------------------------------------------------------

def test_the_table_is_made_on_a_fresh_app_and_on_an_older_database(tmp_path):
    fresh = tmp_path / "fresh"
    fresh.mkdir()
    make_app(fresh)
    assert inspect(create_engine(f"sqlite:///{fresh / 'test.db'}")).has_table("activity_log")

    # A database file made before the log existed: it keeps its tables and people, and gets the new table.
    old = tmp_path / "old"
    old.mkdir()
    engine = create_engine(f"sqlite:///{old / 'test.db'}")
    Base.metadata.create_all(engine, tables=[t for t in Base.metadata.sorted_tables if t.name != "activity_log"])
    with engine.begin() as conn:
        conn.execute(User.__table__.insert().values(id="u1", email="old@example.org", name="Old Teacher",
                                                    role="teacher", status="approved"))
    assert not inspect(engine).has_table("activity_log")
    app = make_app(old)
    assert inspect(engine).has_table("activity_log")
    with engine.connect() as conn:
        assert conn.execute(User.__table__.select()).fetchall()[0].email == "old@example.org"
    # The person from before the log has no row: the first visit is a sign-in, not a new account.
    assert app.test_client().get("/api/me", headers=principal_header("old@example.org", "Old Teacher")).status_code == 200
    assert [r["event_type"] for r in rows(app)] == ["login"]


def test_the_columns_are_the_documented_ones():
    from sqlalchemy.dialects import mssql

    table = ActivityEvent.__table__
    assert [c.name for c in table.columns] == list(activity.COLUMNS) == [
        "id", "occurred_at", "user_email", "user_name", "user_role", "event_type", "action", "target_type",
        "target_id", "route", "path", "method", "status_code", "label", "detail", "session_id"]
    # As Azure SQL compiles them (a connected dialect has this switch on): like the other tables, a DateTime with
    # a zone is DATETIMEOFFSET there, and every time is written as UTC (+00:00).
    kinds = {c.name: c.type.compile(dialect=mssql.dialect(deprecate_large_types=True)) for c in table.columns}
    assert kinds == {"id": "BIGINT", "occurred_at": "DATETIMEOFFSET", "user_email": "VARCHAR(320)",
                     "user_name": "NVARCHAR(200)", "user_role": "VARCHAR(20)", "event_type": "VARCHAR(40)",
                     "action": "VARCHAR(80)", "target_type": "VARCHAR(40)", "target_id": "VARCHAR(64)",
                     "route": "NVARCHAR(400)", "path": "NVARCHAR(400)", "method": "VARCHAR(10)",
                     "status_code": "INTEGER", "label": "NVARCHAR(200)", "detail": "NVARCHAR(max)",
                     "session_id": "VARCHAR(64)"}
    assert {c.name for c in table.columns if c.nullable} == {"status_code", "detail"}
    assert table.c.id.primary_key and table.c.id.autoincrement is True
    assert {i.name: [c.name for c in i.columns] for i in table.indexes} == {
        "ix_activity_log_occurred_at": ["occurred_at"], "ix_activity_log_user_time": ["user_email", "occurred_at"]}
    assert [kind for kind, _ in activity.EVENT_TYPES] == [
        "login", "logout", "signup", "page_view", "click", "upload", "create", "edit", "delete", "approve",
        "send_back", "submit", "export", "denied"]


def test_ids_only_grow_and_empty_text_is_not_null(app):
    first, second = put(app), put(app)
    assert second > first
    row = rows(app)[0]
    assert row["action"] == row["target_type"] == row["target_id"] == row["route"] == row["label"] == ""
    assert row["status_code"] is None and row["detail"] is None and row["session_id"] == ""


# ---- sign-in and signup ------------------------------------------------------------------------------

def test_the_first_visit_is_a_login_and_the_next_one_right_after_is_not(app, client):
    with app.app_context():                       # a person from before the log, with no row
        session = app.extensions["db_session"]
        session.add(User(id="u1", email="teacher@example.org", name="Teacher", role="teacher", status="approved"))
        session.commit()
    assert client.get("/api/me", headers=TEACHER).status_code == 200
    login = rows(app, event_type="login")
    assert len(login) == 1
    assert {k: login[0][k] for k in ("user_email", "user_name", "user_role", "action", "route", "path", "method",
                                     "status_code", "target_type", "label", "session_id")} == {
        "user_email": "teacher@example.org", "user_name": "Teacher", "user_role": "teacher",
        "action": "session_start", "route": "/api/me", "path": "/api/me", "method": "GET", "status_code": 200,
        "target_type": "", "label": "", "session_id": ""}
    client.get("/api/me", headers=TEACHER)
    assert len(rows(app, event_type="login")) == 1
    # Another person's visit is their own.
    client.get("/api/me", headers=ADMIN)
    assert len(rows(app, event_type="login", user_email="admin@example.org")) == 0   # new account: the signup row counts


def test_a_visit_after_a_quiet_spell_is_a_new_login(app, client):
    client.get("/api/me", headers=ADMIN)                              # a new account: its signup row
    signup = rows(app, event_type="signup")[0]
    client.get("/api/me", headers=ADMIN)
    assert rows(app, event_type="login") == []                        # the signup row is recent activity
    set_time(app, signup["id"], aged(29))
    client.get("/api/me", headers=ADMIN)
    assert rows(app, event_type="login") == []                        # 29 minutes: still the same visit
    set_time(app, signup["id"], aged(31))
    client.get("/api/me", headers=ADMIN)
    logins = rows(app, event_type="login")
    assert len(logins) == 1                                           # 31 minutes: a new visit
    client.get("/api/me", headers=ADMIN)
    assert len(rows(app, event_type="login")) == 1                    # the login row is recent now
    set_time(app, logins[0]["id"], aged(45))
    client.get("/api/me", headers=ADMIN)
    assert len(rows(app, event_type="login")) == 2


def test_with_no_quiet_time_every_visit_is_a_login(tmp_path):
    app = make_app(tmp_path, ACTIVITY_SESSION_MINUTES=0)
    client = app.test_client()
    for _ in range(3):
        client.get("/api/me", headers=ADMIN)
    assert len(rows(app, event_type="login")) == 3
    assert len(rows(app, event_type="signup")) == 1


def test_a_failed_me_is_no_login(app, client):
    assert client.get("/api/me").status_code == 401
    assert rows(app) == []


def test_a_new_address_writes_a_signup_row_with_the_status(app, client):
    client.get("/api/me", headers=TEACHER)
    client.get("/api/me", headers=ADMIN)
    with app.app_context():
        users = {u.email: u.id for u in app.extensions["db_session"].query(User).all()}
    teacher, = rows(app, event_type="signup", user_email="teacher@example.org")
    assert (teacher["action"], teacher["target_type"], teacher["target_id"]) == ("new_account", "user", users["teacher@example.org"])
    assert json.loads(teacher["detail"]) == {"status": "pending"}
    assert (teacher["user_name"], teacher["user_role"], teacher["method"], teacher["status_code"]) == ("Teacher", "teacher", "GET", None)
    admin, = rows(app, event_type="signup", user_email="admin@example.org")
    assert json.loads(admin["detail"]) == {"status": "approved"} and admin["user_role"] == "admin"
    client.get("/api/me", headers=TEACHER)
    assert len(rows(app, event_type="signup")) == 2                   # a second visit makes no second account


def test_a_new_account_is_saved_with_its_signup_row_or_even_without_it(app, client, caplog):
    """The account must never be lost with a signup row that could not be written."""
    with app.app_context():
        ActivityEvent.__table__.drop(app.extensions["db_session"].get_bind())
    with caplog.at_level("WARNING"):
        assert client.get("/api/me", headers=TEACHER).json["user"]["status"] == "pending"
    with app.app_context():
        assert [u.email for u in app.extensions["db_session"].query(User).all()] == ["teacher@example.org"]
    assert "activity log" in caplog.text and "signup" in caplog.text
    assert client.get("/api/me", headers=TEACHER).status_code == 200      # the next visit still works


# ---- what a change writes ----------------------------------------------------------------------------

def test_creating_and_changing_things_is_written_with_what_it_was(app, client):
    t = make_test(client)
    state = make_state(client)
    b = client.post("/api/batches", headers=ADMIN, json={"test_id": t["id"], "state_id": state["id"], "name": "Lotus"}).json

    def row(action):
        found = rows(app, action=action)
        assert len(found) == 1, (action, found)
        return found[0]

    create_test = row("create_test")
    assert (create_test["event_type"], create_test["target_type"], create_test["target_id"]) == ("create", "test", t["id"])
    assert (create_test["method"], create_test["status_code"], create_test["path"], create_test["route"]) == (
        "POST", 201, "/api/tests", "/api/tests")
    # The test client sends its JSON with the names in order; a real browser sends them as the page made them.
    # An answer key's 50 questions are listed as the key, not one by one.
    assert sorted(json.loads(create_test["detail"])["keys"]) == ["answer_key", "name", "options", "question_count"]
    assert (row("create_state")["event_type"], row("create_state")["target_id"]) == ("create", state["id"])
    create_batch = row("create_batch")
    assert (create_batch["event_type"], create_batch["target_type"], create_batch["target_id"]) == ("create", "batch", b["id"])

    sheet = upload(client, b["id"], "filled_sheet.jpg")[0]
    sent = (FIXTURES / "filled_sheet.jpg").stat().st_size
    up = row("upload_sheet")
    assert (up["event_type"], up["target_type"], up["target_id"], up["status_code"]) == ("upload", "batch", b["id"], 201)
    assert up["route"] == "/api/batches/:id/sheets" and up["path"] == f"/api/batches/{b['id']}/sheets"
    assert json.loads(up["detail"]) == {"pages": 1, "bytes": sent}    # nothing about what is on the paper, nor its file name

    assert client.patch(f"/api/sheets/{sheet['id']}", headers=ADMIN,
                        json={"fields": {"Name": "Test Student"}, "confirm": True}).status_code == 200
    fix = row("correct_sheet")
    assert (fix["event_type"], fix["target_type"], fix["target_id"], fix["method"]) == ("edit", "sheet", sheet["id"], "PATCH")
    assert fix["route"] == "/api/sheets/:id"
    assert sorted(json.loads(fix["detail"])["keys"]) == ["confirm", "fields.Name"]

    assert client.post(f"/api/batches/{b['id']}/finish", headers=ADMIN).status_code == 200
    assert [row("finish_batch")[k] for k in ("event_type", "target_type", "target_id")] == ["edit", "batch", b["id"]]
    assert client.put(f"/api/tests/{t['id']}", headers=ADMIN, json={"name": "Renamed"}).status_code == 200
    assert [row("update_test")[k] for k in ("event_type", "target_type", "target_id", "method")] == ["edit", "test", t["id"], "PUT"]
    assert client.put(f"/api/tests/{t['id']}/ignite", headers=ADMIN, json={"hands_on_max": 5}).status_code == 200
    assert [row("set_test_ignite")[k] for k in ("event_type", "target_type", "target_id")] == ["edit", "test", t["id"]]
    assert client.patch(f"/api/batches/{b['id']}", headers=ADMIN, json={"grade": "7", "block": "Dindori"}).status_code == 200
    details = row("update_batch_details")
    assert [details[k] for k in ("event_type", "target_type", "target_id")] == ["edit", "batch", b["id"]]
    assert sorted(json.loads(details["detail"])["keys"]) == ["block", "grade"]

    assert client.delete(f"/api/batches/{b['id']}", headers=ADMIN).status_code == 204
    gone = row("delete_batch")
    assert (gone["event_type"], gone["target_type"], gone["target_id"], gone["status_code"], gone["method"]) == (
        "delete", "batch", b["id"], 204, "DELETE")
    assert gone["detail"] is None


def test_a_state_or_a_batch_found_again_is_not_a_create(app, client):
    """create_state and create_batch answer 200 with the one that exists, and 201 only when they made one. A state
    found again changes nothing. A batch found again, with IGNITE on, takes in the school details it did not have
    yet: that is an edit of the batch."""
    t = make_test(client)
    state = make_state(client)
    body = {"test_id": t["id"], "state_id": state["id"], "name": "Lotus"}
    first = client.post("/api/batches", headers=ADMIN, json=body)
    assert first.status_code == 201
    before = len(rows(app))
    assert make_state(client)["id"] == state["id"]
    assert client.post("/api/states", headers=ADMIN, json={"name": "maharashtra"}).status_code == 200
    assert len(rows(app)) == before                                   # a state found again: no row
    again = client.post("/api/batches", headers=ADMIN, json={**body, "name": "LOTUS"})
    assert again.status_code == 200 and again.json["id"] == first.json["id"]
    assert len(rows(app)) == before                                   # found again with nothing to fill in: no row
    filled = client.post("/api/batches", headers=ADMIN, json={**body, "name": "LOTUS", **DETAILS})
    assert filled.status_code == 200 and filled.json["id"] == first.json["id"] and filled.json["district"] == "Nashik"
    edit, = rows(app)[before:]
    assert (edit["event_type"], edit["action"], edit["target_type"], edit["target_id"], edit["status_code"],
            edit["method"]) == ("edit", "create_batch", "batch", first.json["id"], 200, "POST")
    assert sorted(json.loads(edit["detail"])["keys"]) == sorted(["name", "state_id", "test_id", *DETAILS])
    assert json.loads(edit["detail"])["filled"] is True
    again = client.post("/api/batches", headers=ADMIN, json={**body, "name": "LOTUS", **DETAILS})
    assert again.status_code == 200 and len(rows(app)) == before + 1  # the same details a second time change nothing
    assert [r["action"] for r in rows(app) if r["event_type"] == "create"] == [
        "create_test", "create_state", "create_batch"]                # each made once, found again never a create


def test_a_batch_found_again_without_ignite_changes_nothing_and_writes_nothing(tmp_path):
    app = make_app(tmp_path)                                          # IGNITE is off
    client = app.test_client()
    t = make_test(client)
    state = make_state(client)
    body = {"test_id": t["id"], "state_id": state["id"], "name": "Lotus"}
    assert client.post("/api/batches", headers=ADMIN, json=body).status_code == 201
    before = len(rows(app))
    again = client.post("/api/batches", headers=ADMIN, json={**body, "name": "LOTUS"})
    assert again.status_code == 200 and len(rows(app)) == before


def test_accounts_are_approved_or_edited(app, client):
    client.get("/api/me", headers=TEACHER)
    user = next(u for u in client.get("/api/users", headers=ADMIN).json if u["email"] == "teacher@example.org")
    url = f"/api/users/{user['id']}"
    assert client.patch(url, json={"status": "approved"}, headers=ADMIN).status_code == 200
    assert client.patch(url, json={"role": "admin"}, headers=ADMIN).status_code == 200
    assert client.patch(url, json={"status": "disabled", "role": "teacher", "name": "A Typed Name"}, headers=ADMIN).status_code == 200
    approve, role, other = rows(app, action="update_user")
    assert (approve["event_type"], approve["target_type"], approve["target_id"]) == ("approve", "user", user["id"])
    assert json.loads(approve["detail"]) == {"keys": ["status"], "status": "approved"}
    assert role["event_type"] == "edit" and json.loads(role["detail"]) == {"keys": ["role"], "role": "admin"}
    assert other["event_type"] == "edit"
    assert sorted(json.loads(other["detail"])["keys"]) == ["name", "role", "status"]
    assert {k: v for k, v in json.loads(other["detail"]).items() if k != "keys"} == {"status": "disabled", "role": "teacher"}
    assert "A Typed Name" not in json.dumps(rows(app), default=str)    # the box is named, its words are not kept
    # A word that is not one of the fixed ones is not kept either.
    assert client.patch(url, json={"status": "wow"}, headers=ADMIN).status_code == 400
    assert len(rows(app, action="update_user")) == 3


def test_a_session_is_submitted_sent_back_and_approved(app, client):
    b = made_up_batch(client)
    patch_sheet(client, upload(client, b["id"], "filled_sheet.jpg")[0], ADMIN, confirm=True)
    client.patch(f"/api/batches/{b['id']}", json=CAME, headers=ADMIN)
    send = lambda what, **kw: client.post(f"/api/batches/{b['id']}/{what}", headers=ADMIN, **kw)   # noqa: E731
    assert send("submit").status_code == 200
    assert send("reopen", json={"note": "check it again"}).status_code == 200
    assert send("submit").status_code == 200
    assert send("approve", json={}).status_code == 200
    assert send("approve", json={"undo": True}).status_code == 200

    def row(action):
        return rows(app, action=action)

    for action, kind in (("submit_batch", "submit"), ("reopen_batch", "send_back"), ("approve_batch", "approve")):
        for r in row(action):
            assert (r["event_type"], r["target_type"], r["target_id"], r["status_code"], r["method"]) == (
                kind, "batch", b["id"], 200, "POST")
    assert len(row("submit_batch")) == 2 and len(row("reopen_batch")) == 1
    assert row("reopen_batch")[0]["route"] == "/api/batches/:id/reopen"
    assert json.loads(row("reopen_batch")[0]["detail"]) == {"keys": ["note"]}       # the note itself is never kept
    approve, undo = row("approve_batch")
    assert approve["detail"] is None
    assert json.loads(undo["detail"]) == {"keys": ["undo"], "undo": True}


def test_the_rest_of_the_admin_routes(app, client):
    district = client.post("/api/ignite/districts", json={"name": "Nashik"}, headers=ADMIN)
    assert district.status_code == 201
    block = client.post("/api/ignite/blocks", json={"district_id": district.json["id"], "name": "Dindori"}, headers=ADMIN)
    assert block.status_code == 201
    assert client.patch(f"/api/ignite/districts/{district.json['id']}", json={"total_schools": 9}, headers=ADMIN).status_code == 200
    assert client.patch(f"/api/ignite/blocks/{block.json['id']}", json={"total_schools": 3}, headers=ADMIN).status_code == 200
    assert client.put("/api/ignite/settings", json={"hands_on_max": 5}, headers=ADMIN).status_code == 200
    assert client.put("/api/ignite/submitted/reach", headers=ADMIN,
                      json={"district": "Nashik", "block": "Dindori", "students_reached": 40}).status_code == 200
    b = made_up_batch(client)
    sheet = upload(client, b["id"], "filled_sheet.jpg")[0]
    assert client.put(f"/api/ignite/batches/{b['id']}", json={"left_out": True}, headers=ADMIN).status_code == 200
    assert client.put(f"/api/ignite/top/{sheet['id']}", json={"top5": True}, headers=ADMIN).status_code == 200
    # Publish needs a district with its blocks; Restore brings an earlier publish back.
    snap = client.post("/api/ignite/publish", json={"note": "first"}, headers=ADMIN)
    assert snap.status_code == 201
    assert client.post(f"/api/ignite/snapshots/{snap.json['id']}/restore", headers=ADMIN).status_code == 201
    assert client.delete(f"/api/ignite/blocks/{block.json['id']}", headers=ADMIN).status_code == 204
    assert client.delete(f"/api/ignite/districts/{district.json['id']}", headers=ADMIN).status_code == 204

    def one(action):
        found = rows(app, action=action)
        assert len(found) == 1, action
        return found[0]

    expected = {
        "add_district": ("create", "district", district.json["id"]), "add_block": ("create", "block", block.json["id"]),
        "update_district": ("edit", "district", district.json["id"]), "update_block": ("edit", "block", block.json["id"]),
        "set_ignite_settings": ("edit", "", ""), "set_reach": ("edit", "", ""),
        "set_batch_on_dashboard": ("edit", "batch", b["id"]), "mark_top": ("edit", "sheet", sheet["id"]),
        "ignite_publish": ("create", "snapshot", snap.json["id"]),
        "restore_snapshot": ("edit", "snapshot", snap.json["id"]),
        "delete_block": ("delete", "block", block.json["id"]), "delete_district": ("delete", "district", district.json["id"]),
    }
    for action, (kind, target, ident) in expected.items():
        r = one(action)
        assert (r["event_type"], r["target_type"], r["target_id"]) == (kind, target, ident), action
    assert json.loads(one("add_block")["detail"])["keys"] == ["district_id", "name"]


def test_loading_the_dashboard_sheet_and_the_old_master_are_uploads_and_removing_the_old_one_a_delete(app, client):
    assert import_sheet(client).status_code == 200                     # the file is called "Data for dashboard.xlsx"
    assert load_old_master(client, name="Quillfeather master.xlsx").status_code == 200
    assert client.delete("/api/ignite/submitted/old", headers=ADMIN).status_code == 204
    dashboard, = rows(app, action="ignite_import")
    old, = rows(app, action="load_old_sheet")
    gone, = rows(app, action="remove_old_sheet")
    for row, kind, code in ((dashboard, "upload", 200), (old, "upload", 200), (gone, "delete", 204)):
        assert (row["event_type"], row["target_type"], row["target_id"], row["status_code"]) == (kind, "", "", code)
    assert (dashboard["method"], dashboard["path"], old["method"], old["path"], gone["method"]) == (
        "POST", "/api/ignite/import", "POST", "/api/ignite/submitted/old", "DELETE")
    dump = json.dumps(rows(app), default=str)
    assert "Quillfeather" not in dump and "dashboard.xlsx" not in dump         # the names of the files are not kept
    # A file that is refused (400) is not an upload.
    before = len(rows(app))
    assert client.post("/api/ignite/submitted/old", headers=ADMIN, content_type="multipart/form-data",
                       data={"file": (io.BytesIO(b"not a workbook"), "master.xlsx")}).status_code == 400
    assert len(rows(app)) == before


# ---- what is never written ---------------------------------------------------------------------------

def test_nothing_a_person_typed_or_a_student_is_ever_kept(app, client):
    b = made_up_batch(client)
    sheet = upload(client, b["id"], "filled_sheet.jpg")[0]
    client.patch(f"/api/batches/{b['id']}", json=CAME, headers=ADMIN)
    assert patch_sheet(client, sheet, ADMIN, fields={"Name": "Zyxwv Quillfeather", "Roll Number": "RN-90210-ZX",
                                                      "Mobile Number": "9876543210", "gender": "Female"},
                       answers={"q1": "B"}).status_code == 200
    client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert client.post(f"/api/batches/{b['id']}/reopen", headers=ADMIN,
                       json={"note": "Please ask Qwerty Plumtree to look at roll RN-90210-ZX again"}).status_code == 200
    client.get(f"/api/batches/{b['id']}/results.csv", headers=ADMIN)

    fix = rows(app, action="correct_sheet", method="PATCH")[-1]
    assert sorted(json.loads(fix["detail"])["keys"]) == ["answers.q1", "fields.Mobile Number", "fields.Name",
                                                         "fields.Roll Number", "fields.gender"]
    note = rows(app, action="reopen_batch")[0]
    assert json.loads(note["detail"]) == {"keys": ["note"]}
    dump = json.dumps(rows(app), default=str, ensure_ascii=False)       # every column of every row
    for secret in SECRETS + ("9876543210", "ASHA PATIL", "Female", "Test Student"):
        assert secret not in dump, secret


def test_no_query_string_file_name_address_or_browser_is_ever_kept(app, client):
    b = made_up_batch(client)
    answer = client.post(f"/api/batches/{b['id']}/sheets?page=secret-query", headers=ADMIN, content_type="multipart/form-data",
                         data={"file": (open(FIXTURES / "filled_sheet.jpg", "rb"), "Quillfeather_scan.jpg"),
                               "source_name": "Quillfeather_scan.jpg"},
                         environ_base={"HTTP_USER_AGENT": "UnusualBrowser/9.9", "REMOTE_ADDR": "203.0.113.9"})
    assert answer.status_code == 201
    client.get(f"/api/batches/{b['id']}/results.csv?q=secret-query", headers=ADMIN,
               environ_base={"HTTP_USER_AGENT": "UnusualBrowser/9.9", "REMOTE_ADDR": "203.0.113.9"})
    up = rows(app, action="upload_sheet")[0]
    assert up["path"] == f"/api/batches/{b['id']}/sheets" and json.loads(up["detail"])["pages"] == 1
    dump = json.dumps(rows(app), default=str)
    for secret in ("secret-query", "Quillfeather", "UnusualBrowser", "203.0.113.9", "scan.jpg", "?"):
        assert secret not in dump, secret


# ---- what is not written -----------------------------------------------------------------------------

def test_failed_requests_write_nothing(app, client):
    t = make_test(client)
    client.get("/api/me", headers=ADMIN)

    def nothing(method, url, **kw):
        answer, added = seen(app, client, ADMIN, method, url, **kw)
        assert added == [], (url, answer.status_code, added)
        return answer.status_code

    assert nothing("post", "/api/tests", json={"name": "", "answer_key": {}}) == 400
    assert nothing("post", "/api/batches", json={"test_id": t["id"], "name": ""}) == 400
    assert nothing("patch", "/api/sheets/nope", json={"confirm": True}) == 404
    assert nothing("delete", "/api/batches/nope") == 404
    assert nothing("put", "/api/tests/nope", json={"name": "x"}) == 404
    assert nothing("post", "/api/batches/nope/sheets", data={"file": (io.BytesIO(b"x"), "x.jpg")},
                   content_type="multipart/form-data") == 404
    assert nothing("post", "/api/nothing-here", json={}) in (404, 405)
    assert nothing("get", "/api/batches/nope") == 404
    b = made_up_batch(client)
    assert nothing("post", f"/api/batches/{b['id']}/sheets", data={}, content_type="multipart/form-data") == 400
    assert nothing("post", f"/api/batches/{b['id']}/submit") == 400        # no sheets yet
    assert nothing("get", "/api/activity?type=nope") == 400


def test_a_request_that_is_refused_is_written_once_as_denied(app, client, teacher):
    b = made_up_batch(client)                                           # the admin's batch
    wipe(app)
    answer, added = seen(app, client, teacher, "get", "/api/users")
    assert answer.status_code == 403
    denied, = added
    assert (denied["event_type"], denied["action"], denied["status_code"], denied["method"]) == ("denied", "list_users", 403, "GET")
    assert (denied["user_email"], denied["user_role"], denied["route"]) == ("teacher@example.org", "teacher", "/api/users")

    answer, added = seen(app, client, teacher, "patch", f"/api/users/{HEX}", json={"status": "approved"})
    assert answer.status_code == 403
    denied, = added
    assert (denied["event_type"], denied["action"], denied["target_type"], denied["target_id"]) == ("denied", "update_user", "user", HEX)
    assert json.loads(denied["detail"]) == {"keys": ["status"], "status": "approved"}

    # A teacher deleting someone else's batch.
    answer, added = seen(app, client, teacher, "delete", f"/api/batches/{b['id']}")
    assert answer.status_code == 403
    denied, = added
    assert (denied["event_type"], denied["action"], denied["target_type"], denied["target_id"], denied["status_code"]) == (
        "denied", "delete_batch", "batch", b["id"], 403)
    assert client.get(f"/api/batches/{b['id']}", headers=teacher).status_code == 200   # still there

    # Unknown people (401) are not written; nor is a person waiting for approval, who is refused on every call
    # (see the next tests).
    assert seen(app, client, {}, "get", "/api/tests")[1] == []
    client.get("/api/me", headers=principal_header("waiting@example.org", "Waiting Person"))
    answer, added = seen(app, client, principal_header("waiting@example.org", "Waiting Person"), "get", "/api/tests")
    assert answer.status_code == 403 and added == []


def test_a_person_waiting_or_turned_off_fills_nothing_and_an_approved_one_at_most_20_refusals_a_minute(app, client, teacher):
    waiting = principal_header("waiting@example.org", "Waiting Person")
    client.get("/api/me", headers=waiting)
    wipe(app)
    for _ in range(30):
        assert client.get("/api/tests", headers=waiting).status_code == 403
        assert client.post("/api/tests", json={"any": 1}, headers=waiting).status_code == 403
    assert rows(app) == []                                          # waiting: nothing, however often

    user = next(u for u in client.get("/api/users", headers=ADMIN).json if u["email"] == "teacher@example.org")
    assert client.patch(f"/api/users/{user['id']}", json={"status": "disabled"}, headers=ADMIN).status_code == 200
    wipe(app)
    for _ in range(30):
        assert client.get("/api/tests", headers=teacher).status_code == 403
    assert rows(app) == []                                          # turned off: nothing

    assert client.patch(f"/api/users/{user['id']}", json={"status": "approved"}, headers=ADMIN).status_code == 200
    wipe(app)
    for _ in range(30):
        assert client.get("/api/users", headers=teacher).status_code == 403
    assert [r["event_type"] for r in rows(app)] == ["denied"] * activity.DENIED_PER_MINUTE
    with app.app_context():                                         # a minute later the count has gone
        session = app.extensions["db_session"]
        session.query(ActivityEvent).update({"occurred_at": datetime.now(UTC) - timedelta(minutes=2)})
        session.commit()
    assert client.get("/api/users", headers=teacher).status_code == 403
    assert len(rows(app)) == activity.DENIED_PER_MINUTE + 1


def test_a_body_nested_too_deep_to_parse_never_hides_a_change_or_a_refusal(app, client, teacher):
    b = made_up_batch(client)
    wipe(app)
    deep = b"[" * 100000                                            # under the size limit, over the parser's depth
    answer = client.delete(f"/api/batches/{b['id']}", data=deep, content_type="application/json", headers=ADMIN)
    assert answer.status_code == 204
    row, = rows(app)
    assert (row["event_type"], row["action"], row["target_type"], row["target_id"]) == ("delete", "delete_batch", "batch", b["id"])
    assert row["detail"] is None
    wipe(app)
    answer = client.patch(f"/api/users/{HEX}", data=deep, content_type="application/json", headers=teacher)
    assert answer.status_code == 403
    row, = rows(app)
    assert row["event_type"] == "denied" and row["detail"] is None


def test_a_body_sent_without_its_length_or_over_the_limit_is_not_read_for_names(app, client, teacher, monkeypatch):
    wipe(app)
    # No Content-Length (a body sent in pieces): not read, however large.
    answer = client.patch(f"/api/users/{HEX}", input_stream=io.BytesIO(b'{"status": "approved"}'),
                          content_type="application/json", headers=teacher,
                          environ_overrides={"CONTENT_LENGTH": None, "HTTP_TRANSFER_ENCODING": "chunked",
                                             "wsgi.input_terminated": True})   # as gunicorn passes a chunked body
    assert answer.status_code == 403
    denied, = rows(app)
    assert denied["event_type"] == "denied" and denied["detail"] is None
    wipe(app)
    answer = client.patch(f"/api/users/{HEX}", json={"status": "approved"}, headers=teacher)
    assert json.loads(rows(app)[0]["detail"])["keys"] == ["status"]   # with its length, the names are read
    wipe(app)
    monkeypatch.setattr(activity, "BODY_NAMES_MAX", 10)
    client.patch(f"/api/users/{HEX}", json={"status": "approved"}, headers=teacher)
    assert rows(app)[0]["detail"] is None                             # over the limit: not read


def test_text_typed_into_an_address_is_never_kept(app, client, teacher):
    wipe(app)
    answer, added = seen(app, client, teacher, "patch", "/api/users/Quillfeather%20RN-90210-ZX", json={"status": "approved"})
    assert answer.status_code == 403
    denied, = added
    assert (denied["path"], denied["route"], denied["target_id"]) == ("/api/users/:user_id", "/api/users/:user_id", "")
    # An id that looks like one is kept, as before.
    answer, added = seen(app, client, teacher, "patch", f"/api/users/{HEX}", json={"status": "approved"})
    assert (added[0]["path"], added[0]["route"], added[0]["target_id"]) == (f"/api/users/{HEX}", "/api/users/:id", HEX)
    # A new person's first request, to a page with text in its address, is written as the page's pattern.
    stranger = principal_header("stranger@example.org", "Stranger")
    answer, added = seen(app, client, stranger, "get", "/Quillfeather%20Roll/RN-90210-ZX")
    signup = [r for r in added if r["event_type"] == "signup"]
    assert len(signup) == 1 and signup[0]["path"] == "/:path" and signup[0]["route"] == "/:path"
    assert not any(secret in json.dumps(rows(app), default=str) for secret in SECRETS)


def test_a_refusal_after_half_a_change_does_not_save_the_half(tmp_path):
    """A route that changed something and then refused must not have its half-done change saved with the denied row."""
    from flask import Blueprint, Flask, abort, g

    from server.models import make_session_factory

    app = Flask("mini")
    app.extensions["settings"] = SimpleNamespace()
    _, session = make_session_factory(f"sqlite:///{tmp_path / 'mini.db'}")
    app.extensions["db_session"] = session
    bp = Blueprint("api", "mini_api", url_prefix="/api")

    @bp.post("/widgets")
    def make_widget():
        g.user.name = "changed and refused"       # a change that is never committed
        abort(403)

    app.register_blueprint(bp)
    activity.init_activity(app)

    @app.before_request
    def _user():
        g.user = session.get(User, "u1")

    @app.teardown_appcontext
    def _close(_):
        session.remove()

    with app.app_context():
        session.add(User(id="u1", email="teacher@example.org", name="Teacher", role="teacher", status="approved"))
        session.commit()
    assert app.test_client().post("/api/widgets", json={}).status_code == 403
    with app.app_context():
        assert session.get(User, "u1").name == "Teacher"
        assert [r.event_type for r in session.query(ActivityEvent).all()] == ["denied"]


def test_downloads_are_written_as_exports_and_reads_are_not(app, client):
    b = made_up_batch(client)
    sheet = upload(client, b["id"], "filled_sheet.jpg")[0]
    wipe(app)
    for url in ("/api/batches", "/api/tests", "/api/states", f"/api/batches/{b['id']}", f"/api/batches/{b['id']}/sheets",
                f"/api/sheets/{sheet['id']}/image", f"/api/sheets/{sheet['id']}/layout", "/api/users", "/api/places",
                "/api/ignite/overview", "/api/ignite/submitted/sessions", "/api/ignite/submitted/students",
                "/api/ignite/feed", "/api/activity"):
        client.get(url, headers=ADMIN)
    assert rows(app) == []

    for url, action in ((f"/api/batches/{b['id']}/results.csv", "results_csv"),
                        (f"/api/batches/{b['id']}/results.xlsx", "results_xlsx")):
        answer, added = seen(app, client, ADMIN, "get", url)
        assert answer.status_code == 200
        export, = added
        assert (export["event_type"], export["action"], export["target_type"], export["target_id"], export["status_code"]) == (
            "export", action, "batch", b["id"], 200)
        assert (export["method"], export["route"]) == ("GET", url.replace(b["id"], ":id"))
    for url, action in (("/api/ignite/submitted/students.csv", "submitted_students_csv"),
                        ("/api/ignite/submitted/students.xlsx", "submitted_students_xlsx")):
        export, = seen(app, client, ADMIN, "get", url)[1]
        assert (export["event_type"], export["action"], export["target_type"], export["target_id"]) == ("export", action, "", "")
    # A refused download is a refusal, and a missing one is nothing.
    assert seen(app, client, ADMIN, "get", f"/api/batches/{HEX}/results.csv")[1] == []


# ---- the page's own events ---------------------------------------------------------------------------

def test_the_page_may_send_only_pages_clicks_and_sign_out(app, client, teacher):
    wipe(app)
    events = [{"type": "page_view", "path": "/batches"},
              {"type": "click", "path": f"/batches/{HEX}", "label": "  Approve \n now ", "key": "approve", "tag": "button", "ago_ms": 300},
              {"type": "logout", "path": "/batches"},
              {"type": "login", "path": "/x"}, {"type": "upload", "path": "/x"}, {"type": "denied", "path": "/x"},
              {"type": "export", "path": "/x"}, {"type": "unknown", "path": "/x"}, {"type": "page_view"},
              {"type": "page_view", "path": "relative"}, {"type": "page_view", "path": 5}, 5, None, "text",
              {"type": ["page_view"], "path": "/x"}]
    r = post_events(client, events, session_id="ab-12_CD!!@@")
    assert r.status_code == 200 and r.json == {"saved": 3, "ignored": 12}
    view, click, bye = rows(app)
    assert [x["event_type"] for x in (view, click, bye)] == ["page_view", "click", "logout"]
    assert (click["label"], click["action"], click["tag"] if "tag" in click else None) == ("Approve now", "approve", None)
    assert json.loads(click["detail"]) == {"tag": "button"}
    assert (click["route"], click["path"], click["method"], click["status_code"]) == (
        "/batches/:id", f"/batches/{HEX}", "", None)
    assert (view["label"], view["action"], view["detail"], view["target_type"], view["target_id"]) == ("", "", None, "", "")
    assert {x["session_id"] for x in (view, click, bye)} == {"ab-12_CD"}
    assert {x["user_email"] for x in (view, click, bye)} == {"teacher@example.org"}
    assert {(x["user_name"], x["user_role"]) for x in (view, click, bye)} == {("Teacher", "teacher")}
    # The ingest itself is not a row of its own.
    assert rows(app, action="record_activity") == [] and len(rows(app)) == 3


def test_an_event_that_cannot_be_written_does_not_stop_the_others_of_its_request(app, client, teacher):
    from sqlalchemy import event

    def refuse_one(_mapper, _connection, row):
        if row.label == "refused":
            raise RuntimeError("this one cannot be written")

    event.listen(ActivityEvent, "before_insert", refuse_one)
    try:
        wipe(app)
        answer = post_events(client, [{"type": "click", "path": "/a", "label": "first"},
                                      {"type": "click", "path": "/a", "label": "refused"},
                                      {"type": "click", "path": "/a", "label": "last"}])
    finally:
        event.remove(ActivityEvent, "before_insert", refuse_one)
    assert answer.status_code == 200 and answer.json == {"saved": 2, "ignored": 1}
    assert [r["label"] for r in rows(app)] == ["first", "last"]


def test_the_person_is_the_one_signed_in_whatever_the_page_says(app, client, teacher):
    wipe(app)
    events = [{"type": "click", "path": "/batches", "label": "Go", "user_email": "admin@example.org",
               "user": "admin@example.org", "user_name": "Admin", "user_role": "admin", "method": "DELETE",
               "status_code": 500, "target_id": "abc", "event_type": "delete"}]
    assert post_events(client, events, user_email="admin@example.org", email="admin@example.org").json["saved"] == 1
    row, = rows(app)
    assert (row["user_email"], row["user_name"], row["user_role"], row["event_type"], row["method"],
            row["status_code"], row["target_id"]) == ("teacher@example.org", "Teacher", "teacher", "click", "", None, "")


def test_the_address_of_a_page_event_has_no_query_string_or_fragment(app, client, teacher):
    wipe(app)
    post_events(client, [{"type": "page_view", "path": f"/batches/{HEX}?q=secret-words&x=1#frag"},
                         {"type": "page_view", "path": "/a#b?c"}, {"type": "page_view", "path": "/" + "x" * 500},
                         {"type": "page_view", "path": "/data/12/7"}])
    first, second, long_one, numbers = rows(app)
    assert (first["path"], first["route"]) == (f"/batches/{HEX}", "/batches/:id")
    assert second["path"] == "/a"
    assert len(long_one["path"]) == 400
    assert (numbers["path"], numbers["route"]) == ("/data/12/7", "/data/:n/:n")
    assert "secret-words" not in json.dumps(rows(app), default=str)


def test_label_key_tag_and_time_are_cleaned(app, client, teacher):
    wipe(app)
    before = datetime.now(UTC)
    post_events(client, [
        {"type": "click", "path": "/x", "label": "L" * 300, "key": "k" * 100, "tag": "t" * 50, "ago_ms": 0},
        {"type": "click", "path": "/x", "label": "a\x00b\u202ec", "key": "sign_out \u0915", "tag": "", "ago_ms": -50},
        {"type": "click", "path": "/x", "ago_ms": 99_999_999}, {"type": "click", "path": "/x", "ago_ms": "abc"},
        {"type": "click", "path": "/x", "ago_ms": None}, {"type": "click", "path": "/x", "ago_ms": True},
        {"type": "click", "path": "/x", "ago_ms": 2500.9}, {"type": "click", "path": "/x", "ago_ms": 1e999},
        {"type": "click", "path": "/x"}])
    long_one, odd, far, text, none, boolean, fraction, infinite, missing = rows(app)
    assert len(long_one["label"]) == 200 and len(long_one["action"]) == 60
    assert json.loads(long_one["detail"]) == {"tag": "t" * 20}
    assert odd["label"] == "ab\u202ec" and odd["action"] == "sign_out" and odd["detail"] is None
    # Every event of one request is timed from the same moment, so the differences are exact.
    base = missing["occurred_at"]
    assert before - timedelta(seconds=1) <= base.replace(tzinfo=UTC) <= datetime.now(UTC)
    assert (base - far["occurred_at"]) == timedelta(milliseconds=3_600_000)
    assert (base - fraction["occurred_at"]) == timedelta(milliseconds=2500)
    for same in (odd, text, none, boolean, infinite):
        assert same["occurred_at"] == base


def test_at_most_50_events_and_100_kb_and_a_body_it_can_read(app, client, teacher):
    wipe(app)
    one = {"type": "page_view", "path": "/batches"}
    assert post_events(client, [one] * 50).json == {"saved": 50, "ignored": 0}
    assert len(rows(app)) == 50
    r = post_events(client, [one] * 51)
    assert r.status_code == 400 and "50" in r.json["error"]
    assert len(rows(app)) == 50
    r = client.post("/api/activity", data=b'{"events": [], "pad": "' + b"x" * (101 * 1024) + b'"}',
                    content_type="application/json", headers=TEACHER)
    assert r.status_code == 413 and r.json["error"]
    for bad in (b"not json", b"[]", b"{}", b'{"events": "x"}', b'{"events": {}}', b'{"events": null}', b"", b"[" * 50000):
        r = client.post("/api/activity", data=bad, content_type="application/json", headers=TEACHER)
        assert r.status_code == 400 and r.json["error"], bad[:20]
    assert len(rows(app)) == 50
    # A beacon sent as the browser leaves has no JSON type: the body is read all the same.
    r = client.post("/api/activity", data=json.dumps({"events": [one]}), content_type="text/plain", headers=TEACHER)
    assert r.status_code == 200 and r.json["saved"] == 1
    assert post_events(client, []).json == {"saved": 0, "ignored": 0}


@pytest.mark.parametrize("ago_ms", [0, 3_600_000])
def test_one_person_is_slowed_at_600_events_in_a_minute_counted_when_they_arrive(app, client, teacher, ago_ms):
    """What an event says about when it happened (an hour ago, say) does not change how many arrive."""
    wipe(app)
    clock = {"now": 1000.0}
    app.extensions["activity_arrivals"] = activity.Arrivals(clock=lambda: clock["now"])
    fifty = [{"type": "click", "path": "/batches", "label": "Go", "ago_ms": ago_ms}] * 50
    for _ in range(12):
        assert post_events(client, fifty).json == {"saved": 50, "ignored": 0}     # 600 events
    answer = post_events(client, fifty)
    assert answer.status_code == 429 and answer.is_json and answer.json["error"]
    assert len(rows(app)) == 600                                           # and nothing was written
    assert post_events(client, fifty, headers=ADMIN).status_code == 200    # another person is not slowed
    clock["now"] += 30
    assert post_events(client, fifty).status_code == 429                   # half a minute on: still counted
    clock["now"] += 31                                                     # a minute after the first ones
    assert post_events(client, fifty).status_code == 200


def test_the_counter_forgets_people_who_have_been_quiet():
    clock = {"now": 0.0}
    counter = activity.Arrivals(clock=lambda: clock["now"])
    counter.PEOPLE_MAX = 5
    for i in range(5):
        assert counter.allow(f"p{i}@example.org", 1)
    clock["now"] = 100.0
    assert counter.allow("late@example.org", 1)
    assert list(counter._seen) == ["late@example.org"]                           # the five quiet ones are gone
    assert counter.allow("p0@example.org", activity.MAX_PER_MINUTE) is True      # one request may take it over
    assert counter.allow("p0@example.org", 1) is False


def test_characters_an_excel_file_cannot_hold_are_never_stored_or_written(app, client, admin, teacher):
    from openpyxl import load_workbook

    wipe(app)
    assert post_events(client, [{"type": "click", "path": "/batches", "label": "bad\uffff end\ufffe"}]).json["saved"] == 1
    row, = rows(app)
    assert row["label"] == "bad end"
    put(app, label="raw\uffff", user_name="name\ufffe")                    # a row that got there some other way
    answer = client.get("/api/activity.xlsx", headers=ADMIN)
    assert answer.status_code == 200
    cells = [c.value for r in load_workbook(io.BytesIO(answer.data)).active.iter_rows() for c in r]
    assert "raw" in cells and "name" in cells
    assert not any(isinstance(v, str) and ("\uffff" in v or "\ufffe" in v) for v in cells)


def test_who_may_send_events(app, client, teacher):
    wipe(app)
    one = {"type": "page_view", "path": "/batches"}
    assert client.post("/api/activity", json={"events": [one]}).status_code == 401
    client.get("/api/me", headers=principal_header("waiting@example.org", "Waiting"))
    wipe(app)
    answer = client.post("/api/activity", json={"events": [one]}, headers=principal_header("waiting@example.org", "Waiting"))
    assert answer.status_code == 403
    assert rows(app) == []                                                 # a person waiting for approval writes nothing, not even a refusal
    assert post_events(client, [one], headers=TEACHER).status_code == 200  # an approved teacher may


def test_logging_off_nothing_is_written_and_the_page_is_told(tmp_path):
    app = make_app(tmp_path, ACTIVITY_LOG_ENABLED=False, IGNITE_ENABLED=True)
    client = app.test_client()
    one = {"type": "click", "path": "/batches", "label": "Go"}
    assert client.get("/api/me", headers=ADMIN).status_code == 200
    assert post_events(client, [one, one], headers=ADMIN).json == {"saved": 0, "ignored": 2, "enabled": False}
    make_test(client)
    b = made_up_batch(client)
    client.delete(f"/api/batches/{b['id']}", headers=ADMIN)
    client.get("/api/users", headers=TEACHER)                              # a refusal too
    client.get(f"/api/batches/{b['id']}/results.csv", headers=ADMIN)
    assert rows(app) == []
    # Rows that were written stay readable, and a bad body is still a bad body.
    put(app, label="written before")
    assert [r["label"] for r in client.get("/api/activity", headers=ADMIN).json["rows"]] == ["written before"]
    assert post_events(client, [one] * 51, headers=ADMIN).status_code == 400
    # The download is not written either.
    assert client.get("/api/activity.csv", headers=ADMIN).status_code == 200
    assert len(rows(app)) == 1


# ---- the list -----------------------------------------------------------------------------------------

@pytest.fixture()
def admin(client, app):
    """The admin, with an empty log (the account's own signup row is cleared)."""
    client.get("/api/me", headers=ADMIN)
    wipe(app)
    return ADMIN


def listing(client, headers=ADMIN, **params):
    answer = client.get("/api/activity", query_string=params, headers=headers)
    assert answer.status_code == 200, answer.json
    return answer.json


def labels(answer):
    return [r["label"] for r in answer["rows"]]


def test_the_list_has_the_documented_shape(app, client, admin):
    put(app, user_email="asha@example.org", user_name="Asha Test", user_role="teacher", event_type="click", label="Go",
        occurred_at=datetime(2026, 12, 15, 10, 4, 5, 123000, tzinfo=UTC), path="/batches", route="/batches",
        session_id="k3j2h1", detail=json.dumps({"tag": "button"}))
    put(app, event_type="login", occurred_at=datetime(2026, 12, 15, 11, 0, 0, tzinfo=UTC), detail="not json")
    answer = listing(client)
    assert sorted(answer) == ["counts", "limit", "offset", "rows", "total", "types", "xlsx_max_rows"]
    assert answer["xlsx_max_rows"] == activity.XLSX_MAX_ROWS
    assert (answer["total"], answer["limit"], answer["offset"], answer["counts"]) == (2, 100, 0, {"login": 1, "click": 1})
    assert answer["types"][0] == {"value": "login", "label": "Sign-ins"}
    assert [(t["value"], t["label"]) for t in answer["types"]] == [
        ("login", "Sign-ins"), ("logout", "Sign-outs"), ("signup", "New accounts"), ("page_view", "Pages opened"),
        ("click", "Clicks"), ("upload", "Uploads"), ("create", "Created"), ("edit", "Edits"), ("delete", "Deletes"),
        ("approve", "Approvals"), ("send_back", "Sent back"), ("submit", "Submitted"), ("export", "Downloads"),
        ("denied", "Refused")]
    newest, oldest = answer["rows"]
    assert sorted(oldest) == sorted(activity.COLUMNS)
    assert oldest["occurred_at"] == "2026-12-15T10:04:05.123Z" and oldest["detail"] == {"tag": "button"}
    assert oldest["status_code"] is None and oldest["user_name"] == "Asha Test" and oldest["session_id"] == "k3j2h1"
    assert newest["detail"] is None and newest["occurred_at"] == "2026-12-15T11:00:00.000Z"


def test_the_list_is_newest_first_by_the_time_it_happened_then_by_id(app, client, admin):
    T = datetime(2026, 12, 15, 10, 0, 0, tzinfo=UTC)
    # A page event reaches the server a few seconds after it happened: a higher id and an earlier time.
    ids = [put(app, label=label, occurred_at=T + timedelta(seconds=seconds))
           for label, seconds in (("a", 1), ("b", 9), ("c", 5), ("d", 5), ("e", 3), ("f", 8), ("g", 2))]
    # c and d happened in the same second: the one written later (d) is the newer.
    assert labels(listing(client)) == ["b", "f", "d", "c", "e", "g", "a"]
    assert labels(listing(client, order="desc")) == ["b", "f", "d", "c", "e", "g", "a"]
    assert labels(listing(client, order="asc")) == ["a", "g", "e", "c", "d", "f", "b"]
    assert listing(client, order="ASC")["rows"][0]["id"] == ids[0]
    # Pages follow the same order, and after_id and before_id only filter by id.
    assert labels(listing(client, limit=3, offset=3)) == ["c", "e", "g"]
    assert labels(listing(client, after_id=ids[3])) == ["f", "e", "g"]
    assert labels(listing(client, before_id=ids[2])) == ["b", "a"]
    assert client.get("/api/activity?order=sideways", headers=ADMIN).status_code == 400


def test_the_list_pages(app, client, admin):
    for i in range(7):
        put(app, label=f"row{i}", occurred_at=datetime(2026, 12, 15, 10, 0, i, tzinfo=UTC))
    assert labels(listing(client, limit=3)) == ["row6", "row5", "row4"]
    assert labels(listing(client, limit=3, offset=3)) == ["row3", "row2", "row1"]
    assert labels(listing(client, limit=3, offset=6)) == ["row0"]
    page = listing(client, limit=3, offset=3)
    assert (page["total"], page["limit"], page["offset"]) == (7, 3, 3)
    assert listing(client, limit=500)["limit"] == 500 and listing(client)["limit"] == 100
    assert listing(client, offset=50)["rows"] == []
    for params in ({"limit": 0}, {"limit": 501}, {"limit": "abc"}, {"limit": "2.5"}, {"offset": -1}, {"offset": "x"},
                   {"limit": -3}, {"limit": 10 ** 30}):
        answer = client.get("/api/activity", query_string=params, headers=ADMIN)
        assert answer.status_code == 400 and answer.json["error"], params


def test_the_list_filters_by_person_and_type_and_counts_ignore_the_type(app, client, admin):
    put(app, user_email="asha@example.org", event_type="login", label="1")
    put(app, user_email="asha@example.org", event_type="click", label="2")
    put(app, user_email="asha@example.org", event_type="click", label="3")
    put(app, user_email="ravi@example.org", event_type="click", label="4")
    put(app, user_email="ravi@example.org", event_type="upload", label="5")
    put(app, user_email="ravi@example.org", event_type="edit", label="6")
    everything = listing(client)
    assert everything["total"] == 6 and everything["counts"] == {"login": 1, "click": 3, "upload": 1, "edit": 1}
    asha = listing(client, user="Asha@Example.org")                # exact, whatever the capitals
    assert sorted(labels(asha)) == ["1", "2", "3"] and asha["total"] == 3
    assert asha["counts"] == {"login": 1, "click": 2}
    assert listing(client, user="asha")["total"] == 0              # exact: a part of an address is nobody
    clicks = listing(client, type="click")
    assert sorted(labels(clicks)) == ["2", "3", "4"] and clicks["total"] == 3
    assert clicks["counts"] == {"login": 1, "click": 3, "upload": 1, "edit": 1}      # every filter but the type
    two = listing(client, type="login,upload")
    assert sorted(labels(two)) == ["1", "5"] and two["total"] == 2
    assert listing(client, type="click, upload ,", user="ravi@example.org")["total"] == 2
    assert listing(client, type="click", user="asha@example.org")["counts"] == {"login": 1, "click": 2}
    assert listing(client, type="")["total"] == 6
    for bad in ("nope", "click,nope", "Click"):
        answer = client.get("/api/activity", query_string={"type": bad}, headers=ADMIN)
        assert answer.status_code == 400 and "unknown event type" in answer.json["error"]


def test_the_days_are_india_days(app, client, admin):
    edges = {"before_start": datetime(2026, 12, 14, 18, 29, 59, tzinfo=UTC),
             "start": datetime(2026, 12, 14, 18, 30, 0, tzinfo=UTC),
             "noon": datetime(2026, 12, 15, 6, 30, 0, tzinfo=UTC),
             "last_second": datetime(2026, 12, 15, 18, 29, 59, tzinfo=UTC),
             "next_day": datetime(2026, 12, 15, 18, 30, 0, tzinfo=UTC)}
    for name, when in edges.items():
        put(app, label=name, occurred_at=when)
    assert sorted(labels(listing(client, **{"from": "2026-12-15"}))) == ["last_second", "next_day", "noon", "start"]
    assert sorted(labels(listing(client, to="2026-12-15"))) == ["before_start", "last_second", "noon", "start"]
    assert sorted(labels(listing(client, **{"from": "2026-12-15", "to": "2026-12-15"}))) == ["last_second", "noon", "start"]
    assert labels(listing(client, **{"from": "2026-12-16"})) == ["next_day"]           # 18:30 UTC is midnight in India
    assert listing(client, **{"from": "2026-12-17"})["rows"] == []
    assert listing(client, to="2026-12-14")["rows"][0]["label"] == "before_start"
    # Date-times say their own offset: +05:30 is the same moment as the UTC row.
    assert sorted(labels(listing(client, **{"from": "2026-12-15T00:00:00+05:30"}))) == ["last_second", "next_day", "noon", "start"]
    assert sorted(labels(listing(client, **{"from": "2026-12-14T18:30:00Z", "to": "2026-12-15T06:30:00Z"}))) == ["noon", "start"]
    assert labels(listing(client, to="2026-12-14T18:29:59.000Z")) == ["before_start"]            # the time itself counts
    assert labels(listing(client, **{"from": "2026-12-15T12:00:00 05:30", "to": "2026-12-15T12:00:00 05:30"})) == ["noon"]   # "+" came as a space
    # Counts follow the days too.
    assert listing(client, **{"from": "2026-12-15", "to": "2026-12-15"})["counts"] == {"click": 3}
    for bad in ("yesterday", "2026-13-45", "2026-12-15T10:00:00", "15/12/2026", "2026-12", "2026-12-15T25:00:00Z"):
        for name in ("from", "to"):
            answer = client.get("/api/activity", query_string={name: bad}, headers=ADMIN)
            assert answer.status_code == 400 and answer.json["error"], (name, bad)
    assert "offset" in client.get("/api/activity?from=2026-12-15T10:00:00", headers=ADMIN).json["error"]
    # Days the clock cannot hold (once in UTC, or a day after) are refused, not a server error.
    assert client.get("/api/activity?from=0001-01-01", headers=ADMIN).status_code == 400
    assert client.get("/api/activity?to=9999-12-31", headers=ADMIN).status_code == 400
    assert client.get("/api/activity?from=9999-12-31", headers=ADMIN).status_code == 200


def test_the_text_search_finds_a_part_of_each_searched_column_and_reads_percent_as_percent(app, client, admin):
    put(app, label="Uniqlabel Here")
    put(app, route="/api/uniqroute/:id", path="/api/uniqroute/abc")
    put(app, path="/api/uniqpath")
    put(app, target_id="uniqtarget-1")
    put(app, action="uniqaction")
    put(app, user_name="Uniqname Tester")
    put(app, user_email="uniqmail@example.org")
    put(app, label="100% done"), put(app, label="100x done")
    put(app, label="a_b"), put(app, label="axb")
    found = lambda q: sorted(listing(client, q=q)["total"] for _ in [0])[0]    # noqa: E731
    for token, expected in (("uniqlabel", 1), ("UNIQROUTE", 1), ("uniqpath", 1), ("uniqtarget", 1), ("uniqaction", 1),
                            ("uniqname", 1), ("uniqmail", 1), ("zzz-nothing", 0), ("here", 1)):
        assert found(token) == expected, token
    assert labels(listing(client, q="100%")) == ["100% done"]        # % is a percent sign, not "anything"
    assert labels(listing(client, q="a_b")) == ["a_b"]               # _ is an underscore, not "any letter"
    put(app, label="[Draft] one"), put(app, label="d")
    assert labels(listing(client, q="[draft]")) == ["[Draft] one"]   # [ ] are brackets, not "one of these letters"
    assert labels(listing(client, q="[")) == ["[Draft] one"]
    assert listing(client, q="%")["total"] == 1 and listing(client, q="_")["total"] == 1
    assert listing(client, q="'; drop table activity_log; --")["total"] == 0
    assert listing(client)["total"] == 13                            # and the table is still there
    # The search counts as a filter for the counts too.
    assert listing(client, q="uniqlabel")["counts"] == {"click": 1}


def test_the_search_escapes_what_sql_server_reads_as_a_pattern():
    from sqlalchemy.dialects import mssql

    condition = activity._conditions(activity.Filters(q="[a]%_/"))[0]
    sql = str(condition.compile(dialect=mssql.dialect(), compile_kwargs={"literal_binds": True}))
    assert "/[a]/%/_//" in sql and "ESCAPE '/'" in sql          # the [ that opens a set is escaped; a lone ] is plain


def test_after_id_and_before_id(app, client, admin):
    ids = [put(app, label=f"r{i}", occurred_at=datetime(2026, 12, 15, 10, 0, i, tzinfo=UTC)) for i in range(5)]
    assert sorted(labels(listing(client, after_id=ids[2]))) == ["r3", "r4"]
    assert sorted(labels(listing(client, before_id=ids[2]))) == ["r0", "r1"]
    assert labels(listing(client, after_id=ids[0], before_id=ids[4], order="asc")) == ["r1", "r2", "r3"]
    assert listing(client, after_id=ids[4])["total"] == 0
    assert listing(client, after_id=ids[2])["counts"] == {"click": 2}
    for bad in ("x", "1.5", str(10 ** 30)):
        assert client.get("/api/activity", query_string={"after_id": bad}, headers=ADMIN).status_code == 400
        assert client.get("/api/activity", query_string={"before_id": bad}, headers=ADMIN).status_code == 400


def test_only_an_admin_reads_the_log_and_each_refusal_is_written(app, client, teacher):
    for url, action in (("/api/activity", "activity_list"), ("/api/activity.csv", "activity_csv"),
                        ("/api/activity.xlsx", "activity_xlsx")):
        answer, added = seen(app, client, teacher, "get", url)
        assert answer.status_code == 403 and answer.json["error"] == "admin only"
        denied, = added
        assert (denied["event_type"], denied["action"], denied["status_code"], denied["user_email"]) == (
            "denied", action, 403, "teacher@example.org")
        assert denied["path"] == url
    assert client.get("/api/activity").status_code == 401
    waiting = principal_header("waiting@example.org", "Waiting")
    client.get("/api/me", headers=waiting)
    assert client.get("/api/activity", headers=waiting).status_code == 403
    assert client.post("/api/activity", json={"events": []}, headers=waiting).status_code == 403
    assert client.get("/api/activity.csv?after_id=0", headers=teacher).status_code == 403


# ---- downloads ----------------------------------------------------------------------------------------

def csv_of(answer):
    text = answer.get_data(as_text=True)
    return text, list(csv.reader(io.StringIO(text, newline="")))


def test_the_csv_has_the_columns_the_times_and_the_line_ends_documented(app, client, admin):
    put(app, user_email="asha@example.org", user_name="Asha Test", event_type="click", label="Go", path="/batches",
        route="/batches", method="", detail=json.dumps({"tag": "button"}), session_id="k3j2h1",
        occurred_at=datetime(2026, 12, 15, 10, 4, 5, 123456, tzinfo=UTC))
    put(app, event_type="upload", status_code=201, method="POST", target_type="batch", target_id=HEX,
        occurred_at=datetime(2026, 12, 15, 10, 5, 0, tzinfo=UTC), label="Marathi \u092e\u0930\u093e\u0920\u0940")
    answer = client.get("/api/activity.csv", headers=ADMIN)
    assert answer.status_code == 200 and answer.mimetype == "text/csv" and "utf-8" in answer.headers["Content-Type"].lower()
    assert re.fullmatch(r'attachment; filename="activity_\d{4}-\d{2}-\d{2}\.csv"', answer.headers["Content-Disposition"])
    raw = answer.get_data()
    assert not raw.startswith(b"\xef\xbb\xbf")                          # no byte-order mark
    text, table = csv_of(answer)
    assert table[0] == list(activity.COLUMNS) == ["id", "occurred_at", "user_email", "user_name", "user_role", "event_type",
                                                   "action", "target_type", "target_id", "route", "path", "method",
                                                   "status_code", "label", "detail", "session_id"]
    assert text.count("\r\n") == len(table) and text.count("\n") == text.count("\r\n")
    first, second = table[1:]
    assert first[1] == "2026-12-15T10:04:05.123Z" and second[1] == "2026-12-15T10:05:00.000Z"
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", first[1])
    assert first[14] == json.dumps({"tag": "button"}) and first[12] == "" and first[11] == ""
    assert second[12] == "201" and second[13] == "Marathi \u092e\u0930\u093e\u0920\u0940"
    assert [int(first[0]) < int(second[0])] == [True]
    # No rows: still the header.
    wipe(app)
    assert csv_of(client.get("/api/activity.csv", headers=ADMIN))[1] == [list(activity.COLUMNS)]


def test_a_text_that_starts_like_a_formula_is_quoted(app, client, admin):
    for i, start in enumerate(("=1+1", "+91 Add", "-10", "@SUM(A1)")):
        put(app, label=f"{start} label", user_name=f"{start} name", action=f"{start}act",
            user_email=f"{start.lower()}@example.org")
    put(app, label="plain =label", user_name="Plain", action="plain", user_email="plain@example.org")
    _, table = csv_of(client.get("/api/activity.csv", headers=ADMIN))
    body = table[1:]
    for r, start in zip(body, ("=1+1", "+91 Add", "-10", "@SUM(A1)")):
        assert r[13] == f"'{start} label" and r[3] == f"'{start} name" and r[6] == f"'{start}act"
        assert r[2] == f"'{start.lower()}@example.org"
    assert (body[4][13], body[4][3], body[4][6], body[4][2]) == ("plain =label", "Plain", "plain", "plain@example.org")
    # The same in the Excel file: a "=" must not become a formula.
    from openpyxl import load_workbook

    sheet = load_workbook(io.BytesIO(client.get("/api/activity.xlsx", headers=ADMIN).data)).active
    assert sheet.cell(2, 14).value == "'=1+1 label" and sheet.cell(2, 14).data_type == "s"


def test_the_csv_pulls_only_what_is_new_oldest_first(app, client, admin):
    ids = [put(app, label=f"r{i}", occurred_at=datetime(2026, 12, 15, 10, 0, 9 - i, tzinfo=UTC)) for i in range(5)]
    _, table = csv_of(client.get("/api/activity.csv", headers=ADMIN))
    assert [r[13] for r in table[1:]] == ["r0", "r1", "r2", "r3", "r4"]         # by id, not by the time
    # What is new is what has an id above the last one copied. The download above is now a row of its own.
    first_download, = rows(app, event_type="export")
    _, table = csv_of(client.get("/api/activity.csv", query_string={"after_id": ids[4]}, headers=ADMIN))
    assert [int(r[0]) for r in table[1:]] == [first_download["id"]]
    clicks = {"type": "click"}
    _, table = csv_of(client.get("/api/activity.csv", query_string={**clicks, "after_id": ids[2]}, headers=ADMIN))
    assert [int(r[0]) for r in table[1:]] == ids[3:]
    _, table = csv_of(client.get("/api/activity.csv", query_string={**clicks, "order": "desc"}, headers=ADMIN))
    assert [int(r[0]) for r in table[1:]] == ids                               # always oldest first
    _, table = csv_of(client.get("/api/activity.csv", query_string={**clicks, "before_id": ids[3]}, headers=ADMIN))
    assert [int(r[0]) for r in table[1:]] == ids[:3]
    _, table = csv_of(client.get("/api/activity.csv", query_string={**clicks, "user": "teacher@example.org", "q": "r3"},
                                 headers=ADMIN))
    assert [r[13] for r in table[1:]] == ["r3"]
    _, table = csv_of(client.get("/api/activity.csv", query_string={"limit": 2, "offset": 3}, headers=ADMIN))
    assert [int(r[0]) for r in table[1:]] == ids[:2]                           # limit is allowed; offset is no filter here
    for bad in ({"limit": 0}, {"limit": "x"}, {"type": "nope"}, {"from": "never"}, {"after_id": "x"}):
        assert client.get("/api/activity.csv", query_string=bad, headers=ADMIN).status_code == 400


def test_a_large_log_comes_out_in_chunks_complete_and_in_order(app, client, admin, monkeypatch):
    monkeypatch.setattr(activity, "CSV_CHUNK_ROWS", 3)
    ids = [put(app, label=f"r{i}") for i in range(10)]
    chunks = []
    real = activity._chunks

    def counting(*args, **kw):
        for chunk in real(*args, **kw):
            chunks.append(len(chunk))
            yield chunk

    monkeypatch.setattr(activity, "_chunks", counting)
    text, table = csv_of(client.get("/api/activity.csv", headers=ADMIN))
    assert [int(r[0]) for r in table[1:]] == ids and table[0][0] == "id" and len(table) == 11
    assert chunks == [3, 3, 3, 1] and text.count("id,occurred_at,") == 1          # one header, whatever the chunks
    clicks = {"type": "click"}
    for limit, expected in ((4, 4), (6, 6), (3, 3), (1, 1), (50, 10)):
        _, table = csv_of(client.get("/api/activity.csv", query_string={**clicks, "limit": limit}, headers=ADMIN))
        assert [int(r[0]) for r in table[1:]] == ids[:expected], limit
    # Rows that fill the chunks exactly end cleanly too.
    _, table = csv_of(client.get("/api/activity.csv", query_string={**clicks, "after_id": ids[3]}, headers=ADMIN))
    assert [int(r[0]) for r in table[1:]] == ids[4:]


def test_the_csv_is_streamed_and_what_it_opens_is_closed_at_the_end(app, client, admin, monkeypatch):
    """The app closes the database session when a request ends, but the chunks are read after the view has returned:
    the stream keeps its own request alive, reads in a session of its own and closes it with the last chunk."""
    monkeypatch.setattr(activity, "CSV_CHUNK_ROWS", 2)
    for i in range(7):
        put(app, label=f"r{i}")
    answer = client.get("/api/activity.csv", headers=ADMIN, buffered=False)
    assert answer.status_code == 200
    chunks = list(answer.response)                                # pulled one at a time, as a server would
    assert len(chunks) == 4 and chunks[0].startswith(b"id,occurred_at,")
    assert b"".join(chunks).count(b"\r\n") == 8                  # the header and seven rows, none lost
    assert not app.extensions["db_session"].registry.has()        # nothing is left open when the last chunk has gone


def test_a_download_is_written_as_an_export_and_is_not_in_itself(app, client, admin):
    put(app, label="r0")
    _, table = csv_of(client.get("/api/activity.csv", headers=ADMIN))
    assert [r[13] for r in table[1:]] == ["r0"]                    # its own row is written after it
    export, = rows(app, event_type="export")
    assert (export["action"], export["target_type"], export["target_id"], export["status_code"], export["method"]) == (
        "activity_csv", "activity", "", 200, "GET")
    assert (export["user_email"], export["user_role"], export["path"]) == ("admin@example.org", "admin", "/api/activity.csv")
    assert export["detail"] is None
    csv_of(client.get("/api/activity.csv?q=secret-words&user=someone@example.org", headers=ADMIN))
    dump = json.dumps(rows(app), default=str)
    assert "secret-words" not in dump and "someone@example.org" not in dump           # the filters are never kept
    _, table = csv_of(client.get("/api/activity.csv", headers=ADMIN))                 # holds the earlier downloads
    assert [r[5] for r in table[1:]] == ["click", "export", "export"]
    assert client.get("/api/activity.xlsx", headers=ADMIN).status_code == 200
    xlsx, = rows(app, action="activity_xlsx")
    assert (xlsx["event_type"], xlsx["target_type"], xlsx["path"]) == ("export", "activity", "/api/activity.xlsx")


def test_the_excel_file_has_the_columns_real_dates_and_a_frozen_heading(app, client, admin):
    from openpyxl import load_workbook

    put(app, user_email="asha@example.org", user_name="Asha Test", event_type="click", label="Go", status_code=None,
        detail=json.dumps({"tag": "button"}), occurred_at=datetime(2026, 12, 15, 10, 4, 5, 123000, tzinfo=UTC))
    put(app, event_type="upload", status_code=201, label="", occurred_at=datetime(2026, 12, 15, 10, 5, 0, tzinfo=UTC))
    answer = client.get("/api/activity.xlsx", headers=ADMIN)
    assert answer.status_code == 200 and answer.mimetype == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    assert re.fullmatch(r'attachment; filename="activity_\d{4}-\d{2}-\d{2}\.xlsx"', answer.headers["Content-Disposition"])
    sheet = load_workbook(io.BytesIO(answer.data)).active
    assert [c.value for c in sheet[1]] == list(activity.COLUMNS)
    assert all(c.font.b for c in sheet[1]) and sheet.freeze_panes == "A2"
    assert sheet.max_row == 3
    first, second = sheet[2], sheet[3]
    assert isinstance(first[1].value, datetime) and first[1].value.replace(microsecond=0) == datetime(2026, 12, 15, 10, 4, 5)
    assert first[1].number_format == "yyyy-mm-dd hh:mm:ss" and first[1].value.tzinfo is None
    assert (first[2].value, first[3].value, first[5].value, first[13].value) == ("asha@example.org", "Asha Test", "click", "Go")
    assert first[14].value == json.dumps({"tag": "button"}) and first[12].value is None
    assert second[12].value == 201 and second[5].value == "upload" and second[0].value == rows(app)[1]["id"]
    assert sheet.column_dimensions["B"].width and sheet.column_dimensions["O"].width
    # The filters work here too.
    only = load_workbook(io.BytesIO(client.get("/api/activity.xlsx?type=upload", headers=ADMIN).data)).active
    assert only.max_row == 2 and only["F2"].value == "upload"
    assert load_workbook(io.BytesIO(client.get("/api/activity.xlsx?type=login", headers=ADMIN).data)).active.max_row == 1


def test_more_rows_than_excel_may_hold_is_refused(app, client, admin, monkeypatch):
    from openpyxl import load_workbook

    for i in range(4):
        put(app, label=f"r{i}", event_type="click" if i < 3 else "upload")
    monkeypatch.setattr(activity, "XLSX_MAX_ROWS", 3)               # the real limit is 100,000
    answer = client.get("/api/activity.xlsx", headers=ADMIN)
    assert answer.status_code == 400 and "Narrow the dates" in answer.json["error"] and "CSV" in answer.json["error"]
    assert rows(app, event_type="export") == []                      # a refused download is not a download
    exact = client.get("/api/activity.xlsx?type=click", headers=ADMIN)                # three rows: exactly the limit
    assert exact.status_code == 200 and load_workbook(io.BytesIO(exact.data)).active.max_row == 4
    assert client.get("/api/activity.xlsx?type=upload", headers=ADMIN).status_code == 200
    assert client.get("/api/activity.csv", headers=ADMIN).status_code == 200          # the CSV has no such limit


# ---- the log never changes an answer ------------------------------------------------------------------

def test_a_failing_log_never_changes_what_a_person_gets(app, client, monkeypatch, caplog):
    def broken(**_):
        raise RuntimeError("no room in the log")

    monkeypatch.setattr(activity, "ActivityEvent", broken)
    with caplog.at_level("WARNING"):
        t = make_test(client)                                         # a new account, a change: nothing is written
        b = made_up_batch(client)
        assert client.get("/api/me", headers=ADMIN).json["user"]["email"] == "admin@example.org"
        assert client.delete(f"/api/batches/{b['id']}", headers=ADMIN).status_code == 204
        assert client.get("/api/users", headers=TEACHER).status_code == 403
    assert t["id"] and rows(app) == []
    assert "activity log" in caplog.text and "no room in the log" in caplog.text


def test_a_log_table_that_cannot_be_written_never_changes_what_a_person_gets(app, client, caplog):
    with app.app_context():
        ActivityEvent.__table__.drop(app.extensions["db_session"].get_bind())
    with caplog.at_level("WARNING"):
        t = make_test(client)
        b = made_up_batch(client)
        assert client.get("/api/me", headers=ADMIN).status_code == 200
        assert client.post(f"/api/batches/{b['id']}/finish", headers=ADMIN).json["status"] == "finished"
        assert client.get("/api/users", headers=TEACHER).status_code == 403
        assert post_events(client, [{"type": "click", "path": "/x"}], headers=ADMIN).json == {"saved": 0, "ignored": 1}
    assert t["id"]
    with app.app_context():                                           # the changes themselves are saved
        assert app.extensions["db_session"].get(__import__("server.models", fromlist=["Batch"]).Batch, b["id"]).status == "finished"
    assert "activity log" in caplog.text


def test_the_kill_switch_stops_every_writer(tmp_path):
    app = make_app(tmp_path, ACTIVITY_LOG_ENABLED=False, ACTIVITY_SESSION_MINUTES=0, IGNITE_ENABLED=True)
    client = app.test_client()
    client.get("/api/me", headers=TEACHER)                            # a new account, and a visit
    client.get("/api/me", headers=ADMIN)
    make_test(client)
    assert client.get("/api/users", headers=TEACHER).status_code == 403
    assert rows(app) == []


def settings_with(monkeypatch, **env):
    """server/config.py run again under the given environment, without touching the settings the app uses."""
    import importlib.util

    for name in ("ACTIVITY_LOG_ENABLED", "ACTIVITY_SESSION_MINUTES"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    spec = importlib.util.spec_from_file_location("config_copy", BACKEND / "server" / "config.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.Settings


def test_the_settings_read_as_documented(monkeypatch):
    assert settings_with(monkeypatch).ACTIVITY_LOG_ENABLED is True                 # nothing set: on
    assert settings_with(monkeypatch).ACTIVITY_SESSION_MINUTES == 30
    for value, expected in (("", True), ("1", True), ("yes", True), ("anything", True), ("0", False), ("false", False),
                            ("No", False), ("OFF", False), (" off ", False)):
        assert settings_with(monkeypatch, ACTIVITY_LOG_ENABLED=value).ACTIVITY_LOG_ENABLED is expected, value
    for value, expected in (("", 30), ("45", 45), ("0", 0), ("abc", 30), ("-5", 0), (" 12 ", 12)):
        assert settings_with(monkeypatch, ACTIVITY_SESSION_MINUTES=value).ACTIVITY_SESSION_MINUTES == expected, value


# ---- the rules ----------------------------------------------------------------------------------------

def test_every_route_that_changes_something_has_a_known_event_type_and_every_rule_a_real_route(app):
    names, changing = set(), []
    for rule in app.url_map.iter_rules():
        if not rule.endpoint.startswith("api."):
            continue
        name = rule.endpoint.split(".", 1)[1]
        names.add(name)
        for method in rule.methods - {"GET", "HEAD", "OPTIONS"}:
            changing.append((name, method))
            found = activity.event_for(name, method, {})
            assert found and found[0] in activity.EVENT_TYPE_NAMES, (name, method)
            assert found[0] != "export"
        if "GET" in rule.methods and name.endswith(("_csv", "_xlsx")):
            assert activity.event_for(name, "GET")[0] == "export", name
    assert len(changing) >= 30
    assert set(activity.RULES) <= names, set(activity.RULES) - names
    assert {"record_activity", "activity_list", "activity_csv", "activity_xlsx"} <= names
    assert all(event_type in activity.EVENT_TYPE_NAMES for event_type, _ in activity.RULES.values())


def test_the_rules_choose_the_event_type():
    for name, method, body, expected in (
            ("update_user", "PATCH", {"status": "approved"}, "approve"), ("update_user", "PATCH", {"status": "disabled"}, "edit"),
            ("update_user", "PATCH", {"role": "admin"}, "edit"), ("update_user", "PATCH", None, "edit"),
            ("update_user", "PATCH", [], "edit"), ("upload_sheet", "POST", None, "upload"),
            ("approve_batch", "POST", {"undo": True}, "approve"), ("reopen_batch", "POST", None, "send_back"),
            ("submit_batch", "POST", None, "submit"), ("delete_batch", "DELETE", None, "delete"),
            ("results_csv", "GET", None, "export"), ("anything_new", "POST", None, "create"),
            ("anything_new", "PUT", None, "edit"), ("anything_new", "PATCH", None, "edit"),
            ("anything_new", "DELETE", None, "delete"), ("anything_csv", "GET", None, "export"),
            ("anything_xlsx", "GET", None, "export")):
        assert activity.event_for(name, method, body)[0] == expected, (name, method)
    assert activity.event_for("list_batches", "GET") is None and activity.event_for("me", "GET") is None
    # A create rule is written when something was made (201), not when the one that was there came back (200).
    assert activity.event_for("create_batch", "POST", {}, 201) == ("create", "batch")
    assert activity.event_for("create_batch", "POST", {}, 200) is None
    assert activity.event_for("create_batch", "POST", {}, 200, ignite=True) == ("edit", "batch")   # details filled in
    assert activity.event_for("create_batch", "POST", {}, 201, ignite=True) == ("create", "batch")
    assert activity.event_for("create_state", "POST", {}, 200) is None
    assert activity.event_for("create_state", "POST", {}, 200, ignite=True) is None
    assert activity.event_for("upload_sheet", "POST", None, 200) == ("upload", "batch")
    assert activity.event_for("submit_batch", "POST", None, 200) == ("submit", "batch")
    assert activity.event_for("anything_new", "POST", None, 200) == ("create", None)       # no rule: POST is create
    assert activity.event_for("anything_new", "TRACE") is None and activity.event_for("results_csv", "HEAD") is None


def test_a_new_route_is_logged_by_itself_with_a_target_from_its_address(tmp_path):
    from flask import Blueprint, Flask, g, jsonify

    from server.models import make_session_factory

    app = Flask("mini")
    app.extensions["settings"] = SimpleNamespace()                  # no setting: logging is on
    _, session = make_session_factory(f"sqlite:///{tmp_path / 'mini.db'}")
    app.extensions["db_session"] = session
    bp = Blueprint("api", "mini_api", url_prefix="/api")

    @bp.post("/widgets")
    def make_widget():
        return jsonify({"id": "w-1", "name": "Test Student"}), 201

    @bp.post("/gadgets")
    def make_gadget():
        return jsonify([{"id": "g-1"}]), 201

    @bp.put("/widgets/<widget_id>")
    def change_widget(widget_id):
        return jsonify({"ok": True})

    @bp.delete("/batches/<batch_id>/sheets/<sheet_id>")
    def drop_sheet(batch_id, sheet_id):
        return "", 204

    @bp.get("/widgets/<widget_id>")
    def get_widget(widget_id):
        return jsonify({"id": widget_id})

    @bp.get("/widgets.csv")
    def widgets_csv():
        return "a,b\r\n"

    app.register_blueprint(bp)
    activity.init_activity(app)

    @app.before_request
    def _user():
        g.user = SimpleNamespace(email="teacher@example.org", name="Teacher", role="teacher", status="approved")

    @app.teardown_appcontext
    def _close(_):
        session.remove()

    client = app.test_client()
    assert client.post("/api/widgets", json={"title": "Zyx"}).status_code == 201
    assert client.post("/api/gadgets", json={}).status_code == 201
    assert client.put("/api/widgets/w-9", json={"size": 1, "inner": {"a": 1, "b": {"c": 2}}}).status_code == 200
    assert client.delete(f"/api/batches/{HEX}/sheets/{HEX[::-1]}").status_code == 204
    assert client.get("/api/widgets/w-9").status_code == 200
    assert client.get("/api/widgets.csv").status_code == 200
    with app.app_context():
        found = [{c: getattr(r, c) for c in activity.COLUMNS} for r in session.query(ActivityEvent).order_by(ActivityEvent.id)]
    made, gadget, changed, dropped, export = found
    assert (made["event_type"], made["action"], made["target_type"], made["target_id"]) == ("create", "make_widget", "widget", "w-1")
    assert json.loads(made["detail"]) == {"keys": ["title"]}
    assert (gadget["event_type"], gadget["target_type"], gadget["target_id"]) == ("create", "gadget", "")   # an array answer has no id
    assert (changed["event_type"], changed["target_type"], changed["target_id"]) == ("edit", "", "")        # PUT: no widget_id argument is known
    assert sorted(json.loads(changed["detail"])["keys"]) == ["inner.a", "inner.b", "size"]
    assert (dropped["event_type"], dropped["target_type"], dropped["target_id"]) == ("delete", "sheet", HEX[::-1])   # the deepest thing
    assert (export["event_type"], export["action"]) == ("export", "widgets_csv") and len(found) == 5
    assert "Test Student" not in json.dumps(found, default=str)


# ---- the pieces ---------------------------------------------------------------------------------------

def test_the_route_has_its_ids_taken_out():
    assert activity.route_of(f"/api/batches/{HEX}/approve") == "/api/batches/:id/approve"
    assert activity.route_of(f"/batches/{HEX.upper()}") == "/batches/:id"
    assert activity.route_of("/data/12/7") == "/data/:n/:n"
    assert activity.route_of("/api/ignite/submitted/students.csv") == "/api/ignite/submitted/students.csv"
    assert activity.route_of(f"/api/x/{HEX}0") == f"/api/x/{HEX}0"                 # 33 letters is not an id
    assert activity.route_of(f"/api/x/{HEX[:-1]}") == f"/api/x/{HEX[:-1]}"         # nor 31
    assert activity.route_of("/api/x/12a") == "/api/x/12a" and activity.route_of("/") == "/"
    assert activity.route_of("/a//b/") == "/a//b/"


def test_the_detail_is_small_json_and_is_never_cut_in_the_middle():
    assert activity.detail_text(None) is None and activity.detail_text({}) is None and activity.detail_text([1]) is None
    assert activity.detail_text({"keys": ["a", "b"], "n": 1}) == '{"keys":["a","b"],"n":1}'
    names = [f"fields.a_name_that_is_rather_long_{i:02d}" for i in range(40)]
    text = activity.detail_text({"keys": names, "status": "approved"})
    assert len(text) <= 1000
    kept = json.loads(text)
    assert kept["status"] == "approved" and kept["keys"] == names[:len(kept["keys"])] and 0 < len(kept["keys"]) < 40
    # The box names go first, then the facts from the end; the text is never cut.
    text = activity.detail_text({"keys": ["a"], "first": "x" * 400, "second": "y" * 400, "third": "z" * 400})
    assert json.loads(text) == {"first": "x" * 400, "second": "y" * 400} and len(text) <= 1000
    assert activity.detail_text({"only": "x" * 2000}) is None


def test_the_names_of_the_boxes_are_kept_never_their_values():
    assert activity.body_names({"fields": {"Name": "Test Student", "Roll Number": "7"}, "confirm": True, "note": "x",
                                "empty": {}, "list": [1, 2], "number": 4}) == [
        "fields.Name", "fields.Roll Number", "confirm", "note", "empty", "list", "number"]
    assert activity.body_names(None) == [] and activity.body_names([1]) == [] and activity.body_names("x") == []
    many = {f"k{i}": 1 for i in range(100)}
    assert activity.body_names(many) == [f"k{i}" for i in range(40)]
    # A box with many parts (an answer key's 50 questions) is listed as itself, so it cannot hide the others.
    assert activity.body_names({"answer_key": {f"q{i}": "A" for i in range(50)}, "name": "x"}) == ["answer_key", "name"]
    assert len(activity.body_names({"a": {f"b{i}": 1 for i in range(12)}})) == 12
    assert activity.body_names({"a": {f"b{i}": 1 for i in range(13)}}) == ["a"]
    assert len(activity.body_names({f"a{i}": {"x": 1, "y": 2} for i in range(30)})) == 40
    assert activity.body_names({"x" * 100: {"y" * 100: 1}}) == ["x" * 40 + "." + "y" * 40]
    assert "Test Student" not in json.dumps(activity.body_names({"fields": {"Name": "Test Student"}}))


def test_note_keeps_only_text_numbers_and_flags_and_never_raises(app):
    with app.test_request_context("/api/x"):
        from flask import g

        activity.note(pages=3, bytes=2048, ratio=1.5, ok=True, word="fixed", nothing=None, many=[1], one={"k": 1},
                      nan=float("nan"), big=float("inf"), thing=object())
        activity.note(more=1)
        assert g.activity_detail == {"pages": 3, "bytes": 2048, "ratio": 1.5, "ok": True, "word": "fixed", "more": 1}
    activity.note(outside="a request")                                # no request at all: still no error


def test_a_text_is_made_fit_for_a_column():
    assert activity.tidy("  a \n\t b  ", 10) == "a b"
    assert activity.tidy("a\x00b\x07c", 10) == "abc"
    assert activity.tidy("x" * 20, 5) == "xxxxx" and activity.tidy(None, 5) == "" and activity.tidy(12, 5) == "12"
    assert activity.tidy("lone \ud800 surrogate", 40) == "lone ? surrogate"
    assert activity.tidy(" a  b ", 10, collapse=False) == " a  b "
    assert activity.stamp(datetime(2026, 12, 15, 10, 4, 5, 123999)) == "2026-12-15T10:04:05.123Z"
    assert activity.stamp(datetime(2026, 12, 15, 15, 34, 5, tzinfo=timezone(timedelta(hours=5, minutes=30)))) == "2026-12-15T10:04:05.000Z"
    assert activity.stamp(None) == "" and activity.clean_session_id("a b-c_d!é") == "ab-c_d"
    assert activity.clean_session_id("x" * 100) == "x" * 64 and activity.clean_session_id(5) == ""


def test_record_event_never_raises_and_keeps_only_what_fits(app, caplog):
    who = SimpleNamespace(email="Asha@Example.org", name="Asha Test", role="teacher")
    with app.test_request_context("/api/x"):
        session = app.extensions["db_session"]
        row = activity.record_event(session, user=who, event_type="click", action="a" * 200, target_type="b" * 90,
                                    target_id="not valid!", label="l" * 500, route="/r" * 500, path="/p" * 500,
                                    method="post", status_code="200", detail={"k": "v"}, session_id="s" * 99)
        assert (row.user_email, row.target_id, row.method, row.status_code) == ("asha@example.org", "", "POST", None)
        assert (len(row.action), len(row.target_type), len(row.label), len(row.route), len(row.path), len(row.session_id)) == (
            80, 40, 200, 400, 400, 64)
        assert activity.record_event(session, user=who, event_type="click", target_id=12345).target_id == "12345"
        assert activity.record_event(session, user=who, event_type="click", target_id="a-b_c").target_id == "a-b_c"
        assert activity.record_event(session, user=who, event_type="click", target_id="x" * 65).target_id == ""
        assert activity.record_event(session, user=who, event_type="click", target_id="ok\n").target_id == ""
        with caplog.at_level("WARNING"):
            assert activity.record_event(session, user=who, event_type="made_up") is None      # a closed list
            assert activity.record_event(session, user=None, event_type="click") is None       # nobody signed in
            assert activity.record_event(None, user=who, event_type="click") is None           # even a broken session
    assert "unknown event type" in caplog.text
    assert len(rows(app)) == 5
