// Bulk question upload: the Excel template, and how a filled-in file becomes
// questions.
//
// The template mirrors the "New question" form. One row is one line of it:
//
//   Question       | Multiple choice | What is 2 + 2?           | 5 |
//   Option         |                 | 3                        |   |
//   Option         |                 | 4                        |   | Yes
//   Question       | Essay           | Answer every part.       |   |
//   Sub-question   |                 | Define revenue.          | 4 |
//   Sub-question   |                 | Explain profit.          | 6 |
//
// A "Question" row opens a question, the "Option" rows under it are its
// choices, and "Sub-question" rows are the parts (a, b, c ...) of an Essay or
// a Case study. A sub-question of a case study has its own type and its own
// Option rows.
//
// The older one-row-per-question CSV (type, part, prompt, marks, optionA ...)
// is still read, so files people already filled in keep working.

import ExcelJS from 'exceljs';

const TYPE_NAMES = {
  mcq: 'Multiple choice', multi: 'Multiple response', truefalse: 'True / False',
  fib: 'Fill in the blank', essay: 'Essay', section: 'Case study',
};
const TYPE_WORDS = {
  mcq: 'mcq', multiplechoice: 'mcq', singlechoice: 'mcq', choice: 'mcq',
  multi: 'multi', multipleresponse: 'multi', multipleresponses: 'multi', multipleanswer: 'multi', multipleanswers: 'multi',
  truefalse: 'truefalse', trueorfalse: 'truefalse', tf: 'truefalse',
  fib: 'fib', fillintheblank: 'fib', fillintheblanks: 'fib', fillinblank: 'fib', fillblank: 'fib',
  essay: 'essay', written: 'essay', writtenanswer: 'essay',
  section: 'section', casestudy: 'section', case: 'section',
};
const ROW_KINDS = ['Question', 'Sub-question', 'Option'];
const HEADERS = ['Row', 'Question type', 'Text (the question, the sub-question or the option)', 'Marks', 'Correct answer'];
const LETTERS = 'ABCDEFGHIJ';
const MAX_SUBS = 20;

const clean = (v) => String(v ?? '').trim();
const norm = (v) => clean(v).toLowerCase().replace(/[^a-z]/g, '');
const isYes = (v) => /^(yes|y|true|x|correct|right|oui|vrai|1|✓|✔)$/i.test(clean(v));
const typeOf = (v) => TYPE_WORDS[norm(v)] || null;
const partLetter = (i) => 'abcdefghijklmnopqrstuvwxyz'[i] || String(i + 1);
// "(a) " in front of a part, unless the author already numbered it
const lettered = (prompt, letter) => (/^\(?[a-z0-9]{1,2}[).:]\s/i.test(prompt) ? prompt : `(${letter}) ${prompt}`);
const marksOf = (v) => { const n = Number(clean(v).replace(',', '.')); return n > 0 ? n : 5; };

// ------------------------------------------------------------------
// Reading the file: rows as [{ n, cells }] where n is the row number the
// author sees in the spreadsheet
// ------------------------------------------------------------------
export function parseCsv(text, delimiter = ',') {
  const rows = [];
  let row = [], cell = '', inQ = false, n = 1;
  const end = () => {
    row.push(cell); cell = '';
    if (row.some((c) => c.trim() !== '')) rows.push({ n, cells: row });
    row = []; n += 1;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; end(); }
    else cell += ch;
  }
  end();
  return rows;
}

function rowsFromCsv(buf) {
  const body = buf.toString('utf8').replace(/^﻿/, '');
  // Depending on the computer's language a spreadsheet separates cells with ; or tabs
  const header = body.split(/\r?\n/).find((l) => l.trim() && !/^"?\s*#/.test(l)) || '';
  const count = (ch) => header.split(ch).length - 1;
  return parseCsv(body, count(';') > count(',') ? ';' : count('\t') > count(',') ? '\t' : ',');
}

function cellText(cell) {
  const v = cell.value;
  if (v == null) return '';
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return v.result == null || typeof v.result === 'object' ? '' : String(v.result);
    if (v.text != null) return String(v.text);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return '';
  }
  return String(v);
}

