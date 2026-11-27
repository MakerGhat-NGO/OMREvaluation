"""The IGNITE admin "Data" page: every submitted batch as a table of students, and the same rows to
download in the master sheet's columns. Admins only; every route answers 404 unless IGNITE_ENABLED is set.
Nothing here changes anything: a correction is made on the batch's own page (an admin can edit a submitted
batch there) and shows here at once."""
from __future__ import annotations

import csv
import io
import re
from datetime import date, datetime

from flask import Response, jsonify, request
from sqlalchemy.orm import selectinload

from .api import api, db
from .auth import require_admin
from .ignite_api import ignite_only
from .ignite_submitted import build_rows, export_table, filter_rows, options_of, public, sessions_of, totals_of
from .models import Batch, User, real_name

PAGE = 100
MOST_PER_PAGE = 500


def _everything():
    """The submitted batches, their students as rows in the master's order, and the names of the
    people who checked them."""
    batches = (db().query(Batch).filter(Batch.submitted_at.isnot(None))
               .options(selectinload(Batch.sheets), selectinload(Batch.test), selectinload(Batch.state))
               .order_by(Batch.created_at).all())
    names = {u.email: real_name(u.name) for u in db().query(User).all()}
    return batches, build_rows(batches, names)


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
        [r for r in rows if not r["left_out"]]), "left_out": sum(1 for r in rows if r["left_out"])})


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
