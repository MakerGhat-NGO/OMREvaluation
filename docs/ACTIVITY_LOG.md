# Activity log

The app writes one row to the table `activity_log` for every sign-in, page opened, button pressed and
every upload, approval, edit and delete, with the person and the time. Admins read it on the **Activity**
page and download it as CSV or Excel. The table is flat and keeps its column names, so it can be copied
into Microsoft Fabric later (see "Fabric" below).

It is on from the day this version is deployed. `ACTIVITY_LOG_ENABLED=0` turns the writing off.

## What is written, and what never is

One row per event. `event_type` is one of these (a closed list):

| event_type | When it is written | Written by |
|---|---|---|
| `login` | The app was opened by someone with no recorded activity for 30 minutes (see "Sign-ins") | server |
| `logout` | The person pressed **Sign out** | page |
| `signup` | A new account was made the first time someone signed in (waiting for approval, or approved at once for an address in `ADMIN_EMAILS`) | server |
| `page_view` | A screen was opened (`/batches`, `/data`, ...) | page |
| `click` | A button, link, tab or menu item was pressed | page |
| `upload` | Sheets were added to a session, or a file was loaded (the old master sheet, the dashboard sheet) | server |
| `create` | Something new was made: a session, an answer key, a state, a district, a block, a dashboard snapshot | server |
| `edit` | Something was changed (a session's details, a sheet, an answer key, a person's account, settings) | server |
| `delete` | Something was removed | server |
| `approve` | An admin approved a session (or took the approval back, `detail.undo`), or approved a person's account | server |
| `send_back` | An admin sent a submitted session back to the fellow | server |
| `submit` | A fellow submitted a session | server |
| `export` | A file was downloaded (results, the Data page, this log) | server |
| `denied` | An approved person's request was refused with 403 (not allowed), at most 20 a minute for one person | server |

Only changes that went through are written as `upload`, `create`, `edit`, `delete`, `approve`,
`send_back`, `submit`. A refused request (403) is written once, as `denied`, when the person is approved: a
person waiting for approval, or whose account is turned off, is refused on every call, which says nothing
the sign-in rows do not, and anyone who signs up could otherwise fill the log with it. At most 20 `denied`
rows a minute are written for one person. Other failures (bad input, not found, a server error) are not
written.

