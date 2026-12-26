"""The activity log: who did what and when (docs/ACTIVITY_LOG.md).

Every row is written by record_event(). It never raises, and it writes nothing when ACTIVITY_LOG_ENABLED is
off, so the log can never change what a person gets from the app. Server events are found by one after_request
function on the api blueprint (init_activity), so a route added later is logged without any change here: RULES
only gives a route a better event type. The page's own events (page_view, click, logout) come in through
POST /api/activity (activity_api.py).

Nothing a person typed is ever kept: only the names of the boxes that were sent, and the few fixed facts a
route adds with note(). This module must not import server.api, because api.py imports note() from here."""
from __future__ import annotations

import csv
import io
import json
import math
import re
import threading
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Optional

from flask import Response, current_app, g, request, stream_with_context
from sqlalchemy import func, or_

from .ignite import ignite_on
from .models import ActivityEvent, now, real_name

INDIA = timezone(timedelta(hours=5, minutes=30))

# ---- what is written ---------------------------------------------------------------------------------

# The closed list of event types, in the order of the table in docs/ACTIVITY_LOG.md, with the words the page uses.
EVENT_TYPES = (("login", "Sign-ins"), ("logout", "Sign-outs"), ("signup", "New accounts"), ("page_view", "Pages opened"),
               ("click", "Clicks"), ("upload", "Uploads"), ("create", "Created"), ("edit", "Edits"),
               ("delete", "Deletes"), ("approve", "Approvals"), ("send_back", "Sent back"), ("submit", "Submitted"),
               ("export", "Downloads"), ("denied", "Refused"))
EVENT_TYPE_NAMES = tuple(value for value, _ in EVENT_TYPES)
PAGE_EVENT_TYPES = ("page_view", "click", "logout")      # the only ones the page may send
_TYPE_ORDER = {kind: i for i, kind in enumerate(EVENT_TYPE_NAMES)}

# The columns, in the order of the table. The CSV, the Excel file and the list all use this order.
COLUMNS = ("id", "occurred_at", "user_email", "user_name", "user_role", "event_type", "action", "target_type",
           "target_id", "route", "path", "method", "status_code", "label", "detail", "session_id")
_COLUMN_OBJECTS = tuple(getattr(ActivityEvent, name) for name in COLUMNS)

# What each route does, by the name of its function (the part of the endpoint after "api."): its event type and
# what it is done to. A route with no entry is create for POST, edit for PUT and PATCH, delete for DELETE, and a
# GET whose name ends in _csv or _xlsx is export. An empty target means the route is not about one thing.
# update_user is approve when it sets status to approved. A create here is written only when the answer is 201
# (see event_for): create_state and create_batch answer 200 with the one that was already there.
RULES = {
    "update_user": ("edit", "user"),
    "create_test": ("create", "test"), "update_test": ("edit", "test"), "set_test_ignite": ("edit", "test"),
    "create_state": ("create", "state"),
    "create_batch": ("create", "batch"), "finish_batch": ("edit", "batch"), "delete_batch": ("delete", "batch"),
    "update_batch_details": ("edit", "batch"),
    "upload_sheet": ("upload", "batch"),
    "correct_sheet": ("edit", "sheet"), "read_sheet_again": ("edit", "sheet"),
    "submit_batch": ("submit", "batch"), "reopen_batch": ("send_back", "batch"), "approve_batch": ("approve", "batch"),
    "add_district": ("create", "district"), "update_district": ("edit", "district"),
    "delete_district": ("delete", "district"),
    "add_block": ("create", "block"), "update_block": ("edit", "block"), "delete_block": ("delete", "block"),
    "set_ignite_settings": ("edit", ""), "set_reach": ("edit", ""),
    "ignite_import": ("upload", ""), "load_old_sheet": ("upload", ""), "remove_old_sheet": ("delete", ""),
    "set_batch_on_dashboard": ("edit", "batch"), "mark_top": ("edit", "sheet"),
    "ignite_publish": ("create", "snapshot"), "restore_snapshot": ("edit", "snapshot"),
    "results_csv": ("export", "batch"), "results_xlsx": ("export", "batch"),
    "submitted_students_csv": ("export", ""), "submitted_students_xlsx": ("export", ""),
    "activity_csv": ("export", "activity"), "activity_xlsx": ("export", "activity"),
}
# A create route that answers 200 found the thing already there and made nothing, so no row is written, except
# for the one here: with IGNITE on, create_batch fills in the school details the batch did not have yet, which is
# an edit of the batch.
FOUND_AGAIN = {"create_batch": ("edit", "batch")}
EXPORT_ENDINGS = ("_csv", "_xlsx")
WRITE_FALLBACK = {"POST": "create", "PUT": "edit", "PATCH": "edit", "DELETE": "delete"}

