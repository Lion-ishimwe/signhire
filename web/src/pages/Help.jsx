import { useI18n } from '../i18n.jsx'
import Icon from '../components/icons.jsx'

// Help: the Candidate Guide (the PDF attached to the account email) shown in
// the page, with buttons to open or download it.
const GUIDE = '/api/help/candidate-guide.pdf'
const SECTIONS = [
  'Before you start', 'Signing in', 'Your first sign-in', 'Your dashboard', 'Starting an exam',
  'Sharing your camera and your screen', 'Answering the questions', 'Rules that can end your exam',
  'Submitting your exam', 'Results and appeals', 'Interviews: finding yours and booking a time',
  'Self-recorded interview', 'Live interview room', 'Your candidate card', 'If something goes wrong', 'Help and contact',
]

export default function Help() {
  const { t } = useI18n()
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('help_title')}</h1>
          <div className="dim small" style={{ maxWidth: 720 }}>{t('help_intro')}</div>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <a className="btn" href={GUIDE} target="_blank" rel="noreferrer"><Icon name="book" size={15} /> {t('guide_open_tab')}</a>
          <a className="btn ghost" href={`${GUIDE}?download=1`}><Icon name="download" size={15} /> {t('guide_download')}</a>
        </div>
      </div>

      <div className="help-grid">
        <div className="card help-viewer">
          <object data={`${GUIDE}#view=FitH`} type="application/pdf" aria-label={t('open_guide')}>
            <div className="muted-note" style={{ padding: 24 }}>
              {t('guide_view_note')} <a href={GUIDE} target="_blank" rel="noreferrer">{t('guide_open_tab')}</a>
            </div>
          </object>
        </div>
        <div className="grid" style={{ gap: 16, alignContent: 'start' }}>
          <div className="card">
            <h2 style={{ marginBottom: 8 }}>{t('guide_inside')}</h2>
            <ol className="help-toc">
              {SECTIONS.map((s) => <li key={s}>{s}</li>)}
            </ol>
          </div>
        </div>
      </div>
    </>
  )
}