async function rowsFromXlsx(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  // the sheet people type in; a file made by hand may only have one sheet
  const ws = wb.worksheets.find((w) => norm(w.name) === 'questions') || wb.worksheets[0];
  if (!ws) return [];
  const rows = [];
  const width = Math.min(ws.columnCount || 0, 16);
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const cells = [];
    for (let c = 1; c <= width; c++) cells.push(cellText(row.getCell(c)));
    if (cells.some((x) => x.trim() !== '')) rows.push({ n, cells });
  });
  return rows;
}

// A file as uploaded -> { questions: [{ row, body }], problems: [{ row, code, detail }], invalid? }
// `body` is what POST /bank/questions takes; `code` is a translation key of the web app.
export async function questionsFromFile(buf) {
  if (!buf?.length) return { questions: [], problems: [], invalid: true };
  let rows;
  try {
    if (buf[0] === 0x50 && buf[1] === 0x4b) rows = await rowsFromXlsx(buf); // .xlsx is a zip: "PK"
    else if (buf[0] === 0xd0 && buf[1] === 0xcf) return { questions: [], problems: [], invalid: true }; // old .xls
    else rows = rowsFromCsv(buf);
  } catch {
    return { questions: [], problems: [], invalid: true };
  }
  return questionsFromRows(rows);
}

export function questionsFromRows(allRows) {
  const rows = allRows.filter((r) => !clean(r.cells[0]).startsWith('#'));
  const head = rows[0];
  if (!head) return { questions: [], problems: [], invalid: true };
  const names = head.cells.map(norm);
  if (names.slice(0, 6).some((h) => h.startsWith('row')) && names.slice(0, 6).some((h) => h.startsWith('text'))) return fromBlocks(rows.slice(1), names);
  if (names.includes('type') && names.includes('prompt')) return fromFlat(rows.slice(1), names);
  return { questions: [], problems: [], invalid: true };
}

// A choice question as the bank wants it, or the reason it is refused
function finishChoice(q) {
  if (q.type === 'essay') return { ...q, options: [] };
  let options = q.options.filter((o) => o.label);
  if (q.type === 'truefalse') {
    const yn = (s) => (/^(true|vrai|t)$/i.test(s) ? 'True' : /^(false|faux|f)$/i.test(s) ? 'False' : s);
    options = options.map((o) => ({ ...o, label: yn(o.label) }));
    if (!options.length && q.answer) {
      const a = yn(q.answer);
      if (a === 'True' || a === 'False') options = [{ label: 'True', is_correct: a === 'True' }, { label: 'False', is_correct: a === 'False' }];
    }
  }
  if (q.type === 'fib') {
    options = options.map((o) => ({ ...o, is_correct: true }));
    if (!options.length) return { problem: 'qi_answer_missing' };
    return { ...q, options };
  }
  const right = options.filter((o) => o.is_correct).length;
  if (options.length < 2) return { problem: 'qi_options_few' };
  if (q.type === 'multi' ? right < 1 : right !== 1) return { problem: q.type === 'multi' ? 'qi_correct_some' : 'qi_correct_one' };
  return { ...q, options };
}

const plain = ({ type, prompt, marks, options }) => ({ type, prompt, marks, options });

