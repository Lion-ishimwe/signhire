import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../../api.js'
import Icon from '../../components/icons.jsx'
import VideoTile from '../../components/VideoTile.jsx'
import { useInterviewRoom, useElapsed } from '../../lib/useInterviewRoom.js'

// The candidate's side of a live interview: check the camera, join, talk to
// the interviewers. The room opens 30 minutes before the scheduled time, or
// earlier once an interviewer is in.
const fmtWhen = (d) => (d ? new Date(d).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : null)

export default function CandidateInterviewRoom() {
  const { inviteId } = useParams()
  const navigate = useNavigate()
  const room = useInterviewRoom(`/interviews/my/${inviteId}/room`)
  const elapsed = useElapsed(room.startedAt)
  const [meta, setMeta] = useStateSafe(null)

  useEffect(() => {
    api(`/interviews/my/${inviteId}`).then((d) => { setMeta(d); if (d.mode !== 'live') navigate(`/interview/${inviteId}`, { replace: true }); else if (d.booking?.unbooked) navigate(`/my/interviews/${inviteId}/book`, { replace: true }); else room.getMedia() }).catch((e) => room.setError(e.message))
  }, [inviteId]) // eslint-disable-line react-hooks/exhaustive-deps

  const interviewers = room.participants.filter((p) => p.role === 'interviewer')
  const live = room.phase === 'live'
  const leave = () => { room.leave(); navigate('/my') }
  const title = room.info?.interview?.title || meta?.title || 'Interview'
  const when = room.info?.scheduled_at || meta?.scheduled_at

  return (
    <div className="room room-candidate">
      <header className="room-head">
        <div className="room-title"><div><div className="room-h1">{title}</div><div className="room-sub">{when ? fmtWhen(when) : 'Live interview'}</div></div></div>
        <div className="room-status">
          {live ? <span className="room-live"><span className="dot" /> Live</span> : <span className="room-live off">{room.phase === 'ended' ? 'Ended' : 'Not joined'}</span>}
          <span className="room-timer mono">{elapsed}</span>
        </div>
        <div />
      </header>
      <div className="room-body single">
        <section className="room-stage">
          {room.phase !== 'live' && room.phase !== 'ended' && (
            <div className="room-prejoin">
              <VideoTile stream={room.localStream} name="You" muted mirror cam={room.cam} mic={room.mic} big placeholder={room.phase === 'media' ? 'Starting your camera…' : 'Camera off'} />
              <div className="room-prejoin-text">
                <h2>Your interview room</h2>
                {meta?.intro && <p style={{ whiteSpace: 'pre-wrap' }}>{meta.intro}</p>}
                <p className="dim">Find a quiet, well-lit place. Check that you can see yourself, then join. Your interviewer will appear here.</p>
                {room.error && <div className="error-text">{room.error}</div>}
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn" disabled={room.phase === 'joining' || room.phase === 'media'} onClick={room.join}>{room.phase === 'joining' ? 'Joining…' : 'Join the interview'}</button>
                  {room.phase === 'error' && !room.localStream && <button className="btn ghost" onClick={room.getMedia}>Try the camera again</button>}
                  <button className="btn ghost" onClick={leave}>Back to my dashboard</button>
                </div>
              </div>
            </div>
          )}
          {room.phase === 'ended' && (
            <div className="room-prejoin"><div className="room-prejoin-text"><h2>The interview has ended.</h2><p className="dim">Thank you for your time. The team will be in touch.</p><button className="btn" onClick={leave}>Back to my dashboard</button></div></div>
          )}
          {live && (
            <>
              <div className={`room-main grid-${Math.min(interviewers.length, 4) || 1}`}>
                {interviewers.length === 0 && <div className="vtile big"><div className="vtile-off"><span className="vtile-wait">You are in. Waiting for your interviewer to join…</span></div></div>}
                {interviewers.map((p) => <VideoTile key={p.peer_id} stream={room.streams[p.peer_id]} name={p.name} label="Interviewer" cam={p.cam} mic={p.mic} big />)}
              </div>
              <aside className="room-tiles">
                <VideoTile stream={room.localStream} name="You" muted mirror cam={room.cam} mic={room.mic} placeholder="Camera off" />
              </aside>
              <div className="room-controls">
                <button className={`room-ctl${room.mic ? '' : ' off'}`} onClick={room.toggleMic}>{room.mic ? 'Mic on' : 'Mic off'}</button>
                <button className={`room-ctl${room.cam ? '' : ' off'}`} onClick={room.toggleCam}><Icon name="camera" size={15} /> {room.cam ? 'Camera on' : 'Camera off'}</button>
                <button className="room-ctl leave" onClick={leave}><Icon name="phone" size={15} /> Leave</button>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}

// useState that ignores updates after unmount (the meta fetch may resolve after a redirect)
function useStateSafe(init) {
  const [v, setV] = useState(init)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  return [v, (x) => { if (alive.current) setV(x) }]
}