# The view arguments that say what a request is about: the word before _id is the target type.
TARGET_ARGS = ("batch_id", "sheet_id", "test_id", "user_id", "state_id", "district_id", "block_id", "snapshot_id")
STATUS_WORDS = ("pending", "approved", "disabled")       # the fixed words an account's status and role are set to
ROLE_WORDS = ("teacher", "admin")

DETAIL_MAX = 1000                  # characters of detail text
NAMES_MAX = 40                     # box names kept for one change
NAME_PART_MAX = 40                 # characters of one box name
PARTS_MAX = 12                     # a box with more named parts than this is listed by its own name
BODY_NAMES_MAX = 256 * 1024        # a JSON body larger than this is not read for its box names
ANSWER_ID_MAX = 64 * 1024          # a JSON answer larger than this is not read for the id of what was made

_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
_HEX32 = re.compile(r"[0-9a-fA-F]{32}")
_DIGITS = re.compile(r"[0-9]+")
# Control characters, and the two code points (U+FFFE, U+FFFF) that an Excel file, which is XML, cannot hold.
# Tab, new line and return are white space, handled apart.
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\ufffe\uffff]")
_NOT_ASCII = re.compile(r"[^\x20-\x7e]")


def log_enabled() -> bool:
    # getattr: the settings of a test app are a plain object without the new setting.
    return bool(getattr(current_app.extensions["settings"], "ACTIVITY_LOG_ENABLED", True))


def session_minutes() -> int:
    return getattr(current_app.extensions["settings"], "ACTIVITY_SESSION_MINUTES", 30)


def tidy(value, limit: int, collapse: bool = True) -> str:
    """A text fit for a column: a string with no control characters (and no lone surrogates, which a database
    cannot store), white space collapsed unless collapse is False, at most `limit` characters."""
    if value is None:
        return ""
    text = value if isinstance(value, str) else str(value)
    text = _CONTROL.sub("", text.encode("utf-8", "replace").decode("utf-8"))
    if collapse:
        text = " ".join(text.split())
    return text[:limit]


def route_of(path: str) -> str:
    """The address with its ids taken out: each 32-letter hex part is :id, each all-digit part is :n."""
    return "/".join(":id" if _HEX32.fullmatch(part) else ":n" if _DIGITS.fullmatch(part) else part
                    for part in path.split("/"))


def _address() -> str:
    """The address of the request being answered. A part that is the value of a view argument and is not an id
    (letters, digits, - and _) is what someone typed into the address: it is written as the argument's name,
    /api/tests/:test_id, so that no stranger's text is kept."""
    path, rule, args = request.path, request.url_rule, request.view_args
    if rule is None or not args:
        return path

    def fill(found):
        value = str(args.get(found.group(1), ""))
        return value if _ID.fullmatch(value) else ":" + found.group(1)

    return re.sub(r"<(?:[^<>:]+:)?([^<>]+)>", fill, rule.rule)


def where_now() -> dict:
    """route, path and method of the request being answered, for a row written before its answer is known."""
    path = _address()
    return {"route": route_of(path), "path": path, "method": request.method}


def stamp(when: Optional[datetime]) -> str:
    """A time as 2026-12-15T10:04:05.123Z. Times are kept as UTC; SQLite hands them back without the zone."""
    if when is None:
        return ""
    when = (when if when.tzinfo else when.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)
    return f"{when:%Y-%m-%dT%H:%M:%S}.{when.microsecond // 1000:03d}Z"


# ---- facts a route adds -------------------------------------------------------------------------------

def note(**facts) -> None:
    """Adds fixed facts to the row the log writes for this request: note(pages=3). Never pass what a person
    typed. Never raises; anything that is not a str, int, float or bool is ignored."""
    try:
        kept = getattr(g, "activity_detail", None)
        if kept is None:
            kept = g.activity_detail = {}
        for name, value in facts.items():
            if isinstance(value, str):
                kept[str(name)] = tidy(value, 200)
            elif isinstance(value, (int, float)) and not (isinstance(value, float) and not math.isfinite(value)):
                kept[str(name)] = value
    except Exception:
        pass


def body_names(body) -> list:
    """The names of the boxes in a JSON body, one level deep ("fields.Name"), at most NAMES_MAX. Never a value.
    A box with more than PARTS_MAX parts (an answer key's 50 questions) is listed as itself: its parts would use
    up the list and hide the other boxes."""
    names = []
    if isinstance(body, dict):
        for key, value in body.items():
            top = tidy(key, NAME_PART_MAX)
            if not top:
                continue
            if isinstance(value, dict) and 0 < len(value) <= PARTS_MAX:
                names.extend(f"{top}.{sub}" for sub in (tidy(s, NAME_PART_MAX) for s in value) if sub)
            else:
                names.append(top)
            if len(names) >= NAMES_MAX:
                break
    return names[:NAMES_MAX]


