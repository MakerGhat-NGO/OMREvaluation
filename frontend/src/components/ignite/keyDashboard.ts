// IGNITE: what a teacher or an admin says about an answer key for the dashboard. It is part of the key's own
// editor, under the marks, and saved with the key in one Save: the hands-on highest mark and pass
// mark, whether the sheets have a roll number, and which skill each question tests. A skill is a name
// and its question numbers ("3, 8-10, 12"), which is how the team's own answer key sheet lists them.
import { Test } from '../../lib/api';
import { fmtScore, plural } from '../../lib/format';

export interface SkillRow { name: string; questions: string; }

/** The dashboard settings of a key while they are being edited; the numbers are as typed. */
export interface KeyDashboard {
  rows: SkillRow[];
  /** The hands-on highest mark: the most one student can score. Empty means students get no hands-on mark. */
  handsOnMax: string;
  /** The hands-on pass mark: the least score that lets a student write the test. May be empty; needs a highest mark. */
  handsOnPass: string;
  /** The sheets of this test have no roll number. */
  rollOptional: boolean;
  /** The grade a new session with this key takes (the call on 1 December); '' for none. */
  grade: string;
}

/** [1, 2, 3, 5, 8, 9] as "1-3, 5, 8-9": the way the team's answer key sheet lists a skill's questions. */
export function rangesText(numbers: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < numbers.length; i++) {
    let end = i;
    while (end + 1 < numbers.length && numbers[end + 1] === numbers[end] + 1) end++;
    parts.push(end > i ? `${numbers[i]}-${numbers[end]}` : String(numbers[i]));
    i = end;
  }
  return parts.join(', ');
}

/** The skills of a key as rows, in the order of their first question; one empty row when it has none. */
export function rowsOf(test: Test | null): SkillRow[] {
  const bySkill = new Map<string, number[]>();
  if (test) {
    for (let n = 1; n <= test.question_count; n++) {
      const skill = test.skill_map?.[`q${n}`];
      if (skill) bySkill.set(skill, (bySkill.get(skill) || []).concat(n));
    }
  }
  const rows = Array.from(bySkill.entries()).map(([name, numbers]) => ({ name, questions: rangesText(numbers) }));
  return rows.length ? rows : [{ name: '', questions: '' }];
}

/** The settings a stored key has, or empty ones for a new key. */
export function dashboardFrom(test: Test | null): KeyDashboard {
  return {
    rows: rowsOf(test),
    handsOnMax: test?.hands_on_max != null ? String(test.hands_on_max) : '',
    handsOnPass: test?.hands_on_pass != null ? String(test.hands_on_pass) : '',
    rollOptional: !!test?.roll_optional,
    grade: test?.grade || '',
  };
}

/** True when both would save the same settings. An empty skill row does not count. */
export function sameDashboard(a: KeyDashboard, b: KeyDashboard): boolean {
  const used = (d: KeyDashboard) => JSON.stringify([
    d.rows.map(r => [r.name.replace(/\s+/g, ' ').trim(), r.questions.replace(/\s+/g, ' ').trim()]).filter(r => r[0] || r[1]),
    d.handsOnMax.trim(), d.handsOnPass.trim(), d.rollOptional, (d.grade || '').trim(),
  ]);
  return used(a) === used(b);
}

/** "3, 8-10, 12" as [3, 8, 9, 10, 12]; null when something in it is not a question number. */
export function parseQuestions(text: string, questionCount: number): number[] | null {
  const numbers: number[] = [];
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!range) return null;
    const from = Number(range[1]);
    const to = range[2] ? Number(range[2]) : from;
    if (from < 1 || to > questionCount || from > to) return null;
    for (let n = from; n <= to; n++) numbers.push(n);
  }
  return numbers;
}

/** The rows as the map the server keeps, or a sentence saying what is wrong with them. */
export function skillMapOf(rows: SkillRow[], questionCount: number): { map: Record<string, string> } | { problem: string } {
  const map: Record<string, string> = {};
  const names = new Set<string>();
  for (const row of rows) {
    const name = row.name.replace(/\s+/g, ' ').trim();
    if (!name && !row.questions.trim()) continue;
    if (!name) return { problem: 'Give every skill a name.' };
    if (names.has(name.toLowerCase())) return { problem: `"${name}" is there twice. Put its questions in one row.` };
    names.add(name.toLowerCase());
    const numbers = parseQuestions(row.questions, questionCount);
    if (!numbers) return { problem: `The questions of "${name}" must be numbers from 1 to ${questionCount}, like 3, 8-10, 12.` };
    if (numbers.length === 0) return { problem: `"${name}" has no questions yet.` };
    for (const n of numbers) {
      if (map[`q${n}`] && map[`q${n}`] !== name) return { problem: `Question ${n} is in two skills: "${map[`q${n}`]}" and "${name}".` };
      map[`q${n}`] = name;
    }
  }
  return { map };
}