**Never written:** a student's name, roll number, mobile number, gender, answers or score; what anyone
typed in a box (including search text and the note sent back with a session); the names of uploaded
files; the pictures; a query string (`?q=...`); an IP address; a browser's user-agent text. For a change
the log keeps only the **names** of the boxes that were sent (`["fields.Name", "confirm"]`), never their
values. The few values that are fixed words (an account's new `status` or `role`) are kept. A click keeps
the visible text of the control, and nothing from a box where someone types or picks from a list (see "What
a click records"). A part of an address that is not an id (letters, digits, `-` and `_`) is what someone
typed into the address bar: the log writes the name of the part instead (`/api/users/:user_id`).

The page's own events (`page_view`, `click`, `logout`) are taken from the signed-in person's own browser. The
app's page never sends a name; a hand-made request from a signed-in person could put any text of its own in
`path`, `label` and `action` (at most 400, 200 and 60 characters). It is a record of what people did with the
app, not a safeguard against someone who goes round it.

## The table `activity_log`

Created by the app on start (`create_all`); no migration lines are needed. One row per event, oldest
first by `id`. Text columns are Unicode. Empty text is `''`, not NULL.

| Column | Type | Meaning |
|---|---|---|
| `id` | BIGINT, identity | Grows with every row, in the order rows were written. The watermark for copying new rows only |
| `occurred_at` | DATETIMEOFFSET on Azure SQL (a DATETIME in SQLite), always UTC | When it happened (for a page event: when the page says the person did it, as long ago as the last hour) |
| `user_email` | VARCHAR(320) | Who, lower case. Always the signed-in person, never taken from what the page sent |
| `user_name` | NVARCHAR(200) | Their name when it happened |
| `user_role` | VARCHAR(20) | `admin` or `teacher` when it happened |
| `event_type` | VARCHAR(40) | One of the list above |
| `action` | VARCHAR(80) | The exact operation: the name of the server function (`approve_batch`, `correct_sheet`, `upload_sheet`); `session_start` for `login`; `new_account` for `signup`; a control's `data-track` name for a click that has one (`sign_out`); else `''` |
| `target_type` | VARCHAR(40) | What it was done to: `batch`, `sheet`, `test`, `user`, `state`, `district`, `block`, `snapshot`; else `''` |
| `target_id` | VARCHAR(64) | That thing's id (letters, digits, `-` and `_` only; else `''`) |
| `route` | NVARCHAR(400) | The address with ids replaced: `/batches/:id`, `/api/batches/:id/approve` |
| `path` | NVARCHAR(400) | The address as it was, without a query string. For a server event, the address of the request (`/api/...`; a `signup` row has the first page the person opened) |
| `method` | VARCHAR(10) | `POST`, `PATCH`, ... for a server event; `''` for a page event |
| `status_code` | INT, NULL | The HTTP answer for a server event; NULL for a page event |
| `label` | NVARCHAR(200) | For a click: the visible text of the control (at most 80 characters) |
| `detail` | NVARCHAR(MAX), NULL | A small JSON object, such as `{"keys": ["status"], "status": "approved"}` or `{"pages": 1, "bytes": 140213}`; never personal data |
| `session_id` | VARCHAR(64) | One browser tab's visit, made by the page (`''` for server events) |

Indexes: `occurred_at`, and `(user_email, occurred_at)`.

## How each event is found

**Server events** (everything except `page_view`, `click`, `logout`). One `after_request` function on the
`api` blueprint (`server/activity.py`) looks at every answered request, so a route added later is logged
without any change:

- `POST`, `PUT`, `PATCH`, `DELETE` that answered below 400: written. `event_type` comes from a small table of
  route names (`upload_sheet` is `upload`, `approve_batch` is `approve`, `reopen_batch` is `send_back`,
  `submit_batch` is `submit`, `update_user` is `approve` when it sets `status` to `approved`, and so on). A
  route with no entry is `create` for POST, `edit` for PUT and PATCH, `delete` for DELETE.
- Asking again for something that already exists (a state, or a session with the same name) answers 200 and
  writes no row. With IGNITE on, asking again for a session that gets school details it did not have yet is
  written as an `edit` (with `filled` in its `detail`); when nothing is filled in, nothing is written.
- A GET whose route name ends in `_csv` or `_xlsx` is `export`.
- An answer of 403 to an approved person is `denied` (at most 20 a minute for one person). A person waiting
  for approval, or whose account is turned off, is refused on every call, so none of their refusals is
  written: such an account must not be able to fill the log. `POST /api/activity`'s own refusals are never
  written either.
- The JSON of a request is read for its box names only when the request says how long it is (a body sent in
  pieces is not read) and it is at most 256 KB, and a body that cannot be parsed (nested too deeply, say) is a
  body with no names: the row is still written.
- Other GETs are not written (the page events say what was opened). Picture requests and list requests
  would only add noise. `HEAD` and `OPTIONS` are never written.
- `target_type` and `target_id` come from the address (`batch_id`, `sheet_id`, `test_id`, `user_id`,
  `state_id`, `district_id`, `block_id`, `snapshot_id`); for a new thing, from the `id` in the answer.
- `detail.keys` lists the names of the boxes in the JSON that was sent (one level deep, `fields.Name`).
  A route can add fixed facts with `note(...)` (`upload_sheet` adds `pages` and `bytes`).
- A failure while writing the log never changes the answer the person gets.

**Sign-ins.** The sign-in itself happens in Azure's built-in authentication, before the app sees the
request, so the app cannot see the moment of signing in. The page asks `GET /api/me` every time it opens.
When that answers 200 and the person has no row in the last `ACTIVITY_SESSION_MINUTES` minutes (30 unless
set), a `login` row is written: the start of a visit. A `signup` row is written when the first request of a
new address makes its account; its `path` and `method` are those of that first request (the page itself, `/`, as a rule).

**Page events** (`page_view`, `click`, `logout`). The page (`lib/activity.ts`, mounted by
`components/ActivityTracker.tsx` once the person is signed in and approved) keeps them in a short queue and
sends them with `POST /api/activity` every 5 seconds, when 20 are waiting, when the tab is hidden or
closed, and before **Sign out** takes the person away. The server takes the time from `ago_ms` (how long
ago it happened), so a wrong clock on the laptop does not matter. A screen is written once the person has
stayed on it for 150 milliseconds, with the time they arrived: the bare address `/` is sent straight on to
**Check sheets**, and a teacher who types `/users` is sent there as well, so neither is written as a view,
only the screen the person lands on.

### What a click records

Only controls: `button`, `a`, and elements with the role `button`, `link`, `tab`, `menuitem`, `option`,
`checkbox`, `radio` or `switch`. Never a text box, number box, text area, editable field or drop-down, and
never what is in them. That includes the app's own drop-downs (the box with the role `combobox` and the list
with the role `listbox` that it opens): their choices are names of schools and fellows, and the last row of
some says the name that was just typed ("Add ... as a new school"), so a click on the box, on a choice or on
that row is not written at all. The label is the control's visible text, without the words hidden for screen
readers (`sr-only`), or, for a control with no text (an icon), its `aria-label`, then its `title`, then
its `data-track` name; cut to 80 characters. Two attributes steer it:

- `data-private` on an element (or any parent): a click inside it is written as `click` with the label
  `(hidden)`. Put it around anything that shows a person's name, roll number, mobile number, marks or a
  scan's file name, or a name someone typed: the list of students on a session, the sheet's panel, the Data
  page's student table, the list of scans, the schools added to a session (their buttons say the school), the
  skills of an answer key.
- `data-track="name"` on a control: the name is written as `action`, and is the label when the control
  has no text.

## The API

All routes are under `/api`. Errors are `{"error": "..."}` as everywhere else.

**`POST /api/activity`** (any approved person). Body:

```json
{"session_id": "k3j2h1", "events": [
  {"type": "page_view", "path": "/batches/9f3a...", "ago_ms": 1200},
  {"type": "click", "path": "/batches", "label": "Approve", "key": "", "tag": "button", "ago_ms": 300}
]}
```

`type` is `page_view`, `click` or `logout`; any other type is skipped, not an error. At most 50 events and
100 KB a request (`400`, `413`). `path` must start with `/`; a query string or `#` is cut off. `label`
is cut to 200 characters, `key` to 60, `tag` to 20, `ago_ms` is kept between 0 and 3,600,000. More than 600
events from one person in the last minute, counted when they arrive (what an event says about when it
happened does not count, and each worker of the app counts for itself): `429` and nothing is written.
The page sends far fewer. Answer `200`:
`{"saved": 2, "ignored": 0}`; with logging off: `{"saved": 0, "ignored": 2, "enabled": false}`.

**`GET /api/activity`** (admins only). Filters, all optional:

| Parameter | Meaning |
|---|---|
| `user` | One person's email, exact |
| `type` | Event types, comma between (`login,upload`); an unknown type is `400` |
| `from`, `to` | A day `2026-12-15` (the whole day in India time, UTC+05:30) or an ISO date-time with its offset |
| `q` | Text found in the label, route, path, target id, action, name or email. `%`, `_` and `[` mean themselves |
| `after_id`, `before_id` | Only rows with a larger / smaller `id` |
| `order` | `desc` (newest first, the default) or `asc`, by the time it happened and then by `id` |
| `limit`, `offset` | Page size 1 to 500 (100 unless set), and rows to skip |

`after_id` and `before_id` only filter. Copying the log somewhere else goes through the CSV, which is always
in `id` order (a click that the page reports a few seconds late has a higher `id` than the change it led to,
and an earlier time).

Answer: `{"rows": [...], "total": 1234, "counts": {"login": 12, ...}, "types": [{"value": "login", "label": "Sign-ins"}, ...], "limit": 100, "offset": 0, "xlsx_max_rows": 100000}`.
`total` counts every row that passes the filters. `counts` counts by type with every filter except `type`.
Each row has the columns above, with `occurred_at` as `2026-12-15T10:04:05.123Z` and `detail` as an object
(or null).

**`GET /api/activity.csv`** and **`GET /api/activity.xlsx`** (admins only). The same filters (not `limit` and
`offset`; `limit` is allowed on the CSV). Oldest first by `id`, so `after_id` pulls only what is new. The CSV
is UTF-8 without a byte-order mark, one header row with the column names above, times as
`2026-12-15T10:04:05.123Z`, `detail` as JSON text, written in chunks so a large log does not fill memory.
A cell of `user_email`, `user_name`, `action` or `label` that starts with `=`, `+`, `-`, `@`, a tab or a
return gets a `'` in front, so Excel never runs it as a formula. The Excel file has the same columns, times
as real dates, and at most `xlsx_max_rows` (100,000) rows; more is `400` ("narrow the dates or download the
CSV"). Control characters, and the two code points U+FFFE and U+FFFF that an Excel file cannot hold, are
never stored (and are taken out of a cell if a row somehow has them). Each download is itself written as an
`export` row.

## The Activity page (admins only)

`/activity`, opened from the account menu (the round letter at the top right, then **Activity log**). Admins only,
whether or not IGNITE is on. It is not a tab, because an admin already has up to five. Filters at the top: person,
event (a chip for each type with its count), from and to day, a search box. A table below, newest first, 50
rows to a page: When (the reader's own time, to the second), Person, Event, What happened (in plain words),
Where, Details, with **Newer** and **Older** (a screen reader is told "120 events match. Page 2 of 3").
**Download CSV** and **Download Excel** use the filters that are on; when more rows match than an Excel file
takes, the Excel button is off, with the reason beside it, and the CSV is the way. Teachers are not offered
the link, the address sends them back to **Check sheets**, and the API answers 403 (and writes that refusal
to the log).

## Fabric

The table is made for copying. Its columns keep their names and types, `id` only grows, and a row is never
changed after it is written.

- **Unattended copy (use this):** a Fabric Data Factory pipeline, *Copy data* from the app's Azure SQL
  database, source table `dbo.activity_log`, to a Lakehouse or Warehouse table. Load only new rows by `id`,
  with an overlap: ask for `id > (the largest id copied) - 5000` and put in only the ids the Warehouse does
  not already hold. A row's `id` is taken when it is inserted but only becomes visible when its transaction
  commits, and the page's events are written many to a transaction, so a copy that trusted the largest `id`
  alone could skip rows that commit a moment later. Fabric needs only read access to this one table (a SQL
  login with `SELECT` on `activity_log`).
- **Do not mirror the whole database** into Fabric for this: it would copy the students' data too.
- **By hand:** `GET /api/activity.csv?after_id=<last id minus a few thousand>` from the Activity page's
  download, with the same care about ids already copied. The address sits behind the app's sign-in, so a
  pipeline cannot call it by itself.

A Warehouse table for it:

```sql
CREATE TABLE dbo.activity_log (
  id BIGINT NOT NULL, occurred_at DATETIME2(3) NOT NULL, user_email VARCHAR(960) NOT NULL,
  user_name VARCHAR(600), user_role VARCHAR(20), event_type VARCHAR(40) NOT NULL, action VARCHAR(80),
  target_type VARCHAR(40), target_id VARCHAR(64), route VARCHAR(1200), path VARCHAR(1200), method VARCHAR(10),
  status_code INT, label VARCHAR(600), detail VARCHAR(4000), session_id VARCHAR(64));
```

Fabric Warehouse stores `VARCHAR` as UTF-8, so Marathi names are kept, but the length of a `VARCHAR` counts
bytes and a Devanagari letter takes three. That is why the text columns that can hold a name or a label are
three times as long here as in the app's table. `occurred_at` arrives as a time with an offset (`+00:00`);
the copy keeps it as UTC.

## Settings and keeping it small

| Setting | Meaning |
|---|---|
| `ACTIVITY_LOG_ENABLED` | `0`, `false`, `no` or `off` stops writing new rows. Anything else, or nothing, is on. The Activity page still shows what was written |
| `ACTIVITY_SESSION_MINUTES` | How long a person must be quiet before the next visit counts as a new `login` (30) |

A row is about 300 bytes. Twenty fellows pressing a few hundred buttons a day is about 6,000 rows, about
2 MB, a day: 50 to 60 MB a month, and 100,000 rows (the most an Excel file takes) in about 17 days. An Excel
download of that size takes about 20 seconds and keeps one of the app's two workers busy that long, so for a
log that big use the CSV, with `after_id` or dates. The CSV is streamed. There is no automatic clean-up.
To drop old rows, once they are in Fabric:

```sql
DELETE FROM activity_log WHERE occurred_at < DATEADD(month, -12, SYSUTCDATETIME());
```

## Adding to the app later

- A new route is logged by itself. Give it a better `event_type` or `action` text in `RULES` in
  `server/activity.py`, and a sentence in `lib/activityLog.ts` so the page says it in plain words.
- To add a fixed fact to a server row, call `note(pages=3)` inside the route. Never pass a person's text.
- A new screen that shows a student's name, roll number, marks or a scan's file name: put `data-private`
  around it, or the names show in the label of a click.
