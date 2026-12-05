import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import { auth, homeFor } from './api.js'
import { I18nProvider } from './i18n.jsx'
import { ConfirmProvider } from './components/Confirm.jsx'
import IdleLogout from './components/IdleLogout.jsx'
import Layout from './components/Layout.jsx'
import Login from './pages/Login.jsx'
import SavedToast from './components/SavedToast.jsx'
import Landing from './pages/public/Landing.jsx'
import Pricing from './pages/public/Pricing.jsx'

// Every page after login loads on demand, so a candidate never downloads
// the admin, marking or superadmin screens (and vice versa).
const ResetPassword = lazy(() => import('./pages/ResetPassword.jsx'))
const Onboarding = lazy(() => import('./pages/Onboarding.jsx'))
const Settings = lazy(() => import('./pages/Settings.jsx'))
const Dashboard = lazy(() => import('./pages/admin/Dashboard.jsx'))
const Exams = lazy(() => import('./pages/admin/Exams.jsx'))
const ExamDetail = lazy(() => import('./pages/admin/ExamDetail.jsx'))
const ItemBank = lazy(() => import('./pages/admin/ItemBank.jsx'))
const Reports = lazy(() => import('./pages/admin/Reports.jsx'))
const Live = lazy(() => import('./pages/invigilator/Live.jsx'))
const Submissions = lazy(() => import('./pages/invigilator/Submissions.jsx'))
const MarkAttempt = lazy(() => import('./pages/invigilator/MarkAttempt.jsx'))
const Attendance = lazy(() => import('./pages/Attendance.jsx'))
const CardView = lazy(() => import('./pages/CardView.jsx'))
const MyExams = lazy(() => import('./pages/candidate/MyExams.jsx'))
const CandidateDashboard = lazy(() => import('./pages/candidate/Dashboard.jsx'))
const TakeExam = lazy(() => import('./pages/candidate/TakeExam.jsx'))
const Result = lazy(() => import('./pages/candidate/Result.jsx'))
const CandidateAppeals = lazy(() => import('./pages/candidate/Appeals.jsx').then((m) => ({ default: m.MyAppeals })))
const NewAppeal = lazy(() => import('./pages/candidate/Appeals.jsx').then((m) => ({ default: m.NewAppeal })))
const MyAppealDetail = lazy(() => import('./pages/candidate/Appeals.jsx').then((m) => ({ default: m.MyAppealDetail })))
const AppealsList = lazy(() => import('./pages/invigilator/Appeals.jsx').then((m) => ({ default: m.AppealsList })))
const AppealDetail = lazy(() => import('./pages/invigilator/Appeals.jsx').then((m) => ({ default: m.AppealDetail })))
const GuestPortal = lazy(() => import('./pages/GuestPortal.jsx'))
const GuestPosition = lazy(() => import('./pages/GuestPosition.jsx'))
const SuperAdmin = lazy(() => import('./pages/SuperAdmin.jsx'))
const Psychometric = lazy(() => import('./pages/psychometric/Psychometric.jsx'))
const PsychTest = lazy(() => import('./pages/psychometric/PsychTest.jsx'))
const PsychReport = lazy(() => import('./pages/psychometric/PsychReport.jsx'))
const MyAssessments = lazy(() => import('./pages/candidate/MyAssessments.jsx'))
const TakeAssessment = lazy(() => import('./pages/candidate/TakeAssessment.jsx'))
const Surveys = lazy(() => import('./pages/surveys/Surveys.jsx'))
const SurveyEditor = lazy(() => import('./pages/surveys/SurveyEditor.jsx'))
const MySurveys = lazy(() => import('./pages/candidate/MySurveys.jsx'))
const TakeSurvey = lazy(() => import('./pages/candidate/TakeSurvey.jsx'))
const Interviews = lazy(() => import('./pages/interviews/Interviews.jsx'))
const InterviewEditor = lazy(() => import('./pages/interviews/InterviewEditor.jsx'))
const InterviewReview = lazy(() => import('./pages/interviews/InterviewReview.jsx'))
const TakeInterview = lazy(() => import('./pages/candidate/TakeInterview.jsx'))
const BookInterview = lazy(() => import('./pages/candidate/BookInterview.jsx'))
const CandidateInterviewRoom = lazy(() => import('./pages/candidate/InterviewRoom.jsx'))
const InterviewRoom = lazy(() => import('./pages/interviews/InterviewRoom.jsx'))
const Help = lazy(() => import('./pages/Help.jsx'))
const Careers = lazy(() => import('./pages/careers/Careers.jsx'))
const Documents = lazy(() => import('./pages/documents/Documents.jsx'))
const DocumentEditor = lazy(() => import('./pages/documents/DocumentEditor.jsx'))
const MyDocuments = lazy(() => import('./pages/documents/MyDocuments.jsx'))
const SignPage = lazy(() => import('./pages/public/SignPage.jsx'))
const LeaveDecide = lazy(() => import('./pages/public/LeaveDecide.jsx'))
const RequestDecide = lazy(() => import('./pages/public/RequestDecide.jsx'))
const AssetConfirm = lazy(() => import('./pages/public/AssetConfirm.jsx'))
const Requests = lazy(() => import('./pages/people/Requests.jsx'))
const Assets = lazy(() => import('./pages/people/Assets.jsx'))
const PsychApprove = lazy(() => import('./pages/public/PsychApprove.jsx'))
const PlanDecide = lazy(() => import('./pages/public/PlanDecide.jsx'))
const ClientPage = lazy(() => import('./pages/careers/Clients.jsx'))
const PositionPage = lazy(() => import('./pages/careers/Position.jsx'))
const CandidateProfile = lazy(() => import('./pages/careers/CandidateProfile.jsx'))
const Employees = lazy(() => import('./pages/people/Employees.jsx'))
const EmployeeProfile = lazy(() => import('./pages/people/EmployeeProfile.jsx'))
const PeopleSettings = lazy(() => import('./pages/people/PeopleSettings.jsx'))
const MyProfile = lazy(() => import('./pages/people/MyProfile.jsx'))
const Leave = lazy(() => import('./pages/people/Leave.jsx'))
const Payroll = lazy(() => import('./pages/people/Payroll.jsx'))
const PayrollRun = lazy(() => import('./pages/people/PayrollRun.jsx'))
const MyPayslips = lazy(() => import('./pages/people/MyPayslips.jsx'))
const MyLeave = lazy(() => import('./pages/people/MyLeave.jsx'))
const CareersJobs = lazy(() => import('./pages/public/CareersPublic.jsx').then((m) => ({ default: m.CareersJobs })))
const CareersTalent = lazy(() => import('./pages/public/CareersPublic.jsx').then((m) => ({ default: m.CareersTalent })))

