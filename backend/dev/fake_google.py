"""A stand-in for Google, to try "Get from Google Drive" on a laptop with no Google account involved.

It answers the few things the Check page asks of Google: the sign-in script (Google Identity Services),
and the Drive calls for who is signed in, a folder's contents, and a file's bytes. The folders and files
are made up from the test pictures in tests/fixtures; nothing real is in it, and nothing leaves this machine.

    .venv\\Scripts\\python.exe dev\\fake_google.py          (port 8790; another port as the first argument)

Then start the app with GOOGLE_FAKE_URL=http://localhost:8790 and IGNITE_ENABLED=1. Open
http://localhost:8790 to see the links to paste. To try what goes wrong, set these in the browser console
of the app's page (they are read by the stand-in's sign-in script):

    localStorage.standInGoogleAccount = 'someone.else@gmail.com'   // the wrong Google account
    localStorage.standInGoogleTrouble = 'popup'                    // 'popup', 'closed', 'denied' or 'scope'
    localStorage.clear()                                           // back to normal
"""
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from flask import Flask, Response, abort, jsonify, request

FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
FOLDER = "application/vnd.google-apps.folder"
WHEN = datetime(2026, 11, 2, 10, 11, 12, tzinfo=timezone.utc)

# What the page's "Google" script does. Signing in is instant and picks the account the app asked for
# (login_hint), unless the page says otherwise in localStorage (see above).
SCRIPT = """
(function () {
  function setting(name) { try { return window.localStorage.getItem(name) || ''; } catch (e) { return ''; } }
  window.google = window.google || {};
  window.google.accounts = window.google.accounts || {};
  window.google.accounts.oauth2 = {
    initTokenClient: function (config) {
      return {
        requestAccessToken: function () {
          var trouble = setting('standInGoogleTrouble');
          window.setTimeout(function () {
            if (trouble === 'popup') return config.error_callback && config.error_callback({ type: 'popup_failed_to_open' });
            if (trouble === 'closed') return config.error_callback && config.error_callback({ type: 'popup_closed' });
            if (trouble === 'denied') return config.callback({ error: 'access_denied' });
            var account = setting('standInGoogleAccount') || config.login_hint || 'someone@example.org';
            config.callback({
              access_token: 'stand-in-token:' + account, expires_in: 3599, token_type: 'Bearer',
              scope: trouble === 'scope' ? 'openid email' : config.scope,
            });
          }, 150);
        },
      };
    },
    revoke: function (token, done) { if (done) done({ successful: true }); },
  };
})();
"""


def _fixture(name):
    return (FIXTURES / name).read_bytes()


def _png():
    """A PNG of the filled sheet, if OpenCV is there; the folders have no PNG otherwise."""
    try:
        import cv2
        import numpy as np
        picture = cv2.imdecode(np.frombuffer(_fixture("filled_sheet.jpg"), np.uint8), cv2.IMREAD_COLOR)
        return cv2.imencode(".png", picture)[1].tobytes()
    except Exception:  # noqa: BLE001  (a stand-in: do without)
        return None


def build_items():
    """The made-up Drive: id, name, type, folder it is in, bytes, and who may open it (None: anyone)."""
    class7, class7b = "1StandInFolderClassSevenAbCdEfGh", "1StandInFolderClassSevenBAbCdEfGh"
    other = "1StandInFolderOtherPlaceAbCdEfGhIj"
    items = [
        dict(id=class7, name="Class 7 scans", mimeType=FOLDER, parent="root"),
        dict(id="1StandInFilePdfClassSevenSheetsAb", name="Class 7 sheets.pdf", mimeType="application/pdf", parent=class7,
             data=_fixture("two_sheets.pdf")),
        dict(id="1StandInFileJpgScanOneAbCdEfGhIj", name="scan 1.jpg", mimeType="image/jpeg", parent=class7,
             data=_fixture("filled_sheet.jpg")),
        dict(id="1StandInFileJpgScanTwoAbCdEfGhIj", name="scan 2.jpg", mimeType="image/jpeg", parent=class7,
             data=_fixture("double_marked.jpg")),
        dict(id="1StandInFileJpgScanTenAbCdEfGhIj", name="scan 10.jpg", mimeType="image/jpeg", parent=class7,
             data=_fixture("filled_sheet.jpg")),
        dict(id="1StandInFileTxtNotesAbCdEfGhIjKlM", name="notes.txt", mimeType="text/plain", parent=class7,
             data=b"made-up notes"),
        dict(id="1StandInFileSheetAttendanceAbCdEf", name="Attendance", mimeType="application/vnd.google-apps.spreadsheet",
             parent=class7),
        dict(id=class7b, name="Class 7B", mimeType=FOLDER, parent=class7),
        # The same name as in the folder above, with other contents: the list must keep both.
        dict(id="1StandInFileJpgScanOneBAbCdEfGhIj", name="scan 1.jpg", mimeType="image/jpeg", parent=class7b,
             data=_fixture("double_marked.jpg")),
        # A folder with nothing to check in it.
        dict(id="1StandInFolderNoScansAbCdEfGhIjKl", name="Only notes", mimeType=FOLDER, parent="root"),
        dict(id="1StandInFileTxtMoreNotesAbCdEfGhI", name="more notes.txt", mimeType="text/plain",
             parent="1StandInFolderNoScansAbCdEfGhIjKl", data=b"made-up notes"),
        # A folder that only one person may open: anyone else is told it does not exist, as Drive does.
        dict(id="1StandInFolderPrivateAbCdEfGhIjKl", name="Private", mimeType=FOLDER, parent="root",
             only="owner@example.org"),
        dict(id="1StandInFileJpgPrivateAbCdEfGhIjK", name="private scan.jpg", mimeType="image/jpeg",
             parent="1StandInFolderPrivateAbCdEfGhIjKl", data=_fixture("filled_sheet.jpg"), only="owner@example.org"),
        # One file on its own, not in the folders above.
        dict(id="1StandInFileJpgSingleAbCdEfGhIjKl", name="single scan.jpg", mimeType="image/jpeg", parent=other,
             data=_fixture("filled_sheet.jpg")),
    ]
    png = _png()
    if png:
        items.append(dict(id="1StandInFilePngScanThreeAbCdEfGh", name="scan 3.png", mimeType="image/png", parent=class7b, data=png))
    return items


