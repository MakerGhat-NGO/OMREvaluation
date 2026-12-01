"""The IGNITE admin "Data" page: every submitted batch as a table of students, and the same rows to
download in the master sheet's columns. Admins only; every route answers 404 unless IGNITE_ENABLED is set.
The table does not change anything: a correction is made on the batch's own page (an admin can edit a submitted
batch there) and shows here at once. The one thing an admin does here is load the team's old master sheet
(the students up to 3 November, see ignite_old.py), which then shows in the table too, before the new ones."""
from __future__ import annotations

import csv
import io
import re
from datetime import date, datetime

from flask import Response, abort, g, jsonify, request
from sqlalchemy.orm import selectinload

from .api import api, db
from .auth import require_admin
from .ignite_api import ignite_only
from .ignite_old import OldSheetError, build_old_rows, old_summary, read_master, remove_old_rows, replace_old_rows
from .ignite import clean_text, number
from .ignite_feed import key, place_key
from .ignite_submitted import (build_rows, export_table, filter_rows, options_of, public, reach_of, sessions_of,
                               totals_of)
from .models import Batch, IgniteReach, User, now, real_name

PAGE = 100
MOST_PER_PAGE = 500


def _everything():
    """The submitted batches, and their students as rows in the master's order, after the students of the
    old master sheet when one is loaded."""
    batches = (db().query(Batch).filter(Batch.submitted_at.isnot(None))
               .options(selectinload(Batch.sheets), selectinload(Batch.test), selectinload(Batch.state))
               .order_by(Batch.created_at).all())
    names = {u.email: real_name(u.name) for u in db().query(User).all()}
    return batches, build_rows(batches, names, build_old_rows(db(), names))


@api.get("/ignite/submitted/sessions")
@require_admin
@ignite_only
def submitted_sessions():
    """The sessions (submitted batches) that have a student matching the filters, the strip of
    numbers over them, and what each filter box can offer (from all the data, not just the match)."""
    batches, rows = _everything()
    found = filter_rows(rows, request.args)
    sessions = sessions_of(found, batches)
    return jsonify({"sessions": sessions, "totals": totals_of(found, sessions), "options": options_of(
        [r for r in rows if not r["left_out"]]), "left_out": sum(1 for r in rows if r["left_out"]),
        "old": old_summary(db())})


@api.get("/ignite/submitted/students")
@require_admin
@ignite_only
def submitted_students():
    """One page of the students that match the filters, in the master's order. offset and limit page
    it; total is how many match, questions how many answers each row has at most."""
    _, rows = _everything()
    found = filter_rows(rows, request.args)
    try:
        offset = max(0, int(request.args.get("offset") or 0))
        limit = min(MOST_PER_PAGE, max(1, int(request.args.get("limit") or PAGE)))
    except ValueError:
        offset, limit = 0, PAGE
    page = found[offset:offset + limit]
    return jsonify({"rows": [public(r, offset + i + 1) for i, r in enumerate(page)], "total": len(found),
                    "offset": offset, "limit": limit, "questions": max((len(r["answers"]) for r in found), default=0)})


@api.get("/ignite/submitted/reach")
@require_admin
@ignite_only
def submitted_reach():
    """Each block with the students reached an admin typed, the students who came on the fellows'
    sessions and the students assessed (counted from the papers, the old sheet's too)."""
    batches, rows = _everything()
    return jsonify({"blocks": reach_of(rows, sessions_of(rows, batches), db().query(IgniteReach).all())})


@api.put("/ignite/submitted/reach")
@require_admin
@ignite_only
def set_reach():
    """Types the students reached in one block: {"district", "block", "students_reached"} (empty clears it)."""
    body = request.get_json(force=True) or {}
    district, block = clean_text(body.get("district"), 200), clean_text(body.get("block"), 200)
    if not district or not block:
        abort(400, "say which district and block")
    value = body.get("students_reached")
    if value in (None, ""):
        reached = None
    else:
        reached = number(value, "the students reached")
        if reached < 0 or reached != int(reached) or reached > 1000000:
            abort(400, "the students reached must be a whole number")
        reached = int(reached)
    place = f"{key(district)}|{place_key(block)}"
    row = db().query(IgniteReach).filter(IgniteReach.place == place).first()
    if row is None:
        row = IgniteReach(place=place, district=district, block=block)
        db().add(row)
    row.students_reached, row.updated_by, row.updated_at = reached, g.user.email, now()
    db().commit()
    return jsonify({"place": place, "district": row.district, "block": row.block, "students_reached": reached})