def facts_for(name: str, body) -> dict:
    """The few fixed words a route's body may add to a row: an account's new status and role (never its name),
    and whether an approval was taken back."""
    facts = {}
    if isinstance(body, dict):
        if name == "update_user":
            if body.get("status") in STATUS_WORDS:
                facts["status"] = body["status"]
            if body.get("role") in ROLE_WORDS:
                facts["role"] = body["role"]
        elif name == "approve_batch" and body.get("undo"):
            facts["undo"] = True
    return facts


def detail_text(detail) -> Optional[str]:
    """A small JSON object as compact text of at most DETAIL_MAX characters, or None for nothing to say. When it
    is too long the box names are dropped from the end, then the last fact; the text is never cut in the middle."""
    if not isinstance(detail, dict) or not detail:
        return None
    kept = dict(detail)
    while kept:
        text = json.dumps(kept, separators=(",", ":"), ensure_ascii=False, default=str)
        if len(text) <= DETAIL_MAX:
            return text
        names = kept.get("keys")
        if isinstance(names, list) and names:
            kept["keys"] = names[:-1]
            if not kept["keys"]:
                del kept["keys"]
        else:
            kept.popitem()
    return None


# ---- writing a row ------------------------------------------------------------------------------------

def record_event(db, *, event_type: str, user=None, action: str = "", target_type: str = "", target_id="",
                 route: str = "", path: str = "", method: str = "", status_code: Optional[int] = None,
                 label: str = "", detail: Optional[dict] = None, session_id: str = "",
                 occurred_at: Optional[datetime] = None, commit: bool = True) -> Optional[ActivityEvent]:
    """Writes one row and returns it, or None when nothing was written. Never raises: any failure is rolled back
    and logged, so the log cannot change the answer a person gets. `user` is the signed-in person (g.user unless
    given): never someone the page named. With commit=False the row is saved with the caller's own pending
    changes; it goes in through a SAVEPOINT so that a failure here cannot undo them (a new account is saved
    together with its signup row, and must not be lost with it)."""
    try:
        if not log_enabled():
            return None
        who = user if user is not None else getattr(g, "user", None)
        if who is None:
            return None
        if event_type not in EVENT_TYPE_NAMES:
            raise ValueError(f"unknown event type {tidy(event_type, 40)}")
        target = str(target_id) if isinstance(target_id, (str, int)) and not isinstance(target_id, bool) else ""
        row = ActivityEvent(
            occurred_at=occurred_at or now(), user_email=tidy(who.email, 320, collapse=False).lower(),
            user_name=tidy(real_name(who.name), 200), user_role=tidy(who.role, 20), event_type=event_type,
            action=tidy(action, 80), target_type=tidy(target_type, 40), target_id=target if _ID.fullmatch(target) else "",
            route=tidy(route, 400, collapse=False), path=tidy(path, 400, collapse=False),
            method=tidy(method, 10).upper(), status_code=status_code if isinstance(status_code, int) else None,
            label=tidy(label, 200), detail=detail_text(detail), session_id=clean_session_id(session_id))
        if commit:
            db.add(row)
            db.commit()
        else:
            with db.begin_nested():
                db.add(row)
        return row
    except Exception as exc:
        if commit:
            try:
                db.rollback()
            except Exception:
                pass
        warn(f"an event of type {tidy(event_type, 40)} was not saved", exc)
        return None


def warn(what: str, exc: Exception) -> None:
    # The driver's own message (exc.orig), not the statement: that would carry the row's values into the log.
    try:
        current_app.logger.warning("activity log: %s (%s: %s)", what, type(exc).__name__,
                                   str(getattr(exc, "orig", None) or exc)[:200])
    except Exception:
        pass


def clean_session_id(value) -> str:
    """One tab's visit, as the page made it: letters, digits, - and _, at most 64."""
    return re.sub(r"[^A-Za-z0-9_-]", "", value)[:64] if isinstance(value, str) else ""


# ---- finding the events of the server -----------------------------------------------------------------

def init_activity(app) -> None:
    """Logs what the api blueprint answers, with one after_request function."""
    app.after_request(_after_request)


def _after_request(response):
    try:
        if request.blueprint == "api":
            _log_api_request(response)
    except Exception as exc:
        warn("a request was not logged", exc)
    return response


