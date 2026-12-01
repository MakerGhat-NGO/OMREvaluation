"""IGNITE: a batch is one school's, so its name is the school. A batch with no school typed uses its name
(nothing is written), and the same school at the same place is the same batch. All names here are made up."""
import pytest

from .conftest import ADMIN, make_app
from .test_api import make_state, make_test, upload
from .test_ignite import DETAILS, patch_sheet
from .test_ignite_submitted import submit

BASE = "/api/ignite/submitted"
PLACE = {"district": "Nashik", "block": "Dindori"}


@pytest.fixture()
def app(tmp_path):
    return make_app(tmp_path, IGNITE_ENABLED=True)


@pytest.fixture()
def base(client):
    """A test and a state to make batches under."""
    return make_test(client), make_state(client)


def post(client, base, name, headers=ADMIN, **body):
    test, state = base
    return client.post("/api/batches", headers=headers,
                       json={"test_id": test["id"], "state_id": state["id"], "name": name, **body})


# ---- the name is the school ---------------------------------------------------------------

def test_a_batch_with_no_school_typed_uses_its_name(client, base):
    b = post(client, base, "Lotus Primary School").json
    assert b["schools"] == ["Lotus Primary School"] and b["school"] == "Lotus Primary School"
    assert client.get(f"/api/batches/{b['id']}", headers=ADMIN).json["schools"] == ["Lotus Primary School"]
    assert [x["schools"] for x in client.get("/api/batches", headers=ADMIN).json] == [["Lotus Primary School"]]
    # The school typed later wins, and the name stays as it was.
    r = client.patch(f"/api/batches/{b['id']}", headers=ADMIN, json={"schools": ["Lotus High School"]})
    assert r.json["schools"] == ["Lotus High School"] and r.json["name"] == "Lotus Primary School"
    # A school typed for the batch is never replaced by the name.
    typed = post(client, base, "Mango Vidyalaya", school="ZP Lotuswadi").json
    assert typed["schools"] == ["ZP Lotuswadi"]


@pytest.mark.parametrize("name", ["Batch 1", "batch", "New batch 2", "Batches", "Testing", "Dummy 2", "Sample", "Class 7A",
                                  "Grade 8", "Std. 6B", "Test A", "Trial #3", "###"])
def test_a_name_that_says_no_school_gives_none(client, base, name):
    b = post(client, base, name).json
    assert b["schools"] == [] and b["school"] == ""


@pytest.mark.parametrize("name", ["Test School No. 3", "Sample Vidyalaya", "Grade School", "Batch Vidyamandir",
                                  "Class Act Academy", "mango School", "LOTUS VIEW", "ZP Lotuswadi, Dindori"])
def test_a_name_with_a_school_in_it_is_a_school(client, base, name):
    assert post(client, base, name).json["schools"] == [name]


def test_with_ignite_off_a_name_is_not_a_school(tmp_path):
    """Nothing changes for a server that has IGNITE off: only the schools typed for a batch count."""
    client = make_app(tmp_path).test_client()
    b = post(client, (make_test(client), make_state(client)), "Lotus Primary School").json
    assert b["schools"] == [] and b["school"] == ""


def test_the_name_as_school_reaches_the_sheets_the_data_page_and_the_suggestions(client, base):
    test, state = base
    # No school typed: the batch's name is the school, so Submit does not wait for one.
    b, sheets = submit(client, test, state, "Lotus Primary School", [("Asha Kale", "Female")], school="")
    assert sheets[0]["school"] == "Lotus Primary School"
    row = client.get(f"{BASE}/students", headers=ADMIN).json["rows"][0]
    assert row["school"] == "Lotus Primary School" and "school" not in row["missing"]
    session = client.get(f"{BASE}/sessions", headers=ADMIN).json["sessions"][0]
    assert session["schools"] == ["Lotus Primary School"]
    # It is offered to the next fellow too, when the batch has its district.
    places = client.get("/api/places", headers=ADMIN).json["places"]
    assert "Lotus Primary School" in [p["school"] for p in places]
    # ... but "Batch 1" is not offered as a school.
    post(client, base, "Batch 1", **{"district": "Pune", "block": "Haveli"})
    assert "Batch 1" not in [p["school"] for p in client.get("/api/places", headers=ADMIN).json["places"]]


