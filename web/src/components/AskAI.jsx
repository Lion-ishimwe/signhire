import { useEffect, useRef, useState } from 'react'
import { api, auth } from '../api.js'
import Icon from './icons.jsx'
import { useI18n } from '../i18n.jsx'

// Safety net: the model is instructed to answer in clean plain text, but if
// any markdown slips through, tidy it before display.
function cleanAnswer(text) {
  return String(text)
    .replace(/^#{1,6}\s+/gm, '')          // markdown headings
    .replace(/\*\*([^*]+)\*\*/g, '$1')    // bold markers
    .replace(/^\s*[-*]\s+/gm, '• ')       // hyphen/asterisk lists → bullets
    .replace(/`([^`]+)`/g, '$1')          // inline code ticks
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const TEXT_EXT = /\.(csv|txt|log|md|json)$/i
const IMG_PDF = [
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',       // .xlsx
]
const MAX_FILE = 5 * 1024 * 1024 // 5MB

// "Ask AI" — a slide-over assistant for admins/assessors, with a per-user
// chat history: start a new chat or return to an earlier one. Only renders
// when AI is enabled for this organization and configured on the server.
export default function AskAI() {
  const { t } = useI18n()
  const [status, setStatus] = useState(null)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState('chat')        // 'chat' | 'list'
  const [chatId, setChatId] = useState(null)
  const [chats, setChats] = useState([])
  const [messages, setMessages] = useState([])    // {role, content}
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [attachment, setAttachment] = useState(null) // {name, media_type, data} | {name, text}
  const bodyRef = useRef(null)
  const fileRef = useRef(null)

  useEffect(() => {
    api('/ai/status').then(setStatus).catch(() => setStatus(null))
  }, [])

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [messages, busy, view])

  if (!status?.configured || !status?.enabled) return null

  async function openList() {
    setError('')
    try { setChats(await api('/ai/chats')); setView('list') }
    catch (err) { setError(err.message) }
  }

  async function openChat(id) {
    setError('')
    try {
      const c = await api(`/ai/chats/${id}`)
      setChatId(c.id)
      setMessages(c.messages.map((m) => ({ role: m.role, content: m.content })))
      setView('chat')
    } catch (err) { setError(err.message) }
  }

  function newChat() {
    setChatId(null); setMessages([]); setAttachment(null); setError(''); setView('chat')
  }

  async function removeChat(id, e) {
    e.stopPropagation()
    try {
      await api.delete(`/ai/chats/${id}`)
      setChats((c) => c.filter((x) => x.id !== id))
      if (id === chatId) newChat()
    } catch (err) { setError(err.message) }
  }

  async function pickFile(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setError('')
    if (f.size > MAX_FILE) return setError(t('attach_too_big'))
    try {
      if (TEXT_EXT.test(f.name) || f.type.startsWith('text/')) {
        setAttachment({ name: f.name, text: await f.text() })
      } else if (IMG_PDF.includes(f.type) || /\.(docx|xlsx)$/i.test(f.name)) {
        const data = await new Promise((res, rej) => {
          const r = new FileReader()
          r.onload = () => res(String(r.result).split(',')[1]) // strip data: prefix
          r.onerror = rej
          r.readAsDataURL(f)
        })
        setAttachment({ name: f.name, media_type: f.type, data })
      } else {
        setError(t('attach_unsupported'))
      }
    } catch { setError(t('attach_unsupported')) }
  }

  async function send(e) {
    e?.preventDefault()
    const prompt = input.trim()
    if (!prompt || busy) return
    const att = attachment
    setError(''); setInput(''); setAttachment(null); setBusy(true)
    setMessages((m) => [...m, { role: 'user', content: att ? `[${att.name}]\n${prompt}` : prompt }])
    try {
      const r = await api.post('/ai/ask', { prompt, chat_id: chatId || undefined, attachment: att || undefined })
      setChatId(r.chat_id)
      setMessages((m) => [...m, { role: 'assistant', content: r.answer }])
    } catch (err) {
      setError(err.message)
      setMessages((m) => m.slice(0, -1))
      setInput(prompt); setAttachment(att)
    } finally { setBusy(false) }
  }

  return (
    <>
      <button className="topbar-btn ask-ai-btn" title={t('ask_ai')} onClick={() => setOpen((o) => !o)}>
        <span className="ask-ai-label">{t('ask_ai')}</span>
      </button>

      {open && (
        <div className="askai-panel">
          <div className="row" style={{ justifyContent: 'space-between', padding: '12px 14px', borderBottom: '1px solid var(--border)' }}>
            <strong><Icon name="sparkles" size={14} /> {t('ask_ai')}</strong>
            <span className="row" style={{ gap: 6 }}>
              {view === 'chat'
                ? <button className="btn ghost sm" title={t('chat_history')} onClick={openList}><Icon name="folder-open" size={14} /> {t('chat_history')}</button>
                : <button className="btn ghost sm" onClick={() => setView('chat')}>← {t('back_to_chat')}</button>}
              <button className="btn ghost sm" title={t('new_chat')} onClick={newChat}>+ {t('new_chat')}</button>
              <button className="btn ghost sm" onClick={() => setOpen(false)}>✕</button>
            </span>
          </div>

          {view === 'list' ? (
            <div className="askai-body" ref={bodyRef}>
              {chats.map((c) => (
                <div key={c.id} className={`askai-chat-row${c.id === chatId ? ' active' : ''}`} onClick={() => openChat(c.id)}>
                  <span className="askai-chat-title">{c.title || t('new_chat')}</span>
                  <span className="row" style={{ gap: 6, flexShrink: 0 }}>
                    <span className="small dim mono">{new Date(c.updated_at).toLocaleDateString()}</span>
                    <button className="btn ghost sm" title={t('delete')} onClick={(e) => removeChat(c.id, e)}>✕</button>
                  </span>
                </div>
              ))}
              {chats.length === 0 && <div className="small dim" style={{ padding: 14 }}>{t('no_chats_yet')}</div>}
              {error && <div className="error-text" style={{ padding: '0 14px' }}>{error}</div>}
            </div>
          ) : (
            <>
              <div className="askai-body" ref={bodyRef}>
                {messages.length === 0 && (
                  <div style={{ padding: '18px 16px' }}>
                    <div style={{ fontSize: 16, fontWeight: 600 }}>
                      {(() => {
                        const first = (auth.user?.name || '').trim().split(' ')[0]
                        return first
                          ? t('ask_ai_greeting').replace('{name}', first)
                          : t('ask_ai_greeting_noname')
                      })()}
                    </div>
                  </div>
                )}
                {messages.map((m, i) => (
                  <div key={i} className={`askai-msg ${m.role}`}>
                    <div className="askai-bubble">{m.role === 'assistant' ? cleanAnswer(m.content) : m.content}</div>
                  </div>
                ))}
                {busy && <div className="askai-msg assistant"><div className="askai-bubble dim">{t('ai_thinking')}</div></div>}
                {error && <div className="error-text" style={{ padding: '0 14px' }}>{error}</div>}
              </div>
              <div style={{ borderTop: '1px solid var(--border)' }}>
                {attachment && (
                  <div className="row small" style={{ padding: '8px 12px 0', justifyContent: 'space-between' }}>
                    <span className="badge gray" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Icon name="paperclip" size={12} /> {attachment.name}
                    </span>
                    <button className="btn ghost sm" onClick={() => setAttachment(null)}>✕</button>
                  </div>
                )}
                <form className="row" style={{ padding: 12 }} onSubmit={send}>
                  <button type="button" className="btn ghost sm askai-attach" title={t('attach_file')}
                    onClick={() => fileRef.current?.click()}><Icon name="paperclip" size={16} /></button>
                  <input ref={fileRef} type="file" style={{ display: 'none' }}
                    accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,.docx,.xlsx,.csv,.txt,.log,.md,.json"
                    onChange={pickFile} />
                  <input autoFocus placeholder={t('ask_ai_ph')} value={input} onChange={(e) => setInput(e.target.value)} />
                  <button className="btn sm" disabled={busy || !input.trim()}>{t('send')}</button>
                </form>
              </div>
            </>
          )}
        </div>
      )}
    </>
  )
}