def event_for(name: str, method: str, body=None, status: Optional[int] = None, ignite: bool = False):
    """(event_type, target_type) for a request that changed something or sent a file, or None when it is neither.
    target_type is None when the route has no entry in RULES, so the address says it. `status` is the answer, when
    known: a route with a create rule answers 200 when it found the thing already there, and nothing was made
    (see FOUND_AGAIN). `ignite` is whether IGNITE is on. Never raises."""
    rule = RULES.get(name)
    target = rule[1] if rule else None
    if method == "GET":
        return ("export", target) if name.endswith(EXPORT_ENDINGS) else None
    if method not in WRITE_FALLBACK:
        return None         # HEAD, OPTIONS and the rest change nothing
    if rule:
        if rule[0] == "create" and status is not None and status != 201:
            return FOUND_AGAIN.get(name) if ignite else None
        if name == "update_user" and isinstance(body, dict) and body.get("status") == "approved":
            return "approve", target
        return rule[0], target
    return WRITE_FALLBACK[method], None


def _log_api_request(response) -> None:
    user = getattr(g, "user", None)
    name = (request.endpoint or "").partition(".")[2]
    status, method = response.status_code, request.method
    if user is None or name == "record_activity" or not log_enabled():
        return          # nobody known; the page's own events are written by their route; logging is off
    if status >= 400 and status != 403:
        return          # a failure that is not a refusal is not written
    # Taken now: the rollback below expires every object in the session, the person's too.
    who = SimpleNamespace(email=user.email, name=user.name, role=user.role)
    approved = user.status == "approved"
    db = current_app.extensions["db_session"]

    if name == "me" and status != 403:
        if status == 200 and method == "GET":
            db.rollback()
            _login_if_new_visit(db, who)
        return
    if status == 403:
        # A person who is waiting for approval, or whose account is off, is refused on every call: that says
        # nothing the sign-in rows do not, and anyone who signs up could fill the log with it. An approved
        # person's refusals are written, at most DENIED_PER_MINUTE a minute.
        if not approved:
            return
        db.rollback()       # what the refused route left half done is not ours to count with
        if denied_lately(db, who.email) >= DENIED_PER_MINUTE:
            return
    body = _json_body()
    if status == 403:
        event_type, rule_target = "denied", (RULES.get(name) or ("", None))[1]
    elif found := event_for(name, method, body, status, ignite_on()):
        event_type, rule_target = found
        if name in FOUND_AGAIN and status != 201 and not (getattr(g, "activity_detail", None) or {}).get("filled"):
            return      # found again and nothing was filled in: nothing happened to the batch
    else:
        return          # a read, or nothing was made: the page's own events say what was opened

    target_type, target_id = _address_target()
    made = method == "POST" and status < 400
    if not target_type:
        target_type = rule_target if rule_target is not None else (_word_of_address(request.path) if made else "")
    if target_type and not target_id and made:
        target_id = _id_in_answer(response)
    detail = {}
    try:
        if names := body_names(body):
            detail["keys"] = names
        detail.update(facts_for(name, body))
        for fact, value in (getattr(g, "activity_detail", None) or {}).items():
            detail.setdefault(fact, value)       # a route's note can add to the box names, never replace them
    except Exception as exc:       # the row is still written, with what there is to say
        warn("the details of a request were not read", exc)

    # Whatever the route left half done (a request refused with 403 after it changed something) is not ours
    # to save: the row goes in a transaction of its own.
    db.rollback()
    record_event(db, user=who, event_type=event_type, action=name, target_type=target_type, target_id=target_id,
                 status_code=status, detail=detail, **where_now())


def _login_if_new_visit(db, who) -> None:
    """GET /api/me answered 200: the page was opened. It is a new visit, so a login row, when the person has no
    row newer than ACTIVITY_SESSION_MINUTES minutes (a new account's signup row counts as one)."""
    minutes = session_minutes()
    if minutes > 0:
        since = now() - timedelta(minutes=minutes)
        recent = db.query(ActivityEvent.id).filter(ActivityEvent.user_email == who.email,
                                                   ActivityEvent.occurred_at > since).first()
        if recent:
            return
    record_event(db, user=who, event_type="login", action="session_start", status_code=200, **where_now())


def _json_body():
    """The JSON the person sent, or None. Only the names in it are kept. A form or a file is not read."""
    if request.method in ("GET", "HEAD", "OPTIONS") or request.mimetype.startswith("multipart/") \
            or request.mimetype == "application/x-www-form-urlencoded":
        return None
    # A body with no length (sent in pieces) or a large one is not read: the route that was refused or never
    # looked at it must not be made to read and parse it here.
    if request.content_length is None or request.content_length > BODY_NAMES_MAX:
        return None
    try:
        return request.get_json(force=True, silent=True)
    except Exception:       # a body nested too deeply to parse (RecursionError) is a body with no names
        return None


