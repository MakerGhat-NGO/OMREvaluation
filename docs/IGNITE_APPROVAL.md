# IGNITE: what Submit waits for, the admin's approval, and reach

Decided on the call of 1 December 2026. IGNITE is always on since 16 December 2026 (there is no switch).

## What Submit waits for (server and screen, in this order)

1. Every sheet settled: checked, typed in or left out.
2. A roll number on every paper, unless the answer key has "These sheets have no roll number" ticked.
3. No student twice: two papers with the same name (spelt loosely) and grade. The fellow leaves out the
   extra paper, or answers "They are different students". The answer holds until the name or grade changes.
4. Every activity score, when the answer key takes one.
5. State, district, block and school.
6. A school and a grade for each student.
7. The total students at the session (everyone who came, also those who did not pass the hands-on; not
   fewer than the papers) and the girls who completed the assessment (not more than the papers). Asked of
   every session. When every paper has a gender, the girls are counted from the papers and not typed.
   Girls % on the Data page = girls who completed the assessment / papers.

A gender on each paper is optional. The cluster is no longer asked for.

## The grade on the answer key

The key has a grade. A new session takes it when no grade is typed. A student of another class gets their
own grade on their sheet. Several grades in one session: type the grade most students are in, and change
the others on each sheet.

## Approval

- Submit sends the session to the admin. The admin's approval is the final submit.
- The admin can send it back with a note. The fellow sees the note until the next Submit.
- The admin can still correct an approved or submitted session; a fellow cannot.
- The approval can be taken back.
- Routes: `POST /api/batches/<id>/approve` (`{"undo": true}` takes it back) and
  `POST /api/batches/<id>/reopen` (`{"note": "..."}`).
- The Data page has an Approval column and filter, and counts the sessions waiting and approved.

## Reach by block (Data page)

- The admin types the students reached in each block.
- Students assessed is counted by itself from the papers of submitted sessions (and old-sheet rows).
- The total at the sessions is the sum of the sessions' totals.
- Routes: `GET` and `PUT /api/ignite/submitted/reach`.

## Not changed

- The IGNITE dashboard feed. The Data tab is watched for a few days first.
- One answer key per session: a different key means a new session.
