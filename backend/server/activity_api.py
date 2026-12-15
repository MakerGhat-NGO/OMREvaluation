"""The activity log's routes (docs/ACTIVITY_LOG.md): the page sends the events only it can see here, and admins
read the log and download it. Reading is for admins whether or not IGNITE is on. The names of these functions
are fixed: the Activity page words each row by the name of the route that wrote it."""
from __future__ import annotations

import json

from flask import abort, g, jsonify, request

from . import activity
from .api import api, db
from .auth import require_admin, require_user


@api.post("/activity")
@require_user
def record_activity():
    """The page's own events (pages opened, buttons pressed, Sign out), sent in groups every few seconds. The
    person is the one who is signed in, whatever the body says. Every other type is skipped, not an error."""
    length = request.content_length
    if length is not None and length > activity.MAX_BODY_BYTES:
        abort(413, "too much at once. Send at most 50 events and 100 KB.")
    raw = request.stream.read(activity.MAX_BODY_BYTES + 1)     # never more than this is read, whatever is sent
    if len(raw) > activity.MAX_BODY_BYTES:
        abort(413, "too much at once. Send at most 50 events and 100 KB.")
    try:
        body = json.loads(raw)
    except (ValueError, RecursionError):
        body = None
    events = body.get("events") if isinstance(body, dict) else None
    if not isinstance(events, list):
        abort(400, 'send the events as JSON, like {"events": [...]}')
    if len(events) > activity.MAX_EVENTS:
        abort(400, f"send at most {activity.MAX_EVENTS} events at a time")
    if not activity.log_enabled():
        return jsonify({"saved": 0, "ignored": len(events), "enabled": False})
    session = db()
    try:
        if not activity.arrivals().allow(g.user.email, len(events)):
            # Not abort(429): the blueprint only turns the common errors into JSON.
            return jsonify({"error": "too many events in the last minute. Try again in a minute."}), 429
        saved = activity.save_page_events(session, g.user, events, activity.clean_session_id(body.get("session_id")))
    except Exception as exc:
        # The log is never allowed to get in anyone's way, so trouble with its table is no error page.
        try:
            session.rollback()
        except Exception:
            pass
        activity.warn("the events of the page were not saved", exc)
        saved = 0
    return jsonify({"saved": saved, "ignored": len(events) - saved})


@api.get("/activity")
@require_admin
def activity_list():
    """One page of the log with its total, the count of each type, and the types themselves. Not written to the
    log itself: reading it would fill it."""
    try:
        filters = activity.parse_filters(request.args)
        order, limit, offset = activity.parse_page(request.args)
    except activity.BadQuery as exc:
        abort(400, str(exc))
    return jsonify(activity.list_answer(db(), filters, order, limit, offset))


@api.get("/activity.csv")
@require_admin
def activity_csv():
    """The log as CSV, oldest first by id: `after_id` pulls only what is new. Written to the log as an export."""
    try:
        filters, limit = activity.parse_filters(request.args), activity.parse_limit(request.args)
    except activity.BadQuery as exc:
        abort(400, str(exc))
    return activity.csv_response(db(), filters, limit)


@api.get("/activity.xlsx")
@require_admin
def activity_xlsx():
    """The same rows as an Excel file, up to a limit of rows. Written to the log as an export."""
    try:
        return activity.xlsx_response(db(), activity.parse_filters(request.args))
    except activity.BadQuery as exc:
        abort(400, str(exc))
