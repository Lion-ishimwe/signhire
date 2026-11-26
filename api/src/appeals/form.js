// The appeal form. Every company starts with the built-in default; admins can
// adapt labels, options and add or remove fields. Two fields are fixed because
// the review screen and the AI hint depend on them: which questions are
// disputed ("questions") and the candidate's argument ("argument").
export const DEFAULT_FIELDS = [
  { key: 'questions', type: 'questions', label: 'Which question(s) do you dispute?', help: 'Pick every question whose mark you want reviewed.', required: true, fixed: true },
  { key: 'reason', type: 'choice', label: 'What are you disputing?', options: ['The mark given', 'The feedback I received', 'A technical problem during the exam', 'Something else'], required: true },
  { key: 'argument', type: 'longtext', label: 'Explain why you believe the mark should change', help: 'Be specific: refer to your answer and to what the question asked.', required: true, fixed: true },
  { key: 'expected', type: 'text', label: 'What outcome do you expect?', required: false },
];

export const FIELD_TYPES = ['text', 'longtext', 'choice', 'questions'];
const MAX_FIELDS = 12;

// Validate an edited form: fixed fields must stay, keys unique and safe
export function cleanFields(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const f of list.slice(0, MAX_FIELDS)) {
    if (!f || typeof f !== 'object') continue;
    const key = String(f.key || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40) || `field_${out.length + 1}`;
    if (seen.has(key)) continue;
    const type = FIELD_TYPES.includes(f.type) ? f.type : 'text';
    const field = {
      key, type,
      label: String(f.label || '').trim().slice(0, 200) || key,
      help: String(f.help || '').trim().slice(0, 300) || undefined,
      required: !!f.required,
    };
    if (type === 'choice') {
      field.options = (Array.isArray(f.options) ? f.options : []).map((o) => String(o).trim().slice(0, 120)).filter(Boolean).slice(0, 12);
      if (field.options.length < 2) continue;
    }
    if (key === 'questions' || key === 'argument') { field.fixed = true; field.required = true; field.type = key === 'questions' ? 'questions' : 'longtext'; }
    seen.add(key);
    out.push(field);
  }
  // the two fixed fields are always present
  for (const d of DEFAULT_FIELDS.filter((x) => x.fixed)) if (!seen.has(d.key)) out.unshift({ ...d });
  return out;
}

// Check a submission against the form; returns { answers, questionIds } or throws { status, message }
export function validateSubmission(fields, body, allowedQuestionIds) {
  const answers = {};
  let questionIds = [];
  for (const f of fields) {
    const v = body?.answers?.[f.key];
    if (f.type === 'questions') {
      const ids = (Array.isArray(body?.question_ids) ? body.question_ids : Array.isArray(v) ? v : []).map(Number).filter((id) => allowedQuestionIds.has(id));
      questionIds = [...new Set(ids)];
      if (f.required && !questionIds.length) throw Object.assign(new Error('Pick at least one question to dispute'), { status: 400 });
      answers[f.key] = questionIds;
      continue;
    }
    const text = String(v ?? '').trim().slice(0, f.type === 'longtext' ? 8000 : 500);
    if (f.type === 'choice' && text && !f.options.includes(text)) throw Object.assign(new Error(`"${f.label}": choose one of the options`), { status: 400 });
    if (f.required && !text) throw Object.assign(new Error(`"${f.label}" is required`), { status: 400 });
    answers[f.key] = text;
  }
  return { answers, questionIds };
}
