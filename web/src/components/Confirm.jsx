import { createContext, useContext, useRef, useState } from 'react'
import { useI18n } from '../i18n.jsx'

// App-wide confirmation dialogs: every destructive action asks through a
// modal (never window.confirm). Usage:
//   const confirm = useConfirm()
//   if (await confirm('Delete this exam?', { danger: true })) { … }
const ConfirmContext = createContext(() => Promise.resolve(false))

export function ConfirmProvider({ children }) {
  const { t } = useI18n()
  const [dialog, setDialog] = useState(null)
  const resolver = useRef(null)

  const confirm = (message, opts = {}) => new Promise((resolve) => {
    resolver.current = resolve
    setDialog({
      message,
      title: opts.title || t('are_you_sure'),
      confirmText: opts.confirmText || (opts.danger ? t('delete') : t('confirm')),
      danger: opts.danger !== false, // destructive by default
    })
  })

  const close = (answer) => {
    setDialog(null)
    resolver.current?.(answer)
    resolver.current = null
  }

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {dialog && (
        <div className="modal-backdrop" style={{ zIndex: 90 }} onClick={() => close(false)}>
          <div className="card modal" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginBottom: 8 }}>{dialog.title}</h2>
            <p className="dim small" style={{ marginBottom: 18 }}>{dialog.message}</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn ghost" onClick={() => close(false)} autoFocus>{t('cancel')}</button>
              <button className={`btn ${dialog.danger ? 'danger' : ''}`} onClick={() => close(true)}>
                {dialog.confirmText}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  )
}

export const useConfirm = () => useContext(ConfirmContext)