def _address_target():
    """(target type, target id) from the view arguments of the address. The last one in the address wins: the
    deepest thing. The id is kept only when it is letters, digits, - and _."""
    kind, ident = "", ""
    for arg, value in (request.view_args or {}).items():
        if arg in TARGET_ARGS:
            kind, ident = arg[:-3], str(value)
    return kind, ident if _ID.fullmatch(ident) else ""


def _id_in_answer(response) -> str:
    """The id of the thing a POST made: the "id" of its JSON answer, when that is an object of at most 64 KB."""
    if response.direct_passthrough or response.is_streamed or not response.is_json:
        return ""
    data = response.get_data()
    if len(data) > ANSWER_ID_MAX:
        return ""
    try:
        answer = json.loads(data)
    except ValueError:
        return ""
    ident = answer.get("id") if isinstance(answer, dict) else None
    ident = str(ident) if isinstance(ident, (str, int)) and not isinstance(ident, bool) else ""
    return ident if _ID.fullmatch(ident) else ""


def _word_of_address(path: str) -> str:
    """The last word of the address without its final s (/api/widgets is widget): what a new route with no
    entry in RULES made. Ids and numbers are not words."""
    for part in reversed(path.split("/")):
        if part and not _HEX32.fullmatch(part) and not _DIGITS.fullmatch(part):
            word = re.sub(r"[^a-z0-9_-]", "", part.lower().split(".")[0])
            return word[:-1] if word.endswith("s") else word
    return ""


# ---- the events the page sends ------------------------------------------------------------------------

MAX_EVENTS = 50                    # events in one request
MAX_BODY_BYTES = 100 * 1024        # bytes in one request
MAX_PER_MINUTE = 600               # events one person's page may send in a minute (the page sends far fewer)
DENIED_PER_MINUTE = 20             # refusals one approved person may have written in a minute
MAX_AGO_MS = 3_600_000             # how long ago an event may say it happened


def page_event(event, received_at: datetime) -> Optional[dict]:
    """One event of the page as the fields record_event takes, or None when the page may not send it (any other
    type, or no path starting with /). `ago_ms` is how long before `received_at` it happened: the time comes from
    the server's clock, so a wrong clock on a laptop does not matter."""
    if not isinstance(event, dict) or event.get("type") not in PAGE_EVENT_TYPES or not isinstance(event.get("path"), str):
        return None
    path = tidy(re.split(r"[?#]", event["path"], maxsplit=1)[0], 400, collapse=False)
    if not path.startswith("/"):
        return None
    key, tag, label = event.get("key"), event.get("tag"), event.get("label")
    return {"event_type": event["type"], "path": path, "route": route_of(path),
            "label": tidy(label, 200) if isinstance(label, str) else "",
            "action": tidy(_NOT_ASCII.sub("", key), 60) if isinstance(key, str) else "",   # the column is plain ASCII
            "detail": {"tag": tidy(tag, 20)} if isinstance(tag, str) and tidy(tag, 20) else None,
            "occurred_at": received_at - timedelta(milliseconds=_ago_ms(event.get("ago_ms")))}


