// Question numbers as an exam paper prints them.
//
// Q1, Q2, Q3 ... count the MAIN questions. The sub-questions of one question
// share its number and are lettered: 1 (a), 1 (b), 1 (c). A sub-question is
// never numbered as a question of its own.
//
// In the database every sub-question is its own row of exam_questions (that is
// what is answered and marked), so the numbers are worked out here, from the
// order of the rows and their parent_id.

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

// rows: the questions of an exam or of an attempt, in the order shown, each
// with parent_id (null for a question on its own). Adds to every row:
//   q_no     1, 2, 3 ...            the main question
//   q_part   'a', 'b' ... or null    the letter of the part
//   q_label  '2' or '2 (b)'          what is shown after "Q" / "Question"
//   q_short  '2' or '2b'             for small buttons
// Returns the number of main questions.
export function numberQuestions(rows) {
  let no = 0, last = null, part = 0;
  for (const q of rows) {
    if (q.parent_id && q.parent_id === last) part += 1;
    else { no += 1; part = 0; }
    last = q.parent_id || null;
    // a part whose text already starts "(c) ..." keeps that letter
    const own = q.parent_id ? /^\(([a-z])\)\s/i.exec(q.prompt || '')?.[1]?.toLowerCase() : null;
    const letter = q.parent_id ? own || LETTERS[part] || String(part + 1) : null;
    q.q_no = no;
    q.q_part = letter;
    q.q_label = letter ? `${no} (${letter})` : String(no);
    q.q_short = letter ? `${no}${letter}` : String(no);
  }
  return no;
}
