# The old master sheet on the Data page

Before the app, the team kept every student in one Google Sheet (the "master sheet", cut on 3 November).
An admin can load that sheet into the app once. After that the **Data** page shows every student in one
table: the old ones first, marked **Old sheet**, then the ones the fellows submit from now on.

It is part of the IGNITE additions, so it exists only when `IGNITE_ENABLED` is on. The live OMR pages and
numbers do not change.

## Loading it (admin only)

1. In Google Sheets open the master sheet and choose **File > Download > Microsoft Excel (.xlsx)**. (The app
   never reads the sheet from Google, and nothing in the sheet is changed.)
2. Open **Data**. At the top is the card **The old master sheet**. Press **Choose the Excel file** and pick
   the file. It takes a few seconds.
3. The card then says how many students came in and lists what it found: how many have their answers, how
   many days of the test could be placed, how many scores differ, how many have no grade or gender.

Pressing **Load another file** replaces the old rows with the new file's (the page asks first). **Remove the
old sheet** deletes them (it asks first). The Excel file itself is **not kept**: only the rows are.

## What the file needs

The tabs are found by their columns, not only by their names:

- The **list** tab has one row per student: student name, school name, the "Assessment score Manual"
  column, and usually state, district, block, fellow, gender, grade, the hands-on activity score, the saved
  "Assessment score" and the six skill scores.
- The **answers** tab (the one named "Combined") has the 25 answers (`q1` to `q25`), the scan file, the
  cluster and the "Date of assessment" for most of them.

The two are joined by the student's name, school and grade (a missing grade matches any grade). A student
who is only on the answers tab still comes in, marked with that tab's name. A file that is only an answers
tab loads as its own list. If the columns are not there, the page says what is missing and loads nothing.

## What the page does with the rows

Nothing is invented. Where the sheet was written in several ways, the page makes it one way, and keeps the
sheet's own text so that pointing at the cell shows it.

- **Score.** The page shows the manual score (the one the sheet's percent uses). Where the saved score
  differs, the score has a star and the download has both columns ("Assessment Score" and "Saved score in
  the old sheet"). The test is out of 25. Marks with the activity use the activity's maximum from the
  programme settings, or 5 when none is set.
- **Percent.** Every old score is shown out of 25. The sheet marked its earlier students (the ones from
  "Upto 17 Sept") out of 23, so the sheet's own percent for them is over 23 and a little higher than the
  one on this page. A side-by-side with the sheet will show that difference for those students. The team
  has to decide which is right; until then the page uses 25 for everyone.
- **Day of the test.** Only days from 1 September to 3 November 2026 are accepted. Date cells whose day
  and month are the wrong way round (the sheet turned 7 October into 10 July) are turned back, when most
  of the sheet's date cells say so. Text like `17/10/2031` or `9th Sept` is read, and a wrong year becomes
  2026. A day that cannot be placed is left **empty** and counted on the card; the sheet's own text shows
  when you point at the empty box.
- **Spellings.** State, district, block, cluster, fellow and school are made one spelling by case and spaces
  (so `NASHIK` and `Nashik` are one district). Known typos are fixed (`Maharastra`, `Devla` for `Deola`).
- **Gender.** `M`, `F`, `Male`, `Female` and the typo `Make` become Male or Female; anything else is empty.
- **Answers.** `A, B` and `A/B` become `AB`. `BLANK`, `NA` and empty are no answer. Anything odd (a digit
  in it) is kept as the sheet wrote it, in capitals.
- **Fellows.** A fellow whose name matches an account is linked to it, so the **Fellow** filter finds their
  old and new students together.
- **Duplicates.** The same student and school twice is marked **Duplicate?**, as for the app's own rows.
  A row with no grade matches any grade.

The old rows are read-only, are first in the table (in the sheet's order), have no **Open** link (there is
no scanned sheet in the app), and can be shown or hidden with the **Where from** filter. The downloads
(Excel and CSV) follow the filters and add two columns: **Where from** (App or Old sheet) and **Saved
score in the old sheet**.

## What it does not do

- The dashboard never counts the old rows, and they are not sessions: the dashboard's numbers come only
  from what the fellows submit.
- Newer tabs of the master (for example the one cut after 3 November) are **not** loaded. Only the list and
  answers tabs are read.
- Dates that the sheet filled by dragging a series down are not detected; they are left empty and counted.

## Where it lives

- Two tables, created by the app on start (no migration lines needed): `ignite_old_rows` (one row per
  student) and `ignite_old_imports` (who loaded which file, when, and the card's summary). The text columns
  are Unicode (Marathi names round-trip); the JSON columns are plain ASCII.
- Code: `backend/server/ignite_old.py` (reading and cleaning), `backend/server/ignite_submitted.py` and
  `ignite_submitted_api.py` (merging into the Data page, `POST` and `DELETE /api/ignite/submitted/old`),
  `frontend/src/components/ignite/OldSheetCard.tsx` and `frontend/src/pages/SubmittedPage.tsx`.
- Tests: `backend/tests/test_ignite_old.py` (made-up workbook only) and the two frontend test files next to
  the components.

## Privacy

The rows hold students' names and schools, so they live **only in the app's database**, which only admins
can reach through this page. The repository is public: no real sheet, scan, name or roll number is ever
committed, and the tests use made-up data only. **Remove the old sheet** deletes the rows.

The upload limit is the app's usual one (`OMR_MAX_UPLOAD_MB`, 25 MB by default). The Excel download of
about 1,300 rows takes a few seconds (the page waits for it).