def _ago_ms(value) -> int:
    """How long ago, in milliseconds, kept between 0 and MAX_AGO_MS. Anything that is not a number counts as 0."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or (isinstance(value, float) and not math.isfinite(value)):
        return 0
    return int(min(max(value, 0), MAX_AGO_MS))


def save_page_events(db, user, events: list, session_id: str) -> int:
    """Writes the events one request from the page brought, in one transaction, and returns how many were
    saved. Each goes in through record_event, so one that cannot be written does not stop the others."""
    received, saved = now(), 0
    for event in events:
        fields = page_event(event, received)
        if fields and record_event(db, user=user, session_id=session_id, commit=False, **fields) is not None:
            saved += 1
    db.commit()
    return saved


class Arrivals:
    """How many events each person's page has sent in the last minute, counted when they arrive. (An event says
    when it happened, so a request could say it was long ago: the time on the event cannot be what is counted.)
    Kept in memory, so each worker counts for itself, and nothing is written to the database to count."""

    WINDOW = 60.0
    PEOPLE_MAX = 2000

    def __init__(self, clock=time.monotonic) -> None:
        self.clock = clock
        self._lock = threading.Lock()
        self._seen: dict = {}              # email -> [(arrival, events)]

    def allow(self, email: str, events: int) -> bool:
        """True, and the events are counted, unless this person has already sent MAX_PER_MINUTE or more in the
        last minute."""
        at = self.clock()
        with self._lock:
            kept = [(when, n) for when, n in self._seen.get(email, ()) if at - when < self.WINDOW]
            if sum(n for _, n in kept) >= MAX_PER_MINUTE:
                self._seen[email] = kept
                return False
            kept.append((at, events))
            self._seen[email] = kept
            if len(self._seen) > self.PEOPLE_MAX:           # forget the people who have been quiet for a minute
                for other in [e for e, items in self._seen.items() if not items or at - items[-1][0] >= self.WINDOW]:
                    del self._seen[other]
            return True


def arrivals() -> Arrivals:
    """The counter of this app (one per app, so a test app starts with nothing counted)."""
    return current_app.extensions.setdefault("activity_arrivals", Arrivals())


def denied_lately(db, email: str, seconds: int = 60) -> int:
    """The refusals written for this person in the last `seconds`."""
    since = now() - timedelta(seconds=seconds)
    return db.query(func.count(ActivityEvent.id)).filter(
        ActivityEvent.user_email == email, ActivityEvent.event_type == "denied",
        ActivityEvent.occurred_at >= since).scalar() or 0


# ---- reading the log ----------------------------------------------------------------------------------

PAGE_LIMIT = 100                   # rows in a list unless limit is given
PAGE_LIMIT_MAX = 500
XLSX_MAX_ROWS = 100_000            # more rows than this are not put in an Excel file
CSV_CHUNK_ROWS = 2000              # rows read from the database at a time when a download is written
_BIGGEST = 2 ** 62                 # a whole number the database can hold, with room to spare
_SEARCHED = (ActivityEvent.label, ActivityEvent.route, ActivityEvent.path, ActivityEvent.target_id,
             ActivityEvent.action, ActivityEvent.user_name, ActivityEvent.user_email)


class BadQuery(ValueError):
    """A filter or a download that cannot be done. The text says why, in plain words: it becomes the 400."""


@dataclass
class Filters:
    user: str = ""
    types: tuple = ()
    start: Optional[datetime] = None            # from: the time itself, as UTC
    stop: Optional[datetime] = None             # to
    stop_included: bool = True                  # False for a whole day: the day ends where the next one starts
    q: str = ""
    after_id: Optional[int] = None
    before_id: Optional[int] = None


def _moment(text: str, name: str, is_end: bool):
    """(time as UTC, whether the time itself is included). A day like 2026-12-15 is the whole day in India time
    (UTC+05:30); anything else must be an ISO date-time with its offset."""
    text = text.strip()
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            midnight = datetime.combine(date.fromisoformat(text), datetime.min.time(), tzinfo=INDIA)
            return ((midnight + timedelta(days=1)).astimezone(timezone.utc), False) if is_end \
                else (midnight.astimezone(timezone.utc), True)
        # A "+" in a web address arrives as a space, so "10:04+05:30" comes in as "10:04 05:30".
        fixed = re.sub(r" (\d{2}:\d{2})$", r"+\1", text)
        when = datetime.fromisoformat(fixed[:-1] + "+00:00" if fixed.endswith(("Z", "z")) else fixed)
        in_utc = when.astimezone(timezone.utc) if when.tzinfo else None
    except (ValueError, OverflowError):         # OverflowError: a year the clock cannot hold, once in UTC
        raise BadQuery(f"{name} is not a time. Use a day like 2026-12-15, or a date and time with its offset, "
                       "like 2026-12-15T10:04:05+05:30.") from None
    if in_utc is None:
        raise BadQuery(f"{name} needs its offset from UTC, like +05:30 or Z.")
    return in_utc, True


def _whole(args, name: str) -> Optional[int]:
    raw = (args.get(name) or "").strip()
    if not raw:
        return None
    try:
        number = int(raw)
    except ValueError:
        raise BadQuery(f"{name} must be a whole number.") from None
    if abs(number) > _BIGGEST:
        raise BadQuery(f"{name} is too big.")
    return number


def parse_filters(args) -> Filters:
    """The filters of a list or a download, from the query string. Raises BadQuery for one that cannot be read."""
    f = Filters(user=(args.get("user") or "").strip().lower(), q=(args.get("q") or "").strip()[:200],
                after_id=_whole(args, "after_id"), before_id=_whole(args, "before_id"))
    types = [t.strip() for t in (args.get("type") or "").split(",") if t.strip()]
    for kind in types:
        if kind not in EVENT_TYPE_NAMES:
            raise BadQuery(f"unknown event type: {tidy(kind, 40)}")
    f.types = tuple(dict.fromkeys(types))
    if (args.get("from") or "").strip():
        f.start, _ = _moment(args["from"], "from", False)
    if (args.get("to") or "").strip():
        f.stop, f.stop_included = _moment(args["to"], "to", True)
    return f


def parse_page(args):
    """(order, limit, offset) of a list."""
    order = (args.get("order") or "desc").strip().lower()
    if order not in ("asc", "desc"):
        raise BadQuery("order must be asc or desc.")
    limit, offset = _whole(args, "limit"), _whole(args, "offset")
    if limit is not None and not 1 <= limit <= PAGE_LIMIT_MAX:
        raise BadQuery(f"limit must be from 1 to {PAGE_LIMIT_MAX}.")
    if offset is not None and offset < 0:
        raise BadQuery("offset must be 0 or more.")
    return order, PAGE_LIMIT if limit is None else limit, offset or 0


def parse_limit(args) -> Optional[int]:
    """The limit a CSV may have: the first rows, oldest first. No limit means every row."""
    limit = _whole(args, "limit")
    if limit is not None and limit < 1:
        raise BadQuery("limit must be 1 or more.")
    return limit


def _conditions(f: Filters, with_types: bool = True) -> list:
    found = []
    if f.user:
        found.append(ActivityEvent.user_email == f.user)
    if with_types and f.types:
        found.append(ActivityEvent.event_type.in_(f.types))
    if f.start is not None:
        found.append(ActivityEvent.occurred_at >= f.start)
    if f.stop is not None:
        found.append(ActivityEvent.occurred_at <= f.stop if f.stop_included else ActivityEvent.occurred_at < f.stop)
    if f.q:
        # A case-blind "contains" in which a typed % or _ means itself, and so does a [ (on SQL Server [abc] is
        # "one of these letters", which autoescape does not know about).
        typed = re.sub(r"([/%_\[])", r"/\1", f.q)
        found.append(or_(*(column.icontains(typed, escape="/") for column in _SEARCHED)))
    if f.after_id is not None:
        found.append(ActivityEvent.id > f.after_id)
    if f.before_id is not None:
        found.append(ActivityEvent.id < f.before_id)
    return found


def _detail_of(text: Optional[str]) -> Optional[dict]:
    try:
        found = json.loads(text) if text else None
    except ValueError:
        return None
    return found if isinstance(found, dict) else None


def row_dict(row) -> dict:
    out = {name: getattr(row, name) for name in COLUMNS}
    out["occurred_at"], out["detail"] = stamp(row.occurred_at), _detail_of(row.detail)
    return out


def list_answer(db, f: Filters, order: str, limit: int, offset: int) -> dict:
    """One page of the log, newest first unless order is asc: by the time it happened, then by id. (A click the
    page reports a few seconds late has a higher id than the change it led to, and its own time a little before
    it; the time puts them in the order they happened.) after_id and before_id filter by id. Copying the log
    somewhere else goes by id, through the CSV, which is always oldest id first."""
    counts = {kind: n for kind, n in db.query(ActivityEvent.event_type, func.count(ActivityEvent.id))
              .filter(*_conditions(f, with_types=False)).group_by(ActivityEvent.event_type).all()}
    sooner = (ActivityEvent.occurred_at, ActivityEvent.id)
    rows = (db.query(*_COLUMN_OBJECTS).filter(*_conditions(f))
            .order_by(*(c.desc() if order == "desc" else c.asc() for c in sooner))
            .limit(limit).offset(offset).all())
    return {"rows": [row_dict(r) for r in rows],
            "total": sum(n for kind, n in counts.items() if not f.types or kind in f.types),
            "counts": dict(sorted(counts.items(), key=lambda item: _TYPE_ORDER.get(item[0], len(_TYPE_ORDER)))),
            "types": [{"value": value, "label": label} for value, label in EVENT_TYPES],
            "limit": limit, "offset": offset, "xlsx_max_rows": XLSX_MAX_ROWS}


# ---- downloads ----------------------------------------------------------------------------------------

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_WIDTHS = {"id": 10, "occurred_at": 20, "user_email": 30, "user_name": 22, "user_role": 10, "event_type": 12,
           "action": 22, "target_type": 12, "target_id": 34, "route": 34, "path": 34, "method": 9, "status_code": 11,
           "label": 28, "detail": 40, "session_id": 14}
_FORMULA_START = ("=", "+", "-", "@", "\t", "\r")


def _newest_id(db) -> int:
    return db.query(func.max(ActivityEvent.id)).scalar() or 0


def _xml_safe(value):
    """A cell's text without the characters an Excel file (XML) cannot hold, whatever the row has in it."""
    return _CONTROL.sub("", value) if isinstance(value, str) else value


