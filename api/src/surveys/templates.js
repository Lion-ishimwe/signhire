// Built-in survey templates, copied into the database as editable superadmin
// templates on first start (see ensureTemplates in surveyRoutes.js).
//
// Question shape: { type, prompt, help?, required?, options?: [labels],
//                   scale_min?, scale_max?, scale_low?, scale_high? }
const scale = (prompt, extra = {}) => ({ type: 'scale', prompt, scale_min: 1, scale_max: 5, scale_low: 'Strongly disagree', scale_high: 'Strongly agree', ...extra });
const rating = (prompt, extra = {}) => ({ type: 'scale', prompt, scale_min: 1, scale_max: 10, scale_low: 'Very poor', scale_high: 'Excellent', ...extra });

export const TEMPLATES = {
  exam_experience: {
    name: 'Exam experience',
    description: 'How candidates found the online exam: instructions, platform, invigilation, fairness.',
    scope: 'candidates',
    questions: [
      { type: 'section', prompt: 'Before the exam', help: 'A few questions about the preparation and the information you received.' },
      scale('The instructions I received before the exam were clear.'),
      scale('I had enough time to prepare my computer, camera and internet connection.'),
      { type: 'section', prompt: 'During the exam' },
      scale('The exam platform was easy to use.'),
      scale('The questions were clearly worded.'),
      scale('The time allowed was appropriate for the number of questions.'),
      { type: 'single', prompt: 'Did you experience any technical problem during the exam?', options: ['No', 'Yes, a minor one', 'Yes, a serious one'] },
      { type: 'longtext', prompt: 'If you had a technical problem, please describe it.', required: false },
      { type: 'section', prompt: 'Overall' },
      rating('How would you rate the overall exam experience?'),
      { type: 'yesno', prompt: 'Did you feel the exam was conducted fairly?' },
      { type: 'longtext', prompt: 'What could we improve for future candidates?', required: false },
    ],
  },
  candidate_satisfaction: {
    name: 'Candidate satisfaction',
    description: 'Feedback on the recruitment process as a whole: communication, respect, speed.',
    scope: 'candidates',
    questions: [
      scale('I was kept informed at every stage of the process.'),
      scale('I was treated with respect throughout the process.'),
      scale('The process moved at a reasonable pace.'),
      scale('The assessments reflected the skills the role requires.'),
      { type: 'single', prompt: 'How did you first hear about this opportunity?', options: ['Job board', 'Company website', 'Social media', 'Referral', 'Other'] },
      { type: 'multi', prompt: 'Which parts of the process did you find most useful?', options: ['Written exam', 'Interview', 'Psychometric assessment questionnaire', 'Information sessions', 'None of these'] },
      { type: 'scale', prompt: 'How likely are you to recommend this organisation to a friend looking for a job?', scale_min: 0, scale_max: 10, scale_low: 'Not at all likely', scale_high: 'Extremely likely' },
      { type: 'longtext', prompt: 'Any other comment you would like to share?', required: false },
    ],
  },
  onboarding: {
    name: 'Onboarding feedback',
    description: 'For newly hired candidates: welcome, tools, clarity of the role after the first weeks.',
    scope: 'candidates',
    questions: [
      scale('I felt welcome on my first day.'),
      scale('I received the equipment and access I needed on time.'),
      scale('My role and responsibilities were explained clearly.'),
      scale('I know who to ask when I have a question.'),
      { type: 'single', prompt: 'How confident do you feel in your role today?', options: ['Very confident', 'Fairly confident', 'Not very confident', 'Not confident at all'] },
      { type: 'longtext', prompt: 'What would have made your first weeks easier?', required: false },
    ],
  },
  training_evaluation: {
    name: 'Training evaluation',
    description: 'After a training session: content, trainer, usefulness.',
    scope: 'candidates',
    questions: [
      scale('The objectives of the training were clear.'),
      scale('The content was relevant to my work.'),
      scale('The trainer explained things clearly.'),
      scale('The pace and the duration were appropriate.'),
      rating('Overall, how would you rate this training?'),
      { type: 'text', prompt: 'Which topic was the most useful to you?', required: false },
      { type: 'longtext', prompt: 'What should be added, removed or changed?', required: false },
    ],
  },
  admin_feedback: {
    name: 'Platform feedback (administrators)',
    description: 'Superadmin survey for organisation administrators about Signhire itself.',
    scope: 'admins',
    questions: [
      scale('Signhire is easy to set up for a new exam.'),
      scale('The results and reports give me what I need.'),
      scale('Support requests are handled quickly.'),
      { type: 'multi', prompt: 'Which features do you use regularly?', options: ['Item bank', 'Live session', 'AI marking', 'Psychometric assessment', 'Attendance', 'Reports', 'Ask AI'] },
      rating('How would you rate the platform overall?'),
      { type: 'longtext', prompt: 'What should we build or improve next?', required: false },
    ],
  },
  assessor_feedback: {
    name: 'Platform feedback (assessors)',
    description: 'Superadmin survey for assessors about marking and invigilation on Signhire.',
    scope: 'assessors',
    questions: [
      scale('Marking written answers is efficient on the platform.'),
      scale('The live session wall lets me invigilate with confidence.'),
      scale('AI marking suggestions save me time.'),
      rating('How would you rate the platform overall?'),
      { type: 'longtext', prompt: 'What slows you down the most?', required: false },
    ],
  },
};

// Default invitation email. Placeholders are replaced at send time.
export const DEFAULT_EMAIL_SUBJECT = 'A short survey from {organization}: {survey}';
export const DEFAULT_EMAIL_BODY = `Hello {name},

We would like to hear from you. {organization} has prepared a short survey, "{survey}", and your answers will help us improve.

It takes only a few minutes and there are no right or wrong answers.{closing_line}

Sign in and the survey will open on your dashboard: {link}

Thank you for your time.

{organization}`;

// The same invitation in French, sent to people who read French when the organisation kept the standard wording
export const DEFAULT_EMAIL_SUBJECT_FR = 'Une courte enquête de {organization} : {survey}';
export const DEFAULT_EMAIL_BODY_FR = `Bonjour {name},

Votre avis nous intéresse. {organization} a préparé une courte enquête, « {survey} », et vos réponses nous aideront à nous améliorer.

Elle ne prend que quelques minutes et il n'y a pas de bonnes ou de mauvaises réponses.{closing_line}

Connectez-vous et l'enquête s'ouvrira sur votre tableau de bord : {link}

Merci pour votre temps.

{organization}`;

export const DEFAULT_THANKS = 'Thank you for completing this survey. Your feedback has been recorded.';