/** Which questions have a skill, for the line that says whether the key is complete. */
export interface SkillCheck {
  skills: number;
  covered: number;
  /** Question numbers with no skill. */
  without: number[];
}

/** null while the rows themselves have a problem (that problem is shown instead). */
export function skillCheck(rows: SkillRow[], questionCount: number): SkillCheck | null {
  const result = skillMapOf(rows, questionCount);
  if ('problem' in result) return null;
  const without: number[] = [];
  for (let n = 1; n <= questionCount; n++) if (!result.map[`q${n}`]) without.push(n);
  return { skills: new Set(Object.values(result.map)).size, covered: questionCount - without.length, without };
}

/** Where the settings are wrong: the skills, or the hands-on marks. */
export type DashboardPart = 'skills' | 'handsOn';

/** The first thing that stops the settings from being saved, or null. */
export function dashboardProblem(d: KeyDashboard, questionCount: number): { part: DashboardPart; text: string } | null {
  const skills = skillMapOf(d.rows, questionCount);
  if ('problem' in skills) return { part: 'skills', text: skills.problem };
  const typedMax = d.handsOnMax.trim() !== '';
  const typedPass = d.handsOnPass.trim() !== '';
  if (!typedMax && typedPass) {
    return { part: 'handsOn', text: 'Type the hands-on highest mark first, or empty the pass mark.' };
  }
  if (!typedMax) return null;
  const most = Number(d.handsOnMax);
  if (Number.isNaN(most) || most <= 0 || most > 1000) {
    return { part: 'handsOn', text: 'The hands-on highest mark must be a number from 1 to 1000, or empty if there is no hands-on mark.' };
  }
  const least = Number(d.handsOnPass);
  if (typedPass && (Number.isNaN(least) || least <= 0 || least > most)) {
    return { part: 'handsOn', text: `The hands-on pass mark must be more than 0 and at most ${fmtScore(most)}, or empty.` };
  }
  return null;
}

/** What goes to the server with the key (see PUT /api/tests/:id). Only after dashboardProblem found nothing. */
export function dashboardPayload(d: KeyDashboard, questionCount: number) {
  const skills = skillMapOf(d.rows, questionCount);
  const hasMax = d.handsOnMax.trim() !== '';
  return {
    skill_map: 'map' in skills ? skills.map : {},
    hands_on_max: hasMax ? Number(d.handsOnMax) : null,
    hands_on_pass: hasMax && d.handsOnPass.trim() !== '' ? Number(d.handsOnPass) : null,
    roll_optional: d.rollOptional,
    grade: (d.grade || '').trim(),
  };
}

/** What a stored key has for the dashboard, in one line for its card:
 *  "Hands-on highest mark 5, pass mark 3 · 6 skills, every question has one · no roll number". */
export function dashboardSummary(test: Test): string {
  const parts: string[] = [];
  if (test.hands_on_max == null) parts.push('No hands-on mark');
  else {
    parts.push(`Hands-on highest mark ${fmtScore(test.hands_on_max)}, `
      + (test.hands_on_pass != null ? `pass mark ${fmtScore(test.hands_on_pass)}` : 'no pass mark'));
  }
  const skills = new Set(Object.values(test.skill_map || {}));
  let covered = 0;
  for (let n = 1; n <= test.question_count; n++) if (test.skill_map?.[`q${n}`]) covered++;
  const without = test.question_count - covered;
  if (covered === 0) parts.push('no skills set');
  else if (without === 0) parts.push(`${plural(skills.size, 'skill')}, every question has one`);
  else parts.push(`${plural(skills.size, 'skill')}, ${plural(without, 'question')} without one`);
  if (test.grade) parts.push(`grade ${test.grade}`);
  if (test.roll_optional) parts.push('no roll number');
  return parts.join(' · ');
}