def _guard(value):
    """A text that starts like a formula gets a ' in front, so Excel never runs it. Used on the columns a person
    can put text in: their email and name, and what a click or a request says."""
    return "'" + value if isinstance(value, str) and value.startswith(_FORMULA_START) else value


def _chunks(db, conditions, limit=None, release=False):
    """The rows that match, oldest first, CSV_CHUNK_ROWS at a time, as lists. Each chunk is the rows with an id
    above the last one seen (keyset), so a large log is never in memory at once and a row written meanwhile
    cannot shift one. release: end the read between chunks, as SQLite keeps its lock until a read ends and a slow
    download would hold up everyone's uploads."""
    after, sent = None, 0
    while limit is None or sent < limit:
        take = CSV_CHUNK_ROWS if limit is None else min(CSV_CHUNK_ROWS, limit - sent)
        query = db.query(*_COLUMN_OBJECTS).filter(*conditions)
        if after is not None:
            query = query.filter(ActivityEvent.id > after)
        rows = query.order_by(ActivityEvent.id).limit(take).all()
        if release:
            db.rollback()
        if not rows:
            return
        yield rows
        sent, after = sent + len(rows), rows[-1].id
        if len(rows) < take:
            return


def download_name(extension: str) -> str:
    return f"activity_{now().astimezone(INDIA):%Y-%m-%d}.{extension}"


