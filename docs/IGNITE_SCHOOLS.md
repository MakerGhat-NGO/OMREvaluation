# One batch, one school

A fellow uses one batch for one school, so a batch name and a school name said the same thing twice. With
`IGNITE_ENABLED` on, the batch **is** the school: the Check page asks for a school (not a batch name), and the
lists, the results page and the sheet viewer show the school where they showed the batch name. The live OMR
pages do not change (IGNITE off shows the names exactly as before).

## Nothing to move by hand

The batches made before this (the ones on the live site) have a name like "Lotus Shala" and no school. With
IGNITE on, a batch with no school typed uses its own name as its school. This is worked out each time the batch
is read: **nothing is written to the database** and no script has to be run at go-live.

- A school typed later (on the batch's page, or when Submit asks) wins over the name.
- Switching IGNITE off shows the names again, as before.
- A name that says no school gives none: "Batch 1", "Testing", "Dummy 2", "Class 7A", "Test A", "Trial #3".
  For these, Submit still asks for a school. (The test is `_NOT_A_SCHOOL` in `backend/server/ignite.py`;
  "Test School No. 3" or "Grade School" are schools.)
- A name with a place after a comma ("New Lotus School, Shirala") is kept whole: the place is not split off.
  The district and block of older batches are still asked at Submit.

## Adding sheets for a school that is already there

The Check page is one card, in this order: **Select the answer key for this school**, State, District, Block,
School, Grade, Date of the test. The cluster and the list of schools are not asked for there (both stay on the
results page). The **School** box lists the batches (`school · block (N sheets)`) of the district and block typed
above it, and older ones with no place yet, plus **New school**. Picking an older school keeps the district and
block typed above it. A school typed with New school joins the batch that already holds it when all of these
are true:

- the same test and the same state,
- the batch is not submitted,
- the name is the batch's school (capitals, spaces and punctuation do not count),
- the place agrees: district and block are compared the way the dashboard spells them (Devla and Deola are
  one), and an empty district or block never tells two batches apart.

Otherwise a new batch is made. So the same name in another block, or after Submit, starts a new batch.
With IGNITE off the old rule stays: the same test, state and name (capitals ignored).

## Why a batch still exists

Not for its name. It holds the sheets of the visit, the test and state, the place and date, the numbers of
the visit (students and girls reached) and whether it was submitted. Only the typed name was the same thing
as the school.

## What did not change

- Batches with several schools (older ones, or schools added on the results page) still work. They show as
  "A and B" or "A and 3 more", and Submit's checks are the same.
- The class is no longer part of the name. A grade typed for a school that is already there replaces the
  batch's grade. The grade of each student is kept as before.
- A few sentences still say "this batch" (for example on the Submit card). They are left for later.

## Where it lives

- Server: `backend/server/ignite.py` (`name_as_school`, `is_school_of`, `same_place`),
  `backend/server/models.py` (`Batch.schools`), `backend/server/api.py` (`create_batch`),
  `backend/server/ignite_api.py` (the schools offered as suggestions).
- Screens: `frontend/src/lib/ignite.ts` (`batchTitle`, `batchLabel`, `schoolsForNew`) and the pages
  `EvaluatePage`, `BatchesPage`, `BatchPage`, `SubmittedPage` and the sheet viewer.
- Tests: `backend/tests/test_ignite_school.py` and `frontend/src/components/evaluate/CheckSheetsScreen.ignite.test.tsx`
  (made-up names only), plus the IGNITE-off tests, which are unchanged.