// ---- the template layout: Question / Sub-question / Option rows ----
function fromBlocks(rows, names) {
  const find = (test) => names.findIndex((h, i) => i < 6 && test(h));
  const iKind = find((h) => h.startsWith('row'));
  const iType = find((h) => h.includes('type'));
  const iText = find((h) => h.startsWith('text'));
  const iMarks = find((h) => h.startsWith('mark'));
  const iRight = find((h) => h.startsWith('correct'));

  const questions = [], problems = [];
  let cur = null, sub = null;

  const close = () => {
    const q = cur; cur = null; sub = null;
    if (!q || q.bad) return;
    if (q.subs.length || q.type === 'section') {
      if (!q.subs.length) return problems.push({ row: q.row, code: 'qi_section_empty' });
      if (q.subs.length > MAX_SUBS) return problems.push({ row: q.row, code: 'qi_subs_many' });
      const subs = [];
      for (const [i, s] of q.subs.entries()) {
        const done = finishChoice(s);
        if (done.problem) return problems.push({ row: s.row, code: done.problem });
        subs.push({ ...plain(done), prompt: lettered(done.prompt, partLetter(i)) });
      }
      // an essay whose parts are all written answers stays an essay; mixed parts make a case study
      const type = q.type === 'essay' && subs.every((s) => s.type === 'essay') ? 'essay' : 'section';
      return questions.push({ row: q.row, body: { type, prompt: q.prompt, subs } });
    }
    const done = finishChoice(q);
    if (done.problem) return problems.push({ row: q.row, code: done.problem });
    questions.push({ row: q.row, body: plain(done) });
  };

  for (const { n, cells } of rows) {
    const get = (i) => (i >= 0 ? clean(cells[i]) : '');
    const text = get(iText), typeCell = get(iType), k = norm(get(iKind));
    if (!k && !text && !typeCell) continue; // only notes beside the table
    // column A left empty: a row with a type starts a question, a row with only text is an option
    const kind = k.startsWith('sub') || k.startsWith('part') ? 'sub'
      : k.startsWith('question') || k === 'q' ? 'question'
      : k.startsWith('option') || k.startsWith('choice') || k.startsWith('answer') || k.startsWith('accepted') ? 'option'
      : k ? null : typeCell ? 'question' : 'option';
    if (!kind) { problems.push({ row: n, code: 'qi_row_unknown', detail: get(iKind) }); if (cur) cur.bad = true; continue; }

    if (kind === 'question') {
      close();
      const type = typeOf(typeCell);
      cur = { row: n, type, prompt: text, marks: marksOf(get(iMarks)), answer: get(iRight), options: [], subs: [], bad: false };
      if (!type) { problems.push({ row: n, code: typeCell ? 'qi_type_unknown' : 'qi_type_missing', detail: typeCell }); cur.bad = true; }
      else if (!text) { problems.push({ row: n, code: 'qi_prompt_missing' }); cur.bad = true; }
      continue;
    }
    if (kind === 'sub') {
      if (!cur) { problems.push({ row: n, code: 'qi_part_orphan' }); continue; }
      if (cur.bad) continue;
      if (cur.type !== 'essay' && cur.type !== 'section') { problems.push({ row: n, code: 'qi_sub_not_allowed' }); cur.bad = true; continue; }
      // under an essay a part is a written answer unless it says otherwise
      const type = typeCell ? typeOf(typeCell) : cur.type === 'essay' ? 'essay' : null;
      if (!type || type === 'section') { problems.push({ row: n, code: typeCell ? 'qi_type_unknown' : 'qi_type_missing', detail: typeCell }); cur.bad = true; continue; }
      if (!text) { problems.push({ row: n, code: 'qi_prompt_missing' }); cur.bad = true; continue; }
      sub = { row: n, type, prompt: text, marks: marksOf(get(iMarks)), answer: get(iRight), options: [] };
      cur.subs.push(sub);
      continue;
    }
    // an option belongs to the sub-question above it, or to the question when it has none
    const owner = sub || cur;
    if (!owner) { problems.push({ row: n, code: 'qi_option_orphan' }); continue; }
    if (cur.bad || !text) continue;
    owner.options.push({ label: text, is_correct: isYes(get(iRight)) });
  }
  close();
  problems.sort((a, b) => a.row - b.row);
  return { questions, problems };
}