def test_a_batch_that_names_no_school_still_waits_for_one(client, base):
    test, state = base
    b = post(client, base, "Batch 1", **PLACE, grade="7", assessed_on="2026-11-02").json
    assert b["schools"] == []
    s = upload(client, b["id"], "filled_sheet.jpg")[0]
    patch_sheet(client, s, confirm=True, fields={"gender": "Female"})
    r = client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN)
    assert r.status_code == 400 and r.json["error"] == "add the school of this batch first"
    client.patch(f"/api/batches/{b['id']}", headers=ADMIN, json={"schools": ["Lotus Primary School"]})
    client.patch(f"/api/batches/{b['id']}", headers=ADMIN, json={"students_reached": 1, "girls_reached": 1})
    assert client.post(f"/api/batches/{b['id']}/submit", headers=ADMIN).status_code == 200


# ---- one school, one batch -------------------------------------------------------------------

def test_the_same_school_at_the_same_place_is_one_batch(client, base):
    first = post(client, base, "Lotus Primary School", **PLACE, grade="7")
    assert first.status_code == 201
    # Spelt another way, with other capitals and stops: still that school.
    again = post(client, base, "lotus  Primary-School.", **PLACE, grade="7")
    assert again.status_code == 200 and again.json["id"] == first.json["id"]
    # One batch for the school, whatever the class: the grade is the session's, a student can have their own.
    other_class = post(client, base, "Lotus Primary School", **PLACE, grade="8")
    assert other_class.status_code == 200 and other_class.json["id"] == first.json["id"]


def test_the_same_name_in_another_block_is_another_school(client, base):
    first = post(client, base, "Lotus Primary School", **PLACE)
    other = post(client, base, "Lotus Primary School", district="Nashik", block="Yeola")
    assert other.status_code == 201 and other.json["id"] != first.json["id"]
    # The first one kept its block, untouched by the second.
    assert client.get(f"/api/batches/{first.json['id']}", headers=ADMIN).json["block"] == "Dindori"
    # Another district too; the two spellings of Deola are one block.
    assert post(client, base, "Lotus Primary School", district="Pune", block="Dindori").status_code == 201
    deola = post(client, base, "Hill School", district="Nashik", block="Devla")
    assert post(client, base, "Hill School", district="Nashik", block="Deola").json["id"] == deola.json["id"]


def test_a_place_left_empty_does_not_tell_two_batches_apart(client, base):
    old = post(client, base, "Mango Vidyalaya")                         # an older batch: no place typed
    assert old.status_code == 201
    typed = post(client, base, "Mango Vidyalaya", **PLACE)
    assert typed.status_code == 200 and typed.json["id"] == old.json["id"]
    assert typed.json["block"] == "Dindori"                             # the place is filled in on the batch
    assert post(client, base, "Mango Vidyalaya").json["id"] == old.json["id"]


def test_a_submitted_batch_is_not_added_to(client, base):
    test, state = base
    done, _ = submit(client, test, state, "Lotus Primary School", [("Asha Kale", "Female")], school="")
    # The same school at the same place, after Submit: a batch of its own (one for each time they come).
    late = post(client, base, "Lotus Primary School", district=DETAILS["district"], block=DETAILS["block"])
    assert late.status_code == 201 and late.json["id"] != done["id"] and late.json["submitted_at"] is None


def test_with_ignite_off_the_name_alone_still_decides(tmp_path):
    client = make_app(tmp_path).test_client()
    base = (make_test(client), make_state(client))
    first = post(client, base, "Lotus Primary School", **PLACE)
    assert first.status_code == 201
    again = post(client, base, "LOTUS PRIMARY SCHOOL", district="Pune", block="Haveli")
    assert again.status_code == 200 and again.json["id"] == first.json["id"]
    assert post(client, base, "lotus primary-school").status_code == 201
