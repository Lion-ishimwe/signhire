import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { useI18n } from '../../i18n.jsx'

// Question types → i18n keys (resolve with t(TYPE_KEYS[type]))
export const TYPE_KEYS = {
  mcq: 'type_mcq',
  multi: 'type_multi',
  truefalse: 'type_truefalse',
  fib: 'type_fib',
  essay: 'type_essay',
  code: 'type_code',
  section: 'type_section',
}
// Types a sub-question may take (anything but another case study or a code question)
const SUB_TYPE_KEYS = Object.fromEntries(Object.entries(TYPE_KEYS).filter(([k]) => k !== 'section' && k !== 'code'))

// A new code question: Python, one visible test, nothing hidden yet
const defaultCodeConfig = () => ({ language: 'python', starter: '', setup: '', time_limit_ms: 3000, tests: [{ name: 'Test 1', input: '', expected: '', hidden: false }] })

const TYPE_BADGE = { mcq: 'blue', multi: 'purple', truefalse: 'green', fib: 'amber', essay: 'gray', section: 'red' }
const DIFF_BADGE = { easy: 'green', medium: 'amber', hard: 'red' }
const DIFF_KEYS = { easy: 'diff_easy', medium: 'diff_medium', hard: 'diff_hard' }
const PAGE_SIZES = [10, 25, 50]

const EMPTY = {
  id: null, topic_id: '', type: 'mcq', prompt: '', marks: 5, feedback: '',
  difficulty: 'medium', tags: '',
  options: [{ label: '', is_correct: true }, { label: '', is_correct: false }],
  subs: [],
  code_config: null,
}

const newSub = () => ({
  type: 'mcq', prompt: '', marks: 5,
  options: [{ label: '', is_correct: true }, { label: '', is_correct: false }],
})
// A part of an essay is a written answer with its own marks
const newEssaySub = () => ({ type: 'essay', prompt: '', marks: 5, options: [] })
// Case studies always have sub-questions; an essay may have them (a, b, c ...)
const hasParts = (q) => q.type === 'section' || (q.type === 'essay' && (q.subs || []).length > 0)

// Marks shown for a bank row: a question with sub-questions totals them
const marksOf = (q) => hasParts(q)
  ? (q.subs || []).reduce((s, x) => s + (Number(x.marks) || 0), 0)
  : q.marks

function optionsFor(type, options) {
  if (type === 'truefalse') return [{ label: 'True', is_correct: true }, { label: 'False', is_correct: false }]
  if (type === 'essay' || type === 'code') return []
  if (type === 'fib') return options.length ? options : [{ label: '', is_correct: true }]
  return options.length >= 2 ? options : [...options, { label: '', is_correct: false }, { label: '', is_correct: false }].slice(0, Math.max(2, options.length))
}

// Options editor shared by the main form, case-study sub-questions, and the
// guest review screen
export function OptionsEditor({ type, options, onChange, t }) {
  if (type === 'essay' || type === 'section' || type === 'code') return null
  return (
    <div className="field">
      <label>
        {type === 'fib' ? t('fib_options_label') :
         type === 'multi' ? t('multi_options_label') : t('mcq_options_label')}
      </label>
      {options.map((o, i) => (
        <div className="row" key={i} style={{ marginBottom: 6 }}>
          <input
            type={type === 'multi' || type === 'fib' ? 'checkbox' : 'radio'}
            style={{ width: 18 }}
            checked={!!o.is_correct}
            disabled={type === 'fib'}
            onChange={() => {
              onChange(options.map((x, j) =>
                type === 'multi' ? (j === i ? { ...x, is_correct: !x.is_correct } : x)
                  : { ...x, is_correct: j === i }))
            }}
          />
          <input
            value={o.label}
            placeholder={type === 'fib' ? t('accepted_answer') : t('option_n').replace('{n}', i + 1)}
            onChange={(e) => onChange(options.map((x, j) => j === i ? { ...x, label: e.target.value } : x))}
          />
          {options.length > 2 && type !== 'truefalse' && (
            <button type="button" className="btn ghost sm" onClick={() =>
              onChange(options.filter((_, j) => j !== i))}>✕</button>
          )}
        </div>
      ))}
      {type !== 'truefalse' && (
        <button type="button" className="btn ghost sm" onClick={() =>
          onChange([...options, { label: '', is_correct: type === 'fib' }])}>
          + {t('add_option')}
        </button>
      )}
    </div>
  )
}