// ---- the older layout: one row per question, options in columns ----
function fromFlat(rows, names) {
  const col = (name) => names.indexOf(name);
  const optionCols = names.map((h, i) => (/^option[a-j]$/.test(h) ? i : -1)).filter((i) => i >= 0);
  const iType = col('type'), iPart = col('part'), iPrompt = col('prompt'), iMarks = col('marks'), iCorrect = col('correct');
  const questions = [], problems = [];
  let open = null;
  const close = () => {
    if (!open) return;
    if (!open.body.subs.length) problems.push({ row: open.row, code: 'qi_section_empty' });
    else if (!open.bad) questions.push({ row: open.row, body: open.body });
    open = null;
  };
  for (const { n, cells } of rows) {
    const get = (i) => (i >= 0 ? clean(cells[i]) : '');
    const type = typeOf(get(iType));
    const part = get(iPart).replace(/^[([]+|[)\].:]+$/g, '').toLowerCase();
    const prompt = get(iPrompt);
    if (type === 'section') {
      close();
      if (!prompt) { problems.push({ row: n, code: 'qi_prompt_missing' }); continue; }
      open = { row: n, body: { type: 'section', prompt, subs: [] }, bad: false };
      continue;
    }
    if (!type) { problems.push({ row: n, code: 'qi_type_unknown', detail: get(iType) }); if (part && open) open.bad = true; continue; }
    const letters = get(iCorrect).toUpperCase().split(/[;|,\s]+/).filter(Boolean);
    let options = optionCols.map((ci, idx) => ({ label: clean(cells[ci]), is_correct: letters.includes(LETTERS[idx]) })).filter((o) => o.label);
    if (type === 'fib') options = options.map((o) => ({ ...o, is_correct: true }));
    if (type === 'essay') options = [];
    const q = { type, prompt, marks: marksOf(get(iMarks)), options };
    if (part) {
      if (!open) { problems.push({ row: n, code: 'qi_part_orphan', detail: part }); continue; }
      if (!prompt) { problems.push({ row: n, code: 'qi_prompt_missing' }); open.bad = true; continue; }
      open.body.subs.push({ ...q, prompt: lettered(prompt, part) });
    } else {
      close();
      if (!prompt) { problems.push({ row: n, code: 'qi_prompt_missing' }); continue; }
      questions.push({ row: n, body: q });
    }
  }
  close();
  return { questions, problems };
}

// ------------------------------------------------------------------
// The template
// ------------------------------------------------------------------
// One filled-in example of every kind of question. Each row: [row, type, text, marks, correct, what the row means]
export const EXAMPLES = [
  { title: '1. Multiple choice: one question, its options on the rows under it, one correct option', rows: [
    ['Question', 'Multiple choice', 'What is 2 + 2?', 5, '', 'The question, its type and its marks.'],
    ['Option', '', '3', '', '', 'One row for each option.'],
    ['Option', '', '4', '', 'Yes', 'Yes marks the correct option. Only one.'],
    ['Option', '', '5', '', '', ''],
    ['Option', '', '6', '', '', 'Add as many Option rows as you need.'],
  ] },
  { title: '2. Multiple response: the same, with Yes on every correct option', rows: [
    ['Question', 'Multiple response', 'Select the even numbers.', 6, '', ''],
    ['Option', '', '1', '', '', ''],
    ['Option', '', '2', '', 'Yes', 'Correct.'],
    ['Option', '', '3', '', '', ''],
    ['Option', '', '4', '', 'Yes', 'Also correct.'],
  ] },
  { title: '3. True / False', rows: [
    ['Question', 'True / False', 'Kigali is the capital of Rwanda.', 2, '', ''],
    ['Option', '', 'True', '', 'Yes', 'Yes goes on the right one.'],
    ['Option', '', 'False', '', '', ''],
  ] },
  { title: '4. Fill in the blank: every Option row is an answer that is accepted', rows: [
    ['Question', 'Fill in the blank', 'The capital of Rwanda is ____', 4, '', 'Show the blank with ____'],
    ['Option', '', 'Kigali', '', '', 'An accepted answer.'],
    ['Option', '', 'Kigali City', '', '', 'Another accepted answer.'],
  ] },
  { title: '5. Essay: one row, no options', rows: [
    ['Question', 'Essay', 'Explain photosynthesis in your own words.', 10, '', 'The candidate writes the answer. A marker gives the marks.'],
  ] },
  { title: '6. Essay with sub-questions (a, b, c ...)', rows: [
    ['Question', 'Essay', 'A shop sells 120 phones a month at 150,000 RWF each. Each phone costs the shop 110,000 RWF. Answer all the parts.', '', '', 'The main text, shown above every part. Leave its marks empty.'],
    ['Sub-question', 'Essay', 'Calculate the monthly revenue of the shop. Show your working.', 4, '', 'Part (a), with its own marks.'],
    ['Sub-question', 'Essay', 'Calculate the monthly profit of the shop.', 4, '', 'Part (b).'],
    ['Sub-question', 'Essay', 'Suggest two ways the shop could increase its profit.', 7, '', 'Part (c). The question is worth 4 + 4 + 7 = 15 marks.'],
  ] },
  { title: '7. Case study: a case, then sub-questions of any type, each with its own options', rows: [
    ['Question', 'Case study', 'Read the case. A water company bills 10,000 clients every month. In March, 1,200 bills were sent with a wrong amount.', '', '', 'The case text, shown above every part. Leave its marks empty.'],
    ['Sub-question', 'Multiple choice', 'What should the company do first?', 3, '', 'Part (a): a multiple choice part.'],
    ['Option', '', 'Check the billing data', '', 'Yes', 'The options of part (a) go under it.'],
    ['Option', '', 'Ignore the complaints', '', '', ''],
    ['Option', '', 'Raise the prices', '', '', ''],
    ['Sub-question', 'True / False', 'More than 10% of the bills were wrong.', 2, '', 'Part (b).'],
    ['Option', '', 'True', '', 'Yes', '1,200 out of 10,000 is 12%.'],
    ['Option', '', 'False', '', '', ''],
    ['Sub-question', 'Essay', 'Write a short message to the clients who received a wrong bill.', 8, '', 'Part (c): a written part.'],
  ] },
];