def csv_response(db, f: Filters, limit: Optional[int]) -> Response:
    """The log as CSV: UTF-8 without a byte-order mark, one header row, oldest first, written chunk by chunk.
    The app closes the database session when the request ends, so the generator keeps the request alive
    (stream_with_context) until the last chunk is sent. It stops at the newest row there is now, so what is
    written while it streams (this download's own row too) belongs to the next one."""
    conditions = _conditions(f) + [ActivityEvent.id <= _newest_id(db)]

    def lines():
        first = True
        for rows in _chunks(db, conditions, limit, release=True):
            out = io.StringIO()
            writer = csv.writer(out, lineterminator="\r\n")
            if first:
                writer.writerow(COLUMNS)
                first = False
            writer.writerows(_csv_row(r) for r in rows)
            yield out.getvalue()
        if first:           # no rows at all: still the header
            out = io.StringIO()
            csv.writer(out, lineterminator="\r\n").writerow(COLUMNS)
            yield out.getvalue()

    return Response(stream_with_context(lines()), mimetype="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{download_name("csv")}"'})


def _csv_row(r) -> list:
    return [r.id, stamp(r.occurred_at), _guard(r.user_email), _guard(r.user_name), r.user_role, r.event_type, _guard(r.action),
            r.target_type, r.target_id, r.route, r.path, r.method, "" if r.status_code is None else r.status_code,
            _guard(r.label), r.detail or "", r.session_id]


def xlsx_response(db, f: Filters) -> Response:
    """The log as an Excel file: the same columns, the times as real dates (UTC), at most XLSX_MAX_ROWS rows."""
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter

    conditions = _conditions(f) + [ActivityEvent.id <= _newest_id(db)]
    if (db.query(func.count(ActivityEvent.id)).filter(*conditions).scalar() or 0) > XLSX_MAX_ROWS:
        raise BadQuery(f"there are more than {XLSX_MAX_ROWS:,} rows, too many for Excel. "
                       "Narrow the dates or download the CSV.")
    # Write-only: each row goes to disk as it is added. 100,000 rows as cells in memory would be about 0.5 GB.
    wb = Workbook(write_only=True)
    ws = wb.create_sheet("Activity")
    ws.freeze_panes = "A2"
    for i, name in enumerate(COLUMNS, start=1):
        ws.column_dimensions[get_column_letter(i)].width = _WIDTHS.get(name, 14)
    heading = []
    for name in COLUMNS:
        cell = WriteOnlyCell(ws, value=name)
        cell.font = Font(bold=True)
        heading.append(cell)
    ws.append(heading)
    for rows in _chunks(db, conditions):
        for r in rows:
            when = WriteOnlyCell(ws, value=_naive_utc(r.occurred_at))
            when.number_format = "yyyy-mm-dd hh:mm:ss"
            row = _csv_row(r)
            row[1], row[12] = when, r.status_code      # a real date, and a number (no status is an empty cell)
            ws.append([None if value == "" else _xml_safe(value) for value in row])
    out = io.BytesIO()
    wb.save(out)
    return Response(out.getvalue(), mimetype=XLSX_TYPE,
                    headers={"Content-Disposition": f'attachment; filename="{download_name("xlsx")}"'})


def _naive_utc(when: datetime) -> datetime:
    """Excel has no time zones: the UTC time, without the zone."""
    return (when if when.tzinfo else when.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).replace(tzinfo=None)