// tags arrive as an array (JSON column) or a JSON string — normalize to array
function tagsOf(q) {
  if (Array.isArray(q.tags)) return q.tags
  if (typeof q.tags === 'string') { try { return JSON.parse(q.tags) || [] } catch { return [] } }
  return []
}

// One question's candidate view (read-only), correct answers highlighted
function PreviewBody({ q, t }) {
  return (
    <>
      <p style={{ whiteSpace: 'pre-wrap', marginBottom: 12 }}><strong>{q.prompt}</strong></p>
      {['mcq', 'multi', 'truefalse'].includes(q.type) && (
        <div className="field">
          {q.options.map((o, i) => (
            <label key={o.id ?? i} className="row" style={{ marginBottom: 6, cursor: 'default' }}>
              <input type={q.type === 'multi' ? 'checkbox' : 'radio'} disabled checked={!!o.is_correct} style={{ width: 18 }} />
              <span>{o.label}</span>
              {!!o.is_correct && <span className="badge green">✓ {t('correct')}</span>}
            </label>
          ))}
        </div>
      )}
      {q.type === 'fib' && (
        <div className="field">
          <input disabled placeholder={t('fib_preview_ph')} />
          <div className="small dim" style={{ marginTop: 6 }}>
            {t('fib_options_label')}: {q.options.map((o) => o.label).join(' · ')}
          </div>
        </div>
      )}
      {q.type === 'essay' && (
        <div className="field">
          <textarea rows="4" disabled placeholder={t('essay_preview_ph')} />
        </div>
      )}
      {q.type === 'code' && q.code_config && (
        <div className="field">
          <div className="row" style={{ gap: 8, marginBottom: 6 }}>
            <span className="badge gray">{{ python: 'Python 3', javascript: 'JavaScript', sql: 'SQL' }[q.code_config.language] || q.code_config.language}</span>
            <span className="small dim">{(q.code_config.tests || []).length} test(s), {(q.code_config.tests || []).filter((x) => x.hidden).length} hidden</span>
          </div>
          {q.code_config.starter && <pre className="code-answer" style={{ maxHeight: 160 }}>{q.code_config.starter}</pre>}
        </div>
      )}
    </>
  )
}

