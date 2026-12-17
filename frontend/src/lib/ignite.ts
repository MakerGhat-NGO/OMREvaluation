// IGNITE: small helpers shared by the screens that take school details, correct a sheet and submit
// a batch. All of those screens show only when the server says the feature is on (me.features.ignite).
import { Batch, Me, Places, Sheet, Test } from './api';
import { gender, isRight } from './sheets';

export const igniteOn = (me: Me | undefined | null) => !!me?.features?.ignite;

/** The school details of a batch, as typed. schools: the schools at this session, each once.
 *  cluster: the master sheet's optional "Cluster (if get)". */
export interface BatchDetails {
  district: string; block: string; cluster: string; schools: string[]; grade: string; assessed_on: string;
  /** The division (section) of the class, "A": optional (the call on 17 December). */
  division: string;
}

export const NO_DETAILS: BatchDetails = { district: '', block: '', cluster: '', schools: [], grade: '', assessed_on: '',
  division: '' };

/** The schools of a batch as the server sends them (a server from before the list sends only school). With
 *  IGNITE on, a batch with no school typed has its own name as its school, so this is rarely empty. */
export const schoolsOf = (b: Pick<Batch, 'school' | 'schools'>): string[] => b.schools ?? (b.school ? [b.school] : []);

export const detailsOf = (
  b: Pick<Batch, 'district' | 'block' | 'cluster' | 'school' | 'schools' | 'grade' | 'assessed_on' | 'division'>,
): BatchDetails => ({
  district: b.district || '', block: b.block || '', cluster: b.cluster || '', schools: schoolsOf(b),
  grade: b.grade || '', assessed_on: b.assessed_on || '', division: b.division || '',
});

/** What a batch is called on screen. With IGNITE on a batch is one school's, so the school is its name: the
 *  school, "A and B" for two, "A and 3 more" for more. The name typed for the batch shows when no school is
 *  known, and always with IGNITE off (a server that had it on keeps the schools it was given). */
export function batchTitle(b: Pick<Batch, 'name' | 'school' | 'schools'>, ignite: boolean): string {
  const schools = ignite ? schoolsOf(b) : [];
  if (schools.length === 0) return b.name;
  if (schools.length === 1) return schools[0];
  return schools.length === 2 ? `${schools[0]} and ${schools[1]}` : `${schools[0]} and ${schools.length - 1} more`;
}

/** The batch as the Check page's list names it with IGNITE on: the school, and the block when there is one,
 *  so two schools of the same name in different blocks can be told apart. */
export const batchLabel = (b: Pick<Batch, 'name' | 'school' | 'schools' | 'block'>): string =>
  `${batchTitle(b, true)}${b.block ? ` · ${b.block}` : ''}`;

/** The schools of a batch made for this school: it first, then any other already typed, each once. */
export const schoolsForNew = (name: string, others: string[]): string[] => others.reduce(addSchool, addSchool([], name));

/** A school's name for comparing, as the server compares them: "Z.P.P.S. Sunderpur" and "zpps sunderpur"
 *  are one school. Letters (with their vowel signs) of any script count, so Marathi names compare too. */
const LETTER = new RegExp('[\\p{L}\\p{M}\\p{N}]', 'u');
export const schoolKey = (name: string) => Array.from(name.toLowerCase()).filter(ch => LETTER.test(ch)).join('');

/** "ZPPS Sunderpur" / "ZPPS Sunderpur and Hidden High" / "5 schools": a list of schools, short. */
export function schoolsText(schools: string[] | undefined): string {
  const list = schools || [];
  return list.length > 2 ? `${list.length} schools` : list.join(' and ');
}

/** The list with this school added, unless it is in it already (spelt any way). */
export function addSchool(schools: string[], name: string): string[] {
  const clean = name.replace(/\s+/g, ' ').trim();
  const k = schoolKey(clean);
  return !k || schools.some(s => schoolKey(s) === k) ? schools : [...schools, clean];
}

