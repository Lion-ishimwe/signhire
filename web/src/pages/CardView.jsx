import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { api, auth } from '../api.js'
import Icon from '../components/icons.jsx'

// Candidate ID card — front (identity + QR) and back (company branding). Printable.
export default function CardView() {
  const { candidateId } = useParams()
  const id = candidateId || auth.user?.id
  const [card, setCard] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api(`/attendance/card/${id}`).then(setCard).catch((e) => setError(e.message))
  }, [id])

  if (error) return <div className="error-text">{error}</div>
  if (!card) return <div className="dim">Loading…</div>

  return (
    <>
      <div className="page-head">
        <h1>Candidate card</h1>
        <button className="btn ghost sm" onClick={() => window.print()}><Icon name="printer" size={14} /> Print</button>
      </div>
      <div className="print-area" style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
        <div className="id-card">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <div style={{ fontSize: 11, letterSpacing: 1.5, color: '#93A0BC' }}>CANDIDATE</div>
              <div style={{ fontSize: 19, fontWeight: 700, marginTop: 2 }}>{card.name || ''}</div>
            </div>
            {card.photo
              ? <img className="photo" src={card.photo} alt="" />
              : <div className="photo" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#5A6B8C', fontSize: 11 }}>no photo</div>}
          </div>
          <div style={{ marginTop: 10, fontSize: 12.5, lineHeight: 1.7, color: '#c7d0e4' }}>
            <div>✉ {card.email}</div>
            {card.phone && <div><Icon name="phone" size={14} /> {card.phone}</div>}
            <div style={{ fontFamily: 'JetBrains Mono, monospace' }}>
              № <strong style={{ color: '#fff' }}>{card.candidate_no}</strong> · ID …{card.id_last3}
            </div>
          </div>
          <img className="qr" src={card.qr} alt="QR" />
        </div>

        <div className="id-card card-back">
          {card.company?.logo && <img src={card.company.logo} alt="" style={{ maxHeight: 64, maxWidth: 200, marginBottom: 12, background: '#fff', borderRadius: 8, padding: 6 }} />}
          <div style={{ fontSize: 20, fontWeight: 700 }}>{card.company?.name || 'Signhire'}</div>
          <div style={{ fontSize: 11, color: '#93A0BC', marginTop: 8 }}>
            This card identifies an enrolled candidate.<br />If found, please return it to the issuing organization.
          </div>
        </div>
      </div>
    </>
  )
}