// Editor for a code question: language, starter code, tests (input → expected
// output), optional SQL setup. Hidden tests are run but their expected output
// is never shown to the candidate.
function CodeConfigEditor({ value, onChange }) {
  const c = value || defaultCodeConfig()
  const set = (patch) => onChange({ ...c, ...patch })
  const setTest = (i, patch) => set({ tests: c.tests.map((x, k) => (k === i ? { ...x, ...patch } : x)) })
  const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13 }
  return (
    <div className="field" style={{ marginTop: 10 }}>
      <div className="grid grid-3">
        <div>
          <label>Language</label>
          <select value={c.language} onChange={(e) => set({ language: e.target.value })}>
            <option value="python">Python 3</option>
            <option value="javascript">JavaScript</option>
            <option value="sql">SQL (SQLite)</option>
          </select>
        </div>
        <div>
          <label>Time limit per test (seconds)</label>
          <input type="number" min="1" max="20" value={Math.round((c.time_limit_ms || 3000) / 1000)} onChange={(e) => set({ time_limit_ms: Math.max(1, Math.min(20, Number(e.target.value) || 3)) * 1000 })} />
        </div>
      </div>
      <div className="small dim" style={{ margin: '6px 0 10px' }}>
        The candidate writes the program in a terminal on the exam page and runs it against these tests in their browser. The share of tests passed is the mark.
        {c.language === 'sql' ? ' For SQL, the setup script builds the tables; the expected output is the query result, one row per line, values separated by commas.' : ' The program reads the test input from standard input (input() / readline()) and must print the expected output.'}
      </div>
      {c.language === 'sql' && (
        <div className="field"><label>Database setup (CREATE TABLE / INSERT statements)</label>
          <textarea rows="5" style={mono} value={c.setup || ''} onChange={(e) => set({ setup: e.target.value })} placeholder={'CREATE TABLE employees (id INTEGER, name TEXT, salary INTEGER);\nINSERT INTO employees VALUES (1, \'Ann\', 5000), (2, \'Ben\', 4200);'} />
        </div>
      )}
      <div className="field"><label>Starter code shown to the candidate <span className="dim">(optional)</span></label>
        <textarea rows="4" style={mono} value={c.starter || ''} onChange={(e) => set({ starter: e.target.value })} placeholder={c.language === 'python' ? '# Read the input and print the answer\n' : c.language === 'sql' ? '-- SELECT ...' : '// Read the input and print the answer\n'} />
      </div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <label style={{ margin: 0 }}>Tests ({c.tests.length})</label>
        <button type="button" className="btn ghost sm" onClick={() => set({ tests: [...c.tests, { name: `Test ${c.tests.length + 1}`, input: '', expected: '', hidden: c.tests.length > 0 }] })}>+ Add test</button>
      </div>
      {c.tests.map((tst, i) => (
        <div key={i} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10, marginBottom: 8 }}>
          <div className="row" style={{ gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
            <input style={{ maxWidth: 220 }} value={tst.name} onChange={(e) => setTest(i, { name: e.target.value })} placeholder="Test name" />
            <label className="row small" style={{ gap: 6, alignItems: 'center', fontWeight: 400 }}><input type="checkbox" style={{ width: 16 }} checked={!!tst.hidden} onChange={(e) => setTest(i, { hidden: e.target.checked })} /> Hidden (candidate sees pass/fail only)</label>
            {c.tests.length > 1 && <button type="button" className="btn ghost sm danger" style={{ marginLeft: 'auto' }} onClick={() => set({ tests: c.tests.filter((_, k) => k !== i) })}>Remove</button>}
          </div>
          <div className="grid grid-2">
            <div><label className="small">{c.language === 'sql' ? 'Extra SQL before the query (optional)' : 'Input (standard input)'}</label><textarea rows="3" style={mono} value={tst.input} onChange={(e) => setTest(i, { input: e.target.value })} /></div>
            <div><label className="small">Expected output</label><textarea rows="3" style={mono} value={tst.expected} onChange={(e) => setTest(i, { expected: e.target.value })} /></div>
          </div>
        </div>
      ))}
    </div>
  )
}