/** Today in India as 2026-11-10: the latest day a test can have been taken. */
export function todayInIndia(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

/** "2026-11-02" as "2 Nov 2026". */
export function dayText(day: string | null | undefined): string {
  if (!day) return '';
  const d = new Date(`${day}T00:00:00`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

type Marking = Pick<Test, 'answer_key' | 'marks_correct' | 'marks_incorrect' | 'marks_unmarked' | 'choice_marks'>;

/** The marks one question earns, as the server works them out. A question with marks for each choice
 *  ("how sure are you": A 4, B 3, C 2, D 1) gives one bubble its choice's marks, and a blank or two bubbles 0. */
export function questionMarks(marked: string | undefined, q: string, test: Marking): number {
  const m = (marked || '').trim();
  const choice = test.choice_marks?.[q];
  if (choice) return m.length === 1 ? choice[m] ?? 0 : 0;
  if (m === '') return test.marks_unmarked;
  return isRight(m, test.answer_key[q]) ? test.marks_correct : test.marks_incorrect;
}

/** The marks a set of answers gets with this answer key: what the server works out when it saves. */
export function scoreOf(answers: Record<string, string>, test: Marking): number {
  return Object.keys(test.answer_key || {}).reduce((total, q) => total + questionMarks(answers[q], q, test), 0);
}

/** The most one sheet can score with this answer key: the best choice of a question with marks for each choice. */
export function maxScoreOf(test: Pick<Test, 'answer_key' | 'marks_correct' | 'choice_marks'>): number {
  return Object.keys(test.answer_key || {}).reduce((total, q) => {
    const choice = test.choice_marks?.[q];
    const best = choice ? Object.values(choice) : [];
    return total + (choice ? (best.length ? Math.max(...best) : 0) : test.marks_correct);
  }, 0);
}

/** What the name of a scan says about its school: the team names scans "Name_Grade_School_Block.pdf".
 *  Null when the name is not in that shape. */
export function detailsFromFileName(fileName: string): { grade: string; school: string; block: string } | null {
  const parts = fileName.replace(/\.[A-Za-z0-9]+$/, '').split('_').map(p => p.replace(/\s+/g, ' ').trim());
  if (parts.length !== 4 || parts.some(p => !p)) return null;
  const [, grade, school, block] = parts;
  // "G7", "Grade 7" and "Class 7" are all grade 7.
  return { grade: grade.replace(/^(grade|class|std\.?|g)\s*(?=\d)/i, ''), school, block };
}

/** What the file names say: the grade and the block most of them agree on, and every school they
 *  name, each once, the most named first (one session can be for many schools). */
export function guessDetails(fileNames: string[]): Partial<BatchDetails> {
  const guess: Partial<BatchDetails> = {};
  const named = new Map<string, { name: string; count: number }>();
  fileNames.forEach(file => {
    const school = detailsFromFileName(file)?.school;
    if (!school) return;
    const seen = named.get(schoolKey(school));
    named.set(schoolKey(school), { name: seen?.name || school, count: (seen?.count || 0) + 1 });
  });
  if (named.size) guess.schools = Array.from(named.values()).sort((a, b) => b.count - a.count).map(s => s.name);
  (['grade', 'block'] as const).forEach(key => {
    const seen = new Map<string, number>();
    fileNames.forEach(name => {
      const value = detailsFromFileName(name)?.[key];
      if (value) seen.set(value, (seen.get(value) || 0) + 1);
    });
    const best = Array.from(seen.entries()).sort((a, b) => b[1] - a[1])[0];
    // Only when more than half of the files say the same.
    if (best && best[1] * 2 > fileNames.length) guess[key] = best[0];
  });
  return guess;
}

/** Each name once, however it was spelt ("nashik", "Nashik "): the spelling used most often, then the one with
 *  a capital, stands for it. */
function unique(values: string[]): string[] {
  const seen = new Map<string, Map<string, number>>();
  values.map(v => v.replace(/\s+/g, ' ').trim()).filter(Boolean).forEach(v => {
    const key = v.toLowerCase();
    const spellings = seen.get(key) || new Map<string, number>();
    spellings.set(v, (spellings.get(v) || 0) + 1);
    seen.set(key, spellings);
  });
  const capital = (s: string) => (s[0] !== s[0].toLowerCase() ? 1 : 0);
  return Array.from(seen.values())
    .map(spellings => Array.from(spellings.entries())
      .sort(([a, n], [b, m]) => m - n || capital(b) - capital(a) || a.localeCompare(b))[0][0])
    .sort((a, b) => a.localeCompare(b));
}
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Names to suggest for each detail, narrowed by what is typed so far: the blocks of the typed
 *  district, the schools of the typed block. */
export function suggestionsFor(places: Places | null, stateId: string, typed: BatchDetails) {
  const all = (places?.places || []).filter(p => !stateId || !p.state_id || p.state_id === stateId);
  const inDistrict = all.filter(p => !typed.district || same(p.district, typed.district));
  const inBlock = inDistrict.filter(p => !typed.block || same(p.block, typed.block));
  return {
    districts: unique(all.map(p => p.district)),
    blocks: unique(inDistrict.map(p => p.block)),
    schools: unique(inBlock.map(p => p.school)),
    grades: places?.grades || [],
    divisions: places?.divisions || [],
  };
}

/** A district's or block's name for comparing, as the server compares them: capitals and extra spaces do not
 *  count, and a block's other spelling is its programme name ("Devla" is "Deola"). */
export function placeKey(text: string, names: Record<string, string> = {}): string {
  const k = text.replace(/\s+/g, ' ').trim().toLowerCase();
  return (names[k] ?? k).replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Is the batch at the district and block typed so far? A blank on either side does not count against it
 *  (an older batch has no place yet), the same rule the server uses to add sheets to a batch. */
export function atPlace(b: Pick<Batch, 'district' | 'block'>, typed: Pick<BatchDetails, 'district' | 'block'>,
  names: Record<string, string> = {}): boolean {
  return (['district', 'block'] as const).every(field => {
    const have = placeKey(b[field] || '', names);
    const want = placeKey(typed[field], names);
    return !have || !want || have === want;
  });
}

/** A batch's details, with each blank one taken from what was typed before it was chosen (an older batch has
 *  no district or block yet: the ones typed above it stay). */
export const fillBlanks = (own: BatchDetails, typed: BatchDetails): BatchDetails => ({
  ...own,
  district: own.district || typed.district, block: own.block || typed.block, cluster: own.cluster || typed.cluster,
  grade: own.grade || typed.grade, assessed_on: own.assessed_on || typed.assessed_on,
  division: own.division || typed.division,
});

/** Sheets that count: the ones not left out. */
export const keptSheets = (sheets: Sheet[]) => sheets.filter(s => !s.left_out);

/** What stands between a batch and Submit: the steps its page lists for the teacher. */
export interface BatchSteps {
  /** Sheets that count (not left out). */
  kept: number;
  /** Read, but still to be looked at. */
  check: number;
  /** Could not be read. */
  unread: number;
  /** Of 'state', 'district', 'block' and 'school': the ones nobody has filled in. */
  missing: string[];
  /** Papers with no activity score yet; always 0 when the answer key takes none. */
  noActivity: number;
  /** Papers whose activity score is below the pass mark: only students who reach it write the test,
   *  so each is a mark to check. A warning, never a reason to hold back Submit. 0 with no pass mark. */
  belowPass: number;
  /** The students who came: 'missing' (not typed), 'fewer' (fewer than the papers) or '' (fine).
   *  Asked for every session since the call on 1 December. */
  reached: '' | 'missing' | 'fewer';
  /** Papers with no gender (Male or Female). Optional since the call on 1 December: never holds back
   *  Submit. */
  noGender: number;
  /** Papers with no roll number, when the answer key uses roll numbers (0 when it does not). */
  noRoll: number;
  /** Papers that look like the same student as another paper (same name and grade), not settled yet. */
  twins: number;
  /** Papers with no school of their own, when the session has students from many schools (with one
   *  school, every paper follows it; with none, "missing" already asks for it). */
  noSchool: number;
  /** Papers with no grade: neither the student's own nor the session's. */
  noGrade: number;
  /** Papers that lack a school, a grade or a roll number (what Submit waits for). */
  lacking: number;
  /** The girls who completed the assessment: 'missing' (not typed), 'more' (more than the papers) or ''
   *  (fine, or counted from the papers: see girlsCounted). */
  girls: '' | 'missing' | 'more';
  /** The girls among the papers when every paper has a gender (Male or Female); null when one has none,
   *  and then the teacher types the number. */
  girlsCounted: number | null;
}

/** Is this paper's gender Male or Female? The master sheet has one on every row. */
export const hasGender = (s: Sheet) => ['male', 'female'].includes(gender(s).toLowerCase());

/** What one paper still lacks before Submit: a school (only asked of a session with students from many
 *  schools: with one, the paper follows it), a grade (the student's own, else the session's or the answer
 *  key's) and, when the answer key uses roll numbers (rollUsed), a roll number. A gender is optional since
 *  the call on 1 December, so it is never lacking. */
export function lacksOf(batch: Pick<Batch, 'school' | 'schools' | 'grade'>, s: Sheet, rollUsed = false) {
  const schools = batch.schools ?? (batch.school ? [batch.school] : []);
  return {
    gender: false,
    school: schools.length > 1 && !(s.school || '').trim(),
    grade: !(s.grade || batch.grade || '').trim(),
    roll: rollUsed && s.status === 'ok' && !(s.fields?.['Roll Number'] || '').trim(),
  };
}

/** handsOnMax: the most an activity score can be on this answer key, or null when it takes none.
 *  With one, every paper needs its activity score (the team's answers 1 and 10), the same rules as the
 *  server's. handsOnPass: the pass mark of the hands-on challenge (3 of 5), or null for none. rollUsed:
 *  the answer key uses roll numbers, so every paper needs one. The students who came and the girls among
 *  them are asked of every session. */
export function batchSteps(batch: Batch, sheets: Sheet[], handsOnMax: number | null = null,
  handsOnPass: number | null = null, rollUsed = false): BatchSteps {
  const kept = keptSheets(sheets);
  const asked = handsOnMax != null;
  const reached = batch.students_reached;
  const schools = batch.schools ?? (batch.school ? [batch.school] : []);
  const girls = batch.girls_reached;
  const lacks = kept.map(s => lacksOf(batch, s, rollUsed));
  const girlsCounted = kept.length > 0 && kept.every(hasGender)
    ? kept.filter(s => gender(s).toLowerCase() === 'female').length : null;
  return {
    kept: kept.length,
    check: kept.filter(s => s.status === 'ok' && s.needs_review).length,
    unread: kept.filter(s => s.status === 'error').length,
    missing: [!batch.state_id && 'state', !batch.district && 'district', !batch.block && 'block',
      !schools.length && 'school'].filter(Boolean) as string[],
    noActivity: asked ? kept.filter(s => s.hands_on_score == null).length : 0,
    belowPass: asked && handsOnPass != null ? kept.filter(s => s.hands_on_score != null && s.hands_on_score < handsOnPass).length : 0,
    reached: reached == null ? 'missing' : reached < kept.length ? 'fewer' : '',
    noGender: kept.filter(s => !hasGender(s)).length,
    noRoll: lacks.filter(l => l.roll).length,
    twins: kept.filter(s => s.status === 'ok' && (s.duplicate_of || []).length > 0).length,
    noSchool: lacks.filter(l => l.school).length,
    noGrade: lacks.filter(l => l.grade).length,
    lacking: lacks.filter(l => l.school || l.grade || l.roll).length,
    girls: girlsCounted != null ? '' : girls == null ? 'missing' : girls > kept.length ? 'more' : '',
    girlsCounted,
  };
}

/** "2 papers have no gender" / "1 paper has no school" / "3 papers have no grade". */
export const noDetailText = (n: number, what: 'gender' | 'school' | 'grade' | 'roll number') =>
  `${n === 1 ? '1 paper has' : `${n} papers have`} no ${what}`;

/** What to do about it: "pick the school", "type the grade or type the roll number". */
export function fillText({ noSchool, noGrade, noRoll }: Pick<BatchSteps, 'noSchool' | 'noGrade' | 'noRoll'>): string {
  const parts = [noSchool && 'pick the school', noGrade && 'type the grade', noRoll && 'type the roll number']
    .filter(Boolean) as string[];
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`;
}

/** What the papers still lack, as one sentence: "2 papers have no school and 1 paper has no grade"; ''
 *  when every paper has what Submit waits for. */
export function lackText({ noSchool, noGrade, noRoll }: Pick<BatchSteps, 'noSchool' | 'noGrade' | 'noRoll'>): string {
  const parts = [noSchool && noDetailText(noSchool, 'school'), noGrade && noDetailText(noGrade, 'grade'),
    noRoll && noDetailText(noRoll, 'roll number')].filter(Boolean) as string[];
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** "1 paper looks like the same student as another paper (same name and grade)". */
export const twinsText = (n: number) =>
  `${n === 1 ? '1 paper looks' : `${n} papers look`} like the same student as another paper (same name and grade)`;

/** "1 paper has no activity score" / "3 papers have no activity score". */
export const noActivityText = (n: number) => (n === 1 ? '1 paper has no activity score' : `${n} papers have no activity score`);

/** "1 paper has an activity score below the pass mark" / "2 papers have ...". */
export const belowPassText = (n: number) =>
  `${n === 1 ? '1 paper has' : `${n} papers have`} an activity score below the pass mark`;

/** Is a block of the programme marked Completed? The names are compared without case or spaces. */
export function blockCompleted(places: Places | null, district: string, block: string): boolean {
  if (!district.trim() || !block.trim()) return false;
  return (places?.places || []).some(p => same(p.district, district) && same(p.block, block)
    && (p.status || '').trim().toLowerCase() === 'completed');
}

/** "1 sheet still needs a check and 2 sheets could not be read"; '' when every sheet is settled. */
export function flaggedText({ check, unread }: Pick<BatchSteps, 'check' | 'unread'>): string {
  const parts: string[] = [];
  if (check) parts.push(check === 1 ? '1 sheet still needs a check' : `${check} sheets still need a check`);
  if (unread) parts.push(unread === 1 ? '1 sheet could not be read' : `${unread} sheets could not be read`);
  return parts.join(' and ');
}

/** "the district", "the district and the block", "the state, the district and the block". */
export function missingText(missing: string[]): string {
  const named = missing.map(m => `the ${m}`);
  return named.length <= 1 ? named.join('') : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
}

/** Why a batch cannot be submitted yet, as a sentence; '' when it can. In the order the server checks. */
export function submitBlocker(batch: Batch, sheets: Sheet[], handsOnMax: number | null = null, rollUsed = false): string {
  const steps = batchSteps(batch, sheets, handsOnMax, null, rollUsed);
  if (steps.kept === 0) return 'There are no sheets in this batch yet.';
  if (steps.check || steps.unread) return `${flaggedText(steps)}. Correct them, type them in or leave them out first.`;
  if (steps.noRoll) return `${noDetailText(steps.noRoll, 'roll number')} yet. Type it on each sheet first.`;
  if (steps.twins) return `${twinsText(steps.twins)}. Leave out the extra paper, or say they are different students.`;
  if (steps.noActivity) return `${noActivityText(steps.noActivity)} yet. Type ${steps.noActivity === 1 ? 'it' : 'them'} first.`;
  if (steps.missing.length) return `Add ${steps.missing.map(m => `the ${m}`).join(' and ')} of this batch first.`;
  if (steps.noSchool) return `${noDetailText(steps.noSchool, 'school')} yet. Pick the school of each student first.`;
  if (steps.noGrade) return `${noDetailText(steps.noGrade, 'grade')} yet. Type the grade of the session, or of each student.`;
  if (steps.reached === 'missing') return 'Type the total students at the session first.';
  if (steps.reached === 'fewer') {
    return `The total students at the session (${batch.students_reached}) cannot be fewer than the papers (${steps.kept}).`;
  }
  if (steps.girls === 'missing') return 'Type how many girls completed the assessment first, or mark the gender on each sheet.';
  if (steps.girls === 'more') {
    return `The girls who completed the assessment (${batch.girls_reached}) cannot be more than the papers (${steps.kept}).`;
  }
  return '';
}
