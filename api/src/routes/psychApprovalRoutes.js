// The buttons of the email the platform owner gets when an organisation asks to
// use a paid psychometric assessment. The link is private to that request (it
// is the proof, like a password-reset link), so no sign-in is asked.
//
// Reading the link never changes anything: mail programs and security scanners
// open links by themselves. A decision is only ever taken by a POST from the page.
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { requestByToken, publicView, decideRequest } from '../psychometric/requests.js';

const router = Router();
const limiter = rateLimit({
  windowMs: 10 * 60 * 1000, limit: 60, keyGenerator: (req) => ipKeyGenerator(req.ip), standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});

router.get('/:token', limiter, async (req, res) => {
  const r = await requestByToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'This link is not valid. Sign in to Signhire and look under Psychometric assessments.' });
  res.json(await publicView(r));
});

router.post('/:token', limiter, async (req, res) => {
  const r = await requestByToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'This link is not valid. Sign in to Signhire and look under Psychometric assessments.' });
  const action = req.body?.action === 'decline' ? 'decline' : req.body?.action === 'approve' ? 'approve' : null;
  if (!action) return res.status(400).json({ error: 'Choose to approve or to decline' });
  try {
    const done = await decideRequest({ r, action, reason: req.body?.reason, by: 'Platform owner (from the email)' });
    res.json({ ...(await publicView(await requestByToken(req.params.token))), invited: done.invited });
  } catch (e) {
    if (!e.status) throw e;
    res.status(e.status).json({ error: e.message });
  }
});

export default router;
