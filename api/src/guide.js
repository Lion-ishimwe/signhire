import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL } from './mailer.js';

// The Candidate Guide: one PDF (built by docs/candidate-guide/build.mjs) that
// explains signing in, exams with camera and screen sharing, interviews and the
// candidate card. It is attached to the account email of every new candidate
// and served publicly at /api/help/candidate-guide.pdf, where the Help page links to it.
export const GUIDE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'candidate-guide.pdf');
export const GUIDE_NAME = 'Candidate-Guide.pdf';
export const GUIDE_URL = `${APP_URL}/api/help/candidate-guide.pdf`;

export const guideExists = () => { try { return fs.statSync(GUIDE_FILE).size > 0; } catch { return false; } };

// For sendMail({ attachments }): empty when the file is missing, so mail never fails because of it
export const guideAttachments = () => (guideExists() ? [{ filename: GUIDE_NAME, path: GUIDE_FILE, contentType: 'application/pdf' }] : []);

// Paragraph added to the account email of a new candidate
// lang 'fr' gives the French paragraph; anything else the English one
export const guideMailNote = (lang = 'en') => (guideExists()
  ? (lang === 'fr'
    ? `\n\nUn Guide du candidat pas à pas est joint à cet e-mail (PDF). Il montre comment se connecter, passer un examen avec la caméra et le partage d'écran, participer à un entretien et utiliser votre carte de candidat. Vous pouvez le rouvrir à tout moment dans Aide une fois connecté, ou ici : ${GUIDE_URL}`
    : `\n\nA step-by-step Candidate Guide is attached to this email (PDF). It shows how to sign in, take an exam with your camera and screen sharing, attend an interview and use your candidate card. You can open it again at any time under Help once you are signed in, or here: ${GUIDE_URL}`)
  : '');

export function sendGuide(req, res) {
  if (!guideExists()) return res.status(404).json({ error: 'The candidate guide is not available' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${GUIDE_NAME}"`);
  res.setHeader('Cache-Control', 'public, max-age=300');
  fs.createReadStream(GUIDE_FILE).on('error', () => { if (!res.headersSent) res.status(500).end(); }).pipe(res);
}
