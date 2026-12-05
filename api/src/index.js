import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import { initSchema } from './db.js';
import { finalizeAllLapsed } from './scoring.js';
import authRoutes from './routes/authRoutes.js';
import userRoutes from './routes/userRoutes.js';
import examRoutes from './routes/examRoutes.js';
import bankRoutes from './routes/bankRoutes.js';
import attemptRoutes from './routes/attemptRoutes.js';
import markingRoutes from './routes/markingRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import guestRoutes from './routes/guestRoutes.js';
import superRoutes from './routes/superRoutes.js';
import companyRoutes from './routes/companyRoutes.js';
import attendanceRoutes from './routes/attendanceRoutes.js';
import aiRoutes from './routes/aiRoutes.js';
import psychometricRoutes from './routes/psychometricRoutes.js';
import psychApprovalRoutes from './routes/psychApprovalRoutes.js';
import surveyRoutes, { ensureTemplates } from './routes/surveyRoutes.js';
import interviewRoutes, { finalizeLapsedInterviews } from './routes/interviewRoutes.js';
import { sendGuide } from './guide.js';
import { startAutoMarkSweep } from './autoMark.js';
import appealRoutes from './routes/appealRoutes.js';
import rtcRoutes from './routes/rtcRoutes.js';
import careersRoutes from './routes/careersRoutes.js';
import careersClientRoutes from './routes/careersClientRoutes.js';
import careersPipelineRoutes from './routes/careersPipelineRoutes.js';
import careersOfferRoutes from './routes/careersOfferRoutes.js';
import careersExportRoutes from './routes/careersExportRoutes.js';
import careersTemplateRoutes from './routes/careersTemplateRoutes.js';
import peopleRoutes from './routes/peopleRoutes.js';
import leaveRoutes from './routes/leaveRoutes.js';
import leaveActionRoutes from './routes/leaveActionRoutes.js';
import staffRequestRoutes from './routes/staffRequestRoutes.js';
import assetRoutes, { assetPublicRoutes } from './routes/assetRoutes.js';
import staffRequestActionRoutes from './routes/staffRequestActionRoutes.js';
import payrollRoutes from './routes/payrollRoutes.js';
import { runs as payrollRuns, payslips as payslipRoutes } from './routes/payrollRunRoutes.js';
import { sendLeaveReminders, sendPlanReminders } from './people/leaveReminders.js';
import { passOverLeave } from './people/leaveFlow.js';
import { passOverRequests } from './people/requests.js';
import leavePlanActionRoutes from './routes/leavePlanActionRoutes.js';
import careersEmailTemplateRoutes from './routes/careersEmailTemplateRoutes.js';
import publicRoutes from './routes/publicRoutes.js';
import seoRoutes from './routes/seoRoutes.js';
import documentRoutes from './routes/documentRoutes.js';
import signRoutes from './routes/signRoutes.js';

dotenv.config({ quiet: true });

const app = express();
// Behind nginx: trust the first proxy hop so req.ip is the real client IP —
// otherwise every visitor shares one rate-limit bucket (nginx's 127.0.0.1).
app.set('trust proxy', 1);

// Security headers (X-Content-Type-Options, X-Frame-Options, HSTS, etc.).
// CSP is disabled because this API serves JSON only — the frontend is hosted
// separately.
app.use(helmet({ contentSecurityPolicy: false }));

// CORS: open by default (current deployed behavior). Set ALLOWED_ORIGINS to a
// comma-separated list to lock the API to specific frontends.
const origins = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors(origins.length ? { origin: origins } : {}));