// Render a question exactly as the candidate will see it (read-only),
// with the correct answers highlighted for the author.
function PreviewModal({ q, onClose }) {
  const { t } = useI18n()
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" onClick={(e) => e.stopPropagation()} style={{ maxHeight: '85vh', overflowY: 'auto' }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <div className="row">
            <span className={`badge ${TYPE_BADGE[q.type]}`}>{t(TYPE_KEYS[q.type])}</span>
            <span className={`badge ${DIFF_BADGE[q.difficulty] || 'gray'}`}>{t(DIFF_KEYS[q.difficulty] || 'diff_medium')}</span>
            <span className="badge gray">{marksOf(q)} {t('marks_label').toLowerCase()}</span>
          </div>
          <button className="btn ghost sm" onClick={onClose}>✕</button>
        </div>

        {hasParts(q) ? (
          <>
            <div className="section-stem">
              <div className="stat-label">{t(q.type === 'essay' ? 'question_stem' : 'type_section')}</div>
              <p style={{ whiteSpace: 'pre-wrap' }}>{q.prompt}</p>
            </div>
            {(q.subs || []).map((s, i) => (
              <div key={s.id ?? i} style={{ marginTop: 14 }}>
                <div className="row" style={{ marginBottom: 6 }}>
                  <strong className="small">{t('part_n').replace('{n}', i + 1)}</strong>
                  <span className={`badge ${TYPE_BADGE[s.type]}`}>{t(TYPE_KEYS[s.type])}</span>
                  <span className="badge gray">{s.marks} {t('marks_word')}</span>
                </div>
                <PreviewBody q={s} t={t} />
              </div>
            ))}
          </>
        ) : (
          <PreviewBody q={q} t={t} />
        )}

        {q.feedback && (
          <div className="small dim" style={{ marginTop: 6 }}>
            {t('question_feedback_label')}: {q.feedback}
          </div>
        )}
        <div className="small dim" style={{ marginTop: 10 }}>{t('preview_note')}</div>
      </div>
    </div>
  )
}

function MoveTopicModal({ q, topics, onDone, onClose }) {
  const { t } = useI18n()
  const [topicId, setTopicId] = useState(q.topic_id || '')
  const [error, setError] = useState('')
  async function move(e) {
    e.preventDefault()
    try {
      await api.post(`/bank/questions/${q.id}/topic`, { topic_id: topicId || null })
      onDone()
    } catch (err) { setError(err.message) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()} onSubmit={move}>
        <h2 style={{ marginBottom: 10 }}>{t('move_question_n').replace('{n}', q.id)}</h2>
        {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
        <div className="field">
          <label>{t('topic')}</label>
          <select value={topicId} onChange={(e) => setTopicId(e.target.value)}>
            <option value="">{t('no_topic')}</option>
            {topics.map((tp) => <option key={tp.id} value={tp.id}>{tp.name}</option>)}
          </select>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('close')}</button>
          <button className="btn">{t('move')}</button>
        </div>
      </form>
    </div>
  )
}