// The examples as plain rows, in the layout of the "Questions" sheet
export const exampleRows = () => [HEADERS, ...EXAMPLES.flatMap((b) => b.rows.map((r) => r.slice(0, 5)))];

const HOW_TO = [
  'Type your questions in columns A to E, from row 2 down. Each row is one line of a question.',
  '1.  A new question: choose "Question" in column A and its type in column B.',
  '     Write the question in column C and its marks in column D.',
  '2.  Its options: on the rows under the question, choose "Option" in column A',
  '     and write the option in column C.',
  '3.  The correct option: choose "Yes" in column E.',
  '     Multiple choice and True / False: one Yes. Multiple response: Yes on every correct option.',
  '4.  Fill in the blank: every Option row is an answer that is accepted.',
  '5.  Essay: one Question row, no options.',
  '6.  Essay with sub-questions (a, b, c ...): leave the marks of the Question row empty,',
  '     then add one "Sub-question" row for each part, with the marks of that part.',
  '7.  Case study: the Question row holds the case. Each "Sub-question" row has its own type',
  '     and marks, and its Option rows go under it.',
  'Sub-questions are lettered (a), (b), (c) ... for you, in the order you write them.',
  'You may leave empty rows between questions.',
  'The "Examples" sheet (tab at the bottom) shows one filled-in example of every type.',
  'When you finish: save the file, then upload it on the exam page (Questions, Bulk upload).',
];

const INK = 'FF1F2937', BRAND = 'FF8E1B1B', LINE = 'FFD9DEE7';
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const edge = { style: 'thin', color: { argb: LINE } };
const box = { top: edge, left: edge, bottom: edge, right: edge };