app.use(express.json({ limit: '8mb' })); // profile photos / violation snapshots as data URLs

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'signhire-api' }));
// The Candidate Guide (PDF): public, linked from the account email and the Help page
app.get('/api/help/candidate-guide.pdf', sendGuide);
app.use('/api/public', publicRoutes);
// robots.txt, the sitemap, the AI summary and the public pages with their text (for search engines and AI assistants)
app.use('/', seoRoutes);
app.use('/api/sign', signRoutes); // signing by private link, with or without an account
app.use('/api/documents', documentRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/exams', examRoutes);
app.use('/api/bank', bankRoutes);
app.use('/api/attempts', attemptRoutes);
app.use('/api/marking', markingRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/guest', guestRoutes);
app.use('/api/super', superRoutes);
app.use('/api/company', companyRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/public/psychometric-request', psychApprovalRoutes); // the buttons of the approval email (no sign-in: the link is the proof)
app.use('/api/psychometric', psychometricRoutes);
app.use('/api/surveys', surveyRoutes);
app.use('/api/interviews', interviewRoutes);
app.use('/api/appeals', appealRoutes);
app.use('/api/rtc', rtcRoutes);
app.use('/api/public/leave-plan', leavePlanActionRoutes); // the buttons of the "planned leave is near" email
app.use('/api/public/leave', leaveActionRoutes); // the buttons of the approval email (no sign-in: the link is the proof)
app.use('/api/public/staff-request', staffRequestActionRoutes); // the buttons of the request approval email
app.use('/api/people/requests', staffRequestRoutes);
app.use('/api/public/asset', assetPublicRoutes); // the buttons of the "an item was assigned to you" email
app.use('/api/people/assets', assetRoutes);
app.use('/api/people/payroll/runs', payrollRuns);
app.use('/api/people/payslips', payslipRoutes);
app.use('/api/people/payroll', payrollRoutes);
app.use('/api/people/leave', leaveRoutes);
app.use('/api/people', peopleRoutes);
app.use('/api/careers', careersEmailTemplateRoutes);
app.use('/api/careers', careersTemplateRoutes);
app.use('/api/careers/clients', careersClientRoutes);
app.use('/api/careers', careersPipelineRoutes);
app.use('/api/careers', careersOfferRoutes);
app.use('/api/careers', careersExportRoutes);
app.use('/api/careers', careersRoutes);

// Express 5 forwards rejected promises from async handlers here automatically.
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error(err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Internal server error' });
});

// Last-resort safety net: log anything that escapes the request cycle instead
// of dying silently. uncaughtException still exits (state is unknown) — the
// process manager restarts it.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception — exiting:', err);
  process.exit(1);
});

const port = process.env.PORT || 4330;

// MySQL may still be starting when the service comes up after a reboot.
// Retry with backoff instead of dying on a transient connection failure.
async function start() {
  const delays = [3, 6, 12, 24, 30]; // seconds between attempts
  for (let attempt = 1; ; attempt++) {
    try {
      await initSchema();
      break;
    } catch (e) {
      if (attempt > delays.length) {
        console.error(`Failed to initialize database after ${attempt} attempts:`, e.message);
        process.exit(1);
      }
      const wait = delays[attempt - 1];
      console.error(`Database connection failed (${e.message}) — retrying in ${wait}s (attempt ${attempt}/${delays.length + 1})…`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }
  // Close out attempts whose time (or exam window) lapsed while the candidate
  // was away — clears ghost rows from the live wall and pending counts.
  const sweep = () =>
    finalizeAllLapsed()
      .then((n) => { if (n) console.log(`Finalized ${n} lapsed attempt(s)`); })
      .catch((e) => console.error('lapsed-attempt sweep failed:', e.message));
  ensureTemplates().catch((e) => console.error('survey templates seed failed:', e.message));
  sweep();
  setInterval(sweep, 60_000).unref();
  // Same idea for interviews: submit the ones whose window closed or whose time ran out.
  const sweepInterviews = () =>
    finalizeLapsedInterviews()
      .then((n) => { if (n) console.log(`Finalized ${n} lapsed interview(s)`); })
      .catch((e) => console.error('lapsed-interview sweep failed:', e.message));
  sweepInterviews();
  setInterval(sweepInterviews, 60_000).unref();
  // reminders of upcoming leave (Settings -> Leave settings -> Custom settings)
  setInterval(() => sendLeaveReminders().catch((e) => console.error('leave reminders:', e.message)), 60 * 60_000).unref();
  // approvers whose leave has started: what waits on them goes to their cover, or on
  setInterval(() => Promise.all([passOverLeave(), passOverRequests()]).catch((e) => console.error('approvers on leave:', e.message)), 60 * 60_000).unref();
  // leave plans: ask the planner to request or cancel, shortly before the planned leave (once at start, then every hour)
  const askPlans = () => sendPlanReminders().catch((e) => console.error('leave plan reminders:', e.message));
  setTimeout(askPlans, 90_000).unref();
  setInterval(askPlans, 60 * 60_000).unref();
  // Automatic AI marking: pick up anything finalized while the API was down, then every few minutes
  startAutoMarkSweep();

  app.listen(port, "0.0.0.0", () => {
    console.log(`Signhire API running on port ${port}`);
  });
}

start();