ITEMS = build_items()
BY_ID = {item["id"]: item for item in ITEMS}
DEMO_LINKS = [
    ("A folder of scans, with a folder inside it", "https://drive.google.com/drive/folders/1StandInFolderClassSevenAbCdEfGh?usp=sharing"),
    ("One file", "https://drive.google.com/file/d/1StandInFileJpgSingleAbCdEfGhIjKl/view?usp=drive_link"),
    ("A folder with nothing to check in it", "https://drive.google.com/drive/folders/1StandInFolderNoScansAbCdEfGhIjKl"),
    ("A folder only its owner (owner@example.org) may open", "https://drive.google.com/drive/folders/1StandInFolderPrivateAbCdEfGhIjKl"),
    ("A link that does not exist", "https://drive.google.com/drive/folders/1StandInNoSuchFolderAbCdEfGhIjKlM"),
]

app = Flask(__name__)


@app.after_request
def allow_the_page(response):
    """The app's page is on another port, so the browser asks first (CORS), as it does of the real Drive."""
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "authorization, x-goog-drive-resource-keys, content-type"
    response.headers["Access-Control-Allow-Methods"] = "GET, OPTIONS"
    response.headers["Cache-Control"] = "no-store"
    return response


def failure(status, reason, message):
    response = jsonify({"error": {"code": status, "message": message, "errors": [{"reason": reason, "message": message}]}})
    response.status_code = status
    return response


def signed_in():
    """The email in the token the script made, or None."""
    header = request.headers.get("Authorization", "")
    prefix = "Bearer stand-in-token:"
    return header[len(prefix):].strip().lower() if header.startswith(prefix) and len(header) > len(prefix) else None


def may_open(item, email):
    return not item.get("only") or item["only"] == email


def describe(item):
    out = {"id": item["id"], "name": item["name"], "mimeType": item["mimeType"],
           "modifiedTime": WHEN.isoformat().replace("+00:00", "Z")}
    if item.get("data") is not None:
        out["size"] = str(len(item["data"]))
    return out


def natural(name):
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", name)]


@app.get("/")
def index():
    rows = "".join(f"<li>{what}<br><code>{link}</code></li>" for what, link in DEMO_LINKS)
    return (f"<!doctype html><meta charset=utf-8><title>Stand-in for Google</title>"
            f"<h1>Stand-in for Google</h1><p>Made-up folders for trying Get from Google Drive. Paste a link:</p><ul>{rows}</ul>")


@app.get("/gsi/client")
def script():
    return Response(SCRIPT, mimetype="text/javascript")


@app.get("/drive/v3/about")
def about():
    email = signed_in()
    if not email:
        return failure(401, "authError", "Invalid Credentials")
    return jsonify({"user": {"emailAddress": email, "displayName": email.split("@")[0]}})


@app.get("/drive/v3/files")
def list_files():
    email = signed_in()
    if not email:
        return failure(401, "authError", "Invalid Credentials")
    found = re.search(r"'([^']+)' in parents", request.args.get("q", ""))
    parent = BY_ID.get(found.group(1)) if found else None
    if parent is None or not may_open(parent, email):
        return jsonify({"files": []})
    children = sorted((i for i in ITEMS if i["parent"] == parent["id"] and may_open(i, email)), key=lambda i: natural(i["name"]))
    size = max(1, min(int(request.args.get("pageSize", 100)), 1000))
    start = int(request.args.get("pageToken") or 0)
    body = {"files": [describe(i) for i in children[start:start + size]]}
    if start + size < len(children):
        body["nextPageToken"] = str(start + size)
    return jsonify(body)


@app.get("/drive/v3/files/<file_id>")
def one_file(file_id):
    email = signed_in()
    if not email:
        return failure(401, "authError", "Invalid Credentials")
    item = BY_ID.get(file_id)
    if item is None or not may_open(item, email):
        return failure(404, "notFound", f"File not found: {file_id}.")
    if request.args.get("alt") == "media":
        if item.get("data") is None:
            return failure(403, "fileNotDownloadable", "Only files with binary content can be downloaded.")
        return Response(item["data"], mimetype=item["mimeType"])
    return jsonify(describe(item))


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8790
    app.run(host="127.0.0.1", port=port, threaded=True)
