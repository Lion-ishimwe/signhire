// Question numbers come from the API (q_no, q_label, q_short): Q1, Q2 ... count
// the main questions, and the sub-questions of one question are 1 (a), 1 (b) ...
// See api/src/questionNumbers.js.

// How many main questions a list holds (sub-questions are not counted one by one)
export const mainCount = (questions) =>
  (questions || []).reduce((m, q) => Math.max(m, q.q_no || 0), 0) || (questions || []).length

// The question text for a list where its number stands in front of it: "Q2 (a)" already
// says the letter, so a text that starts "(a) ..." is shown without it.
export const qText = (q) => (q?.q_part
  ? String(q.prompt || '').replace(/^\(([a-z])\)\s+/i, (m, l) => (l.toLowerCase() === q.q_part ? '' : m))
  : q?.prompt)