function tableHead(ws, extra = []) {
  const head = ws.getRow(1);
  [...HEADERS, ...extra].forEach((h, i) => {
    const c = head.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    c.fill = fill(BRAND);
    c.alignment = { vertical: 'middle', horizontal: i === 3 ? 'center' : 'left', wrapText: true };
    c.border = box;
  });
  head.height = 34;
  ws.getColumn(1).width = 16; ws.getColumn(2).width = 21; ws.getColumn(3).width = 58;
  ws.getColumn(4).width = 9; ws.getColumn(5).width = 16;
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

export async function buildQuestionTemplate() {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Signhire';

  // ---- sheet 1: where the questions are typed ----
  const ws = wb.addWorksheet('Questions');
  tableHead(ws);
  const LAST = 2000;
  for (let r = 2; r <= 400; r++) {
    for (let c = 1; c <= 5; c++) {
      const cell = ws.getCell(r, c);
      cell.border = box;
      cell.alignment = { vertical: 'top', wrapText: c === 3, horizontal: c === 4 ? 'center' : 'left' };
      if (c === 3) cell.numFmt = '@'; // text: "True", "40,000" and "007" stay as typed
    }
  }
  const list = (items, what) => ({
    type: 'list', allowBlank: true, formulae: [`"${items.join(',')}"`],
    showErrorMessage: true, errorStyle: 'error', errorTitle: 'Choose from the list', error: `${what}: ${items.join(', ')}`,
  });
  ws.dataValidations.add(`A2:A${LAST}`, list(ROW_KINDS, 'This column takes'));
  ws.dataValidations.add(`B2:B${LAST}`, list(Object.values(TYPE_NAMES), 'Question types'));
  ws.dataValidations.add(`E2:E${LAST}`, list(['Yes'], 'Write Yes on a correct option, or leave it empty'));
  // the sheet shows its own structure while it is filled: questions stand out, parts are tinted
  ws.addConditionalFormatting({
    ref: `A2:E${LAST}`,
    rules: [
      { type: 'expression', priority: 1, formulae: ['$A2="Question"'], style: { font: { bold: true, color: { argb: INK } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFF6DADA' } } } },
      { type: 'expression', priority: 2, formulae: ['$A2="Sub-question"'], style: { font: { bold: true, color: { argb: INK } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFF1D6' } } } },
      { type: 'expression', priority: 3, formulae: ['AND($A2="Option",$E2="Yes")'], style: { font: { color: { argb: 'FF166534' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFDFF5E3' } } } },
    ],
  });
  // beside the table: how to fill it
  ws.getColumn(6).width = 3; ws.getColumn(7).width = 92;
  const title = ws.getCell('G1');
  title.value = 'HOW TO FILL THIS SHEET';
  title.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
  title.fill = fill(INK);
  title.alignment = { vertical: 'middle', indent: 1 };
  HOW_TO.forEach((line, i) => {
    const c = ws.getCell(i + 2, 7);
    c.value = line;
    c.font = { color: { argb: INK }, bold: i === 0 || /^\d\./.test(line) };
    c.fill = fill('FFF3F5F9');
    c.alignment = { vertical: 'middle', indent: 1 };
  });

  // ---- sheet 2: one example of every type ----
  const ex = wb.addWorksheet('Examples', { properties: { tabColor: { argb: 'FF2E7D32' } } });
  tableHead(ex, ['What this row means']);
  ex.getColumn(6).width = 58;
  let r = 2;
  const note = ex.getCell(r, 1);
  ex.mergeCells(r, 1, r, 6);
  note.value = 'These are examples only: this sheet is not uploaded. Type your own questions in the "Questions" sheet. You can copy rows from here and change them.';
  note.font = { italic: true, color: { argb: INK } };
  note.fill = fill('FFFFF7D6');
  note.alignment = { vertical: 'middle', wrapText: true, indent: 1 };
  ex.getRow(r).height = 30;
  r += 1;
  for (const block of EXAMPLES) {
    r += 1;
    ex.mergeCells(r, 1, r, 6);
    const t = ex.getCell(r, 1);
    t.value = block.title;
    t.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    t.fill = fill(INK);
    t.alignment = { vertical: 'middle', indent: 1 };
    ex.getRow(r).height = 22;
    r += 1;
    for (const row of block.rows) {
      const kind = row[0];
      const right = kind === 'Option' && row[4] === 'Yes';
      const tint = kind === 'Question' ? 'FFF6DADA' : kind === 'Sub-question' ? 'FFFFF1D6' : right ? 'FFDFF5E3' : null;
      row.forEach((v, i) => {
        const c = ex.getCell(r, i + 1);
        c.value = v === '' ? null : v;
        c.border = box;
        // options sit one step in, under their question
        c.alignment = { vertical: 'top', wrapText: i === 2 || i === 5, horizontal: i === 3 ? 'center' : 'left', indent: kind === 'Option' && (i === 0 || i === 2) ? 2 : 0 };
        if (i === 5) c.font = { italic: true, color: { argb: 'FF5B6577' } };
        else {
          c.font = { bold: kind !== 'Option', color: { argb: right ? 'FF166534' : INK } };
          if (tint) c.fill = fill(tint);
        }
      });
      // long texts wrap in column C: give the row the lines it needs
      const lines = Math.max(Math.ceil(String(row[2]).length / 64), Math.ceil(String(row[5]).length / 56), 1);
      ex.getRow(r).height = Math.max(18, lines * 15 + 3);
      r += 1;
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
