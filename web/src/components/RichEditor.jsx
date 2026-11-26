import { useEffect, useRef } from 'react'
import { useI18n } from '../i18n.jsx'

// Rich text editor (bold, italic, underline, lists) used for long exam
// answers and for the organization's end message. Value is HTML.
export default function RichEditor({ value, onChange, disabled, minHeight }) {
  const { t } = useI18n()
  const ref = useRef(null)
  useEffect(() => {
    if (ref.current && ref.current.innerHTML !== (value || '')) ref.current.innerHTML = value || ''
  }, []) // set initial content only, further updates come from typing
  const exec = (cmd, arg) => { document.execCommand(cmd, false, arg); ref.current?.focus(); onChange(ref.current.innerHTML) }
  // Paste as plain text: pasted HTML brings its own colours and font sizes
  // (invisible text in day mode, "zoomed" lines). Formatting comes from the
  // toolbar only.
  const onPaste = (e) => {
    e.preventDefault()
    const text = (e.clipboardData || window.clipboardData).getData('text/plain')
    document.execCommand('insertText', false, text)
    onChange(ref.current.innerHTML)
  }
  return (
    <div>
      <div className="rich-toolbar">
        <button type="button" onClick={() => exec('bold')}><b>B</b></button>
        <button type="button" onClick={() => exec('italic')}><i>I</i></button>
        <button type="button" onClick={() => exec('underline')}><u>U</u></button>
        <button type="button" onClick={() => exec('insertUnorderedList')}>{t('editor_bulleted')}</button>
        <button type="button" onClick={() => exec('insertOrderedList')}>{t('editor_numbered')}</button>
        <button type="button" onClick={() => exec('removeFormat')}>{t('editor_clear')}</button>
      </div>
      <div
        ref={ref}
        className="rich-editor"
        style={minHeight ? { minHeight } : undefined}
        contentEditable={!disabled}
        suppressContentEditableWarning
        onInput={() => onChange(ref.current.innerHTML)}
        onPaste={onPaste}
      />
    </div>
  )
}