@api.post("/ignite/submitted/old")
@require_admin
@ignite_only
def load_old_sheet():
    """Loads the old master sheet from its Excel file, in place of any earlier load: its students show in
    the table from now on. Answers with what was found (the same as the "old" part of the sessions answer)."""
    f = request.files.get("file") or abort(400, "choose the master sheet's Excel file")
    try:
        parsed = read_master(io.BytesIO(f.read()))
    except OldSheetError as e:
        abort(400, str(e))
    except Exception:
        abort(400, "that file could not be read. Save the master sheet as Excel (.xlsx) and choose that file.")
    if not parsed["rows"]:
        abort(400, "that file has no students in it")
    summary = replace_old_rows(db(), parsed, f.filename or "", g.user.email)
    db().commit()
    return jsonify(summary)


@api.delete("/ignite/submitted/old")
@require_admin
@ignite_only
def remove_old_sheet():
    """Takes the old master sheet's students out of the table again (the file it came from is untouched)."""
    remove_old_rows(db())
    db().commit()
    return "", 204


# What a spreadsheet would run as a formula: a cell that starts with one of these gets a quote first.
_FORMULA_START = re.compile(r"^[=+\-@\t\r]")


def _safe(value):
    return "'" + value if isinstance(value, str) and _FORMULA_START.match(value) else value


def _file_name(ext: str) -> str:
    return f"IGNITE_students_{datetime.now().strftime('%Y-%m-%d')}{ext}"


def _export_rows():
    _, rows = _everything()
    return export_table(filter_rows(rows, request.args))


@api.get("/ignite/submitted/students.csv")
@require_admin
@ignite_only
def submitted_students_csv():
    header, table, meta = _export_rows()
    percent = {header.index(h) for h in meta["percent_columns"] if h in header}
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(header)
    for row in table:
        w.writerow([_csv_cell(v, i in percent) for i, v in enumerate(row)])
    # The byte-order mark makes Excel read the file as UTF-8, so Marathi names come out right.
    return Response("﻿" + out.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{_file_name(".csv")}"'})


def _csv_cell(value, is_percent: bool):
    if isinstance(value, date):
        return value.isoformat()
    if is_percent and isinstance(value, (int, float)):
        return f"{value * 100:.1f}%"
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return _safe(value)


@api.get("/ignite/submitted/students.xlsx")
@require_admin
@ignite_only
def submitted_students_xlsx():
    """The same rows as a workbook: headings in bold, the dates as dates, the percentages as percent,
    and the header kept on screen."""
    from openpyxl import Workbook
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter

    header, table, meta = _export_rows()
    percent = {header.index(h) + 1 for h in meta["percent_columns"] if h in header}
    wb = Workbook()
    ws = wb.active
    ws.title = "Students"
    ws.append(header)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    for row in table:
        ws.append(row)
    date_column = header.index("Date of assessment (if available)") + 1
    for row_no in range(2, len(table) + 2):
        ws.cell(row=row_no, column=date_column).number_format = "DD-MM-YYYY"
        for column in percent:
            ws.cell(row=row_no, column=column).number_format = "0.0%"
        # A text that starts with "=" must stay text, never become a formula.
        for cell in ws[row_no]:
            if isinstance(cell.value, str) and cell.value.startswith("="):
                cell.data_type = "s"
    widths = {"Sr No": 7, "State": 16, "District": 14, "Block": 14, "Cluster (if get)": 16,
              "Date of assessment (if available)": 20, "Fellow Name": 22, "School Name": 28, "Student Name": 28,
              "Gender": 9, "Grade": 8, "Hand-on Activity Score": 20, "Assessment Score": 17, "Total Score": 11,
              "Percentage": 12, "Changed after the scan": 24, "Possible duplicate": 17, "Session": 26, "Scan file": 30}
    for i, title in enumerate(header, start=1):
        ws.column_dimensions[get_column_letter(i)].width = widths.get(title, 6 if re.fullmatch(r"q\d+", title) else 18)
    ws.freeze_panes = "A2"
    out = io.BytesIO()
    wb.save(out)
    return Response(out.getvalue(), mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{_file_name(".xlsx")}"'})
