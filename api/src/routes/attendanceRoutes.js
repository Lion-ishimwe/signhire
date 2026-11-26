import { Router } from 'express';
import QRCode from 'qrcode';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole } from '../auth.js';

const router = Router();
router.use(requireAuth);

// Candidate card data (candidate gets own card; staff can fetch any company candidate's)
router.get('/card/:candidateId', async (req, res) => {
  const isSelf = Number(req.params.candidateId) === req.user.id;
  if (!isSelf && !['admin', 'assessor'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const [[u]] = await pool.query(
    `SELECT id, name, email, phone, candidate_no, id_number, photo, company_id
     FROM users WHERE id = ? AND role = 'candidate'`,
    [req.params.candidateId]
  );
  if (!u || u.company_id !== req.user.company_id) return res.status(404).json({ error: 'Candidate not found' });
  const [[company]] = await pool.query('SELECT name, logo FROM companies WHERE id = ?', [u.company_id]);
  const qr = await QRCode.toDataURL(u.candidate_no || `UID-${u.id}`, { margin: 1, width: 180 });
  res.json({
    name: u.name, email: u.email, phone: u.phone, candidate_no: u.candidate_no,
    id_last3: u.id_number ? String(u.id_number).slice(-3) : '',
    photo: u.photo, qr,
    company: { name: company?.name, logo: company?.logo },
  });
});

router.use(requireRole('admin', 'assessor'));

// Lookup by scanned QR / typed candidate number â†’ who they are + today's exam
router.get('/lookup/:candidateNo', async (req, res) => {
  const [[u]] = await pool.query(
    `SELECT id, name, email, candidate_no, id_number, photo
     FROM users WHERE candidate_no = ? AND company_id = ? AND role = 'candidate' AND is_active = 1`,
    [req.params.candidateNo.trim(), req.user.company_id]
  );
  if (!u) return res.status(404).json({ error: 'No candidate matches that code' });
  const [exams] = await pool.query(
    `SELECT e.id, e.code, e.title, e.opens_at, e.closes_at,
            att.checkin_at, att.checkout_at
     FROM assignments a
     JOIN exams e ON e.id = a.exam_id
     LEFT JOIN attendance att ON att.exam_id = e.id AND att.candidate_id = a.candidate_id
     WHERE a.candidate_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
       AND (e.closes_at IS NULL OR e.closes_at > NOW())
     ORDER BY COALESCE(e.opens_at, NOW())`,
    [u.id]
  );
  res.json({
    candidate: { id: u.id, name: u.name, candidate_no: u.candidate_no, photo: u.photo,
      id_last3: u.id_number ? String(u.id_number).slice(-3) : '' },
    exams,
  });
});

// One-shot scan: identify the candidate AND record attendance in a single
// call. direction 'in' records check-ins automatically; 'out' records
// check-outs. A candidate with no open assigned exam is shown but NOT
// recorded.
router.post('/scan', async (req, res) => {
  const code = String(req.body?.code || '').trim();
  const direction = req.body?.direction === 'out' ? 'out' : 'in';
  if (!code) return res.status(400).json({ error: 'code required' });

  const [[u]] = await pool.query(
    `SELECT id, name, email, candidate_no, id_number, photo
     FROM users WHERE candidate_no = ? AND company_id = ? AND role = 'candidate' AND is_active = 1`,
    [code, req.user.company_id]
  );
  if (!u) return res.status(404).json({ error: 'No candidate matches that code' });

  const candidate = {
    id: u.id, name: u.name, candidate_no: u.candidate_no,
    id_number: u.id_number || 'not provided', photo: u.photo,
  };

  const results = [];

  if (direction === 'in') {
    // Check-in works against exams whose window is still open
    const [exams] = await pool.query(
      `SELECT e.id, e.code, e.title, att.checkin_at
       FROM assignments a
       JOIN exams e ON e.id = a.exam_id
       LEFT JOIN attendance att ON att.exam_id = e.id AND att.candidate_id = a.candidate_id
       WHERE a.candidate_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
         AND (e.closes_at IS NULL OR e.closes_at > NOW())
       ORDER BY COALESCE(e.opens_at, NOW())`,
      [u.id]
    );
    if (!exams.length) {
      return res.json({
        candidate, direction, recorded: false, exams: [],
        message: 'No exam assigned to this candidate attendance was NOT recorded.',
      });
    }
    for (const x of exams) {
      if (x.checkin_at) {
        results.push({ code: x.code, title: x.title, action: 'already_checked_in', at: x.checkin_at });
      } else {
        await pool.query(
          `INSERT INTO attendance (exam_id, candidate_id, checkin_at, recorded_by)
           VALUES (?, ?, NOW(), ?)
           ON DUPLICATE KEY UPDATE checkin_at = COALESCE(checkin_at, NOW()), recorded_by = VALUES(recorded_by)`,
          [x.id, u.id, req.user.id]
        );
        results.push({ code: x.code, title: x.title, action: 'checked_in', at: new Date() });
      }
    }
  } else {
    // Check-out works against CHECK-IN RECORDS, regardless of whether the
    // exam window has already closed (checkout usually happens after it has).
    const [records] = await pool.query(
      `SELECT e.code, e.title, att.exam_id, att.checkin_at, att.checkout_at
       FROM attendance att
       JOIN exams e ON e.id = att.exam_id
       WHERE att.candidate_id = ? AND att.checkin_at IS NOT NULL AND e.company_id = ? AND e.deleted_at IS NULL
       ORDER BY att.checkin_at DESC`,
      [u.id, req.user.company_id]
    );
    if (!records.length) {
      return res.json({
        candidate, direction, recorded: false, exams: [],
        message: 'This candidate was never checked in. If needed, assign the candidate manually, then come back to check-out.',
      });
    }
    for (const x of records) {
      if (!x.checkout_at) {
        await pool.query(
          'UPDATE attendance SET checkout_at = NOW() WHERE exam_id = ? AND candidate_id = ?',
          [x.exam_id, u.id]
        );
        results.push({ code: x.code, title: x.title, action: 'checked_out', at: new Date() });
      } else {
        results.push({ code: x.code, title: x.title, action: 'already_checked_out', at: x.checkout_at });
      }
    }
  }

  const recorded = results.some((r) => ['checked_in', 'checked_out'].includes(r.action));
  if (recorded) audit(req.user, direction === 'in' ? 'checked_in' : 'checked_out',
    `${candidate.name} (${candidate.candidate_no}) ${direction === 'in' ? 'checked in' : 'checked out'}`);
  res.json({ candidate, direction, recorded, exams: results });
});

// Check in / check out for a specific exam
router.post('/check', async (req, res) => {
  const { candidate_id, exam_id, direction } = req.body || {};
  if (!candidate_id || !exam_id || !['in', 'out'].includes(direction)) {
    return res.status(400).json({ error: 'candidate_id, exam_id, direction (in|out) required' });
  }
  const [[exam]] = await pool.query(
    'SELECT id FROM exams WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [exam_id, req.user.company_id]
  );
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  if (direction === 'in') {
    await pool.query(
      `INSERT INTO attendance (exam_id, candidate_id, checkin_at, recorded_by)
       VALUES (?, ?, NOW(), ?)
       ON DUPLICATE KEY UPDATE checkin_at = COALESCE(checkin_at, NOW()), recorded_by = VALUES(recorded_by)`,
      [exam_id, candidate_id, req.user.id]
    );
  } else {
    const [r] = await pool.query(
      'UPDATE attendance SET checkout_at = NOW() WHERE exam_id = ? AND candidate_id = ? AND checkin_at IS NOT NULL',
      [exam_id, candidate_id]
    );
    if (r.affectedRows === 0) return res.status(409).json({ error: 'Candidate has not checked in' });
  }
  res.json({ ok: true });
});

// Attendance sheet for one exam
router.get('/exams/:examId', async (req, res) => {
  const [[exam]] = await pool.query(
    'SELECT id, code, title FROM exams WHERE id = ? AND company_id = ? AND deleted_at IS NULL',
    [req.params.examId, req.user.company_id]
  );
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  const [rows] = await pool.query(
    `SELECT u.id AS candidate_id, u.name, u.candidate_no, u.email,
            att.checkin_at, att.checkout_at,
            t.status AS attempt_status
     FROM assignments a
     JOIN users u ON u.id = a.candidate_id
     LEFT JOIN attendance att ON att.exam_id = a.exam_id AND att.candidate_id = a.candidate_id
     LEFT JOIN attempts t ON t.exam_id = a.exam_id AND t.candidate_id = a.candidate_id
     WHERE a.exam_id = ? ORDER BY u.name`,
    [exam.id]
  );
  res.json({ exam, rows });
});

export default router;