export default function ItemBank() {
  const confirm = useConfirm()
  const { t } = useI18n()
  const [topics, setTopics] = useState([])
  const [questions, setQuestions] = useState([])
  const [filter, setFilter] = useState({ topic_id: '', type: '', difficulty: '', q: '' })
  const [form, setForm] = useState(null)
  const [newTopic, setNewTopic] = useState('')
  const [error, setError] = useState('')
  const [menuFor, setMenuFor] = useState(null)     // question id with open kebab
  const [preview, setPreview] = useState(null)     // question being previewed
  const [moving, setMoving] = useState(null)       // question being moved to a topic
  const [view, setView] = useState('list')         // list | grid
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [selected, setSelected] = useState(() => new Set()) // question ids ticked for bulk delete

  const loadTopics = () => api('/bank/topics').then(setTopics).catch((e) => setError(e.message))
  const loadQuestions = () => {
    const params = new URLSearchParams(Object.entries(filter).filter(([, v]) => v))
    api(`/bank/questions?${params}`).then(setQuestions).catch((e) => setError(e.message))
  }
  useEffect(() => { loadTopics() }, [])
  useEffect(() => { loadQuestions(); setPage(1); setSelected(new Set()) }, [filter])

  // Any click outside a kebab closes the open menu
  useEffect(() => {
    const close = () => setMenuFor(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [])

  const pages = Math.max(1, Math.ceil(questions.length / pageSize))
  const current = Math.min(page, pages)
  const visible = useMemo(
    () => questions.slice((current - 1) * pageSize, current * pageSize),
    [questions, current, pageSize]
  )

  async function addTopic(e) {
    e.preventDefault()
    if (!newTopic.trim()) return
    try { await api.post('/bank/topics', { name: newTopic }); setNewTopic(''); loadTopics() }
    catch (err) { setError(err.message) }
  }

  async function saveQuestion(e) {
    e.preventDefault(); setError('')
    const payload = {
      ...form,
      topic_id: form.topic_id || null,
      tags: form.tags.split(',').map((s) => s.trim()).filter(Boolean),
      subs: hasParts(form)
        ? form.subs.map((s) => ({ ...s, marks: Number(s.marks) || 1, ...(form.type === 'essay' ? { type: 'essay', options: [] } : {}) }))
        : undefined,
    }
    try {
      if (form.id) await api.put(`/bank/questions/${form.id}`, payload)
      else await api.post('/bank/questions', payload)
      setForm(null); loadQuestions(); loadTopics()
    } catch (err) { setError(err.message) }
  }

  async function removeQuestion(q) {
    if (!await confirm(t('delete_question_confirm'), { title: t('delete_question') })) return
    try { await api.delete(`/bank/questions/${q.id}`); loadQuestions(); loadTopics() }
    catch (err) { setError(err.message) }
  }

  async function duplicateQuestion(q) {
    try { await api.post(`/bank/questions/${q.id}/duplicate`); loadQuestions(); loadTopics() }
    catch (err) { setError(err.message) }
  }

  function toggleSelected(id) {
    setSelected((s) => {
      const next = new Set(s)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  const allVisibleSelected = visible.length > 0 && visible.every((q) => selected.has(q.id))
  function toggleAllVisible() {
    setSelected((s) => {
      const next = new Set(s)
      visible.forEach((q) => allVisibleSelected ? next.delete(q.id) : next.add(q.id))
      return next
    })
  }

  async function bulkDelete() {
    const ids = [...selected]
    if (!ids.length) return
    if (!await confirm(t('bulk_delete_confirm').replace('{n}', ids.length), { title: t('delete_selected') })) return
    try {
      const r = await api.post('/bank/questions/bulk-delete', { ids })
      setSelected(new Set())
      if (r.skipped?.length) setError(t('n_skipped_in_use').replace('{n}', r.skipped.length))
      else setError('')
      loadQuestions(); loadTopics()
    } catch (err) { setError(err.message) }
  }

  function edit(q) {
    setForm({
      id: q.id, topic_id: q.topic_id || '', type: q.type, prompt: q.prompt,
      marks: q.marks, feedback: q.feedback || '',
      difficulty: q.difficulty || 'medium', tags: tagsOf(q).join(', '),
      options: q.options.map((o) => ({ label: o.label, is_correct: !!o.is_correct })),
      code_config: q.type === 'code' ? (typeof q.code_config === 'string' ? JSON.parse(q.code_config || 'null') : q.code_config) || defaultCodeConfig() : null,
      subs: (q.subs || []).map((s) => ({
        type: s.type, prompt: s.prompt, marks: s.marks,
        options: (s.options || []).map((o) => ({ label: o.label, is_correct: !!o.is_correct })),
      })),
    })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function setType(type) {
    setForm((f) => ({
      ...f, type,
      options: optionsFor(type, f.options),
      subs: type === 'section' ? (f.subs.length ? f.subs : [newSub()]) : [],
      code_config: type === 'code' ? (f.code_config || defaultCodeConfig()) : null,
    }))
  }

  function patchSub(i, patch) {
    setForm((f) => ({ ...f, subs: f.subs.map((s, j) => (j === i ? { ...s, ...patch } : s)) }))
  }

  // 3-dots menu: Preview / Edit / Duplicate / Move to topic / Delete
  const Kebab = ({ q }) => (
    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="kebab" aria-label={t('actions')} title={t('actions')}
        onClick={() => setMenuFor(menuFor === q.id ? null : q.id)}>⋮</button>
      {menuFor === q.id && (
        <div className="kebab-menu">
          <button onClick={() => { setMenuFor(null); setPreview(q) }}><Icon name="eye" size={14} /> {t('preview')}</button>
          <button onClick={() => { setMenuFor(null); edit(q) }}><Icon name="edit" size={14} /> {t('edit')}</button>
          <button onClick={() => { setMenuFor(null); duplicateQuestion(q) }}><Icon name="copy" size={14} /> {t('duplicate')}</button>
          <button onClick={() => { setMenuFor(null); setMoving(q) }}><Icon name="folder" size={14} /> {t('move_to_topic')}</button>
          <div className="sep" />
          <button className="danger" onClick={() => { setMenuFor(null); removeQuestion(q) }}><Icon name="trash" size={14} /> {t('delete')}</button>
        </div>
      )}
    </div>
  )

  const TagChips = ({ q }) => {
    const tags = tagsOf(q)
    if (!tags.length) return null
    return (
      <span className="tag-chips">
        {tags.map((tag) => <span key={tag} className="tag-chip">{tag}</span>)}
      </span>
    )
  }

  return (
    <>
      <div className="page-head">
        <h1>{t('item_bank')} <span className="dim small">{t('n_questions').replace('{n}', questions.length)}</span></h1>
        <button className="btn" onClick={() => setForm(form ? null : { ...EMPTY })}>
          {form ? t('close') : `+ ${t('new_question')}`}
        </button>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {form && (
        <form className="card" style={{ marginBottom: 16 }} onSubmit={saveQuestion}>
          <h2 style={{ marginBottom: 12 }}>{form.id ? t('edit_question_n').replace('{n}', form.id) : t('new_question')}</h2>
          <div className="grid grid-4">
            <div>
              <label>{t('type')}</label>
              <select value={form.type} onChange={(e) => setType(e.target.value)} disabled={!!form.id}>
                {Object.entries(TYPE_KEYS).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
              </select>
            </div>
            <div>
              <label>{t('topic')}</label>
              <select value={form.topic_id} onChange={(e) => setForm({ ...form, topic_id: e.target.value })}>
                <option value="">{t('no_topic')}</option>
                {topics.map((tp) => <option key={tp.id} value={tp.id}>{tp.name}</option>)}
              </select>
            </div>
            <div>
              <label>{t('difficulty')}</label>
              <select value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value })}>
                {Object.entries(DIFF_KEYS).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
              </select>
            </div>
            {!hasParts(form) && (
              <div>
                <label>{t('marks_label')}</label>
                <input type="number" min="1" value={form.marks} onChange={(e) => setForm({ ...form, marks: Number(e.target.value) })} />
              </div>
            )}
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label>{form.type === 'section' ? t('scenario_text') : hasParts(form) ? t('main_question_text') : t('prompt')}</label>
            <textarea rows={hasParts(form) ? 4 : 2} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} required />
          </div>

          <OptionsEditor type={form.type} options={form.options}
            onChange={(options) => setForm({ ...form, options })} t={t} />
          {form.type === 'code' && <CodeConfigEditor value={form.code_config} onChange={(code_config) => setForm({ ...form, code_config })} />}

          {(form.type === 'section' || form.type === 'essay') && (
            <div className="field">
              <label>
                {t('sub_questions')} ({form.subs.length})
                {form.subs.length > 0 && <> · {t('marks_label')}: {form.subs.reduce((s, x) => s + (Number(x.marks) || 0), 0)}</>}
              </label>
              {form.type === 'essay' && form.subs.length === 0 && (
                <div className="small dim" style={{ marginBottom: 8 }}>{t('essay_parts_hint')}</div>
              )}
              {form.subs.map((s, i) => (
                <div className="sub-q" key={i}>
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                    <strong className="small">{t('part_n').replace('{n}', i + 1)}</strong>
                    <div className="row">
                      {form.type === 'section' && (
                        <select style={{ width: 'auto' }} value={s.type}
                          onChange={(e) => patchSub(i, { type: e.target.value, options: optionsFor(e.target.value, s.options) })}>
                          {Object.entries(SUB_TYPE_KEYS).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
                        </select>
                      )}
                      <input type="number" min="1" style={{ width: 76 }} title={t('marks_label')} value={s.marks}
                        onChange={(e) => patchSub(i, { marks: Number(e.target.value) })} />
                      {(form.type === 'essay' || form.subs.length > 1) && (
                        <button type="button" className="btn ghost sm" onClick={() =>
                          setForm({ ...form, subs: form.subs.filter((_, j) => j !== i) })}>✕</button>
                      )}
                    </div>
                  </div>
                  <div className="field">
                    <textarea rows="2" placeholder={t('prompt')} value={s.prompt} required
                      onChange={(e) => patchSub(i, { prompt: e.target.value })} />
                  </div>
                  {form.type === 'section' && (
                    <OptionsEditor type={s.type} options={s.options}
                      onChange={(options) => patchSub(i, { options })} t={t} />
                  )}
                </div>
              ))}
              <button type="button" className="btn ghost sm" onClick={() =>
                setForm({ ...form, subs: [...form.subs, form.type === 'essay' ? newEssaySub() : newSub()] })}>
                + {t('add_sub_question')}
              </button>
            </div>
          )}

          <div className="field">
            <label>{t('tags_label')}</label>
            <input placeholder={t('tags_ph')} value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
          </div>
          <div className="field">
            <label>{t('question_feedback_label')}</label>
            <input value={form.feedback} onChange={(e) => setForm({ ...form, feedback: e.target.value })} />
          </div>
          <button className="btn">{form.id ? t('save_changes') : t('add_to_bank')}</button>
        </form>
      )}

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row bank-filters">
          <input placeholder={t('search_prompts')} value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
          <select value={filter.topic_id} onChange={(e) => setFilter({ ...filter, topic_id: e.target.value })}>
            <option value="">{t('all_topics')}</option>
            {topics.map((tp) => <option key={tp.id} value={tp.id}>{tp.name} ({tp.question_count})</option>)}
          </select>
          <select value={filter.type} onChange={(e) => setFilter({ ...filter, type: e.target.value })}>
            <option value="">{t('all_types')}</option>
            {Object.entries(TYPE_KEYS).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
          </select>
          <select value={filter.difficulty} onChange={(e) => setFilter({ ...filter, difficulty: e.target.value })}>
            <option value="">{t('all_difficulties')}</option>
            {Object.entries(DIFF_KEYS).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
          </select>
          <form onSubmit={addTopic} className="row" style={{ flexShrink: 0 }}>
            <input style={{ width: 140 }} placeholder={t('new_topic')} value={newTopic} onChange={(e) => setNewTopic(e.target.value)} />
            <button className="btn ghost sm">{t('add')}</button>
          </form>
          <div className="row" style={{ flexShrink: 0, marginLeft: 'auto' }}>
            <button type="button" className={`btn ghost sm${view === 'list' ? ' active' : ''}`} onClick={() => setView('list')} title={t('view_list')}><Icon name="list" size={15} /></button>
            <button type="button" className={`btn ghost sm${view === 'grid' ? ' active' : ''}`} onClick={() => setView('grid')} title={t('view_grid')}><Icon name="grid" size={15} /></button>
          </div>
        </div>
      </div>

      {selected.size > 0 && (
        <div className="card select-bar">
          <strong>{t('n_selected').replace('{n}', selected.size)}</strong>
          <div className="row">
            <button className="btn ghost sm" onClick={() => setSelected(new Set())}>{t('clear_selection')}</button>
            <button className="btn danger sm" onClick={bulkDelete}>
              <Icon name="trash" size={14} /> {t('delete_selected')}
            </button>
          </div>
        </div>
      )}

      {view === 'list' ? (
        <div className="card">
          <table>
            <thead>
              <tr>
                <th style={{ width: 30 }}>
                  <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} />
                </th>
                <th>ID</th><th>{t('prompt')}</th><th>{t('type')}</th><th>{t('difficulty')}</th>
                <th>{t('topic')}</th><th>{t('marks_label')}</th><th>{t('used_in')}</th><th>{t('updated_by')}</th><th></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((q) => (
                <tr key={q.id} className={selected.has(q.id) ? 'row-selected' : undefined}>
                  <td>
                    <input type="checkbox" checked={selected.has(q.id)} onChange={() => toggleSelected(q.id)} />
                  </td>
                  <td className="mono">{q.id}</td>
                  <td style={{ maxWidth: 380 }}>
                    {q.prompt}
                    <TagChips q={q} />
                  </td>
                  <td>
                    <span className={`badge ${TYPE_BADGE[q.type]}`}>{t(TYPE_KEYS[q.type])}</span>
                    {hasParts(q) && <div className="small dim">{t('n_parts').replace('{n}', q.subs?.length || 0)}</div>}
                  </td>
                  <td><span className={`badge ${DIFF_BADGE[q.difficulty] || 'gray'}`}>{t(DIFF_KEYS[q.difficulty] || 'diff_medium')}</span></td>
                  <td className="dim small">{q.topic_name || ''}</td>
                  <td className="mono">{marksOf(q)}</td>
                  <td className="mono">{q.used_in}</td>
                  <td className="dim small">
                    {q.updated_by_name || <span className="dim">{t('never_edited')}</span>}
                    {q.updated_at && <div className="mono small">{new Date(q.updated_at).toLocaleDateString()}</div>}
                  </td>
                  <td style={{ textAlign: 'right' }}><Kebab q={q} /></td>
                </tr>
              ))}
              {visible.length === 0 && <tr><td colSpan="10" className="dim">{t('no_questions_match')}</td></tr>}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bank-grid">
          {visible.map((q) => (
            <div className={`card bank-card${selected.has(q.id) ? ' row-selected' : ''}`} key={q.id} onClick={() => setPreview(q)}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="row" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" checked={selected.has(q.id)} onChange={() => toggleSelected(q.id)} />
                  <span className="mono dim small">#{q.id}</span>
                </span>
                <Kebab q={q} />
              </div>
              <p className="bank-card-prompt">{q.prompt}</p>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <span className={`badge ${TYPE_BADGE[q.type]}`}>{t(TYPE_KEYS[q.type])}</span>
                <span className={`badge ${DIFF_BADGE[q.difficulty] || 'gray'}`}>{t(DIFF_KEYS[q.difficulty] || 'diff_medium')}</span>
                {q.topic_name && <span className="badge gray">{q.topic_name}</span>}
              </div>
              <TagChips q={q} />
              <div className="row small dim" style={{ justifyContent: 'space-between', marginTop: 'auto' }}>
                <span>{t('marks_label')}: <span className="mono">{marksOf(q)}</span></span>
                {hasParts(q) && <span>{t('n_parts').replace('{n}', q.subs?.length || 0)}</span>}
                <span>{t('used_in')}: <span className="mono">{q.used_in}</span></span>
              </div>
            </div>
          ))}
          {visible.length === 0 && <div className="card muted-note">{t('no_questions_match')}</div>}
        </div>
      )}

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
        <div className="row">
          <select style={{ width: 'auto' }} value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1) }}>
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <span className="dim small">{t('per_page')}</span>
        </div>
        <div className="row">
          <button className="btn ghost sm" disabled={current <= 1} onClick={() => setPage(current - 1)}>← {t('prev')}</button>
          <span className="dim small">{t('page_x_of_y').replace('{x}', current).replace('{y}', pages)}</span>
          <button className="btn ghost sm" disabled={current >= pages} onClick={() => setPage(current + 1)}>{t('next')} →</button>
        </div>
      </div>

      {preview && <PreviewModal q={preview} onClose={() => setPreview(null)} />}
      {moving && (
        <MoveTopicModal
          q={moving} topics={topics}
          onDone={() => { setMoving(null); loadQuestions(); loadTopics() }}
          onClose={() => setMoving(null)}
        />
      )}
    </>
  )
}
