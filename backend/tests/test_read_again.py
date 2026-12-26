"""An admin reads one sheet again from its stored scan, after the reader was improved (26 Dec 2026).
Only a reading nobody has touched is replaced."""
import json

import pytest

from server.api import db
from server.models import Batch, Sheet

from .conftest import ADMIN, make_app
from .test_api import make_batch, make_test, upload
from .test_ignite import patch_sheet, teacher  # noqa: F401  (the fixture)


@pytest.fixture()
def app(tmp_path):
    return make_app(tmp_path)


def misread(app, sheet_id, **answers):
    """Make a sheet look as if an older reader had got these answers wrong."""
    with app.app_context():
        s = db().get(Sheet, sheet_id)
        s.answers_json = json.dumps({**s.answers, **answers})
        s.score = 0
        db().commit()


def read_again(client, sheet, headers=ADMIN):
    return client.post(f"/api/sheets/{sheet['id']}/read-again", headers=headers)


def test_reads_an_untouched_sheet_again_and_keeps_the_old_reading(app, client):
    b = make_batch(client, make_test(client)["id"])
    sheet = upload(client, b["id"], "filled_sheet.jpg")[0]
    good = sheet["answers"]
    misread(app, sheet["id"], q2="ABCD", q14="")

    r = read_again(client, sheet)
    assert r.status_code == 200, r.json
    assert r.json["answers"] == good and r.json["score"] == sheet["score"]
    with app.app_context():
        s = db().get(Sheet, sheet["id"])
        assert s.original["answers"]["q2"] == "ABCD"                 # the old reading is kept
        last = s.changes[-1]
        assert last["by"] == "admin@example.org"
        whats = [c["what"] for c in last["changes"]]
        assert whats[0] == "Read again" and "q2" in whats and "q14" in whats

    # "Put the first reading back" undoes it; a sheet with a first reading kept is not read again.
    assert patch_sheet(client, sheet, restore=True).json["answers"]["q2"] == "ABCD"
    assert read_again(client, sheet).status_code == 200
    assert read_again(client, sheet).status_code == 409


def test_a_checked_or_corrected_sheet_is_left_as_it_is(app, client):
    b = make_batch(client, make_test(client)["id"])
    corrected, confirmed = upload(client, b["id"], "filled_sheet.jpg")[0], upload(client, b["id"], "double_marked.jpg")[0]
    patch_sheet(client, corrected, answers={"q1": "E"})
    patch_sheet(client, confirmed, confirm=True)
    for s in (corrected, confirmed):
        before = client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json
        assert read_again(client, s).status_code == 409
        assert client.get(f"/api/batches/{b['id']}/sheets", headers=ADMIN).json == before


@pytest.mark.parametrize("stamp", ["submitted_at", "approved_at"])
def test_a_submitted_or_approved_session_is_left_as_it_is(app, client, stamp):
    b = make_batch(client, make_test(client)["id"])
    sheet = upload(client, b["id"], "filled_sheet.jpg")[0]
    misread(app, sheet["id"], q2="ABCD")
    with app.app_context():
        from datetime import datetime, timezone
        setattr(db().get(Batch, b["id"]), stamp, datetime.now(timezone.utc))
        db().commit()
    assert read_again(client, sheet).status_code == 400
    with app.app_context():
        assert db().get(Sheet, sheet["id"]).answers["q2"] == "ABCD"


def test_only_an_admin_reads_a_sheet_again(app, client, teacher):  # noqa: F811
    b = make_batch(client, make_test(client)["id"])
    sheet = upload(client, b["id"], "filled_sheet.jpg")[0]
    assert read_again(client, sheet, headers=teacher).status_code == 403
    assert client.post(f"/api/sheets/{sheet['id']}/read-again").status_code == 401
    assert client.post("/api/sheets/nope/read-again", headers=ADMIN).status_code == 404


def test_reading_again_is_in_the_activity_log(app, client):
    b = make_batch(client, make_test(client)["id"])
    sheet = upload(client, b["id"], "filled_sheet.jpg")[0]
    assert read_again(client, sheet).status_code == 200
    rows = client.get("/api/activity", headers=ADMIN).json
    rows = rows.get("rows", rows) if isinstance(rows, dict) else rows
    hit = [r for r in rows if r.get("target_id") == sheet["id"]]
    assert hit and hit[0]["event_type"] == "edit" and hit[0]["action"] == "read_sheet_again"