const Fallback = () => <div className="dim" style={{ padding: 24 }}>…</div>

const KNOWN_ROLES = ['superadmin', 'admin', 'assessor', 'candidate', 'guest']

// These must be components (not inline element expressions in App's render):
// App renders once, so an inline `auth.user ? … : …` freezes the logged-out
// state and bounces a freshly logged-in user back to /login. A component
// re-reads auth.user on every navigation.
function OnboardingRoute() {
  return auth.user ? <Onboarding /> : <Navigate to="/login" replace />
}

function FallbackRoute() {
  const user = auth.user
  return <Navigate to={user ? homeFor(user) : '/login'} replace />
}

function RequireRole({ roles, children }) {
  const user = auth.user
  if (!user) return <Navigate to="/login" replace />
  // A stale session from an older version (unknown role / shape) would
  // otherwise redirect-loop forever, clear it and start over.
  if (!KNOWN_ROLES.includes(user.role)) {
    auth.logout()
    return <Navigate to="/login" replace />
  }
  if (user.must_change_password || (user.role === 'candidate' && !user.profile_completed)) {
    return <Navigate to="/onboarding" replace />
  }
  if (!roles.includes(user.role)) return <Navigate to={homeFor(user)} replace />
  return children
}

export default function App() {
  return (
    <I18nProvider>
      <ConfirmProvider>
      <IdleLogout />
      <SavedToast />
      <Suspense fallback={<Fallback />}>
      <Routes>
        {/* Public start page: what Signhire is, sign in, contact us */}
        <Route path="/" element={<Landing />} />
        <Route path="/pricing" element={<Pricing />} />
        <Route path="/login" element={<Login />} />
        {/* Signing a document from its private link: with or without an account */}
        <Route path="/sign/:token" element={<SignPage />} />
        <Route path="/leave/decide/:token" element={<LeaveDecide />} />
        <Route path="/approve/request/:token" element={<RequestDecide />} />
        <Route path="/approve/asset/:token" element={<AssetConfirm />} />
        <Route path="/leave/plan/:token" element={<PlanDecide />} />
        <Route path="/approve/psychometric/:token" element={<PsychApprove />} />
        <Route path="/reset/:token" element={<ResetPassword />} />
        <Route path="/onboarding" element={<OnboardingRoute />} />
        {/* Public careers pages: shared by link, no login */}
        <Route path="/c/:slug/jobs" element={<CareersJobs />} />
        <Route path="/c/:slug/jobs/:jobId" element={<CareersJobs />} />
        <Route path="/c/:slug/talent" element={<CareersTalent />} />

        <Route element={<RequireRole roles={['superadmin']}><Layout /></RequireRole>}>
          <Route path="/super" element={<SuperAdmin />} />
          <Route path="/super/surveys/:id" element={<SurveyEditor platform />} />
          <Route path="/super/talent/:id" element={<PsychTest platform />} />
          <Route path="/super/talent/report/:inviteId" element={<PsychReport platform />} />
        </Route>

        <Route element={<RequireRole roles={['admin', 'assessor']}><Layout /></RequireRole>}>
          <Route path="/admin" element={<Dashboard />} />
          <Route path="/admin/users" element={<Navigate to="/settings?tab=users" replace />} />
          <Route path="/exams" element={<Exams />} />
          <Route path="/exams/:id" element={<ExamDetail />} />
          <Route path="/bank" element={<ItemBank />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/monitor" element={<Live />} />
          <Route path="/monitor/marking" element={<Submissions />} />
          <Route path="/monitor/marking/:id" element={<MarkAttempt />} />
          <Route path="/appeals" element={<AppealsList />} />
          <Route path="/appeals/:id" element={<AppealDetail />} />
          <Route path="/attendance" element={<Attendance />} />
          <Route path="/company" element={<Navigate to="/settings?tab=organization" replace />} />
          <Route path="/card/:candidateId" element={<CardView />} />
          <Route path="/psychometric" element={<Psychometric />} />
          <Route path="/psychometric/report/:inviteId" element={<PsychReport />} />
          <Route path="/psychometric/:id" element={<PsychTest />} />
          <Route path="/surveys" element={<Surveys />} />
          <Route path="/surveys/:id" element={<SurveyEditor />} />
          <Route path="/careers" element={<Careers />} />
          <Route path="/documents" element={<Documents />} />
          <Route path="/documents/:id" element={<DocumentEditor />} />
          <Route path="/careers/clients/:id" element={<ClientPage />} />
          <Route path="/careers/positions/:id" element={<PositionPage />} />
          <Route path="/careers/applicants/:id" element={<CandidateProfile />} />
          <Route path="/people" element={<Employees />} />
          <Route path="/people/settings" element={<PeopleSettings />} />
          <Route path="/people/leave" element={<Leave />} />
          <Route path="/people/payroll" element={<Payroll />} />
          <Route path="/people/payroll/runs/:id" element={<PayrollRun />} />
          <Route path="/people/employees/:id" element={<EmployeeProfile />} />
        </Route>
        {/* Interviews: staff, plus guests who sit on an interview panel */}
        <Route element={<RequireRole roles={['admin', 'assessor', 'guest']}><Layout /></RequireRole>}>
          <Route path="/interviews" element={<Interviews />} />
          <Route path="/interviews/:id" element={<InterviewEditor />} />
          <Route path="/interviews/:id/review/:inviteId" element={<InterviewReview />} />
        </Route>

        {/* Surveys to answer: candidates for company surveys, admins and
            assessors for platform surveys sent by the superadmin */}
        <Route element={<RequireRole roles={['admin', 'assessor', 'candidate']}><Layout /></RequireRole>}>
          <Route path="/my/profile" element={<MyProfile />} />
          <Route path="/my/leave" element={<MyLeave />} />
          <Route path="/my/requests" element={<Requests />} />
          <Route path="/my/assets" element={<Assets />} />
          <Route path="/my/payslips" element={<MyPayslips />} />
          <Route path="/my/surveys" element={<MySurveys />} />
          <Route path="/my/surveys/:inviteId" element={<TakeSurvey />} />
          <Route path="/my/surveys/:inviteId/view" element={<TakeSurvey view />} />
        </Route>

        <Route element={<RequireRole roles={['candidate']}><Layout /></RequireRole>}>
          <Route path="/my" element={<CandidateDashboard />} />
          <Route path="/my/exams" element={<MyExams />} />
          <Route path="/my/appeals" element={<CandidateAppeals />} />
          <Route path="/my/appeals/new/:attemptId" element={<NewAppeal />} />
          <Route path="/my/appeals/:id" element={<MyAppealDetail />} />
          <Route path="/my/assessments" element={<MyAssessments />} />
          <Route path="/my/assessments/:inviteId" element={<TakeAssessment />} />
          <Route path="/my/assessments/:inviteId/report" element={<PsychReport mine />} />
          <Route path="/my/interviews/:inviteId/book" element={<BookInterview />} />
          <Route path="/results/:attemptId" element={<Result />} />
          <Route path="/my-card" element={<CardView />} />
        </Route>
        <Route
          path="/take/:attemptId"
          element={<RequireRole roles={['candidate']}><TakeExam /></RequireRole>}
        />
        {/* Interviews open full-screen (no app shell), like the exam runner */}
        <Route
          path="/interview/:inviteId"
          element={<RequireRole roles={['candidate']}><TakeInterview /></RequireRole>}
        />
        {/* Live interview rooms: full-screen video for the candidate and the interviewers */}
        <Route
          path="/interview/:inviteId/room"
          element={<RequireRole roles={['candidate']}><CandidateInterviewRoom /></RequireRole>}
        />
        <Route
          path="/interviews/:id/room/:inviteId"
          element={<RequireRole roles={['admin', 'assessor', 'guest']}><InterviewRoom /></RequireRole>}
        />

        <Route element={<RequireRole roles={['guest']}><Layout /></RequireRole>}>
          <Route path="/guest" element={<GuestPortal />} />
          <Route path="/guest/live" element={<Live />} />
          <Route path="/guest/positions/:jobId" element={<GuestPosition />} />
          <Route path="/guest/appeals" element={<AppealsList base="/guest/appeals" />} />
          <Route path="/guest/appeals/:id" element={<AppealDetail base="/guest/appeals" />} />
        </Route>

        <Route element={<RequireRole roles={['superadmin', 'admin', 'assessor', 'candidate', 'guest']}><Layout /></RequireRole>}>
          <Route path="/settings" element={<Settings />} />
          <Route path="/my/documents" element={<MyDocuments />} />
          <Route path="/help" element={<Help />} />
        </Route>

        <Route path="*" element={<FallbackRoute />} />
      </Routes>
      </Suspense>
      </ConfirmProvider>
    </I18nProvider>
  )
}
