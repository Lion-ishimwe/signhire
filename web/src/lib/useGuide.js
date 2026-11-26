import { useEffect, useState } from 'react'

// Whether the Candidate Guide PDF is installed on this server. The Help page
// and its links only appear when it is (the guide is built separately, see
// docs/candidate-guide/README.md).
export const GUIDE_PDF = '/api/help/candidate-guide.pdf'
let cached = null // one probe per page load

export function useGuideAvailable() {
  const [ok, setOk] = useState(cached === true)
  useEffect(() => {
    if (cached !== null) return
    let alive = true
    fetch(GUIDE_PDF, { method: 'HEAD' })
      .then((r) => { cached = r.ok })
      .catch(() => { cached = false })
      .finally(() => { if (alive) setOk(cached === true) })
    return () => { alive = false }
  }, [])
  return ok
}
