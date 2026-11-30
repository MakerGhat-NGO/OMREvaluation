"""The stand-in for Google (dev/fake_google.py) has to keep answering like the parts of Drive the Check page
uses, or what is tried against it on a laptop proves nothing."""
import pytest

from dev import fake_google

from .conftest import FIXTURES

FOLDER = "1StandInFolderClassSevenAbCdEfGh"
PRIVATE = "1StandInFolderPrivateAbCdEfGhIjKl"
SCAN_ONE = "1StandInFileJpgScanOneAbCdEfGhIj"
SHEET = "1StandInFileSheetAttendanceAbCdEf"
ME = {"Authorization": "Bearer stand-in-token:fellow@makerghat.org"}
OWNER = {"Authorization": "Bearer stand-in-token:owner@example.org"}


@pytest.fixture()
def google():
    return fake_google.app.test_client()


def children(client, folder, headers=ME, **query):
    return client.get("/drive/v3/files", headers=headers,
                      query_string={"q": f"'{folder}' in parents and trashed = false", "pageSize": 1000, **query})


def test_the_sign_in_script_is_served_to_a_page_on_another_port(google):
    r = google.get("/gsi/client")
    assert r.status_code == 200 and b"initTokenClient" in r.data and b"requestAccessToken" in r.data
    assert r.headers["Access-Control-Allow-Origin"] == "*"


def test_the_browser_may_ask_first_with_the_headers_the_page_sends(google):
    r = google.options("/drive/v3/files", headers={"Origin": "http://localhost:8012", "Access-Control-Request-Method": "GET",
                                                    "Access-Control-Request-Headers": "authorization,x-goog-drive-resource-keys"})
    allowed = r.headers["Access-Control-Allow-Headers"]
    assert r.status_code == 200 and "authorization" in allowed and "x-goog-drive-resource-keys" in allowed


def test_nothing_is_answered_without_a_sign_in(google):
    for path in ["/drive/v3/about", "/drive/v3/files", f"/drive/v3/files/{SCAN_ONE}"]:
        r = google.get(path)
        assert r.status_code == 401 and r.json["error"]["errors"][0]["reason"] == "authError"
    assert google.get("/drive/v3/about", headers={"Authorization": "Bearer something-else"}).status_code == 401


def test_it_says_who_is_signed_in(google):
    assert google.get("/drive/v3/about", headers=ME).json["user"]["emailAddress"] == "fellow@makerghat.org"


def test_a_folder_lists_what_is_in_it_with_numbers_in_order(google):
    files = children(google, FOLDER).json["files"]
    assert [f["name"] for f in files] == ["Attendance", "Class 7 sheets.pdf", "Class 7B", "notes.txt",
                                          "scan 1.jpg", "scan 2.jpg", "scan 10.jpg"]
    pdf = next(f for f in files if f["name"] == "Class 7 sheets.pdf")
    assert pdf["mimeType"] == "application/pdf" and pdf["size"] == str((FIXTURES / "two_sheets.pdf").stat().st_size)
    assert pdf["modifiedTime"] == "2026-11-02T10:11:12Z"
    assert "size" not in next(f for f in files if f["name"] == "Attendance")      # a Google Sheet has no bytes


def test_a_long_folder_comes_in_pages(google):
    first = children(google, FOLDER, pageSize=3).json
    assert [f["name"] for f in first["files"]] == ["Attendance", "Class 7 sheets.pdf", "Class 7B"] and first["nextPageToken"] == "3"
    last = children(google, FOLDER, pageSize=3, pageToken="6").json
    assert [f["name"] for f in last["files"]] == ["scan 10.jpg"] and "nextPageToken" not in last


def test_a_file_comes_with_its_own_bytes(google):
    r = google.get(f"/drive/v3/files/{SCAN_ONE}", headers=ME, query_string={"alt": "media"})
    assert r.status_code == 200 and r.data == (FIXTURES / "filled_sheet.jpg").read_bytes() and r.mimetype == "image/jpeg"
    assert google.get(f"/drive/v3/files/{SCAN_ONE}", headers=ME).json["name"] == "scan 1.jpg"


def test_a_folder_one_person_may_open_is_not_there_for_anyone_else(google):
    assert google.get(f"/drive/v3/files/{PRIVATE}", headers=ME).status_code == 404
    assert children(google, PRIVATE).json["files"] == []
    assert google.get(f"/drive/v3/files/{PRIVATE}", headers=OWNER).status_code == 200
    assert [f["name"] for f in children(google, PRIVATE, headers=OWNER).json["files"]] == ["private scan.jpg"]


def test_what_is_not_there_is_a_404_and_a_google_sheet_cannot_be_downloaded(google):
    missing = google.get("/drive/v3/files/1StandInNoSuchFolderAbCdEfGhIjKlM", headers=ME)
    assert missing.status_code == 404 and missing.json["error"]["errors"][0]["reason"] == "notFound"
    sheet = google.get(f"/drive/v3/files/{SHEET}", headers=ME, query_string={"alt": "media"})
    assert sheet.status_code == 403
